// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState } from '../../../src/types';
import {
    MAX_TRACKED_MEDIA_ACTION_SEQS,
    applySystemBarsState,
    isDuplicateAndroidEventSeq,
    reconcileNativePlaybackStateAfterPlayAttempt,
    runAsyncPlayAttempt,
} from '../../../src/hooks/android-bridge/bridgeContext';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import * as playbackFailure from '../../../src/utils/playbackFailure';
import {
    createAndroidBridgeRuntime,
    createAndroidBridgeSharedRefs,
    createTestSong,
    flushMicrotasks,
} from './androidBridgeSubhookHarness';
import {
    createFakeFoliaAndroidPlugin,
    resetAndroidDocumentRootStyles,
} from './fakeFoliaAndroidPlugin';

// Direct deterministic unit tests for shared Android bridge context primitives in bridgeContext.ts.

const resetSharedState = () => {
    resetAndroidDocumentRootStyles();
    usePlaybackStore.setState({
        playerState: PlayerState.IDLE,
        currentSong: null,
        playQueue: [],
        audioSrc: null,
        isLoadingToPlay: false,
    });
};

beforeEach(() => {
    resetSharedState();
});

afterEach(() => {
    vi.unstubAllGlobals();
    resetSharedState();
    vi.restoreAllMocks();
});

describe('isDuplicateAndroidEventSeq', () => {
    it('returns false on first finite sequence number and true on subsequent duplicates', () => {
        const seen = new Set<number>();

        expect(isDuplicateAndroidEventSeq(seen, 0)).toBe(false);
        expect(isDuplicateAndroidEventSeq(seen, 0)).toBe(true);
        expect(isDuplicateAndroidEventSeq(seen, 42)).toBe(false);
        expect(isDuplicateAndroidEventSeq(seen, 42)).toBe(true);
        expect(seen.size).toBe(2);
    });

    it('passes through non-finite numbers and non-number values without mutating the Set', () => {
        const seen = new Set<number>();
        const invalidValues: unknown[] = [
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            undefined,
            null,
            '1',
            true,
            {},
        ];

        for (const value of invalidValues) {
            expect(isDuplicateAndroidEventSeq(seen, value)).toBe(false);
        }

        expect(seen.size).toBe(0);
    });

    it('evicts the oldest sequence number in FIFO order once MAX_TRACKED_MEDIA_ACTION_SEQS is exceeded', () => {
        const seen = new Set<number>();

        for (let seq = 1; seq <= MAX_TRACKED_MEDIA_ACTION_SEQS; seq += 1) {
            expect(isDuplicateAndroidEventSeq(seen, seq)).toBe(false);
        }
        expect(seen.size).toBe(MAX_TRACKED_MEDIA_ACTION_SEQS);

        // Adding one more evicts seq=1 while keeping size bounded at 64.
        expect(isDuplicateAndroidEventSeq(seen, MAX_TRACKED_MEDIA_ACTION_SEQS + 1)).toBe(false);
        expect(seen.size).toBe(MAX_TRACKED_MEDIA_ACTION_SEQS);
        expect(seen.has(1)).toBe(false);
        expect(seen.has(2)).toBe(true);

        // Newer entries remain duplicates.
        expect(isDuplicateAndroidEventSeq(seen, MAX_TRACKED_MEDIA_ACTION_SEQS)).toBe(true);
        expect(isDuplicateAndroidEventSeq(seen, MAX_TRACKED_MEDIA_ACTION_SEQS + 1)).toBe(true);

        // Re-inserting evicted seq=1 is accepted as new and evicts seq=2.
        expect(isDuplicateAndroidEventSeq(seen, 1)).toBe(false);
        expect(seen.size).toBe(MAX_TRACKED_MEDIA_ACTION_SEQS);
        expect(seen.has(2)).toBe(false);
    });
});

