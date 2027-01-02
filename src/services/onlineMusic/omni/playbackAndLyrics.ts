import type { SongResult } from '../../../types';
import type {
    AudioQualityPreference,
    MediaId,
    OmniAudioSource,
    OmniChorusRange,
    OmniLyricsResult,
    OmniPlaybackReport,
    OmniProviderId,
    OmniSongAvailability,
    OmniSongReplacement,
    ProviderExternalPlaybackStatus,
    ProviderLyricSearchAlias,
} from '../../../types/onlineMusic';
import { resolveProviderLyricsChorus } from '../../../utils/lyrics/chorusResolver';
import { toSafePlaybackUrl } from '../../../utils/appPlaybackHelpers';
import { saveSongReplayGain } from '../resourceCache';
import {
    canPlaySongExternally,
    getOnlineMusicProvider,
    getOnlineMusicProviderForSong,
    playsSongOnSurface,
    providerSupports,
} from '../providerRegistry';
import { itemTraits } from '../itemTraits';
import { applyOmniAudioHook, applyOmniLyricsHook } from '../../hostExtensionHooks';
import {
    getProviderAccount,
    isSourceShown,
    playbackProviderForSong,
    providerForSong,
    runRequest,
    unsupported,
} from './context';

// src/services/onlineMusic/omni/playbackAndLyrics.ts
// External playback and surface control, audio quality mapping, URL metadata LRU, playback reporting, lyrics, chorus, and replacement.

// The quality levels, lowest first.
const AUDIO_QUALITY_LEVELS: readonly AudioQualityPreference[] = ['standard', 'high', 'ultra', 'lossless', 'hires'];
// A provider that lists none of its own tells these four apart. 'ultra' is not among them: it
// is a level only for a provider that lists it, so no other provider is ever asked at it.
const UNLISTED_AUDIO_QUALITY_LEVELS: readonly AudioQualityPreference[] = ['standard', 'high', 'lossless', 'hires'];

const audioQualityLevelsOf = (providerId: OmniProviderId): readonly AudioQualityPreference[] => {
    const listed = getOnlineMusicProvider(providerId)?.playback?.audioQualityLevels;
    return listed?.length ? AUDIO_QUALITY_LEVELS.filter(level => listed.includes(level)) : UNLISTED_AUDIO_QUALITY_LEVELS;
};

// The level a provider is asked for under the stored preference, which is one value for every
// provider: the preference itself where the provider lists it, else the nearest level it lists
// at or below (its lowest where it lists none below).
const audioQualityFor = (providerId: OmniProviderId, preference: AudioQualityPreference): AudioQualityPreference => {
    const levels = audioQualityLevelsOf(providerId);
    const rank = AUDIO_QUALITY_LEVELS.indexOf(preference);
    return [...levels].reverse().find(level => AUDIO_QUALITY_LEVELS.indexOf(level) <= rank) ?? levels[0];
};

// What is known of each URL handed out by `getAudioSource`, newest last: the level it was asked for
// at, whether its provider said it plays a preview clip of the song, and where that clip starts.
// The media cache asks by URL when it saves a song's bytes: the preference may have moved since the
// URL was fetched, and the URL is where the bytes came from. Playback asks by URL whether what it
// plays is a clip, and where the clip begins in the song, wherever it got the URL from (the prefetch
// pass, or its own request). In memory and bounded; a URL that has dropped out is of an unknown
// level and not known to be a clip.
const AUDIO_SOURCE_LEVEL_LIMIT = 200;
type HandedOutAudioSource = { level: AudioQualityPreference; preview: boolean; clipStartMs?: number };
const audioSourceLevels = new Map<string, HandedOutAudioSource>();
let currentAudioSourceMetadataVersion = 0;

// One spelling per URL: the form playback holds (`toSafePlaybackUrl`), written as the URL parser
// writes it - a deck that has played out reports its element's `currentSrc`, which is that form.
const audioSourceLevelKey = (url: string): string => {
    const playbackUrl = toSafePlaybackUrl(url) ?? url;
    try {
        return new URL(playbackUrl).href;
    } catch {
        return playbackUrl;
    }
};

const noteAudioSourceLevel = (url: string, handedOut: HandedOutAudioSource): void => {
    const key = audioSourceLevelKey(url);
    audioSourceLevels.delete(key);
    audioSourceLevels.set(key, handedOut);
    if (audioSourceLevels.size > AUDIO_SOURCE_LEVEL_LIMIT) {
        const oldestKey = audioSourceLevels.keys().next().value;
        if (oldestKey !== undefined) audioSourceLevels.delete(oldestKey);
    }
    currentAudioSourceMetadataVersion++;
};

