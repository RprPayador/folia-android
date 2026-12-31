import type { RefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import { PlayerState, type LocalSong, type SongResult, type StageLoopMode } from '../../types';
import type { AutomixDeckId } from '../../services/automix/automixSession';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { logPlaybackFailure } from '../../utils/playbackFailure';
import type {
    AndroidExternalIntentEvent,
    AndroidMediaActionEvent,
    AndroidMediaRepeatMode,
    AndroidSystemBarsState,
    FoliaAndroidNativePlugin,
} from '../../platform/runtime';
import type { AndroidDismissalController } from './mediaResolution';

// Shared options, runtime capability contract, mutable ref container, and system-bar DOM sync helpers for Android bridge subdomains.

export const MAX_TRACKED_MEDIA_ACTION_SEQS = 64;

export interface UseAndroidNativeBridgeOptions {
    currentSong: SongResult | null;
    cachedCoverUrl: string | null;
    playerState: PlayerState;
    duration: number;
    currentTime: MotionValue<number>;
    audioRef?: RefObject<HTMLAudioElement | null>;
    getDisplayAudioElement?: () => HTMLAudioElement | null;
    activeDeck?: AutomixDeckId;
    isShowingTail?: boolean;
    /** True once initial persisted playback state hydration has settled (defaults to true for direct test mounts). */
    isPlaybackHydrated?: boolean;
    /** True once initial navigation view resolution / Android snapshot restore has settled (defaults to true for direct test mounts). */
    isInitialViewResolved?: boolean;
    unknownArtistLabel: string;
    currentView: 'home' | 'player' | 'lattice';
    isDaylight: boolean;
    backgroundColor?: string;
    onNavigateHome: () => void;
    onNavigateToPlayer?: () => void;
    onNavigateBackFromLattice?: () => void;
    onPlayExternalAudio?: (song: LocalSong, queue?: LocalSong[]) => Promise<void> | void;
    onPlaySong?: (song: SongResult) => Promise<void> | void;
    onCloseOverlay: () => boolean;
    onPlay: () => Promise<void> | void;
    onPause: (options?: { immediate?: boolean }) => void;
    onPrev: () => void;
    onNext: () => Promise<void> | void;
    onSeek: (timeSec: number) => void;
    loopMode?: StageLoopMode;
    isFmMode?: boolean;
    canShuffleQueue?: boolean;
    onSetLoopMode?: (mode: StageLoopMode) => void;
    onShuffleQueue?: () => void;
}

export interface AndroidBridgeRuntime {
    isAndroidApp: () => boolean;
    getAndroidNativePlugin: () => FoliaAndroidNativePlugin | null;
    runAndroidBackHandlers: () => boolean;
}

export interface AndroidBridgeCallbacksSnapshot {
    onNavigateHome: () => void;
    onNavigateToPlayer?: () => void;
    onNavigateBackFromLattice?: () => void;
    onPlayExternalAudio?: (song: LocalSong, queue?: LocalSong[]) => Promise<void> | void;
    onPlaySong?: (song: SongResult) => Promise<void> | void;
    onCloseOverlay: () => boolean;
    onPlay: () => Promise<void> | void;
    onPause: (options?: { immediate?: boolean }) => void;
    onPrev: () => void;
    onNext: () => Promise<void> | void;
    onSeek: (timeSec: number) => void;
    onSetLoopMode?: (mode: StageLoopMode) => void;
    onShuffleQueue?: () => void;
    currentSong: SongResult | null;
    currentView: 'home' | 'player' | 'lattice';
    playerState: PlayerState;
    effectiveIsPlaying: boolean;
    isFmMode: boolean;
    effectiveRepeatMode: AndroidMediaRepeatMode;
    canShuffleQueue: boolean;
    isQueueShuffled: boolean;
    queueMembersKey: string;
}

export interface AndroidPushMediaStateOptions {
    progressOnly?: boolean;
    forceFullSync?: boolean;
}

export interface AndroidSyncedMediaStructure {
    mediaId: string;
    title: string;
    artist: string;
    album: string;
    coverUrl: string;
    queueSignature: string;
}

export interface AndroidBridgeSharedRefs {
    callbacksRef: RefObject<AndroidBridgeCallbacksSnapshot>;
    pushMediaStateRef: RefObject<((overridePositionSec?: number, options?: AndroidPushMediaStateOptions) => void) | null>;
    stopPositionSyncTimerRef: RefObject<(() => void) | null>;
    dismissalControllerRef: RefObject<AndroidDismissalController | null>;
    lastCloseGenerationRef: RefObject<number>;
    localCoverCacheRef: RefObject<{ rawCover: string; dataUrl: string } | null>;
    lastSyncedMediaStructureRef: RefObject<AndroidSyncedMediaStructure | null>;
    syncSystemBarAppearanceRef: RefObject<(() => void) | null>;
    handledMediaSeqsRef: RefObject<Set<number>>;
    handledSourceAuthSeqsRef: RefObject<Set<number>>;
    handledSharedContentSeqsRef: RefObject<Set<number>>;
    handledExternalIntentSeqsRef: RefObject<Set<number>>;
    isPlaybackHydratedRef: RefObject<boolean>;
    pendingHydrationExternalIntentRef: RefObject<AndroidExternalIntentEvent | null>;
    executeExternalIntentRef: RefObject<((payload: AndroidExternalIntentEvent) => void) | null>;
    lastBackgroundRef: RefObject<boolean | null>;
    handleMediaActionRef: RefObject<((event: AndroidMediaActionEvent | null | undefined) => void) | null>;
    bridgeReadyNotifiedRef: RefObject<boolean>;
    shuffledQueueMembersKeyRef: RefObject<string | null>;
    runPlayRef: RefObject<(options?: { reconcileNativeOnFailure?: boolean }) => void>;
}

/** Tracks bounded sequence numbers for deduplicating native/browser event pairs. Returns true when duplicate. */
export const isDuplicateAndroidEventSeq = (seen: Set<number>, seq: unknown): boolean => {
    if (typeof seq !== 'number' || !Number.isFinite(seq)) return false;
    if (seen.has(seq)) return true;
    seen.add(seq);
    if (seen.size > MAX_TRACKED_MEDIA_ACTION_SEQS) {
        const oldest = seen.values().next().value;
        if (typeof oldest === 'number') seen.delete(oldest);
    }
    return false;
};

/**
 * Mirrors a native system-bar snapshot onto the document root: the four `--android-safe-*` insets and
 * `data-android-immersive`. The native shell runs the same writes from its own WebView script, so every
 * write here is guarded by a comparison: an equal value never touches the style, and the page never
 * reflows twice for the same snapshot. Fields the snapshot does not carry (`getImmersiveMode` answers
 * without insets) are left alone rather than zeroed.
 */
export const applySystemBarsState = (state: Partial<AndroidSystemBarsState> | null | undefined): void => {
    if (typeof document === 'undefined' || !state) return;
    const root = document.documentElement;
    const inset = (name: string, value: unknown) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return;
        const next = `${Math.max(0, value)}px`;
        if (root.style.getPropertyValue(name) !== next) {
            root.style.setProperty(name, next);
        }
    };
    inset('--android-safe-top', state.top);
    inset('--android-safe-right', state.right);
    inset('--android-safe-bottom', state.bottom);
    inset('--android-safe-left', state.left);
    if (typeof state.immersive === 'boolean') {
        const next = state.immersive ? 'true' : 'false';
        if (root.getAttribute('data-android-immersive') !== next) {
            root.setAttribute('data-android-immersive', next);
        }
    }
    if (typeof state.isInMultiWindowMode === 'boolean') {
        const next = state.isInMultiWindowMode ? 'true' : 'false';
        if (root.getAttribute('data-android-multi-window') !== next) {
            root.setAttribute('data-android-multi-window', next);
        }
    }
};

