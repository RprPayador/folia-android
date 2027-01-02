import type { SongResult } from '../../../types';
import type {
    LoginStep,
    OmniCollection,
    OmniPage,
    OmniProviderId,
    OmniRequestRunner,
    OnlineAuthProvider,
    OnlineFailureOperation,
    OnlineMusicProvider,
} from '../../../types/onlineMusic';
import { OnlineProviderError } from '../../../types/onlineMusic';
import {
    resolveEffectiveProviderId,
    useOnlineProviderAccountStore,
    type OnlineProviderAccountState,
} from '../../../stores/useOnlineProviderAccountStore';
import { getPlaybackSourceRef } from '../../../utils/appPlaybackGuards';
import {
    getOnlineMusicProvider,
    getOnlineMusicProviderForSong,
    listOnlineMusicProviders,
    requireOnlineMusicProvider,
    subscribeOnlineMusicProviderRegistry,
} from '../providerRegistry';
import { getSourceState, subscribeSourceStates } from '../sourceStates';
import { noteLoginFailure } from '../login/loginFailureCase';
import { noteOnlineFailure } from '../failure/onlineFailureCase';

// src/services/onlineMusic/omni/context.ts
// Shared omni routing context: source visibility, active provider settlement, request generation, and failure runners.

export type PageInput = { limit: number; offset: number };

// Which registered sources the interface has (Folium 2.0 plan §5.3). Only an enabled one is shown: a source used
// only for matching - and one the host still registers itself while it is switched off - is in none of the lists
// drawn for the listener (the switcher, the sign-in window, the search sources, the home and explore pages, the
// command palette, what folium.omni and folium.account show a mod), is never the source in effect, does not
// play, and counts as signed out: its account is not read, shown or reported to. It stays registered, so the
// lyric and the metadata match still ask it by id (crossSource.ts), and its name and mark are still read by id.
// Only the source state table decides (sourceStates.ts), the same for a source mod and for a platform the host
// registers itself.
export const isSourceShown = (providerId: OmniProviderId): boolean => getSourceState(providerId) === 'enabled';

/** The registered sources the interface shows: the enabled ones, in the order they registered. */
export const listShownProviders = (): OnlineMusicProvider[] => listOnlineMusicProviders().filter(provider => isSourceShown(provider.id));

/** The registered sources that may be asked to match: the shown ones and the ones used only for matching. */
export const listMatchingProviders = (): OnlineMusicProvider[] => listOnlineMusicProviders()
    .filter(provider => getSourceState(provider.id) !== 'disabled');

/** Calls `listener` whenever the lists above may have changed: a source registered or removed, a state switched. */
export const subscribeProviderLists = (listener: () => void): (() => void) => {
    const offRegistry = subscribeOnlineMusicProviderRegistry(listener);
    const offStates = subscribeSourceStates(listener);
    return () => {
        offRegistry();
        offStates();
    };
};

// The platform in effect is kept in the account store, in memory: the listener's stored choice while it is
// shown, else another shown one (useOnlineProviderAccountStore.resolveEffectiveProviderId). It is worked out
// again whenever a platform comes or goes or is switched, so a choice whose platform is missing for now
// (registered later, turned off, used only for matching, a build or branch without it) is never written over,
// and is in effect again once it is back. With no shown source at all the store would keep the stored choice in
// effect, for its readers to find missing; a source used only for matching is not missing (it stays registered),
// so then nothing is in effect ('').
const settleActiveProvider = () => {
    const shownIds = listShownProviders().map(provider => provider.id);
    const { chosenProviderId, activeProviderId: current } = useOnlineProviderAccountStore.getState();
    const next = resolveEffectiveProviderId(chosenProviderId, shownIds, current);
    const settled = shownIds.includes(next) || !getOnlineMusicProvider(next) ? next : '';
    if (settled !== current) useOnlineProviderAccountStore.setState({ activeProviderId: settled });
};
settleActiveProvider();
subscribeProviderLists(settleActiveProvider);
// A choice of a platform that is not registered (yet) is stored as it is; the one in effect falls back meanwhile.
useOnlineProviderAccountStore.subscribe((state, previous) => {
    if (state.chosenProviderId !== previous.chosenProviderId) settleActiveProvider();
});

export const activeProviderId = (): OmniProviderId => useOnlineProviderAccountStore.getState().activeProviderId;

export const getProviderAccount = (providerId: OmniProviderId): OnlineProviderAccountState | undefined => (
    useOnlineProviderAccountStore.getState().accounts[providerId]
);

export const providerForSong = (song: SongResult): OnlineMusicProvider => {
    const provider = getOnlineMusicProviderForSong(song);
    if (!provider) throw new OnlineProviderError('unsupported', 'Song is not owned by an online provider');
    return provider;
};

