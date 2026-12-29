import {
    isAndroidDataSaverEnabled,
    isAndroidNetworkMetered,
    isNetworkDefinitelyOffline,
} from './androidNetworkState';

// Maps Android offline, metered, and Data Saver network signals into a unified four-tier throttling policy.

export type AndroidNetworkPolicyMode = 'unmetered' | 'metered' | 'data-saver' | 'offline';

export interface AndroidNetworkPolicy {
    readonly mode: AndroidNetworkPolicyMode;
    readonly prefetchNextCount: number;
    readonly prefetchPrevCount: number;
    readonly allowRemotePrefetch: boolean;
    readonly allowRemoteAutomixAnalysis: boolean;
    readonly allowPlayedTrackAudioCache: boolean;
    readonly allowPlayedTrackCoverCache: boolean;
    readonly allowAutoAiTheme: boolean;
}

const UNMETERED_POLICY: AndroidNetworkPolicy = Object.freeze({
    mode: 'unmetered',
    prefetchNextCount: 2,
    prefetchPrevCount: 1,
    allowRemotePrefetch: true,
    allowRemoteAutomixAnalysis: true,
    allowPlayedTrackAudioCache: true,
    allowPlayedTrackCoverCache: true,
    allowAutoAiTheme: true,
});

const METERED_POLICY: AndroidNetworkPolicy = Object.freeze({
    mode: 'metered',
    prefetchNextCount: 1,
    prefetchPrevCount: 0,
    allowRemotePrefetch: true,
    allowRemoteAutomixAnalysis: false,
    allowPlayedTrackAudioCache: false,
    allowPlayedTrackCoverCache: false,
    allowAutoAiTheme: false,
});

const DATA_SAVER_POLICY: AndroidNetworkPolicy = Object.freeze({
    mode: 'data-saver',
    prefetchNextCount: 0,
    prefetchPrevCount: 0,
    allowRemotePrefetch: false,
    allowRemoteAutomixAnalysis: false,
    allowPlayedTrackAudioCache: false,
    allowPlayedTrackCoverCache: false,
    allowAutoAiTheme: false,
});

const OFFLINE_POLICY: AndroidNetworkPolicy = Object.freeze({
    mode: 'offline',
    prefetchNextCount: 0,
    prefetchPrevCount: 0,
    allowRemotePrefetch: false,
    allowRemoteAutomixAnalysis: false,
    allowPlayedTrackAudioCache: false,
    allowPlayedTrackCoverCache: false,
    allowAutoAiTheme: false,
});

/** Resolves the active Android network throttling tier; non-Android runtimes stay `unmetered` while online. */
export const getAndroidNetworkPolicyMode = (): AndroidNetworkPolicyMode => {
    if (isNetworkDefinitelyOffline()) {
        return 'offline';
    }
    if (isAndroidDataSaverEnabled()) {
        return 'data-saver';
    }
    if (isAndroidNetworkMetered()) {
        return 'metered';
    }
    return 'unmetered';
};

/** Returns the frozen capability policy for the current Android network throttling tier. */
export const getAndroidNetworkPolicy = (): AndroidNetworkPolicy => {
    const mode = getAndroidNetworkPolicyMode();
    if (mode === 'offline') return OFFLINE_POLICY;
    if (mode === 'data-saver') return DATA_SAVER_POLICY;
    if (mode === 'metered') return METERED_POLICY;
    return UNMETERED_POLICY;
};