export const reconcileNativePlaybackStateAfterPlayAttempt = (
    runtime: AndroidBridgeRuntime,
    refs: AndroidBridgeSharedRefs,
): void => {
    const latestPlayback = usePlaybackStore.getState();
    if (latestPlayback.playerState === PlayerState.PLAYING || latestPlayback.isLoadingToPlay) {
        return;
    }
    const activeSong = refs.callbacksRef.current.currentSong ?? latestPlayback.currentSong;
    if (activeSong && refs.pushMediaStateRef.current) {
        refs.pushMediaStateRef.current();
        return;
    }
    if (!activeSong) {
        const activePlugin = runtime.getAndroidNativePlugin();
        if (activePlugin) {
            void activePlugin.clearMediaState().catch((error: unknown) => {
                console.warn('[AndroidBridge] Failed to clear media state after play failure', error);
            });
        }
    }
};

export const runAsyncPlayAttempt = (
    invoke: () => Promise<void> | void,
    song: SongResult | null,
    shouldReconcile: () => boolean,
    runtime: AndroidBridgeRuntime,
    refs: AndroidBridgeSharedRefs,
): void => {
    let settled: Promise<void>;
    try {
        settled = Promise.resolve(invoke());
    } catch (error: unknown) {
        logPlaybackFailure({
            stage: 'native-action',
            song,
            error,
        });
        if (shouldReconcile()) {
            reconcileNativePlaybackStateAfterPlayAttempt(runtime, refs);
        }
        return;
    }
    void settled
        .catch((error: unknown) => {
            logPlaybackFailure({
                stage: 'native-action',
                song,
                error,
            });
        })
        .finally(() => {
            if (shouldReconcile()) {
                reconcileNativePlaybackStateAfterPlayAttempt(runtime, refs);
            }
        });
};
