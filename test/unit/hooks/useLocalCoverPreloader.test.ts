// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    resetLocalCoverPreloaderCacheForTest,
    useLocalCoverPreloader,
} from '@/hooks/useLocalCoverPreloader';

// test/unit/hooks/useLocalCoverPreloader.test.ts
// Verifies viewport candidate window calculation, concurrency cap, pending deduplication, LRU 256 eviction, 15s timeout abort, and stream reader lock release.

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

interface MockStreamResponse {
    ok: boolean;
    status: number;
    body: {
        getReader: () => {
            read: () => Promise<{ done: boolean; value?: Uint8Array }>;
            releaseLock: () => void;
        };
    } | null;
}

const makeImmediateStreamResponse = (
    chunks: Uint8Array[] = [new Uint8Array([1, 2, 3])],
    onReleaseLock?: () => void,
): { response: MockStreamResponse; releaseLock: ReturnType<typeof vi.fn<() => void>> } => {
    let cursor = 0;
    const releaseLock = vi.fn<() => void>(() => {
        onReleaseLock?.();
    });
    const read = vi.fn(async () => {
        if (cursor < chunks.length) {
            const value = chunks[cursor];
            cursor += 1;
            return { done: false, value };
        }
        return { done: true };
    });

    return {
        releaseLock,
        response: {
            ok: true,
            status: 200,
            body: {
                getReader: () => ({ read, releaseLock }),
            },
        },
    };
};

const flushAsyncWork = async (rounds = 8) => {
    await act(async () => {
        for (let i = 0; i < rounds; i += 1) {
            await Promise.resolve();
        }
    });
};