// The provider a song plays from. A song of a source that is not shown (used only for matching, plan §5.3) stays
// in the queue, the history and the playlists, marked (songAvailability.isSongSourceMissing), and is not played:
// its source is not asked for audio.
export const playbackProviderForSong = (song: SongResult): OnlineMusicProvider => {
    const provider = providerForSong(song);
    if (!isSourceShown(provider.id)) {
        throw new OnlineProviderError('unavailable', `The source ${provider.id} is not enabled; its songs do not play`, provider.id);
    }
    return provider;
};

// Favorite identities may differ from playback identities; keep all reads and presses on one key.
export const likeSourceOf = (song: SongResult) => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online') return source;
    const mediaId = getOnlineMusicProvider(source.providerId)?.library?.getSongLikeId?.(song) ?? source.mediaId;
    return { ...source, mediaId };
};

export const providerForCollection = (collection: OmniCollection): OnlineMusicProvider => requireOnlineMusicProvider(collection.providerId);

export const unsupported = (providerId: OmniProviderId, capability: string): never => {
    throw new OnlineProviderError('unsupported', `${capability} is not supported by ${providerId}`, providerId);
};

// Runs one step of a sign-in. Where the step throws, what the provider knows of the failure
// (`describeLoginFailure`) is left on the error for the sign-in dialog (login/loginFailureCase.ts);
// the error itself goes on as it is, also when the provider's function throws.
export const runLoginStep = async <T>(auth: OnlineAuthProvider, step: LoginStep, run: () => Promise<T>): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        try {
            noteLoginFailure(error, auth.describeLoginFailure?.(step, error));
        } catch (describeError) {
            console.warn('[Omni] describeLoginFailure threw; the sign-in error goes on without a note', { step }, describeError);
        }
        throw error;
    }
};

// Runs a request for a song's audio or a collection's tracks. Where it throws, what the provider
// knows of the failure (`describeFailure`) is left on the error for the message that tells of it
// (failure/onlineFailureCase.ts); the error itself goes on as it is, also when the provider's function throws.
export const runRequest = async <T>(provider: OnlineMusicProvider, operation: OnlineFailureOperation, run: () => Promise<T>): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        try {
            noteOnlineFailure(error, provider.describeFailure?.(operation, error));
        } catch (describeError) {
            console.warn('[Omni] describeFailure threw; the error goes on without a note', { operation }, describeError);
        }
        throw error;
    }
};

export const emptyPage = <T>(offset: number): OmniPage<T> => ({ items: [], hasMore: false, nextOffset: offset });

// Lists the app makes from a provider's reads, that are nobody's playlist: the listening ranking
// (the platform's count of plays) and an artist's every song (`artist_songs`, #918). Nobody edits
// or saves them; their id is not a playlist's.
export const isReadOnlyListType = (type: string): boolean => type === 'listening_rank' || type === 'artist_songs';

// A request that goes straight to the provider, for a caller that hands in no runner.
export const runDirectly: OmniRequestRunner = work => work();

// One request through a caller's runner (`OmniRequestRunner`), telling a failure of the request
// itself (`failed`, with the provider's own error) apart from the runner refusing it or giving up
// waiting for it (`refused`, with what the runner rejected with).
export type RunOutcome<T> =
    | { kind: 'answered'; value: T }
    | { kind: 'failed'; error: unknown }
    | { kind: 'refused'; error: unknown };

export const runThrough = async <T>(run: OmniRequestRunner, work: () => Promise<T>): Promise<RunOutcome<T>> => {
    const own: { failed: boolean; error: unknown } = { failed: false, error: undefined };
    try {
        const value = await run(async () => {
            try {
                return await work();
            } catch (error) {
                own.failed = true;
                own.error = error;
                throw error;
            }
        });
        return { kind: 'answered', value };
    } catch (error) {
        return own.failed ? { kind: 'failed', error: own.error } : { kind: 'refused', error };
    }
};

let activeRequestGeneration = 0;

export const invalidateActiveRequests = (): void => {
    activeRequestGeneration += 1;
};

export const getActiveRequestGeneration = (): number => activeRequestGeneration;

// Rejects late active-provider responses after an account switch transaction begins.
export const withActiveProvider = async <T>(run: (provider: OnlineMusicProvider) => Promise<T>): Promise<T> => {
    const providerId = activeProviderId();
    const generation = activeRequestGeneration;
    const result = await run(requireOnlineMusicProvider(providerId));
    if (generation !== activeRequestGeneration || providerId !== activeProviderId()) {
        throw new DOMException('Active online provider changed', 'AbortError');
    }
    return result;
};
