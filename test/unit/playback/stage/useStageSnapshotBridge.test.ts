import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';

// test/unit/playback/stage/useStageSnapshotBridge.test.ts
// Unit tests for clearPersistedStagePlaybackCache in useStageSnapshotBridge.

const cacheMocks = vi.hoisted(() => ({
    store: new Map<string, unknown>(),
    getFromCache: vi.fn(async <T,>(key: string) => (cacheMocks.store.get(key) as T | undefined) ?? null),
    saveToCache: vi.fn(async (key: string, value: unknown) => {
        cacheMocks.store.set(key, value);
    }),
    removeFromCache: vi.fn(async (key: string) => {
        cacheMocks.store.delete(key);
    }),
}));

vi.mock('react', () => ({
    useCallback: <T extends (...args: never[]) => unknown>(callback: T) => callback,
    useRef: <T,>(current: T) => ({ current }),
    useEffect: () => {},
}));

vi.mock('zustand', async importOriginal => {
    const { createStore } = await import('zustand/vanilla');
    const build = (initializer: never) => {
        const api = createStore(initializer);
        return Object.assign((selector?: (state: unknown) => unknown) => (selector ? selector(api.getState()) : api.getState()), api);
    };
    return { ...await importOriginal<Record<string, unknown>>(), create: (initializer?: never) => (initializer ? build(initializer) : build) };
});

vi.mock('@/services/db', () => ({
    getFromCache: cacheMocks.getFromCache,
    saveToCache: cacheMocks.saveToCache,
    removeFromCache: cacheMocks.removeFromCache,
}));

const { useStageSnapshotBridge } = await import('@/components/app/playback/stage/useStageSnapshotBridge');

const stageSong = {
    id: -100,
    name: 'Stage Track',
    artists: [{ id: 0, name: 'Stage' }],
    album: { id: 0, name: 'Stage' },
    durationMs: 120_000,
    isStage: true,
    sourceRef: { kind: 'stage', mediaId: 'stage-1' },
} as SongResult;

const normalSong: SongResult = {
    id: 'm1',
    name: 'Main Track',
    artists: [{ id: 1, name: 'Artist' }],
    album: { id: 1, name: 'Album' },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'bodian', mediaId: 'm1' },
};

const RenderBridge = () => useStageSnapshotBridge({
    audioRef: { current: null },
    blobUrlRef: { current: null },
    shouldAutoPlayRef: { current: false },
    pendingResumeTimeRef: { current: null },
    lastAudioRecoverySourceRef: { current: null },
    currentOnlineAudioUrlFetchedAtRef: { current: null },
    setLyrics: vi.fn(),
    setIsLyricsLoading: vi.fn(),
});
const renderBridge = RenderBridge;

describe('useStageSnapshotBridge clearPersistedStagePlaybackCache', () => {
    beforeEach(() => {
        cacheMocks.store.clear();
        cacheMocks.getFromCache.mockClear();
        cacheMocks.saveToCache.mockClear();
        cacheMocks.removeFromCache.mockClear();
    });

    it('removes stage last_song and strips stage songs from last_queue while keeping main songs', async () => {
        cacheMocks.store.set('last_song', stageSong);
        cacheMocks.store.set('last_queue', [stageSong, normalSong]);

        const bridge = renderBridge();
        await bridge.clearPersistedStagePlaybackCache();

        expect(cacheMocks.removeFromCache).toHaveBeenCalledWith('last_song');
        expect(cacheMocks.saveToCache).toHaveBeenCalledWith('last_queue', [normalSong]);
        expect(cacheMocks.store.has('last_song')).toBe(false);
        expect(cacheMocks.store.get('last_queue')).toEqual([normalSong]);
    });

    it('removes last_queue completely when every queued song is a stage song', async () => {
        cacheMocks.store.set('last_song', normalSong);
        cacheMocks.store.set('last_queue', [stageSong]);

        const bridge = renderBridge();
        await bridge.clearPersistedStagePlaybackCache();

        expect(cacheMocks.removeFromCache).not.toHaveBeenCalledWith('last_song');
        expect(cacheMocks.removeFromCache).toHaveBeenCalledWith('last_queue');
        expect(cacheMocks.saveToCache).not.toHaveBeenCalled();
        expect(cacheMocks.store.get('last_song')).toEqual(normalSong);
        expect(cacheMocks.store.has('last_queue')).toBe(false);
    });

    it('does not modify cache when neither last_song nor last_queue contains stage songs', async () => {
        cacheMocks.store.set('last_song', normalSong);
        cacheMocks.store.set('last_queue', [normalSong]);

        const bridge = renderBridge();
        await bridge.clearPersistedStagePlaybackCache();

        expect(cacheMocks.removeFromCache).not.toHaveBeenCalled();
        expect(cacheMocks.saveToCache).not.toHaveBeenCalled();
    });
});
