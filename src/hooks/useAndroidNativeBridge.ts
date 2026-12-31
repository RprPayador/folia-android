import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PlayerState } from '../types';
import {
    getAndroidBackHandlerCount,
    getAndroidNativePlugin,
    isAndroidRuntime,
    runAndroidBackHandlers,
    subscribeAndroidBackHandlerCount,
    type AndroidExternalIntentEvent,
    type AndroidMediaActionEvent,
    type AndroidMediaRepeatMode,
    type AndroidMediaShuffleMode,
} from '../platform/runtime';
import { useAndroidUiStore } from '../components/android/androidUiStore';
import { useLocalFolderAccessStore } from '../components/local-folder-access/localFolderAccessCheck';
import { useLoginWindowStore } from '../components/login/loginWindowStore';
import { getOpenDialogCount, subscribeOpenDialogCount } from '../components/shared/useDialogA11y';
import { useAddToPlaylistStore } from '../stores/useAddToPlaylistStore';
import { useAppViewStore } from '../stores/useAppViewStore';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import {
    isPendingNetworkRecoveryActive,
    subscribePendingNetworkRecovery,
} from '../services/androidNetworkState';
import { useCollectionNavigationStore } from '../stores/useCollectionNavigationStore';
import { useDisplaySleepStore } from '../stores/useDisplaySleepStore';
import { usePlaybackEntryViewStore } from '../stores/usePlaybackEntryViewStore';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { usePonderStore } from '../stores/usePonderStore';
import { useSearchNavigationStore } from '../stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../stores/useSettingsModalStore';
import { shownLoopMode } from '../utils/loopMode';
import {
    runAsyncPlayAttempt,
    type AndroidBridgeCallbacksSnapshot,
    type AndroidBridgeRuntime,
    type AndroidBridgeSharedRefs,
    type AndroidPushMediaStateOptions,
    type AndroidSyncedMediaStructure,
    type UseAndroidNativeBridgeOptions,
} from './android-bridge/bridgeContext';
import {
    createAndroidDismissalController,
    resolveSongMediaId,
    type AndroidDismissalController,
} from './android-bridge/mediaResolution';
import { useAndroidSystemBarsAndBack } from './android-bridge/useAndroidSystemBarsAndBack';
import { useAndroidNativeEvents } from './android-bridge/useAndroidNativeEvents';
import { useAndroidSourceAuthAndLinks } from './android-bridge/useAndroidSourceAuthAndLinks';
import { useAndroidExternalIntents } from './android-bridge/useAndroidExternalIntents';
import { useAndroidMediaStateSync } from './android-bridge/useAndroidMediaStateSync';

// Bridges Folia playback, safe areas, background lifecycle, and hardware back presses with native Android.

export type { UseAndroidNativeBridgeOptions } from './android-bridge/bridgeContext';
export {
    ANDROID_CLOSING_FALLBACK_TIMEOUT_MS,
    buildAndroidMediaQueuePayload,
    createAndroidDismissalController,
    resolveSongByMediaId,
    resolveSongMediaId,
    resolveTrackRequiresNetwork,
    type AndroidDismissalController,
    type AndroidDismissalState,
    type AndroidDismissalSyncResult,
    type AndroidDismissalTimeoutResult,
} from './android-bridge/mediaResolution';
export {
    buildExternalAudioLocalSong,
    buildExternalAudioLocalSongs,
    extractExternalPlayUrl,
    parseSongRefFromExternalUrl,
    requiresPlaybackHydration,
    resolvePlayDeepLinkSong,
    resolveSongByVoiceSearch,
    type AndroidVoiceSearchInput,
    type AndroidVoiceSearchResolution,
    type ExternalPlaySongRef,
    type PlayDeepLinkResolution,
} from './android-bridge/externalIntentRouting';
export {
    resolveAndroidBackInterceptionEnabled,
    resolveAndroidShouldImmerse,
    resolveNextAndroidManualImmersiveOverride,
    shouldUseDarkAndroidBarIcons,
} from './android-bridge/useAndroidSystemBarsAndBack';

const ANDROID_BRIDGE_RUNTIME: AndroidBridgeRuntime = {
    isAndroidApp: () => isAndroidRuntime(),
    getAndroidNativePlugin: () => getAndroidNativePlugin(),
    runAndroidBackHandlers: () => runAndroidBackHandlers(),
};

