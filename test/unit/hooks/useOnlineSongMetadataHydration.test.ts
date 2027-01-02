// @vitest-environment jsdom
import { act, createElement, type Dispatch, type SetStateAction } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';

// test/unit/hooks/useOnlineSongMetadataHydration.test.ts
// Verifies online song metadata hydration guards, deduplication, stale-response race protection, album merging, and error handling.

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason: unknown) => void;
}

const createDeferred = <T>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const omniMocks = vi.hoisted(() => ({
    canResolveCatalogRef: vi.fn(),
    resolveCatalogRefs: vi.fn(),
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        canResolveCatalogRef: (...args: unknown[]) => omniMocks.canResolveCatalogRef(...args),
        resolveCatalogRefs: (...args: unknown[]) => omniMocks.resolveCatalogRefs(...args),
    },
}));

const { useOnlineSongMetadataHydration } = await import('@/hooks/useOnlineSongMetadataHydration');

const makeOnlineSong = (
    mediaId: string,
    providerId = 'mock-provider',
    albumOverrides: Partial<SongResult['album']> = {},
): SongResult => ({
    id: mediaId,
    name: `Song ${mediaId}`,
    artists: [{ id: 'artist-1', name: 'Artist 1' }],
    album: {
        id: 'alb-initial',
        name: 'Initial Album',
        coverUrl: 'https://cdn.example.com/cover.jpg',
        ...albumOverrides,
    },
    duration: 180_000,
    sourceRef: {
        kind: 'online',
        providerId,
        mediaId,
    },
} as unknown as SongResult);

const makeLocalSong = (mediaId: string): SongResult => ({
    id: mediaId,
    name: `Local ${mediaId}`,
    artists: [],
    album: { id: 'local-alb', name: 'Local Album', coverUrl: '' },
    duration: 200_000,
    isLocal: true,
    sourceRef: {
        kind: 'local',
        mediaId,
    },
} as unknown as SongResult);

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

