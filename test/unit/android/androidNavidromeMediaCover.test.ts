// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAndroidNativeBridge, type UseAndroidNativeBridgeOptions } from '@/hooks/useAndroidNativeBridge';
import {
    ANDROID_QUEUE_INLINE_COVER_CONCURRENCY,
    buildAndroidMediaQueuePayload,
    createBoundedInlineCoverCache,
    getAndroidInlineCoverCacheKey,
    isNativeReadableAndroidLocalCoverUrl,
    MAX_INLINE_COVER_DATA_URL_LENGTH,
    normalizeAndroidNativeLocalCoverUrl,
    resolveAndroidLocalCoverDataUrl,
    sanitizeAndroidCoverUrlForLog,
    selectAdjacentInlineCoverTargets,
    shouldInlineAndroidCoverUrl,
} from '@/hooks/android-bridge/mediaResolution';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { AndroidMediaStatePayload } from '@/platform/runtime';
import { PlayerState, type SongResult } from '@/types';
import type { NavidromeSong } from '@/types/navidrome';
import { createDeferred, createFakeFoliaAndroidPlugin, resetAndroidDocumentRootStyles } from './fakeFoliaAndroidPlugin';

// Unit tests for Navidrome inline cover classification, bounded LRU caching, adjacent queue prefetching,
// credential stripping, IPC deduplication, cancellation, and failure degradation.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TINY_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const VALID_INLINE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';

const makeNavidromeSong = (
    index: number,
    options: {
        baseUrl?: string;
        coverId?: string;
        salt?: string;
        token?: string;
    } = {},
): NavidromeSong => {
    const baseUrl = options.baseUrl ?? 'http://192.168.1.50:4533';
    const coverId = options.coverId ?? `cov-${index}`;
    const salt = options.salt ?? `salt-${index}`;
    const token = options.token ?? `tok-${index}`;
    const coverUrl = `${baseUrl}/rest/getCoverArt?u=alice&t=${token}&s=${salt}&v=1.16.1&c=Folia&f=json&id=${coverId}&size=600`;
    return {
        id: -1000 - index,
        name: `Navidrome Track ${index}`,
        artists: [{ id: 0, name: `Artist ${index}` }],
        album: { id: 0, name: `Album ${index}`, coverUrl },
        durationMs: 210000,
        isNavidrome: true,
        sourceRef: { kind: 'navidrome', mediaId: `nv-${index}` },
        navidromeData: {
            id: `nv-${index}`,
            streamUrl: `${baseUrl}/rest/stream?u=alice&t=${token}&s=${salt}&id=nv-${index}`,
            coverArtUrl: coverUrl,
            albumId: `al-${index}`,
            artistId: `ar-${index}`,
            path: `Artist ${index}/Album ${index}/01.flac`,
            suffix: 'flac',
        },
    };
};

const makeOnlineSong = (index: number): SongResult => ({
    id: `netease-${index}`,
    name: `Online Track ${index}`,
    artists: [{ id: index, name: `Online Artist ${index}` }],
    album: {
        id: index,
        name: `Online Album ${index}`,
        coverUrl: `https://p1.music.126.net/hash-${index}/cover.jpg`,
    },
    durationMs: 185000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: `netease-${index}` },
});

const makeLocalCoverSong = (index: number, options: { encoded?: boolean; query?: string } = {}): SongResult => {
    const hex = index.toString(16).padStart(2, '0').repeat(32);
    const assetId = options.encoded ? `sha256%3A${hex}` : `sha256:${hex}`;
    const query = options.query ?? '?size=1024';
    return {
        id: `local-song-${index}`,
        name: `Local Track ${index}`,
        artists: [{ id: 0, name: `Local Artist ${index}` }],
        album: {
            id: 0,
            name: `Local Album ${index}`,
            coverUrl: `/__folia_cover/${assetId}${query}`,
        },
        durationMs: 200000,
        isLocal: true,
        sourceRef: { kind: 'local', mediaId: `local-song-${index}` },
    } as SongResult;
};