// A song of a source that is not shown (used only for matching) does not play (playbackProviderForSong).
// `playback` holds more than the audio (a source mod with `songs@1` alone has one, for its availability), so
// the audio route counts only where the capability says so, as canPlayOnlineMusicSong reads it.
export const canPlaySong = (song: SongResult): boolean => {
    const provider = getOnlineMusicProviderForSong(song);
    if (provider && !isSourceShown(provider.id)) return false;
    return (providerSupports(provider, 'playback') && Boolean(provider?.playback))
        || (canPlaySongExternally(song) && provider?.externalPlayback?.canPlay?.(song) !== false);
};

// A provider whose audio plays in a player of its own outside this app: the app steers that
// player and follows its clock; no URL ever comes back.
export const canPlayExternally = (song: SongResult): boolean => {
    const provider = getOnlineMusicProviderForSong(song);
    return (!provider || isSourceShown(provider.id)) && canPlaySongExternally(song);
};

export const playSongExternally = async (song: SongResult, startSec = 0): Promise<void> => {
    const provider = playbackProviderForSong(song);
    const external = provider.externalPlayback;
    if (!providerSupports(provider, 'externalPlayback') || !external) {
        return unsupported(provider.id, 'externalPlayback');
    }
    await runRequest(provider, 'audio', () => external.play(song, startSec));
};

// A window rebuild keeps the player sounding: the new window takes the running song over
// instead of starting it again. A provider without the call has nothing of its own to carry over.
export const adoptExternalPlayback = (song: SongResult): void => {
    getOnlineMusicProviderForSong(song)?.externalPlayback?.adopt?.(song);
};

// A song of `playback.surface` (plan §4.2): its player is the external route's and shows a picture of its own
// in the box the host keeps under the player page.
export const playsOnSurface = (song: SongResult): boolean => canPlayExternally(song) && playsSongOnSurface(song);

// Puts the picture of `song` into `container`; answers what takes it out (nothing to take out where the song
// does not play on a surface). Never throws: the adapter answers for the source.
export const mountSurface = (song: SongResult, container: HTMLElement): (() => void) | null => {
    const provider = getOnlineMusicProviderForSong(song);
    if (!provider?.externalPlayback?.mount || !playsOnSurface(song)) return null;
    return provider.externalPlayback.mount(container, song);
};

export const isExternalPlaybackPrepared = (song: SongResult): boolean => (
    getOnlineMusicProviderForSong(song)?.externalPlayback?.isPrepared?.(song) === true
);

export const prepareExternalPlaybackQueue = async (song: SongResult, upcoming: SongResult[]): Promise<void> => {
    const provider = providerForSong(song);
    const external = provider.externalPlayback;
    if (typeof external?.prepareNext !== 'function') return;
    const prepareNext = external.prepareNext.bind(external);
    await runRequest(provider, 'audio', () => prepareNext(song, upcoming));
};

export const pauseExternalPlayback = async (song: SongResult): Promise<void> => {
    const provider = providerForSong(song);
    const external = provider.externalPlayback;
    if (!external) return unsupported(provider.id, 'externalPlayback');
    await runRequest(provider, 'audio', () => external.pause(song));
};

export const resumeExternalPlayback = async (song: SongResult): Promise<void> => {
    const provider = providerForSong(song);
    const external = provider.externalPlayback;
    if (!external) return unsupported(provider.id, 'externalPlayback');
    await runRequest(provider, 'audio', () => external.resume(song));
};

export const seekExternalPlayback = async (song: SongResult, seconds: number): Promise<void> => {
    const provider = providerForSong(song);
    const external = provider.externalPlayback;
    if (!external) return unsupported(provider.id, 'externalPlayback');
    await runRequest(provider, 'audio', () => external.seek(seconds, song));
};

// A player without its own level control is left alone: the call is a no-op, not an error.
export const setExternalPlaybackVolume = async (song: SongResult, volume: number): Promise<void> => {
    const provider = providerForSong(song);
    const external = provider.externalPlayback;
    if (typeof external?.setVolume !== 'function') return;
    const setVolume = external.setVolume.bind(external);
    await runRequest(provider, 'audio', () => setVolume(volume, song));
};

// A player without its own single-track repeat is left alone: the route starts the track again itself.
export const setExternalPlaybackRepeatOne = async (song: SongResult, enabled: boolean): Promise<void> => {
    const provider = providerForSong(song);
    const player = provider.externalPlayback;
    if (typeof player?.setRepeatOne !== 'function') return;
    const setRepeatOne = player.setRepeatOne.bind(player);
    await runRequest(provider, 'audio', () => setRepeatOne(enabled, song));
};