describe('applySystemBarsState', () => {
    it('returns early without touching the DOM for null, undefined, or missing document', () => {
        const root = document.documentElement;
        const setPropertySpy = vi.spyOn(root.style, 'setProperty');
        const setAttributeSpy = vi.spyOn(root, 'setAttribute');

        applySystemBarsState(null);
        applySystemBarsState(undefined);
        expect(setPropertySpy).not.toHaveBeenCalled();
        expect(setAttributeSpy).not.toHaveBeenCalled();

        vi.stubGlobal('document', undefined);
        try {
            expect(() => applySystemBarsState({ top: 24, immersive: true, isInMultiWindowMode: true })).not.toThrow();
        } finally {
            vi.unstubAllGlobals();
        }

        expect(setPropertySpy).not.toHaveBeenCalled();
        expect(setAttributeSpy).not.toHaveBeenCalled();
    });

    it('clamps negative insets to 0px, ignores non-finite values, and preserves existing insets on partial snapshots', () => {
        const root = document.documentElement;

        applySystemBarsState({
            top: -12,
            right: 8,
            bottom: Number.NaN,
            left: Number.POSITIVE_INFINITY,
        });

        expect(root.style.getPropertyValue('--android-safe-top')).toBe('0px');
        expect(root.style.getPropertyValue('--android-safe-right')).toBe('8px');
        expect(root.style.getPropertyValue('--android-safe-bottom')).toBe('');
        expect(root.style.getPropertyValue('--android-safe-left')).toBe('');

        // Partial snapshot without inset fields preserves previously written values.
        applySystemBarsState({
            bottom: 34,
            immersive: true,
        });

        expect(root.style.getPropertyValue('--android-safe-top')).toBe('0px');
        expect(root.style.getPropertyValue('--android-safe-right')).toBe('8px');
        expect(root.style.getPropertyValue('--android-safe-bottom')).toBe('34px');
        expect(root.getAttribute('data-android-immersive')).toBe('true');
    });

    it('skips redundant style and attribute writes when snapshot values are unchanged and toggles boolean attributes', () => {
        const root = document.documentElement;
        const setPropertySpy = vi.spyOn(root.style, 'setProperty');
        const setAttributeSpy = vi.spyOn(root, 'setAttribute');

        const snapshot = {
            top: 28,
            right: 0,
            bottom: 16,
            left: 0,
            immersive: true,
            isInMultiWindowMode: false,
        };

        applySystemBarsState(snapshot);
        expect(setPropertySpy).toHaveBeenCalledTimes(4);
        expect(setAttributeSpy).toHaveBeenCalledTimes(2);
        expect(root.getAttribute('data-android-immersive')).toBe('true');
        expect(root.getAttribute('data-android-multi-window')).toBe('false');

        // Re-applying identical values must not trigger extra DOM writes.
        setPropertySpy.mockClear();
        setAttributeSpy.mockClear();
        applySystemBarsState({ ...snapshot });
        expect(setPropertySpy).not.toHaveBeenCalled();
        expect(setAttributeSpy).not.toHaveBeenCalled();

        // Toggling only the boolean attributes updates them without touching inset styles.
        applySystemBarsState({
            immersive: false,
            isInMultiWindowMode: true,
        });
        expect(setPropertySpy).not.toHaveBeenCalled();
        expect(setAttributeSpy).toHaveBeenCalledTimes(2);
        expect(root.getAttribute('data-android-immersive')).toBe('false');
        expect(root.getAttribute('data-android-multi-window')).toBe('true');
    });
});

describe('reconcileNativePlaybackStateAfterPlayAttempt', () => {
    it('short-circuits without pushing or clearing media state when store is PLAYING or isLoadingToPlay', () => {
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin);
        const pushMediaState = vi.fn();
        const refs = createAndroidBridgeSharedRefs(
            { currentSong: createTestSong() },
            { pushMediaStateRef: { current: pushMediaState } },
        );

        usePlaybackStore.setState({ playerState: PlayerState.PLAYING, isLoadingToPlay: false });
        reconcileNativePlaybackStateAfterPlayAttempt(runtime, refs);
        expect(pushMediaState).not.toHaveBeenCalled();
        expect(fake.plugin.clearMediaState).not.toHaveBeenCalled();

        usePlaybackStore.setState({ playerState: PlayerState.PAUSED, isLoadingToPlay: true });
        reconcileNativePlaybackStateAfterPlayAttempt(runtime, refs);
        expect(pushMediaState).not.toHaveBeenCalled();
        expect(fake.plugin.clearMediaState).not.toHaveBeenCalled();
    });

    it('pushes media state when callbacksRef.current.currentSong is present or falls back to store currentSong', () => {
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin);
        const pushMediaState = vi.fn();

        // Case 1: callbacksRef.current.currentSong takes priority even if store has no song.
        const refsWithCallbackSong = createAndroidBridgeSharedRefs(
            { currentSong: createTestSong({ id: 'callback-song' }) },
            { pushMediaStateRef: { current: pushMediaState } },
        );
        reconcileNativePlaybackStateAfterPlayAttempt(runtime, refsWithCallbackSong);
        expect(pushMediaState).toHaveBeenCalledTimes(1);
        expect(fake.plugin.clearMediaState).not.toHaveBeenCalled();

        // Case 2: callbacksRef.current.currentSong is null -> falls back to usePlaybackStore.getState().currentSong.
        pushMediaState.mockClear();
        usePlaybackStore.setState({ currentSong: createTestSong({ id: 'store-song' }) });
        const refsWithoutCallbackSong = createAndroidBridgeSharedRefs(
            { currentSong: null },
            { pushMediaStateRef: { current: pushMediaState } },
        );
        reconcileNativePlaybackStateAfterPlayAttempt(runtime, refsWithoutCallbackSong);
        expect(pushMediaState).toHaveBeenCalledTimes(1);
        expect(fake.plugin.clearMediaState).not.toHaveBeenCalled();
    });

    it('clears native media state when no active song exists and logs a warning if clearMediaState rejects', async () => {
        const clearError = new Error('native clear failed');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin);
        const refs = createAndroidBridgeSharedRefs({ currentSong: null });

        reconcileNativePlaybackStateAfterPlayAttempt(runtime, refs);
        await flushMicrotasks();
        expect(fake.plugin.clearMediaState).toHaveBeenCalledTimes(1);
        expect(warnSpy).not.toHaveBeenCalled();

        fake.plugin.clearMediaState.mockRejectedValueOnce(clearError);
        reconcileNativePlaybackStateAfterPlayAttempt(runtime, refs);
        await flushMicrotasks();
        expect(fake.plugin.clearMediaState).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] Failed to clear media state after play failure',
            clearError,
        );
    });

    it('skips clearing safely when no active song exists and native plugin is null', () => {
        const runtime = createAndroidBridgeRuntime(null);
        const refs = createAndroidBridgeSharedRefs({ currentSong: null });

        expect(() => reconcileNativePlaybackStateAfterPlayAttempt(runtime, refs)).not.toThrow();
    });
});

