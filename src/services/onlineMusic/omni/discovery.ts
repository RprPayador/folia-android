import { EMPTY_PERSONAL_FM_CATALOG } from '../fmModes';
import type { PersonalFmCatalog } from '../../../types/personalFm';
import type { SongResult, UnifiedSong } from '../../../types';
import type {
    DailyStyleGroup,
    DailyStyleSelection,
    DailyStyleSongs,
    MediaId,
    OmniCollection,
    OmniExploreItemsPage,
    OmniExplorePage,
    OmniHistoryEntry,
    OmniProviderId,
    OmniRequestRunner,
    OmniSongDetail,
    OnlineMusicProvider,
    OnlineRecommendationProvider,
    PersonalFmRequestOptions,
    RecommendationPreferenceChanges,
    RecommendationPreferenceEntry,
    RecommendationPreferences,
    RecommendationPreferencesSaveResult,
} from '../../../types/onlineMusic';
import { OnlineProviderError } from '../../../types/onlineMusic';
import {
    getOnlineMusicProvider,
    providerSupports,
    requireOnlineMusicProvider,
} from '../providerRegistry';
import {
    checkRecommendationPreferenceChanges,
    normalizeRecommendationPreferences,
    readRecommendationPreferenceEntries,
} from '../recommendationPreferences';
import { errorFields } from '../../../utils/errorText';
import {
    activeProviderId,
    isSourceShown,
    providerForSong,
    runDirectly,
    runThrough,
    unsupported,
    withActiveProvider,
} from './context';
import { canDislikeSong } from './providers';

// src/services/onlineMusic/omni/discovery.ts
// Recommendations, Personal FM, daily styles, recommendation preferences, explore feeds, and batch song details.

export type HomeFeedResult = {
    personalFm: UnifiedSong[];
    dailySongs: UnifiedSong[];
    recommendedCollections: OmniCollection[];
    /** 有一块失败、按空处理了：调用方可以照常显示，但下次应该再读一遍。 */
    partial?: true;
};

type RecommendationPreferencesProvider = OnlineRecommendationProvider & {
    getRecommendationPreferences: NonNullable<OnlineRecommendationProvider['getRecommendationPreferences']>;
    saveRecommendationPreferences: NonNullable<OnlineRecommendationProvider['saveRecommendationPreferences']>;
};

const getRecommendationPreferencesProvider = (
    provider: OnlineMusicProvider | null | undefined,
): RecommendationPreferencesProvider | null => {
    if (!provider || !providerSupports(provider, 'recommendationPreferences')) return null;
    const recommendations = provider.recommendations;
    if (
        typeof recommendations?.getRecommendationPreferences !== 'function'
        || typeof recommendations.saveRecommendationPreferences !== 'function'
    ) {
        return null;
    }
    return recommendations as RecommendationPreferencesProvider;
};

const unsupportedPreferences = (provider: OnlineMusicProvider): OnlineProviderError => (
    new OnlineProviderError('unsupported', `Recommendation preferences are not supported by ${provider.id}`, provider.id)
);

/** Told which provider's account preferences were written, confirmed or not: what it recommends may differ now. */
const preferenceSaveListeners = new Set<(providerId: OmniProviderId) => void>();

const tellPreferencesSaved = (providerId: OmniProviderId) => {
    for (const listener of preferenceSaveListeners) {
        try {
            listener(providerId);
        } catch (error) {
            console.warn('[Omni] recommendation preference save listener failed', error);
        }
    }
};

const songDetailOf = (song: UnifiedSong | null | undefined): OmniSongDetail => (
    song ? { status: 'found', song } : { status: 'missing' }
);