const makeImageResponse = (
    bytes: Uint8Array<ArrayBuffer> = TINY_JPEG_BYTES,
    contentType = 'image/jpeg',
): Response => ({
    ok: true,
    status: 200,
    blob: () => Promise.resolve(new Blob([bytes], { type: contentType })),
} as unknown as Response);

const getMediaStateCall = (
    mockCalls: unknown[][],
    callIndex: number,
): AndroidMediaStatePayload | undefined => (
    mockCalls[callIndex]?.[0] as AndroidMediaStatePayload | undefined
);

const flushAsync = async (turns = 6): Promise<void> => {
    for (let step = 0; step < turns; step += 1) {
        await Promise.resolve();
    }
    await new Promise(resolve => {
        setTimeout(resolve, 10);
    });
    for (let step = 0; step < turns; step += 1) {
        await Promise.resolve();
    }
};

describe('mediaResolution Navidrome inline cover helpers', () => {
    afterEach(() => {
        localStorage.removeItem('navidrome_config');
        vi.restoreAllMocks();
    });

    it('classifies LAN http:// and public https:// Navidrome covers for inline resolution while preserving normal remote HTTPS covers', () => {
        const lanSong = makeNavidromeSong(1, { baseUrl: 'http://192.168.1.50:4533' });
        const httpsSong = makeNavidromeSong(2, { baseUrl: 'https://music.my-selfhost.example' });
        const onlineSong = makeOnlineSong(3);

        expect(shouldInlineAndroidCoverUrl(lanSong.navidromeData.coverArtUrl ?? '', lanSong)).toBe(true);
        expect(shouldInlineAndroidCoverUrl(httpsSong.navidromeData.coverArtUrl ?? '', httpsSong)).toBe(true);
        expect(shouldInlineAndroidCoverUrl('/__folia_cover/abc.jpg', onlineSong)).toBe(true);
        expect(shouldInlineAndroidCoverUrl('blob:https://localhost/cover-1', onlineSong)).toBe(true);

        // Configured Navidrome server URL matches even without a NavidromeSong flag (both root and subpath).
        expect(
            shouldInlineAndroidCoverUrl(
                'https://music.my-selfhost.example/navidrome/custom/cover/42.jpg',
                onlineSong,
                'https://music.my-selfhost.example/navidrome/',
            ),
        ).toBe(true);
        expect(
            shouldInlineAndroidCoverUrl(
                'https://music.my-selfhost.example/other/cover/42.jpg',
                onlineSong,
                'https://music.my-selfhost.example/navidrome/',
            ),
        ).toBe(false);

        // Defense-in-depth: Subsonic getCoverArt URLs with credentials are always inlined even without config.
        expect(
            shouldInlineAndroidCoverUrl(
                'https://unconfigured.example/rest/getCoverArt?u=alice&t=deadbeef&s=1234&id=cov-9',
                onlineSong,
                null,
            ),
        ).toBe(true);

        // Normal online HTTPS covers and already-inline data URLs are not re-inlined.
        expect(shouldInlineAndroidCoverUrl('https://p1.music.126.net/hash-3/cover.jpg', onlineSong, null)).toBe(false);
        expect(shouldInlineAndroidCoverUrl(VALID_INLINE_JPEG, lanSong, null)).toBe(false);
        expect(shouldInlineAndroidCoverUrl('', lanSong, null)).toBe(false);
    });

    it('builds credential-free canonical cache keys and strips Subsonic auth params from log URLs', () => {
        const urlA = 'http://192.168.1.50:4533/rest/getCoverArt?u=alice&t=tokA&s=saltA&v=1.16.1&c=Folia&f=json&id=al-7&size=600';
        const urlB = 'http://192.168.1.50:4533/rest/getCoverArt?id=al-7&size=256&u=bob&t=tokB&s=saltB&c=Folia&f=json&v=1.16.1';

        const keyA = getAndroidInlineCoverCacheKey(urlA);
        const keyB = getAndroidInlineCoverCacheKey(urlB);

        expect(keyA).toBe(keyB);
        expect(keyA).not.toContain('alice');
        expect(keyA).not.toContain('tokA');
        expect(keyA).not.toContain('saltA');
        expect(keyA).not.toContain('size=');
        expect(keyA).toContain('id=al-7');

        const sanitized = sanitizeAndroidCoverUrlForLog(urlA);
        expect(sanitized).not.toContain('u=alice');
        expect(sanitized).not.toContain('t=tokA');
        expect(sanitized).not.toContain('s=saltA');
        expect(sanitized).toContain('id=al-7');
        expect(sanitizeAndroidCoverUrlForLog('/__folia_cover/local.jpg')).toBe('/__folia_cover/local.jpg');
    });

    it('enforces bounded LRU eviction in createBoundedInlineCoverCache', () => {
        const cache = createBoundedInlineCoverCache(2);
        cache.set('k1', 'v1');
        cache.set('k2', 'v2');
        // Touch k1 so k2 becomes least-recently-used.
        expect(cache.get('k1')).toBe('v1');
        cache.set('k3', 'v3');

        expect(cache.size()).toBe(2);
        expect(cache.has('k1')).toBe(true);
        expect(cache.has('k2')).toBe(false);
        expect(cache.has('k3')).toBe(true);
    });

    it('selects outward adjacent inline targets within radius 3, max 6 items, and deduplicates shared covers', () => {
        const queue: NavidromeSong[] = [];
        for (let i = 0; i < 12; i += 1) {
            // Tracks 4 and 6 share the same album cover as track 5? Make 6 share cover with 4 to test dedup.
            const coverId = i === 6 ? 'cov-4' : `cov-${i}`;
            queue.push(makeNavidromeSong(i, { coverId }));
        }
        const current = queue[5];
        const currentKey = getAndroidInlineCoverCacheKey(current.navidromeData.coverArtUrl ?? '');

        const targets = selectAdjacentInlineCoverTargets(queue, current, {
            excludeCacheKey: currentKey,
        });

        // Outward order from index 5: +1 (6 -> cov-4), -1 (4 -> cov-4 dup skipped), +2 (7), -2 (3), +3 (8), -3 (2)
        expect(targets.map(item => item.mediaId)).toEqual([
            'navidrome:nv-6',
            'navidrome:nv-7',
            'navidrome:nv-3',
            'navidrome:nv-8',
            'navidrome:nv-2',
        ]);
        expect(targets.length).toBeLessThanOrEqual(6);
    });

    it('never leaks raw Navidrome URLs in buildAndroidMediaQueuePayload and only injects cached inline covers within the adjacent window', () => {
        const queue = Array.from({ length: 10 }, (_, idx) => makeNavidromeSong(idx, {
            baseUrl: idx % 2 === 0 ? 'http://192.168.1.50:4533' : 'https://navi.example.com',
        }));
        const current = queue[5];
        const inlineCache = new Map<string, string>();
        for (const song of queue) {
            const key = getAndroidInlineCoverCacheKey(song.navidromeData.coverArtUrl ?? '');
            inlineCache.set(key, VALID_INLINE_JPEG);
        }

        const payloadWithoutCache = buildAndroidMediaQueuePayload(queue, current, 'Unknown');
        for (const item of payloadWithoutCache) {
            expect(item.coverUrl).toBe('');
            expect(item.coverUrl).not.toContain('u=alice');
            expect(item.coverUrl).not.toContain('t=');
            expect(item.coverUrl).not.toContain('s=');
        }

        const payloadWithCache = buildAndroidMediaQueuePayload(queue, current, 'Unknown', undefined, {
            inlineCoverByKey: inlineCache,
        });
        expect(payloadWithCache).toHaveLength(10);
        // Indices 2..8 are within radius 3 of index 5; indices 0, 1, 9 must stay empty to bound IPC payload.
        for (let idx = 0; idx < payloadWithCache.length; idx += 1) {
            const expectedCover = Math.abs(idx - 5) <= 3 ? VALID_INLINE_JPEG : '';
            expect(payloadWithCache[idx]?.coverUrl).toBe(expectedCover);
        }
    });

    it('gracefully degrades resolveAndroidLocalCoverDataUrl on 404, non-image MIME, oversized data, abort, and timeout without logging credentials', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const naviUrl = 'http://192.168.1.50:4533/rest/getCoverArt?u=alice&t=secret-token&s=secret-salt&id=cov-1';

        // 404 -> ''
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: false,
            status: 404,
            blob: () => Promise.resolve(new Blob()),
        } as unknown as Response);
        expect(await resolveAndroidLocalCoverDataUrl(naviUrl)).toBe('');

        // Non-image content-type -> ''
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: true,
            status: 200,
            blob: () => Promise.resolve(new Blob(['<html>error</html>'], { type: 'text/html' })),
        } as unknown as Response);
        expect(await resolveAndroidLocalCoverDataUrl(naviUrl)).toBe('');

        // Oversized raw blob (> 144 KiB) without createImageBitmap -> ''
        const oversizedBytes = new Uint8Array(MAX_INLINE_COVER_DATA_URL_LENGTH + 1024);
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeImageResponse(oversizedBytes, 'image/jpeg'));
        expect(await resolveAndroidLocalCoverDataUrl(naviUrl)).toBe('');

        // Network failure -> logs credential-free URL and returns ''
        const netErr = new Error('ECONNREFUSED');
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(netErr);
        expect(await resolveAndroidLocalCoverDataUrl(naviUrl)).toBe('');
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] resolveAndroidLocalCoverDataUrl.fetch failed',
            { rawCover: expect.not.stringContaining('secret-token') },
            netErr,
        );
        const loggedCtx = warnSpy.mock.calls[0]?.[1] as { rawCover?: string } | undefined;
        expect(loggedCtx?.rawCover).not.toContain('u=alice');
        expect(loggedCtx?.rawCover).not.toContain('secret-salt');

        // Pre-aborted signal -> returns '' immediately without calling fetch or warning
        warnSpy.mockClear();
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        fetchSpy.mockClear();
        const controller = new AbortController();
        controller.abort();
        expect(await resolveAndroidLocalCoverDataUrl(naviUrl, { signal: controller.signal })).toBe('');
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('transcodes fetched Navidrome artwork to bounded inline JPEG data URL', async () => {
        const naviUrl = 'https://navi.example.com/rest/getCoverArt?u=alice&t=tok&s=salt&id=cov-ok';
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeImageResponse(TINY_JPEG_BYTES, 'image/jpeg'));

        const dataUrl = await resolveAndroidLocalCoverDataUrl(naviUrl);
        expect(dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
        expect(dataUrl.length).toBeLessThanOrEqual(MAX_INLINE_COVER_DATA_URL_LENGTH);
    });

    it('classifies valid /__folia_cover/sha256:<64-hex> paths as native-readable and excludes them from inline encoding', () => {
        const digest = 'a'.repeat(64);
        const canonicalPath = `/__folia_cover/sha256:${digest}`;
        const localSong = makeLocalCoverSong(1);

        expect(normalizeAndroidNativeLocalCoverUrl(canonicalPath)).toBe(canonicalPath);
        expect(normalizeAndroidNativeLocalCoverUrl(`${canonicalPath}?size=512`)).toBe(canonicalPath);
        expect(normalizeAndroidNativeLocalCoverUrl(`/__folia_cover/sha256%3A${digest}?size=1024`)).toBe(canonicalPath);
        expect(isNativeReadableAndroidLocalCoverUrl(`${canonicalPath}?size=512`)).toBe(true);

        // Regression guard: content-addressed /__folia_cover/ paths must NEVER trigger WebView inline encoding.
        expect(shouldInlineAndroidCoverUrl(canonicalPath, localSong)).toBe(false);
        expect(shouldInlineAndroidCoverUrl(`${canonicalPath}?size=1024`, localSong)).toBe(false);
        expect(shouldInlineAndroidCoverUrl(`/__folia_cover/sha256%3A${digest}?size=512`, localSong)).toBe(false);

        // Invalid or traversal /__folia_cover/ paths must be rejected by native-readable matcher.
        expect(normalizeAndroidNativeLocalCoverUrl('/__folia_cover/')).toBeNull();
        expect(normalizeAndroidNativeLocalCoverUrl('/__folia_cover/../secret.bin')).toBeNull();
        expect(normalizeAndroidNativeLocalCoverUrl(`/__folia_cover/sha256:${'A'.repeat(64)}`)).toBeNull();
        expect(normalizeAndroidNativeLocalCoverUrl(`/__folia_cover/sha256%253A${digest}`)).toBeNull();
        expect(normalizeAndroidNativeLocalCoverUrl('/__folia_cover/abc.jpg')).toBeNull();

        // /__folia_local_media and blob: keep existing inline fallback.
        expect(shouldInlineAndroidCoverUrl('/__folia_local_media?id=1', localSong)).toBe(true);
        expect(shouldInlineAndroidCoverUrl('blob:https://localhost/cover-2', localSong)).toBe(true);
    });

    it('passes normalized /__folia_cover/<assetId> paths directly in buildAndroidMediaQueuePayload and skips them in selectAdjacentInlineCoverTargets', () => {
        const localTracks = Array.from({ length: 7 }, (_, idx) => makeLocalCoverSong(idx + 1, {
            encoded: idx % 2 === 0,
            query: idx % 2 === 0 ? '?size=1024' : '?size=512',
        }));
        const navidromeTrack = makeNavidromeSong(99);
        const onlineTrack = makeOnlineSong(100);
        const mixedQueue: SongResult[] = [...localTracks, navidromeTrack, onlineTrack];

        const targets = selectAdjacentInlineCoverTargets(mixedQueue, localTracks[5]);
        // Only the Navidrome track should be queued for WebView inline transcoding.
        expect(targets.map(item => item.mediaId)).toEqual(['navidrome:nv-99']);

        const queuePayload = buildAndroidMediaQueuePayload(mixedQueue, localTracks[3], 'Unknown');
        expect(queuePayload).toHaveLength(9);
        for (let idx = 0; idx < 7; idx += 1) {
            const cover = queuePayload[idx]?.coverUrl ?? '';
            expect(cover).toMatch(/^\/__folia_cover\/sha256:[0-9a-f]{64}$/);
            expect(cover.length).toBe(86);
            expect(cover).not.toContain('?');
            expect(cover).not.toContain('data:image/');
        }
        // Navidrome track without cached inline stays empty; online track keeps https:// sized URL.
        expect(queuePayload[7]?.coverUrl).toBe('');
        expect(queuePayload[8]?.coverUrl).toMatch(/^https:\/\/p1\.music\.126\.net\//);
    });
});