describe('runAsyncPlayAttempt', () => {
    it('reconciles after a resolved attempt only when shouldReconcile returns true and does not log failure', async () => {
        const logSpy = vi.spyOn(playbackFailure, 'logPlaybackFailure').mockImplementation(() => undefined);
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin);
        const pushMediaState = vi.fn();
        const song = createTestSong();
        const refs = createAndroidBridgeSharedRefs(
            { currentSong: song },
            { pushMediaStateRef: { current: pushMediaState } },
        );

        runAsyncPlayAttempt(async () => undefined, song, () => true, runtime, refs);
        await flushMicrotasks();
        expect(logSpy).not.toHaveBeenCalled();
        expect(pushMediaState).toHaveBeenCalledTimes(1);

        pushMediaState.mockClear();
        runAsyncPlayAttempt(async () => undefined, song, () => false, runtime, refs);
        await flushMicrotasks();
        expect(logSpy).not.toHaveBeenCalled();
        expect(pushMediaState).not.toHaveBeenCalled();
    });

    it('logs native-action failure on async rejection and respects shouldReconcile', async () => {
        const logSpy = vi.spyOn(playbackFailure, 'logPlaybackFailure').mockImplementation(() => undefined);
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin);
        const pushMediaState = vi.fn();
        const song = createTestSong({ id: 'reject-song' });
        const refs = createAndroidBridgeSharedRefs(
            { currentSong: song },
            { pushMediaStateRef: { current: pushMediaState } },
        );
        const asyncError = new Error('async play rejected');

        runAsyncPlayAttempt(async () => Promise.reject(asyncError), song, () => true, runtime, refs);
        await flushMicrotasks();
        expect(logSpy).toHaveBeenCalledWith({
            stage: 'native-action',
            song,
            error: asyncError,
        });
        expect(pushMediaState).toHaveBeenCalledTimes(1);

        logSpy.mockClear();
        pushMediaState.mockClear();
        runAsyncPlayAttempt(async () => Promise.reject(asyncError), song, () => false, runtime, refs);
        await flushMicrotasks();
        expect(logSpy).toHaveBeenCalledWith({
            stage: 'native-action',
            song,
            error: asyncError,
        });
        expect(pushMediaState).not.toHaveBeenCalled();
    });

    it('catches synchronous throws, logs native-action failure, and respects shouldReconcile', () => {
        const logSpy = vi.spyOn(playbackFailure, 'logPlaybackFailure').mockImplementation(() => undefined);
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin);
        const pushMediaState = vi.fn();
        const song = createTestSong({ id: 'sync-throw-song' });
        const refs = createAndroidBridgeSharedRefs(
            { currentSong: song },
            { pushMediaStateRef: { current: pushMediaState } },
        );
        const syncError = new Error('sync play threw');

        expect(() => {
            runAsyncPlayAttempt(
                () => {
                    throw syncError;
                },
                song,
                () => true,
                runtime,
                refs,
            );
        }).not.toThrow();

        expect(logSpy).toHaveBeenCalledWith({
            stage: 'native-action',
            song,
            error: syncError,
        });
        expect(pushMediaState).toHaveBeenCalledTimes(1);

        logSpy.mockClear();
        pushMediaState.mockClear();
        expect(() => {
            runAsyncPlayAttempt(
                () => {
                    throw syncError;
                },
                song,
                () => false,
                runtime,
                refs,
            );
        }).not.toThrow();

        expect(logSpy).toHaveBeenCalledWith({
            stage: 'native-action',
            song,
            error: syncError,
        });
        expect(pushMediaState).not.toHaveBeenCalled();
    });
});