// Shared home feed aggregator for both active-provider and explicit-provider home feed reads.
// 三块各自成败：一块失败（例如日推被上游拒绝）只让那一块为空、结果标成 partial，不把 FM 与推荐歌单
// 一起拖下去；三块都失败才算这次首页推荐失败。作废（AbortError）不算某一块的失败，整次照常作废。
const fetchProviderHomeFeed = async (
    provider: OnlineMusicProvider,
    limit: number,
    logMessage: string,
): Promise<HomeFeedResult> => {
    const recommendations = provider.recommendations;
    const [personalFm, dailySongs, recommendedCollections] = await Promise.allSettled([
        recommendations?.getPersonalFm?.() ?? [],
        recommendations?.getDailySongs?.() ?? [],
        recommendations?.getRecommendedCollections?.(limit) ?? [],
    ]);
    const settled = [personalFm, dailySongs, recommendedCollections];
    const failures = settled.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    const aborted = failures.find(failure => (failure.reason as { name?: unknown } | null)?.name === 'AbortError');
    if (aborted) throw aborted.reason;
    if (failures.length === settled.length) throw failures[0].reason;
    failures.forEach(failure => console.warn(logMessage, {
        providerId: provider.id,
        ...errorFields(failure.reason),
    }));
    const valueOf = <T>(result: PromiseSettledResult<T[]>): T[] => (result.status === 'fulfilled' ? result.value : []);
    return {
        personalFm: valueOf(personalFm),
        dailySongs: valueOf(dailySongs),
        recommendedCollections: valueOf(recommendedCollections),
        ...(failures.length > 0 ? { partial: true as const } : {}),
    };
};

export const getHomeFeed = async (limit = 35): Promise<HomeFeedResult> => (
    withActiveProvider(provider => fetchProviderHomeFeed(provider, limit, '[Omni] Home feed section failed'))
);

export const getPersonalFmCatalog = async (providerId: OmniProviderId) => (
    // A platform without a catalogue of its own has none; one with modes answers with its own. A platform that is
    // not registered (no platform at all) has none either: an empty state, not an error.
    await getOnlineMusicProvider(providerId)?.recommendations?.getPersonalFmCatalog?.() ?? EMPTY_PERSONAL_FM_CATALOG
);

/** The mode choices of one of the provider's extra radios; null where the provider has no such radio. */
export const getPersonalFmStationCatalog = async (providerId: OmniProviderId, station: string): Promise<PersonalFmCatalog | null> => (
    (await requireOnlineMusicProvider(providerId).recommendations?.getPersonalFmCatalog?.(station)) ?? null
);

export const getPersonalFm = async (options?: PersonalFmRequestOptions): Promise<UnifiedSong[]> => (
    withActiveProvider(async provider => provider.recommendations?.getPersonalFm?.(options) ?? [])
);

export const getProviderHomeFeed = async (providerId: OmniProviderId, limit = 35): Promise<HomeFeedResult> => {
    const provider = getOnlineMusicProvider(providerId);
    if (!provider || !isSourceShown(provider.id) || !provider.recommendations) {
        return { personalFm: [], dailySongs: [], recommendedCollections: [] };
    }
    return fetchProviderHomeFeed(provider, limit, '[Omni] Provider home feed section failed');
};

export const getDailySongs = async (refresh?: boolean): Promise<UnifiedSong[]> => (
    withActiveProvider(async provider => provider.recommendations?.getDailySongs?.(refresh) ?? [])
);

export const getProviderDailySongs = async (providerId: OmniProviderId, refresh?: boolean): Promise<UnifiedSong[]> => {
    const provider = getOnlineMusicProvider(providerId);
    if (!provider || !isSourceShown(provider.id)) return [];
    return provider.recommendations?.getDailySongs?.(refresh) ?? [];
};

export const getRecommendationHistory = async (): Promise<OmniHistoryEntry[]> => (
    withActiveProvider(async provider => provider.recommendations?.getHistoryEntries?.() ?? [])
);

export const getRecommendationHistoryDates = async (): Promise<string[]> => (
    withActiveProvider(async provider => provider.recommendations?.getHistoryDates?.() ?? [])
);

export const getRecommendationHistorySongs = async (entry: OmniHistoryEntry | string): Promise<UnifiedSong[]> => (
    withActiveProvider(async provider => provider.recommendations?.getHistorySongs?.(entry) ?? [])
);