export const getExternalPlaybackStatus = async (song: SongResult): Promise<ProviderExternalPlaybackStatus> => {
    const provider = providerForSong(song);
    const external = provider.externalPlayback;
    if (!external) return unsupported(provider.id, 'externalPlayback');
    return await runRequest(provider, 'audio', () => external.getStatus(song));
};

export const isExternalPlaybackStatusForSong = (song: SongResult, status: ProviderExternalPlaybackStatus): boolean => (
    getOnlineMusicProviderForSong(song)?.externalPlayback?.isStatusForSong(song, status) === true
);

// The quality levels a provider tells apart, lowest first (`OnlinePlaybackProvider.audioQualityLevels`;
// standard, high, lossless and hires without it): the ones the quality option shows for it.
// Read anew on every call: a provider's list may change with its account.
export const getAudioQualityLevels = (providerId: OmniProviderId): readonly AudioQualityPreference[] => audioQualityLevelsOf(providerId);

// The i18n key of what the quality option says in place of its pick list for a provider whose sound the
// preference does not choose now (`OnlinePlaybackProvider.audioQualityNoticeKey`); undefined for the pick list.
export const audioQualityNoticeKey = (providerId: OmniProviderId): string | undefined => (
    getOnlineMusicProvider(providerId)?.playback?.audioQualityNoticeKey || undefined
);

// The level `preference` means to a provider: the one the quality option lights, and the one
// `getAudioSource` asks the provider for.
export const resolveAudioQuality = (providerId: OmniProviderId, preference: AudioQualityPreference): AudioQualityPreference => (
    audioQualityFor(providerId, preference)
);

export const getAudioSource = async (song: SongResult, quality: AudioQualityPreference): Promise<OmniAudioSource | null> => {
    const provider = playbackProviderForSong(song);
    const level = audioQualityFor(provider.id, quality);
    let source: OmniAudioSource | null;
    try {
        source = await runRequest(provider, 'audio', async () => await (provider.playback?.getAudioSource(song, level) ?? null));
    } catch (error) {
        // The provider gave no address. An extension may still give one, as it may where the provider answers null;
        // without one the very error goes on, for the caller to sort (failure/onlineFailureCase.ts).
        const fromHook = await applyOmniAudioHook(song, null);
        if (fromHook?.url) return fromHook;
        throw error;
    }
    // Written here rather than at either caller because this is the only moment a provider ever
    // states a track's ReplayGain, and both callers - the prefetch pass and playback itself -
    // may be the one that happens to see it. See getCachedSongReplayGain for what is lost
    // otherwise: the URL is never fetched again once the bytes are cached.
    if (source?.replayGain) void saveSongReplayGain(song, source.replayGain);
    // The level asked for, not `source.quality`: a provider may serve a lower one, and a reader
    // of the media cache asks with the level the preference resolves to. Noted before the hook
    // below, so a URL an extension swaps in stays of an unknown level, and is not known to be a
    // clip: the mark is the provider's word about its own URL.
    // (A provider that lists the levels it tells apart is the exception: where it names another
    // of them, the file is that level's own, and a copy of it is kept as of that level. Kept as
    // of the level asked for, it would play in that level's place for good.)
    const listed = provider.playback?.audioQualityLevels;
    if (source?.url) {
        const clipStartMs = source.clipStartMs;
        noteAudioSourceLevel(source.url, {
            level: listed?.includes(source.quality) ? source.quality : level,
            preview: Boolean(source.preview),
            ...(source.preview && typeof clipStartMs === 'number' && Number.isFinite(clipStartMs) && clipStartMs > 0
                ? { clipStartMs } : {}),
        });
    }
    // Extension layers (Folium omni hooks) may swap the URL; the ReplayGain above stays the provider's.
    return applyOmniAudioHook(song, source);
};

// The level a URL handed out by `getAudioSource` was asked for at. Undefined for any other URL
// (a local file, a Navidrome stream, a blob), and for one handed out too long ago to be remembered.
export const levelOfAudioSource = (url: string): AudioQualityPreference | undefined => (
    audioSourceLevels.get(audioSourceLevelKey(url))?.level
);

// Whether a URL handed out by `getAudioSource` plays a preview clip of its song, as its provider
// said. False for any other URL, as for one handed out too long ago to be remembered.
export const isPreviewAudioSource = (url: string): boolean => (
    audioSourceLevels.get(audioSourceLevelKey(url))?.preview === true
);

// The i18n key of the notice for a preview clip of a provider's song (`OnlinePlaybackProvider.previewNoticeKey`).
export const previewNoticeKey = (providerId: OmniProviderId): string => (
    getOnlineMusicProvider(providerId)?.playback?.previewNoticeKey ?? 'status.songPreviewOnly'
);

