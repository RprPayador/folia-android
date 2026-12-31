import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import { PlayerState, type SongResult } from '../../../src/types';
import type { FoliaAndroidNativePlugin } from '../../../src/platform/runtime';
import type {
    AndroidBridgeCallbacksSnapshot,
    AndroidBridgeRuntime,
    AndroidBridgeSharedRefs,
} from '../../../src/hooks/android-bridge/bridgeContext';
import { createAndroidDismissalController } from '../../../src/hooks/android-bridge/mediaResolution';

// Shared test factory for directly mounting and driving src/hooks/android-bridge/ sub-hooks.

export const createAndroidBridgeRuntime = (
    plugin: FoliaAndroidNativePlugin | null,
    overrides: Partial<AndroidBridgeRuntime> = {},
): AndroidBridgeRuntime => ({
    isAndroidApp: () => true,
    getAndroidNativePlugin: () => plugin,
    runAndroidBackHandlers: () => false,
    ...overrides,
});

export const createAndroidBridgeCallbacks = (
    overrides: Partial<AndroidBridgeCallbacksSnapshot> = {},
): AndroidBridgeCallbacksSnapshot => ({
    onNavigateHome: vi.fn(),
    onNavigateToPlayer: vi.fn(),
    onNavigateBackFromLattice: vi.fn(),
    onPlayExternalAudio: vi.fn(async () => undefined),
    onPlaySong: vi.fn(async () => undefined),
    onCloseOverlay: vi.fn(() => false),
    onPlay: vi.fn(async () => undefined),
    onPause: vi.fn(),
    onPrev: vi.fn(),
    onNext: vi.fn(async () => undefined),
    onSeek: vi.fn(),
    onSetLoopMode: vi.fn(),
    onShuffleQueue: vi.fn(),
    currentSong: null,
    currentView: 'home',
    playerState: PlayerState.IDLE,
    effectiveIsPlaying: false,
    isFmMode: false,
    effectiveRepeatMode: 'off',
    canShuffleQueue: false,
    isQueueShuffled: false,
    queueMembersKey: '',
    ...overrides,
});

export const createAndroidBridgeSharedRefs = (
    callbackOverrides: Partial<AndroidBridgeCallbacksSnapshot> = {},
    refOverrides: Partial<AndroidBridgeSharedRefs> = {},
): AndroidBridgeSharedRefs => ({
    callbacksRef: { current: createAndroidBridgeCallbacks(callbackOverrides) },
    pushMediaStateRef: { current: null },
    stopPositionSyncTimerRef: { current: null },
    dismissalControllerRef: { current: createAndroidDismissalController() },
    lastCloseGenerationRef: { current: 0 },
    localCoverCacheRef: { current: null },
    lastSyncedMediaStructureRef: { current: null },
    syncSystemBarAppearanceRef: { current: null },
    handledMediaSeqsRef: { current: new Set<number>() },
    handledSourceAuthSeqsRef: { current: new Set<number>() },
    handledSharedContentSeqsRef: { current: new Set<number>() },
    handledExternalIntentSeqsRef: { current: new Set<number>() },
    isPlaybackHydratedRef: { current: true },
    pendingHydrationExternalIntentRef: { current: null },
    executeExternalIntentRef: { current: null },
    lastBackgroundRef: { current: null },
    handleMediaActionRef: { current: null },
    bridgeReadyNotifiedRef: { current: false },
    shuffledQueueMembersKeyRef: { current: null },
    runPlayRef: { current: vi.fn() },
    ...refOverrides,
});

export const createTestSong = (overrides: Partial<SongResult> = {}): SongResult => ({
    id: 'song-1',
    name: 'Test Track',
    artists: [{ id: 'artist-1', name: 'Test Artist' }],
    album: { id: 'album-1', name: 'Test Album', coverUrl: 'https://cdn.example.com/cover.jpg' },
    durationMs: 180_000,
    ...overrides,
});

export const flushMicrotasks = async (rounds = 4): Promise<void> => {
    for (let i = 0; i < rounds; i += 1) {
        await Promise.resolve();
    }
};

export interface SubhookMountHarness<TProps> {
    mount: (props: TProps) => Promise<void>;
    rerender: (props: TProps) => Promise<void>;
    unmount: () => Promise<void>;
}

export const createSubhookMountHarness = <TProps>(
    runHook: (props: TProps) => void,
): SubhookMountHarness<TProps> => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root: Root | null = createRoot(container);

    const Host: React.FC<{ hookProps: TProps }> = ({ hookProps }) => {
        runHook(hookProps);
        return null;
    };

    const renderWithProps = async (props: TProps): Promise<void> => {
        if (!root) {
            throw new Error('Cannot render into an unmounted subhook harness');
        }
        await act(async () => {
            root?.render(React.createElement(Host, { hookProps: props }));
            await flushMicrotasks();
        });
    };

    return {
        mount: renderWithProps,
        rerender: renderWithProps,
        unmount: async () => {
            if (root) {
                await act(async () => {
                    root?.unmount();
                    await flushMicrotasks();
                });
                root = null;
            }
            container.remove();
        },
    };
};