// Style recommendations (capability `dailyStyleRecommendations`): the style groups, the daily songs
// of the picked styles, and saving a pick.
export const getDailyStyleGroups = async (): Promise<DailyStyleGroup[]> => (
    withActiveProvider(async provider => provider.recommendations?.getDailyStyleGroups?.() ?? [])
);

export const getDailyStyleSongs = async (): Promise<DailyStyleSongs> => (
    withActiveProvider(async provider => (
        provider.recommendations?.getDailyStyleSongs?.() ?? { songs: [], selection: null }
    ))
);

export const setDailyStyle = async (selection: DailyStyleSelection): Promise<void> => (
    withActiveProvider(async provider => {
        const recommendations = provider.recommendations;
        if (typeof recommendations?.setDailyStyle !== 'function') {
            throw new OnlineProviderError('unsupported', `Daily styles are not supported by ${provider.id}`, provider.id);
        }
        await recommendations.setDailyStyle(selection);
    })
);

// Recommendation preferences (capability `recommendationPreferences`): whether the active provider
// has them, where it offers them, reading them and saving what changed. A provider counts only when
// it declares the capability and has both members.
export const supportsRecommendationPreferences = (): boolean => (
    getRecommendationPreferencesProvider(getOnlineMusicProvider(activeProviderId())) !== null
);

export const getRecommendationPreferenceEntries = (): RecommendationPreferenceEntry[] => {
    const recommendations = getRecommendationPreferencesProvider(getOnlineMusicProvider(activeProviderId()));
    return recommendations ? readRecommendationPreferenceEntries(recommendations.preferenceEntries) : [];
};

export const getRecommendationPreferences = async (): Promise<RecommendationPreferences> => (
    withActiveProvider(async provider => {
        const recommendations = getRecommendationPreferencesProvider(provider);
        if (!recommendations) throw unsupportedPreferences(provider);
        return normalizeRecommendationPreferences(await recommendations.getRecommendationPreferences());
    })
);

export const saveRecommendationPreferences = async (
    changes: RecommendationPreferenceChanges,
): Promise<RecommendationPreferencesSaveResult> => {
    const checked = checkRecommendationPreferenceChanges(changes);
    return withActiveProvider(async provider => {
        const recommendations = getRecommendationPreferencesProvider(provider);
        if (!recommendations) throw unsupportedPreferences(provider);
        // Nothing changed: nothing to write, and what the account has is what it had.
        if (!Object.keys(checked).length) return { confirmed: true };
        const rawResult: unknown = await recommendations.saveRecommendationPreferences(checked);
        // The write reached that account whatever is active by now, so the listeners hear of it first.
        tellPreferencesSaved(provider.id);
        const confirmed = typeof rawResult === 'object'
            && rawResult !== null
            && 'confirmed' in rawResult
            && (rawResult as { confirmed?: unknown }).confirmed === true;
        return { confirmed };
    });
};

/** Hears which provider's account preferences were written; a provider that fails to save is not told of. */
export const subscribeRecommendationPreferenceSaves = (listener: (providerId: OmniProviderId) => void): (() => void) => {
    preferenceSaveListeners.add(listener);
    return () => {
        preferenceSaveListeners.delete(listener);
    };
};

export const supportsExplore = (providerId: OmniProviderId): boolean => {
    const provider = getOnlineMusicProvider(providerId);
    return providerSupports(provider, 'explore') && Boolean(provider?.explore);
};

// The active provider's own recommendation page; `cursor` asks for its further sections, and
// `listened` (see `OnlineExploreProvider`) goes with a read from the start.
export const getExploreFeed = async (cursor?: string, listened?: UnifiedSong[]): Promise<OmniExplorePage> => (
    withActiveProvider(async provider => provider.explore?.getFeed(cursor, listened) ?? { sections: [] })
);

export const getProviderExploreFeed = async (
    providerId: OmniProviderId,
    cursor?: string,
    listened?: UnifiedSong[],
): Promise<OmniExplorePage> => {
    const provider = getOnlineMusicProvider(providerId);
    if (!provider || !isSourceShown(provider.id)) return { sections: [] };
    return provider.explore?.getFeed(cursor, listened) ?? { sections: [] };
};