describe('useOnlineSongMetadataHydration', () => {
    let container: HTMLDivElement;
    let root: Root;
    let setCurrentSong: ReturnType<typeof vi.fn<Dispatch<SetStateAction<SongResult | null>>>>;

    const Probe = ({ currentSong }: { currentSong: SongResult | null }) => {
        useOnlineSongMetadataHydration(currentSong, setCurrentSong);
        return null;
    };

    const renderProbe = (currentSong: SongResult | null) => {
        act(() => {
            root.render(createElement(Probe, { currentSong }));
        });
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        omniMocks.canResolveCatalogRef.mockReset();
        omniMocks.resolveCatalogRefs.mockReset();
        omniMocks.canResolveCatalogRef.mockReturnValue(true);

        setCurrentSong = vi.fn<Dispatch<SetStateAction<SongResult | null>>>();

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('skips null songs, non-online songs, and songs where omni.canResolveCatalogRef returns false', async () => {
        renderProbe(null);
        renderProbe(makeLocalSong('loc-1'));

        omniMocks.canResolveCatalogRef.mockReturnValueOnce(false);
        const unsupportedOnlineSong = makeOnlineSong('online-1');
        renderProbe(unsupportedOnlineSong);

        await flushMicrotasks();

        expect(omniMocks.canResolveCatalogRef).toHaveBeenCalledTimes(1);
        expect(omniMocks.canResolveCatalogRef).toHaveBeenCalledWith(unsupportedOnlineSong, 'album');
        expect(omniMocks.resolveCatalogRefs).not.toHaveBeenCalled();
        expect(setCurrentSong).not.toHaveBeenCalled();
    });

    it('hydrates metadata, merges album fields while preserving existing album properties, and deduplicates the same song key', async () => {
        const songA = makeOnlineSong('track-1', 'mock-provider', {
            id: 'alb-old',
            name: '',
            coverUrl: 'https://cdn.example.com/existing-cover.jpg',
        });
        const resolvedSong = {
            ...songA,
            album: {
                id: 'alb-resolved',
                name: 'Hydrated Album Name',
            },
        } as unknown as SongResult;

        omniMocks.resolveCatalogRefs.mockResolvedValueOnce(resolvedSong);

        renderProbe(songA);
        await flushMicrotasks();

        expect(omniMocks.resolveCatalogRefs).toHaveBeenCalledTimes(1);
        expect(setCurrentSong).toHaveBeenCalledTimes(1);

        const updater = setCurrentSong.mock.calls[0]?.[0];
        expect(typeof updater).toBe('function');
        const nextSong = (updater as (prev: SongResult | null) => SongResult | null)(songA);
        expect(nextSong).toEqual({
            ...songA,
            ...resolvedSong,
            album: {
                id: 'alb-resolved',
                name: 'Hydrated Album Name',
                coverUrl: 'https://cdn.example.com/existing-cover.jpg',
            },
        });

        // Re-rendering with a new object reference for the same online song key must not re-fetch.
        const updatedSameSong = makeOnlineSong('track-1', 'mock-provider', {
            id: 'alb-resolved',
            name: 'Hydrated Album Name',
        });
        renderProbe(updatedSameSong);
        await flushMicrotasks();

        expect(omniMocks.resolveCatalogRefs).toHaveBeenCalledTimes(1);
    });

    it('skips setCurrentSong when omni.resolveCatalogRefs returns the identical song reference', async () => {
        const song = makeOnlineSong('track-same-ref');
        omniMocks.resolveCatalogRefs.mockResolvedValueOnce(song);

        renderProbe(song);
        await flushMicrotasks();

        expect(omniMocks.resolveCatalogRefs).toHaveBeenCalledTimes(1);
        expect(setCurrentSong).not.toHaveBeenCalled();

        // Key is still recorded as hydrated so subsequent renders for the same song do not re-fetch.
        renderProbe(makeOnlineSong('track-same-ref'));
        await flushMicrotasks();
        expect(omniMocks.resolveCatalogRefs).toHaveBeenCalledTimes(1);
    });

    it('discards stale delayed responses via cancelled flag when switching songs or unmounting', async () => {
        const songA = makeOnlineSong('track-a');
        const songB = makeOnlineSong('track-b');
        const deferredA = createDeferred<SongResult>();
        const deferredB = createDeferred<SongResult>();

        omniMocks.resolveCatalogRefs
            .mockReturnValueOnce(deferredA.promise)
            .mockReturnValueOnce(deferredB.promise);

        renderProbe(songA);
        renderProbe(songB);

        // Song A resolves after switching to song B -> ignored by cancelled flag.
        deferredA.resolve({
            ...songA,
            album: { ...songA.album, name: 'Stale Album A' },
        });
        await flushMicrotasks();
        expect(setCurrentSong).not.toHaveBeenCalled();

        // Unmount before song B resolves -> song B response is also discarded.
        act(() => {
            root.unmount();
        });
        root = createRoot(container);

        deferredB.resolve({
            ...songB,
            album: { ...songB.album, name: 'Stale Album B' },
        });
        await flushMicrotasks();
        expect(setCurrentSong).not.toHaveBeenCalled();
    });

    it('prevents stale overwrite via isSameOnlineSong inside the state updater', async () => {
        const songA = makeOnlineSong('track-a', 'provider-a');
        const resolvedA = {
            ...songA,
            album: { ...songA.album, name: 'Resolved A' },
        };
        omniMocks.resolveCatalogRefs.mockResolvedValueOnce(resolvedA);

        renderProbe(songA);
        await flushMicrotasks();

        const updater = setCurrentSong.mock.calls[0]?.[0] as (prev: SongResult | null) => SongResult | null;
        expect(typeof updater).toBe('function');

        // Different mediaId, different providerId, local song, or null must all be returned untouched.
        const songOtherMedia = makeOnlineSong('track-b', 'provider-a');
        const songOtherProvider = makeOnlineSong('track-a', 'provider-b');
        const localSong = makeLocalSong('track-a');

        expect(updater(null)).toBeNull();
        expect(updater(songOtherMedia)).toBe(songOtherMedia);
        expect(updater(songOtherProvider)).toBe(songOtherProvider);
        expect(updater(localSong)).toBe(localSong);
    });

    it('logs a warning and does not throw when omni.resolveCatalogRefs rejects', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const failure = new Error('Catalog service unavailable');
        omniMocks.resolveCatalogRefs.mockRejectedValueOnce(failure);

        renderProbe(makeOnlineSong('track-fail'));
        await flushMicrotasks();

        expect(warnSpy).toHaveBeenCalledWith('[OnlineMetadata] Failed to hydrate current song metadata:', failure);
        expect(setCurrentSong).not.toHaveBeenCalled();
    });
});