describe('useLocalCoverPreloader', () => {
    let container: HTMLDivElement;
    let root: Root;

    interface ProbeProps {
        coverCount: number;
        getCoverUrl: (index: number) => string | undefined;
        renderedIndexes: number[];
    }

    const Probe = ({ coverCount, getCoverUrl, renderedIndexes }: ProbeProps) => {
        useLocalCoverPreloader(coverCount, getCoverUrl, renderedIndexes);
        return null;
    };

    const renderProbe = (props: ProbeProps) => {
        act(() => {
            root.render(createElement(Probe, props));
        });
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        resetLocalCoverPreloaderCacheForTest();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        resetLocalCoverPreloaderCacheForTest();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('preloads first 24 items when renderedIndexes is empty and filters via getSizedCoverUrl + isLocalCoverAssetUrl', async () => {
        const requestedUrls: string[] = [];
        const fetchMock = vi.fn(async (input: string) => {
            requestedUrls.push(input);
            return makeImmediateStreamResponse().response;
        });
        vi.stubGlobal('fetch', fetchMock);

        const getCoverUrl = (index: number): string | undefined => {
            if (index === 0) return 'https://cdn.example.com/remote.jpg';
            if (index === 1) return undefined;
            if (index === 2) return 'folia-cover://asset/sha256:cover-2';
            return `/__folia_cover/sha256:cover-${index}`;
        };

        renderProbe({ coverCount: 40, getCoverUrl, renderedIndexes: [] });
        await flushAsyncWork(60);

        // Indexes 0..23 considered; index 0 (remote) and index 1 (undefined) filtered out -> 22 local URLs.
        expect(requestedUrls).toHaveLength(22);
        expect(requestedUrls[0]).toBe('folia-cover://asset/sha256:cover-2?size=512');
        expect(requestedUrls[1]).toBe('/__folia_cover/sha256:cover-3?size=512');
        expect(requestedUrls[requestedUrls.length - 1]).toBe('/__folia_cover/sha256:cover-23?size=512');
    });

    it('computes deduplicated sorted neighbor window with radius 12 for non-empty renderedIndexes', async () => {
        const requestedUrls: string[] = [];
        const fetchMock = vi.fn(async (input: string) => {
            requestedUrls.push(input);
            return makeImmediateStreamResponse().response;
        });
        vi.stubGlobal('fetch', fetchMock);

        const getCoverUrl = (index: number) => `/__folia_cover/sha256:item-${index}`;

        // Rendered indexes [20, 22] with coverCount=30 -> [8..29] (clamped at 29, deduplicated, sorted).
        renderProbe({ coverCount: 30, getCoverUrl, renderedIndexes: [22, 20] });
        await flushAsyncWork(60);

        const expectedUrls = Array.from({ length: 22 }, (_, offset) => `/__folia_cover/sha256:item-${offset + 8}?size=512`);
        expect(requestedUrls).toEqual(expectedUrls);
    });

    it('enforces PRELOAD_CONCURRENCY = 2 and deduplicates concurrent requests via pendingUrls', async () => {
        let activeFetches = 0;
        let maxConcurrentFetches = 0;
        const deferredByUrl = new Map<string, Deferred<MockStreamResponse>>();

        const fetchMock = vi.fn((input: string) => {
            activeFetches += 1;
            maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
            const deferred = createDeferred<MockStreamResponse>();
            deferredByUrl.set(input, deferred);
            return deferred.promise;
        });
        vi.stubGlobal('fetch', fetchMock);

        const getCoverUrl = (index: number) => `/__folia_cover/sha256:conc-${index}`;

        // Render two hook instances simultaneously pointing at overlapping URLs.
        const DualProbe = () => createElement(
            'div',
            null,
            createElement(Probe, { coverCount: 4, getCoverUrl, renderedIndexes: [] }),
            createElement(Probe, { coverCount: 4, getCoverUrl, renderedIndexes: [] }),
        );

        act(() => {
            root.render(createElement(DualProbe));
        });
        await flushAsyncWork(4);

        // Even with 2 hook instances and 4 URLs, pendingUrls deduplicates url-0 and url-1,
        // and each hook's worker pool caps at 2.
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(maxConcurrentFetches).toBe(2);

        const url0 = '/__folia_cover/sha256:conc-0?size=512';
        const url1 = '/__folia_cover/sha256:conc-1?size=512';
        const url2 = '/__folia_cover/sha256:conc-2?size=512';
        const url3 = '/__folia_cover/sha256:conc-3?size=512';

        activeFetches -= 1;
        deferredByUrl.get(url0)?.resolve(makeImmediateStreamResponse().response);
        await flushAsyncWork(8);

        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(deferredByUrl.has(url2)).toBe(true);
        expect(maxConcurrentFetches).toBe(2);

        activeFetches -= 1;
        deferredByUrl.get(url1)?.resolve(makeImmediateStreamResponse().response);
        await flushAsyncWork(8);

        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(deferredByUrl.has(url3)).toBe(true);

        deferredByUrl.get(url2)?.resolve(makeImmediateStreamResponse().response);
        deferredByUrl.get(url3)?.resolve(makeImmediateStreamResponse().response);
        await flushAsyncWork(8);
    });

    it('evicts the least recently used entry after 256 preloaded URLs and refreshes recency on cache hit', async () => {
        const fetchMock = vi.fn(async () => makeImmediateStreamResponse().response);
        vi.stubGlobal('fetch', fetchMock);

        const total = 260;
        const getCoverUrl = (index: number) => `/__folia_cover/sha256:lru-${index}`;

        // Fill exactly 256 distinct URLs (indexes 0..255) by rendering non-gapped radius-12 windows.
        for (let start = 0; start < 256; start += 25) {
            renderProbe({ coverCount: 256, getCoverUrl, renderedIndexes: [Math.min(255, start + 12)] });
            await flushAsyncWork(80);
        }

        expect(fetchMock).toHaveBeenCalledTimes(256);

        // Touch index 0 so it becomes most-recently-used; index 1 is now the oldest entry.
        fetchMock.mockClear();
        renderProbe({ coverCount: 1, getCoverUrl, renderedIndexes: [0] });
        await flushAsyncWork(10);
        expect(fetchMock).not.toHaveBeenCalled();

        // Preload 1 new URL (index 256) -> triggers LRU eviction of index 1, keeping index 0.
        renderProbe({
            coverCount: total,
            getCoverUrl: (index: number) => (index === 256 ? '/__folia_cover/sha256:lru-256' : undefined),
            renderedIndexes: [256],
        });
        await flushAsyncWork(20);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith('/__folia_cover/sha256:lru-256?size=512', expect.any(Object));

        // Index 0 is still cached (no fetch); index 1 was evicted (triggers a fresh fetch).
        fetchMock.mockClear();
        renderProbe({
            coverCount: 2,
            getCoverUrl,
            renderedIndexes: [0],
        });
        await flushAsyncWork(20);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith('/__folia_cover/sha256:lru-1?size=512', expect.any(Object));
    });

    it('aborts fetch after 15 seconds via AbortController and does not cache the timed-out URL', async () => {
        vi.useFakeTimers();

        let capturedSignal: AbortSignal | undefined;
        const fetchMock = vi.fn((_input: string, init?: RequestInit) => {
            capturedSignal = init?.signal ?? undefined;
            return new Promise<MockStreamResponse>((_resolve, reject) => {
                capturedSignal?.addEventListener('abort', () => {
                    reject(new DOMException('Aborted', 'AbortError'));
                });
            });
        });
        vi.stubGlobal('fetch', fetchMock);

        const getCoverUrl = (index: number) => (index === 0 ? '/__folia_cover/sha256:slow-0' : undefined);
        renderProbe({ coverCount: 1, getCoverUrl, renderedIndexes: [0] });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(capturedSignal?.aborted).toBe(false);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(14_999);
        });
        expect(capturedSignal?.aborted).toBe(false);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1);
        });
        expect(capturedSignal?.aborted).toBe(true);

        // Because the timed-out request failed, pendingUrls is cleared and the URL can be retried.
        fetchMock.mockImplementationOnce(async () => makeImmediateStreamResponse().response);
        renderProbe({ coverCount: 1, getCoverUrl: () => '/__folia_cover/sha256:slow-0', renderedIndexes: [0] });
        await flushAsyncWork(10);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('always calls reader.releaseLock() on both normal completion and stream read errors, and handles non-ok/no-body responses', async () => {
        const okStream = makeImmediateStreamResponse([new Uint8Array([1]), new Uint8Array([2])]);
        const failingReleaseLock = vi.fn<() => void>();
        const failingStream: MockStreamResponse = {
            ok: true,
            status: 200,
            body: {
                getReader: () => ({
                    read: vi.fn().mockRejectedValueOnce(new Error('stream broken')),
                    releaseLock: failingReleaseLock,
                }),
            },
        };
        const notOkResponse: MockStreamResponse = { ok: false, status: 404, body: null };
        const noBodyResponse: MockStreamResponse = { ok: true, status: 200, body: null };

        const fetchMock = vi.fn()
            .mockResolvedValueOnce(okStream.response)
            .mockResolvedValueOnce(failingStream)
            .mockResolvedValueOnce(notOkResponse)
            .mockResolvedValueOnce(noBodyResponse);
        vi.stubGlobal('fetch', fetchMock);

        const getCoverUrl = (index: number) => `/__folia_cover/sha256:stream-${index}`;
        renderProbe({ coverCount: 4, getCoverUrl, renderedIndexes: [] });
        await flushAsyncWork(30);

        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(okStream.releaseLock).toHaveBeenCalledTimes(1);
        expect(failingReleaseLock).toHaveBeenCalledTimes(1);

        // Only stream-0 (okStream) was remembered; stream-1/2/3 were not cached and can be re-fetched.
        fetchMock.mockClear();
        fetchMock.mockResolvedValue(makeImmediateStreamResponse().response);
        renderProbe({ coverCount: 4, getCoverUrl: (index: number) => `/__folia_cover/sha256:stream-${index}`, renderedIndexes: [] });
        await flushAsyncWork(30);

        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
            '/__folia_cover/sha256:stream-1?size=512',
            '/__folia_cover/sha256:stream-2?size=512',
            '/__folia_cover/sha256:stream-3?size=512',
        ]);
    });

    it('stops starting queued work on unmount and safely no-ops when fetch is undefined', async () => {
        const deferred0 = createDeferred<MockStreamResponse>();
        const deferred1 = createDeferred<MockStreamResponse>();
        const fetchMock = vi.fn()
            .mockReturnValueOnce(deferred0.promise)
            .mockReturnValueOnce(deferred1.promise);
        vi.stubGlobal('fetch', fetchMock);

        const getCoverUrl = (index: number) => `/__folia_cover/sha256:unmount-${index}`;
        renderProbe({ coverCount: 5, getCoverUrl, renderedIndexes: [] });
        expect(fetchMock).toHaveBeenCalledTimes(2);

        // Unmount before the first two finish -> remaining 3 URLs must never be fetched.
        act(() => {
            root.unmount();
        });
        root = createRoot(container);

        deferred0.resolve(makeImmediateStreamResponse().response);
        deferred1.resolve(makeImmediateStreamResponse().response);
        await flushAsyncWork(10);
        expect(fetchMock).toHaveBeenCalledTimes(2);

        // Safely no-ops when global fetch is undefined.
        vi.stubGlobal('fetch', undefined);
        expect(() => {
            renderProbe({ coverCount: 2, getCoverUrl, renderedIndexes: [] });
        }).not.toThrow();
    });
});