export const useAndroidNativeBridge = ({
    currentSong,
    cachedCoverUrl,
    playerState,
    duration,
    currentTime,
    audioRef,
    getDisplayAudioElement,
    activeDeck,
    isShowingTail,
    isPlaybackHydrated = true,
    isInitialViewResolved = true,
    unknownArtistLabel,
    currentView,
    isDaylight,
    backgroundColor,
    onNavigateHome,
    onNavigateToPlayer,
    onNavigateBackFromLattice,
    onPlayExternalAudio,
    onPlaySong,
    onCloseOverlay,
    onPlay,
    onPause,
    onPrev,
    onNext,
    onSeek,
    loopMode,
    isFmMode,
    canShuffleQueue,
    onSetLoopMode,
    onShuffleQueue,
}: UseAndroidNativeBridgeOptions) => {
    // Panels and dialogs that sit on top of the stage: while any of them is up the system bars come
    // back, so their own close buttons and back gestures stay clear of the status bar.
    const useClassicGrid = useAndroidUiStore(state => state.useClassicGrid);
    const isQueueSheetOpen = useAndroidUiStore(state => state.isQueueSheetOpen);
    const isStylePickerOpen = useAndroidUiStore(state => state.isStylePickerOpen);
    const isQualityPickerOpen = useAndroidUiStore(state => state.isQualityPickerOpen);
    const isCommandPaletteOpen = useAndroidUiStore(state => state.isCommandPaletteOpen);
    const isCookieDialogOpen = useAndroidUiStore(state => state.isCookieDialogOpen);
    const selectedCollection = useAndroidUiStore(state => state.selectedCollection);
    const expandedCarouselSectionId = useAndroidUiStore(state => state.expandedCarouselSectionId);
    const keepScreenOn = useAndroidUiStore(state => state.keepScreenOn);
    const manualImmersiveOverride = useAndroidUiStore(state => state.manualImmersiveOverride);
    const isInitialNavigationRestoring = useAppViewStore(state => state.isInitialNavigationRestoring);
    const preventDisplaySleepDuringPlayback = useDisplaySleepStore(state => state.preventDisplaySleepDuringPlayback);
    const isLoginWindowOpen = useLoginWindowStore(state => state.isOpen);
    const isSettingsModalOpen = useSettingsModalStore(state => state.settingsModalState.isOpen);
    const isUserGuideModalOpen = useSettingsModalStore(state => state.isUserGuideModalOpen);
    const isAddToPlaylistOpen = useAddToPlaylistStore(state => state.isOpen);
    const isPonderOpen = usePonderStore(state => state.session !== null || state.isNavigationOpen);
    const isPlaybackEntryViewPromptOpen = usePlaybackEntryViewStore(state => state.isPlaybackEntryViewPromptOpen);
    const isLocalFolderAccessOpen = useLocalFolderAccessStore(state => state.isOpen);
    const isSearchOpen = useSearchNavigationStore(state => state.isSearchOpen);
    const hasCollectionStack = useCollectionNavigationStore(state => Boolean(state.snapshot?.stack.length));
    const backHandlerCount = useSyncExternalStore(
        subscribeAndroidBackHandlerCount,
        getAndroidBackHandlerCount,
        () => 0,
    );
    const pendingNetworkRecovery = useSyncExternalStore(
        subscribePendingNetworkRecovery,
        isPendingNetworkRecoveryActive,
        () => false,
    );
    const openDialogCount = useSyncExternalStore(
        subscribeOpenDialogCount,
        getOpenDialogCount,
        () => 0,
    );
    // Split buffering (`isLoadingToPlay` while not yet PLAYING) from active playback so native
    // PlaybackStateCompat reports STATE_BUFFERING at 0.0x speed while still keeping foreground/lock protection.
    const isLoadingToPlay = usePlaybackStore(state => state.isLoadingToPlay);
    const storeAudioSrc = usePlaybackStore(state => state.audioSrc);
    const playQueue = usePlaybackStore(state => state.playQueue);
    const storeIsFmMode = usePlaybackStore(state => state.isFmMode);
    const storeLoopMode = useAudioSettingsStore(state => state.loopMode);
    const resolvedIsFmMode = isFmMode ?? storeIsFmMode;
    const effectiveRepeatMode: AndroidMediaRepeatMode = shownLoopMode(
        loopMode ?? storeLoopMode,
        resolvedIsFmMode,
    );
    const resolvedCanShuffleQueue = canShuffleQueue ?? (!resolvedIsFmMode && playQueue.length > 1);
    const queueMembersKey = useMemo(
        () => playQueue.map(song => resolveSongMediaId(song)).sort().join('|'),
        [playQueue],
    );
    const [isQueueShuffled, setIsQueueShuffled] = useState(false);
    const shuffledQueueMembersKeyRef = useRef<string | null>(null);
    useEffect(() => {
        if (
            shuffledQueueMembersKeyRef.current !== null
            && (!resolvedCanShuffleQueue || shuffledQueueMembersKeyRef.current !== queueMembersKey)
        ) {
            shuffledQueueMembersKeyRef.current = null;
            setIsQueueShuffled(false);
        }
    }, [queueMembersKey, resolvedCanShuffleQueue]);
    const effectiveShuffleMode: AndroidMediaShuffleMode = (
        isQueueShuffled && resolvedCanShuffleQueue ? 'all' : 'none'
    );
    const isPlaying = playerState === PlayerState.PLAYING;
    const isBuffering = isLoadingToPlay && !isPlaying;
    const effectiveIsPlaying = isPlaying || isBuffering;
    const isOverlayOpen = isQueueSheetOpen || isStylePickerOpen || isQualityPickerOpen || isCommandPaletteOpen
        || isCookieDialogOpen || isLoginWindowOpen || isSettingsModalOpen || isSearchOpen
        || isAddToPlaylistOpen || isUserGuideModalOpen || isPonderOpen || isPlaybackEntryViewPromptOpen
        || isLocalFolderAccessOpen || openDialogCount > 0;
    const hasHomeSubView = currentView === 'home' && (
        selectedCollection !== null
        || expandedCarouselSectionId !== null
        || hasCollectionStack
    );

    const pushMediaStateRef = useRef<((overridePositionSec?: number, options?: AndroidPushMediaStateOptions) => void) | null>(null);
    const stopPositionSyncTimerRef = useRef<(() => void) | null>(null);
    const dismissalControllerRef = useRef<AndroidDismissalController | null>(null);
    if (!dismissalControllerRef.current) {
        dismissalControllerRef.current = createAndroidDismissalController();
    }
    const [dismissalRecoveryTick, setDismissalRecoveryTick] = useState(0);
    const lastCloseGenerationRef = useRef<number>(0);
    const localCoverCacheRef = useRef<{ rawCover: string; dataUrl: string } | null>(null);
    const lastSyncedMediaStructureRef = useRef<AndroidSyncedMediaStructure | null>(null);
    const syncSystemBarAppearanceRef = useRef<(() => void) | null>(null);
    const handledMediaSeqsRef = useRef<Set<number>>(new Set());
    const handledSourceAuthSeqsRef = useRef<Set<number>>(new Set());
    const handledSharedContentSeqsRef = useRef<Set<number>>(new Set());
    const handledExternalIntentSeqsRef = useRef<Set<number>>(new Set());
    const isPlaybackHydratedRef = useRef(isPlaybackHydrated);
    isPlaybackHydratedRef.current = isPlaybackHydrated;
    const pendingHydrationExternalIntentRef = useRef<AndroidExternalIntentEvent | null>(null);
    const executeExternalIntentRef = useRef<((payload: AndroidExternalIntentEvent) => void) | null>(null);
    const lastBackgroundRef = useRef<boolean | null>(null);
    const handleMediaActionRef = useRef<((event: AndroidMediaActionEvent | null | undefined) => void) | null>(null);
    const bridgeReadyNotifiedRef = useRef(false);

    const callbacksSnapshot: AndroidBridgeCallbacksSnapshot = {
        onNavigateHome,
        onNavigateToPlayer,
        onNavigateBackFromLattice,
        onPlayExternalAudio,
        onPlaySong,
        onCloseOverlay,
        onPlay,
        onPause,
        onPrev,
        onNext,
        onSeek,
        onSetLoopMode,
        onShuffleQueue,
        currentSong,
        currentView,
        playerState,
        effectiveIsPlaying,
        isFmMode: resolvedIsFmMode,
        effectiveRepeatMode,
        canShuffleQueue: resolvedCanShuffleQueue,
        isQueueShuffled,
        queueMembersKey,
    };
    const callbacksRef = useRef<AndroidBridgeCallbacksSnapshot>(callbacksSnapshot);
    callbacksRef.current = callbacksSnapshot;

    const runPlayRef = useRef<(options?: { reconcileNativeOnFailure?: boolean }) => void>(() => undefined);

    const sharedRefs = useMemo<AndroidBridgeSharedRefs>(() => ({
        callbacksRef,
        pushMediaStateRef,
        stopPositionSyncTimerRef,
        dismissalControllerRef,
        lastCloseGenerationRef,
        localCoverCacheRef,
        lastSyncedMediaStructureRef,
        syncSystemBarAppearanceRef,
        handledMediaSeqsRef,
        handledSourceAuthSeqsRef,
        handledSharedContentSeqsRef,
        handledExternalIntentSeqsRef,
        isPlaybackHydratedRef,
        pendingHydrationExternalIntentRef,
        executeExternalIntentRef,
        lastBackgroundRef,
        handleMediaActionRef,
        bridgeReadyNotifiedRef,
        shuffledQueueMembersKeyRef,
        runPlayRef,
    }), []);

    // Shared explicit playback resume helper used by both native mediaAction controls and external intents.
    // Reloads local SAF / Navidrome / unhydrated sources via onPlaySong when audioSrc has not been loaded yet.
    runPlayRef.current = options => {
        const shouldReconcile = Boolean(options?.reconcileNativeOnFailure);
        if (dismissalControllerRef.current?.onExplicitResume()) {
            setDismissalRecoveryTick(tick => tick + 1);
        }
        const live = callbacksRef.current;
        const playbackState = usePlaybackStore.getState();
        const activeSong = live.currentSong ?? playbackState.currentSong;
        const hasLoadedAudioSrc = typeof playbackState.audioSrc === 'string'
            && playbackState.audioSrc.trim().length > 0;
        if (activeSong && !hasLoadedAudioSrc && live.onPlaySong) {
            if (playbackState.isLoadingToPlay) return;
            runAsyncPlayAttempt(
                () => live.onPlaySong?.(activeSong),
                activeSong,
                () => shouldReconcile,
                ANDROID_BRIDGE_RUNTIME,
                sharedRefs,
            );
            return;
        }
        runAsyncPlayAttempt(
            () => live.onPlay(),
            activeSong,
            () => shouldReconcile,
            ANDROID_BRIDGE_RUNTIME,
            sharedRefs,
        );
    };

    useAndroidNativeEvents({
        runtime: ANDROID_BRIDGE_RUNTIME,
        refs: sharedRefs,
        isPlaybackHydrated,
        setIsQueueShuffled,
        setDismissalRecoveryTick,
    });

    useAndroidSourceAuthAndLinks({
        runtime: ANDROID_BRIDGE_RUNTIME,
        refs: sharedRefs,
    });

    useAndroidExternalIntents({
        runtime: ANDROID_BRIDGE_RUNTIME,
        refs: sharedRefs,
        isPlaybackHydrated,
        setDismissalRecoveryTick,
    });

    useAndroidSystemBarsAndBack({
        runtime: ANDROID_BRIDGE_RUNTIME,
        refs: sharedRefs,
        isInitialViewResolved,
        currentView,
        backgroundColor,
        isDaylight,
        playerState,
        useClassicGrid,
        isOverlayOpen,
        isSearchOpen,
        hasHomeSubView,
        backHandlerCount,
        keepScreenOn,
        preventDisplaySleepDuringPlayback,
        manualImmersiveOverride,
        isInitialNavigationRestoring,
    });

    useAndroidMediaStateSync({
        runtime: ANDROID_BRIDGE_RUNTIME,
        refs: sharedRefs,
        isPlaybackHydrated,
        currentSong,
        cachedCoverUrl,
        duration,
        currentTime,
        audioRef,
        getDisplayAudioElement,
        activeDeck,
        isShowingTail,
        unknownArtistLabel,
        isPlaying,
        isBuffering,
        pendingNetworkRecovery,
        effectiveIsPlaying,
        effectiveRepeatMode,
        effectiveShuffleMode,
        playQueue,
        storeAudioSrc,
        dismissalRecoveryTick,
    });
};