export const getExploreSectionItems = async (cursor: string): Promise<OmniExploreItemsPage> => (
    withActiveProvider(async provider => provider.explore?.getSectionItems?.(cursor) ?? { items: [] })
);

export const getProviderExploreSectionItems = async (
    providerId: OmniProviderId,
    cursor: string,
): Promise<OmniExploreItemsPage> => {
    const provider = getOnlineMusicProvider(providerId);
    if (!provider || !isSourceShown(provider.id)) return { items: [] };
    return provider.explore?.getSectionItems?.(cursor) ?? { items: [] };
};

// The provider's `explore.songsShownAs`, or null where it has none (see `OnlineExploreProvider`).
export const exploreSongsShownAs = (
    providerId: OmniProviderId,
): ((songs: UnifiedSong[]) => Promise<Map<string, UnifiedSong | null>>) | null => {
    const explore = getOnlineMusicProvider(providerId)?.explore;
    if (typeof explore?.songsShownAs !== 'function') return null;
    const songsShownAs = explore.songsShownAs.bind(explore);
    return songs => songsShownAs(songs);
};

export const getSongDetail = async (providerId: OmniProviderId, id: MediaId): Promise<UnifiedSong | null> => (
    requireOnlineMusicProvider(providerId).playback?.getSongDetail(id) ?? null
);

// Songs by id at one provider: one OmniSongDetail for each id, in the order of `ids`. A provider
// that looks many up in one request (`playback.getSongDetails`) is asked so, in groups of at most
// `playback.songDetailsPerRequest` ids (all of them where it says no number), one group after
// another; any other is asked `getSongDetail` for one id after another, never two at a time. A
// group or an id whose request fails does not stop the others. Each of those calls to the
// provider goes through `options.run` where the caller hands one in, for it to count and limit
// them: once `run` refuses one (or stops waiting for it), nothing more is asked and the ids left
// are `skipped`. The call itself rejects only for a provider that is not there.
export const getSongDetails = async (
    providerId: OmniProviderId,
    ids: MediaId[],
    options?: { run?: OmniRequestRunner },
): Promise<OmniSongDetail[]> => {
    const playback = requireOnlineMusicProvider(providerId).playback;
    if (!playback || ids.length === 0) return ids.map(() => ({ status: 'missing' }));
    const run = options?.run ?? runDirectly;
    const lookUpMany = playback.getSongDetails?.bind(playback);
    if (lookUpMany) {
        const per = playback.songDetailsPerRequest;
        const size = typeof per === 'number' && Number.isSafeInteger(per) && per > 0 ? per : ids.length;
        const details: OmniSongDetail[] = [];
        for (let start = 0; start < ids.length; start += size) {
            const group = ids.slice(start, start + size);
            const outcome = await runThrough(run, () => lookUpMany(group));
            if (outcome.kind === 'refused') {
                while (details.length < ids.length) details.push({ status: 'skipped', error: outcome.error });
                break;
            }
            if (outcome.kind === 'failed') group.forEach(() => details.push({ status: 'failed', error: outcome.error }));
            else group.forEach((_, index) => details.push(songDetailOf(outcome.value[index])));
        }
        return details;
    }
    const details: OmniSongDetail[] = [];
    for (const id of ids) {
        const outcome = await runThrough(run, () => playback.getSongDetail(id));
        if (outcome.kind === 'refused') {
            while (details.length < ids.length) details.push({ status: 'skipped', error: outcome.error });
            break;
        }
        details.push(outcome.kind === 'failed' ? { status: 'failed', error: outcome.error } : songDetailOf(outcome.value));
    }
    return details;
};

export const dislikeSong = async (
    song: SongResult,
): Promise<{ replacement?: UnifiedSong; limitReached?: boolean; removed?: boolean }> => {
    const provider = providerForSong(song);
    if (!canDislikeSong(song) || !provider.recommendations?.dislikeSong) {
        return unsupported(provider.id, 'recommendation-dislike');
    }
    return provider.recommendations.dislikeSong(song.id);
};