// Cheap invalidation for playback's small per-URL cache: a provider may reuse a URL with
// different metadata, and the bounded registry may evict a previously remembered URL.
export const audioSourceMetadataVersion = (): number => currentAudioSourceMetadataVersion;

// Where a URL handed out by `getAudioSource` starts inside its song, for a preview clip; 0 for a
// whole song, any other URL, and one handed out too long ago to be remembered.
export const previewClipStartMsOfAudioSource = (url: string): number => (
    Math.max(0, audioSourceLevels.get(audioSourceLevelKey(url))?.clipStartMs ?? 0)
);

// Asked once per track, including for local and Navidrome songs, so an unsupported source is a
// plain `false` rather than the throw `providerForSong` would raise. A song its provider
// cannot vouch for (`canReport`) is false too.
// A source that is not shown takes no report (plan §5.3: it counts as signed out), also of a song that was
// playing when it was switched.
export const canReportPlayback = (song: SongResult): boolean => {
    const provider = getOnlineMusicProviderForSong(song);
    if (!providerSupports(provider, 'playbackReports') || !provider?.playbackReports || !isSourceShown(provider.id)) return false;
    // An item of a kind its source does not want reported (plan §4.4).
    if (!itemTraits(song).reported) return false;
    return provider.playbackReports.canReport?.(song) ?? true;
};

export const reportPlayback = async (song: SongResult, report: OmniPlaybackReport): Promise<void> => {
    const provider = playbackProviderForSong(song);
    if (!provider.playbackReports) return unsupported(provider.id, 'playbackReports');
    await provider.playbackReports.reportPlayback(song, report);
};

// `extensionHooks: false` answers the lyrics as the provider gave them, chorus marked, before any
// extension layer rewrites them: a reader that is itself such a layer would otherwise call itself.
export const getLyrics = async (
    song: SongResult,
    context?: { userId?: MediaId | null; extensionHooks?: boolean },
): Promise<OmniLyricsResult> => {
    const provider = providerForSong(song);
    if (!provider.lyrics) return unsupported(provider.id, 'lyrics');
    const { extensionHooks = true, ...providerContext } = context ?? {};
    // A source used only for matching is asked as nobody (plan §5.3): no account of it is handed over.
    const providerUserId = isSourceShown(provider.id)
        ? getProviderAccount(provider.id)?.user?.id ?? providerContext.userId
        : null;
    const providerResult = await provider.lyrics.getLyrics(song, { ...providerContext, userId: providerUserId });
    const resolved = (await resolveProviderLyricsChorus(providerResult, {
        providerId: provider.id,
        songId: song.id,
    })).result;
    if (!extensionHooks) return resolved;
    // Extension layers (Folium omni hooks) may rewrite the lyrics after the provider answered.
    return applyOmniLyricsHook(song, resolved);
};

export const getChorusRanges = async (song: SongResult): Promise<OmniChorusRange[]> => {
    const provider = providerForSong(song);
    return provider.lyrics?.getChorusRanges?.(song.id) ?? [];
};

// Whether a provider's own word-level lyric is the timing to keep even with automatic
// matching on (`OnlineLyricsProvider.prefersOwnWordByWord`).
export const prefersOwnWordByWordLyrics = (song: SongResult): boolean => (
    getOnlineMusicProviderForSong(song)?.lyrics?.prefersOwnWordByWord === true
);

// Ask only the song's own provider for a paired title and artist alias.
export const getLyricSearchAlias = async (song: SongResult): Promise<ProviderLyricSearchAlias | null> => (
    await getOnlineMusicProviderForSong(song)?.lyrics?.getSearchAlias?.(song) ?? null
);

// Another name the song's artist may be listed under elsewhere, when its provider knows one.
export const getAlternateArtistName = async (song: SongResult): Promise<string | null> => (
    await getOnlineMusicProviderForSong(song)?.lyrics?.getAlternateArtistName?.(song) ?? null
);

export const getSongAvailability = (song: SongResult): OmniSongAvailability => (
    providerForSong(song).playback?.getAvailability?.(song) ?? { state: 'unknown' }
);

// A lookup that fails is described as a failed request for the song's audio is: the caller tells a
// network that failed from a version that is not there.
export const getSongReplacement = async (song: SongResult): Promise<OmniSongReplacement | null> => {
    const provider = providerForSong(song);
    return runRequest(provider, 'audio', async () => await (provider.playback?.getReplacement?.(song) ?? null));
};

export const getSongPageUrl = (song: SongResult): string | null => (
    providerForSong(song).getSongPageUrl?.(song) ?? null
);