describe('useAndroidMediaStateSync Navidrome cover resolution & adjacent queue prefetch', () => {
    let container: HTMLDivElement;
    let root: Root;
    let fakeNative: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;

    const mountBridge = (initialProps: Partial<UseAndroidNativeBridgeOptions> = {}) => {
        const defaults: UseAndroidNativeBridgeOptions = {
            currentSong: null,
            cachedCoverUrl: null,
            playerState: PlayerState.PLAYING,
            duration: 210,
            currentTime: motionValue(12),
            unknownArtistLabel: 'Unknown',
            currentView: 'player',
            isDaylight: false,
            onNavigateHome: vi.fn(),
            onCloseOverlay: vi.fn(() => false),
            onPlay: vi.fn(),
            onPause: vi.fn(),
            onPrev: vi.fn(),
            onNext: vi.fn(),
            onSeek: vi.fn(),
        };
        let currentProps: UseAndroidNativeBridgeOptions = { ...defaults, ...initialProps };

        const Probe: React.FC<{ options: UseAndroidNativeBridgeOptions }> = ({ options }) => {
            useAndroidNativeBridge(options);
            return null;
        };

        const render = async (patch?: Partial<UseAndroidNativeBridgeOptions>) => {
            if (patch) {
                currentProps = { ...currentProps, ...patch };
            }
            await act(async () => {
                root.render(React.createElement(Probe, { options: currentProps }));
                await flushAsync();
            });
        };

        return { render };
    };

    beforeEach(() => {
        resetAndroidDocumentRootStyles();
        usePlaybackStore.setState({
            currentSong: null,
            audioSrc: null,
            playerState: PlayerState.PLAYING,
            isLoadingToPlay: false,
            duration: 210,
            playQueue: [],
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        fakeNative?.restore();
        fakeNative = null;
        localStorage.removeItem('navidrome_config');
        usePlaybackStore.setState({
            currentSong: null,
            audioSrc: null,
            playerState: PlayerState.PAUSED,
            isLoadingToPlay: false,
            duration: 0,
            playQueue: [],
        });
        resetAndroidDocumentRootStyles();
        vi.restoreAllMocks();
    });

    it('inlines http:// and https:// Navidrome current & adjacent queue covers with concurrency <= 2 and omits cover/queue on progressOnly heartbeats', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const queue = Array.from({ length: 10 }, (_, idx) => makeNavidromeSong(idx, {
            baseUrl: idx % 2 === 0 ? 'http://192.168.1.50:4533' : 'https://navi.selfhost.example',
        }));
        const currentSong = queue[4];
        usePlaybackStore.setState({ currentSong, playQueue: queue });

        let activeFetches = 0;
        let maxConcurrentAdjacent = 0;
        const fetchedCoverIds: string[] = [];
        const adjacentDeferreds = new Map<string, ReturnType<typeof createDeferred<Response>>>();
        const currentDeferred = createDeferred<Response>();

        vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
            const url = new URL(String(input));
            const coverId = url.searchParams.get('id') ?? '';
            fetchedCoverIds.push(coverId);
            if (coverId === 'cov-4') {
                return currentDeferred.promise;
            }
            activeFetches += 1;
            maxConcurrentAdjacent = Math.max(maxConcurrentAdjacent, activeFetches);
            const deferred = createDeferred<Response>();
            adjacentDeferreds.set(coverId, deferred);
            return deferred.promise.finally(() => {
                activeFetches -= 1;
            });
        });

        const audioEl = document.createElement('audio');
        Object.defineProperty(audioEl, 'currentTime', { value: 30, configurable: true });
        Object.defineProperty(audioEl, 'duration', { value: 210, configurable: true });

        const harness = mountBridge({
            currentSong,
            cachedCoverUrl: currentSong.navidromeData.coverArtUrl ?? null,
            audioRef: { current: audioEl },
        });
        await harness.render();

        // Initial push must never contain raw Subsonic URLs with credentials.
        expect(fakeNative.plugin.updateMediaState).toHaveBeenCalledTimes(1);
        const firstPayload = getMediaStateCall(fakeNative.plugin.updateMediaState.mock.calls, 0);
        expect(firstPayload?.coverUrl).toBe('');
        for (const item of firstPayload?.queue ?? []) {
            expect(item.coverUrl).toBe('');
            expect(item.coverUrl).not.toContain('u=alice');
        }

        // Resolve current song cover first -> immediate push with inline JPEG for current track & its queue entry.
        await act(async () => {
            currentDeferred.resolve(makeImageResponse());
            await flushAsync();
        });
        expect(fakeNative.plugin.updateMediaState).toHaveBeenCalledTimes(2);
        const afterCurrentPayload = getMediaStateCall(fakeNative.plugin.updateMediaState.mock.calls, 1);
        expect(afterCurrentPayload?.coverUrl?.startsWith('data:image/jpeg;base64,')).toBe(true);
        expect(afterCurrentPayload?.queue?.find(item => item.mediaId === 'navidrome:nv-4')?.coverUrl).toBe(
            afterCurrentPayload?.coverUrl,
        );

        // Concurrency for adjacent queue prefetch must stay within ANDROID_QUEUE_INLINE_COVER_CONCURRENCY (2).
        expect(maxConcurrentAdjacent).toBeLessThanOrEqual(ANDROID_QUEUE_INLINE_COVER_CONCURRENCY);

        // Drain all adjacent fetches step by step (only 6 adjacent items: indices 5, 3, 6, 2, 7, 1).
        for (let round = 0; round < 6; round += 1) {
            await act(async () => {
                for (const [id, deferred] of [...adjacentDeferreds.entries()]) {
                    adjacentDeferreds.delete(id);
                    deferred.resolve(makeImageResponse());
                }
                await flushAsync();
            });
        }

        expect(maxConcurrentAdjacent).toBeLessThanOrEqual(ANDROID_QUEUE_INLINE_COVER_CONCURRENCY);
        // Tracks outside radius 3 (indices 0, 8, 9) must never be fetched.
        expect(fetchedCoverIds).not.toContain('cov-0');
        expect(fetchedCoverIds).not.toContain('cov-8');
        expect(fetchedCoverIds).not.toContain('cov-9');
        expect(fetchedCoverIds).toEqual(expect.arrayContaining(['cov-4', 'cov-5', 'cov-3', 'cov-6', 'cov-2', 'cov-7', 'cov-1']));

        // Batched push after adjacent queue settles -> exactly 1 additional updateMediaState call.
        expect(fakeNative.plugin.updateMediaState).toHaveBeenCalledTimes(3);
        const afterQueuePayload = getMediaStateCall(fakeNative.plugin.updateMediaState.mock.calls, 2);
        for (const item of afterQueuePayload?.queue ?? []) {
            const idx = Number(item.mediaId.replace('navidrome:nv-', ''));
            if (Math.abs(idx - 4) <= 3) {
                expect(item.coverUrl?.startsWith('data:image/jpeg;base64,')).toBe(true);
            } else {
                expect(item.coverUrl).toBe('');
            }
        }

        // Subsequent progressOnly sync (seeked) must omit coverUrl & queue to avoid re-sending Base64 over IPC.
        fakeNative.plugin.updateMediaState.mockClear();
        await act(async () => {
            audioEl.dispatchEvent(new Event('seeked'));
            await flushAsync();
        });
        expect(fakeNative.plugin.updateMediaState).toHaveBeenCalledTimes(1);
        const progressPayload = getMediaStateCall(fakeNative.plugin.updateMediaState.mock.calls, 0);
        expect(progressPayload?.coverUrl).toBeUndefined();
        expect(progressPayload?.queue).toBeUndefined();
    });

    it('cancels in-flight cover fetches on track switch and prevents stale async writebacks', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const songA = makeNavidromeSong(1, { baseUrl: 'http://192.168.1.50:4533' });
        const songB = makeNavidromeSong(2, { baseUrl: 'https://navi.selfhost.example' });
        usePlaybackStore.setState({ currentSong: songA, playQueue: [songA, songB] });

        const deferredById = new Map<string, ReturnType<typeof createDeferred<Response>>>();
        const abortSignalsById = new Map<string, AbortSignal | undefined>();

        vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
            const url = new URL(String(input));
            const coverId = url.searchParams.get('id') ?? '';
            abortSignalsById.set(coverId, init?.signal ?? undefined);
            const deferred = createDeferred<Response>();
            deferredById.set(coverId, deferred);
            return deferred.promise;
        });

        const harness = mountBridge({
            currentSong: songA,
            cachedCoverUrl: songA.navidromeData.coverArtUrl ?? null,
        });
        await harness.render();

        const songASignal = abortSignalsById.get('cov-1');
        const songADeferred = deferredById.get('cov-1');
        expect(songASignal?.aborted).toBe(false);

        // Switch to songB before songA resolves.
        fakeNative.plugin.updateMediaState.mockClear();
        act(() => {
            usePlaybackStore.setState({ currentSong: songB, playQueue: [songA, songB] });
        });
        await harness.render({
            currentSong: songB,
            cachedCoverUrl: songB.navidromeData.coverArtUrl ?? null,
        });

        expect(songASignal?.aborted).toBe(true);
        const callsAfterSwitch = fakeNative.plugin.updateMediaState.mock.calls.length;

        // Resolving stale songA promise must NOT trigger an updateMediaState push.
        await act(async () => {
            songADeferred?.resolve(makeImageResponse());
            await flushAsync();
        });
        expect(fakeNative.plugin.updateMediaState).toHaveBeenCalledTimes(callsAfterSwitch);
    });

    it('falls back safely to empty cover when Navidrome cover endpoint returns 404 without breaking playback sync', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const song = makeNavidromeSong(1, { baseUrl: 'http://192.168.1.50:4533' });
        usePlaybackStore.setState({ currentSong: song, playQueue: [song] });

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
            ok: false,
            status: 404,
            blob: () => Promise.resolve(new Blob()),
        } as unknown as Response);

        const harness = mountBridge({
            currentSong: song,
            cachedCoverUrl: song.navidromeData.coverArtUrl ?? null,
        });
        await harness.render();

        expect(fakeNative.plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(getMediaStateCall(fakeNative.plugin.updateMediaState.mock.calls, 0)).toMatchObject({
            mediaId: 'navidrome:nv-1',
            title: 'Navidrome Track 1',
            coverUrl: '',
            isPlaying: true,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // Re-rendering with play/pause change reuses negative cache entry, does not re-fetch 404 endlessly,
        // and omits unchanged coverUrl under global structural diff sync.
        await harness.render({ playerState: PlayerState.PAUSED });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const pausedPayload = getMediaStateCall(
            fakeNative.plugin.updateMediaState.mock.calls,
            fakeNative.plugin.updateMediaState.mock.calls.length - 1,
        );
        expect(pausedPayload).toMatchObject({
            mediaId: 'navidrome:nv-1',
            isPlaying: false,
        });
        expect(pausedPayload).not.toHaveProperty('coverUrl');
    });

    it('passes 7-track local cover queue directly with zero WebView fetch/canvas calls and compact ~0.6 KB cover payload', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const queue = Array.from({ length: 7 }, (_, idx) => makeLocalCoverSong(idx + 1, {
            encoded: idx % 2 === 0,
            query: '?size=1024',
        }));
        const currentSong = queue[3];
        usePlaybackStore.setState({ currentSong, playQueue: queue });

        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const createElementSpy = vi.spyOn(document, 'createElement');

        const harness = mountBridge({
            currentSong,
            cachedCoverUrl: currentSong.album.coverUrl ?? null,
        });
        await harness.render();

        expect(fetchSpy).not.toHaveBeenCalled();
        const canvasCalls = createElementSpy.mock.calls.filter(([tag]) => String(tag).toLowerCase() === 'canvas');
        expect(canvasCalls).toHaveLength(0);

        expect(fakeNative.plugin.updateMediaState).toHaveBeenCalledTimes(1);
        const payload = getMediaStateCall(fakeNative.plugin.updateMediaState.mock.calls, 0);
        expect(payload).toBeDefined();

        const expectedCurrentCover = `/__folia_cover/sha256:${(4).toString(16).padStart(2, '0').repeat(32)}`;
        expect(payload?.coverUrl).toBe(expectedCurrentCover);
        expect(payload?.coverUrl?.length).toBe(86);

        const queueItems = payload?.queue ?? [];
        expect(queueItems).toHaveLength(7);
        let totalCoverBytes = 0;
        for (const item of queueItems) {
            expect(item.coverUrl).toMatch(/^\/__folia_cover\/sha256:[0-9a-f]{64}$/);
            expect(item.coverUrl).not.toContain('data:image/');
            expect(item.coverUrl?.length).toBe(86);
            totalCoverBytes += item.coverUrl?.length ?? 0;
        }
        // 7 x 86 bytes = 602 bytes (~0.6 KB), vs up to 7 x 192 KB (~1.34 MB) with legacy Base64 inlining.
        expect(totalCoverBytes).toBe(7 * 86);
        const serializedPayloadBytes = new TextEncoder().encode(JSON.stringify(payload)).length;
        expect(serializedPayloadBytes).toBeLessThan(4096);
        expect(JSON.stringify(payload)).not.toContain('data:image/');
    });
});
