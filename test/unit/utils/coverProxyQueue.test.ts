import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    COVER_PROXY_PRIORITY_HEADER,
    createCoverProxyQueue,
    isAbortError,
    isCoverProxyUrl,
    parseRetryAfterMs,
} from '@/utils/coverProxyQueue';

// test/unit/utils/coverProxyQueue.test.ts
// Verifies two-tier priority scheduling, concurrency caps, AbortSignal cancellation, and 503 jittered backoff retry.

interface DeferredResponse {
    url: string;
    resolve: (res: Response) => void;
    reject: (err: unknown) => void;
}

const createControlledFetch = () => {
    const pending: DeferredResponse[] = [];
    const startedUrls: string[] = [];
    let inFlight = 0;
    let peakInFlight = 0;

    const fetchImpl = vi.fn((input: string | URL | Request): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        startedUrls.push(url);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        return new Promise<Response>((resolve, reject) => {
            pending.push({
                url,
                resolve: (res) => {
                    inFlight -= 1;
                    resolve(res);
                },
                reject: (err) => {
                    inFlight -= 1;
                    reject(err);
                },
            });
        });
    }) as unknown as typeof fetch;

    return {
        fetchImpl,
        pending,
        startedUrls,
        getInFlight: () => inFlight,
        getPeakInFlight: () => peakInFlight,
    };
};

describe('coverProxyQueue', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('detects cover proxy URLs and parses Retry-After headers', () => {
        expect(isCoverProxyUrl('/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg')).toBe(true);
        expect(isCoverProxyUrl('https://localhost/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg')).toBe(true);
        expect(isCoverProxyUrl('https://p1.music.126.net/a.jpg')).toBe(false);
        expect(isCoverProxyUrl('blob:cover-1')).toBe(false);

        expect(parseRetryAfterMs('1')).toBe(1000);
        expect(parseRetryAfterMs('2.5')).toBe(2500);
        expect(parseRetryAfterMs('')).toBeNull();
        expect(parseRetryAfterMs('invalid')).toBeNull();
    });

    it('caps total and low-priority concurrency while reserving headroom for high-priority covers', async () => {
        const ctrl = createControlledFetch();
        const queue = createCoverProxyQueue({
            maxConcurrent: 4,
            lowPriorityMaxConcurrent: 2,
            fetchImpl: ctrl.fetchImpl,
        });

        const lowPromises = [1, 2, 3, 4].map(i => queue.fetch(`/api/lyric-proxy?url=low-${i}`, { priority: 'low' }));
        await Promise.resolve();

        // Only 2 low-priority requests are allowed in-flight; 2 slots stay reserved for high priority.
        expect(ctrl.getInFlight()).toBe(2);
        expect(ctrl.startedUrls).toEqual(['/api/lyric-proxy?url=low-1', '/api/lyric-proxy?url=low-2']);
        expect(queue.getStats()).toEqual({ activeTotal: 2, activeLow: 2, queuedHigh: 0, queuedLow: 2 });

        // High-priority now-playing covers immediately take the 2 reserved slots ahead of queued low tasks.
        const high1 = queue.fetch('/api/lyric-proxy?url=high-1', { priority: 'high' });
        const high2 = queue.fetch('/api/lyric-proxy?url=high-2', { priority: 'high' });
        const high3 = queue.fetch('/api/lyric-proxy?url=high-3', { priority: 'high' });
        await Promise.resolve();

        expect(ctrl.getInFlight()).toBe(4);
        expect(ctrl.getPeakInFlight()).toBe(4);
        expect(ctrl.startedUrls).toEqual([
            '/api/lyric-proxy?url=low-1',
            '/api/lyric-proxy?url=low-2',
            '/api/lyric-proxy?url=high-1',
            '/api/lyric-proxy?url=high-2',
        ]);
        expect(queue.getStats()).toEqual({ activeTotal: 4, activeLow: 2, queuedHigh: 1, queuedLow: 2 });

        // Completing a slot drains high-3 BEFORE low-3 or low-4.
        ctrl.pending.shift()!.resolve(new Response('ok', { status: 200 }));
        await Promise.resolve();
        await Promise.resolve();

        expect(ctrl.startedUrls[4]).toBe('/api/lyric-proxy?url=high-3');
        expect(ctrl.getPeakInFlight()).toBe(4);

        while (ctrl.pending.length > 0) {
            ctrl.pending.shift()!.resolve(new Response('ok', { status: 200 }));
            await Promise.resolve();
            await Promise.resolve();
        }

        const results = await Promise.all([...lowPromises, high1, high2, high3]);
        expect(results.every(res => res.status === 200)).toBe(true);
        expect(ctrl.getPeakInFlight()).toBe(4);
    });

    it('promotes a queued low-priority request to high priority on demand', async () => {
        const ctrl = createControlledFetch();
        const queue = createCoverProxyQueue({
            maxConcurrent: 2,
            lowPriorityMaxConcurrent: 1,
            fetchImpl: ctrl.fetchImpl,
        });

        const low1 = queue.enqueue('/api/lyric-proxy?url=low-1', { priority: 'low' });
        const low2 = queue.enqueue('/api/lyric-proxy?url=low-2', { priority: 'low' });
        await Promise.resolve();

        expect(ctrl.startedUrls).toEqual(['/api/lyric-proxy?url=low-1']);
        expect(queue.getStats().queuedLow).toBe(1);

        // Promoting low-2 immediately starts it in the reserved high-priority slot.
        low2.promote();
        await Promise.resolve();

        expect(ctrl.startedUrls).toEqual(['/api/lyric-proxy?url=low-1', '/api/lyric-proxy?url=low-2']);

        ctrl.pending.shift()!.resolve(new Response('ok', { status: 200 }));
        ctrl.pending.shift()!.resolve(new Response('ok', { status: 200 }));
        await Promise.all([low1.promise, low2.promise]);
    });

    it('cancels queued low-priority tasks via AbortSignal without invoking fetch', async () => {
        const ctrl = createControlledFetch();
        const queue = createCoverProxyQueue({
            maxConcurrent: 2,
            lowPriorityMaxConcurrent: 1,
            fetchImpl: ctrl.fetchImpl,
        });

        const low1 = queue.fetch('/api/lyric-proxy?url=low-1', { priority: 'low' });
        const abortCtrl = new AbortController();
        const low2 = queue.fetch('/api/lyric-proxy?url=low-2', { priority: 'low', signal: abortCtrl.signal });
        const low3 = queue.fetch('/api/lyric-proxy?url=low-3', { priority: 'low' });
        await Promise.resolve();

        expect(ctrl.startedUrls).toEqual(['/api/lyric-proxy?url=low-1']);
        expect(queue.getStats().queuedLow).toBe(2);

        abortCtrl.abort();
        await expect(low2).rejects.toSatisfy(isAbortError);
        expect(queue.getStats().queuedLow).toBe(1);

        ctrl.pending.shift()!.resolve(new Response('ok', { status: 200 }));
        await Promise.resolve();
        await Promise.resolve();
        ctrl.pending.shift()!.resolve(new Response('ok', { status: 200 }));

        await Promise.all([low1, low3]);
        expect(ctrl.startedUrls).toEqual(['/api/lyric-proxy?url=low-1', '/api/lyric-proxy?url=low-3']);
    });

    it('retries transient 503 with jittered backoff honoring Retry-After and releases slot while waiting', async () => {
        vi.useFakeTimers();
        let calls = 0;
        const fetchImpl = vi.fn((url: string | URL | Request) => {
            const target = typeof url === 'string' ? url : url.toString();
            if (target.includes('flaky')) {
                calls += 1;
                if (calls === 1) {
                    return Promise.resolve(new Response('', {
                        status: 503,
                        headers: { 'Retry-After': '1' },
                    }));
                }
                if (calls === 2) {
                    return Promise.resolve(new Response('', { status: 503 }));
                }
                return Promise.resolve(new Response('recovered', { status: 200 }));
            }
            return Promise.resolve(new Response('fast', { status: 200 }));
        }) as unknown as typeof fetch;

        const queue = createCoverProxyQueue({
            maxConcurrent: 1,
            lowPriorityMaxConcurrent: 1,
            maxRetries: 3,
            baseDelayMs: 100,
            maxDelayMs: 1000,
            jitterRatio: 0.2,
            random: () => 0.5, // zero jitter offset -> exact deterministic target delay
            fetchImpl,
        });

        const flakyPromise = queue.fetch('/api/lyric-proxy?url=flaky', { priority: 'low' });
        await vi.advanceTimersByTimeAsync(0);

        // After 1st 503, slot must be released immediately so another high-priority request runs during backoff.
        expect(calls).toBe(1);
        expect(queue.getStats().activeTotal).toBe(0);

        const highRes = await queue.fetch('/api/lyric-proxy?url=now-playing', { priority: 'high' });
        expect(highRes.status).toBe(200);

        // Retry-After: 1 -> 1000ms backoff before 2nd attempt (still 503), then 200ms before 3rd attempt (200).
        await vi.advanceTimersByTimeAsync(999);
        expect(calls).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(calls).toBe(2);

        await vi.advanceTimersByTimeAsync(200);
        const finalRes = await flakyPromise;
        expect(calls).toBe(3);
        expect(finalRes.status).toBe(200);
    });

    it('returns 503 after maxRetries exhausted and never retries non-503 errors', async () => {
        vi.useFakeTimers();
        const fetch503 = vi.fn(() => Promise.resolve(new Response('', { status: 503 }))) as unknown as typeof fetch;
        const queue503 = createCoverProxyQueue({
            maxRetries: 2,
            baseDelayMs: 50,
            maxDelayMs: 200,
            jitterRatio: 0,
            fetchImpl: fetch503,
        });

        const p503 = queue503.fetch('/api/lyric-proxy?url=always-503');
        await vi.runAllTimersAsync();
        const res503 = await p503;
        expect(res503.status).toBe(503);
        expect(fetch503).toHaveBeenCalledTimes(3); // 1 initial + 2 retries

        const fetch404 = vi.fn(() => Promise.resolve(new Response('', { status: 404 }))) as unknown as typeof fetch;
        const queue404 = createCoverProxyQueue({
            maxRetries: 3,
            baseDelayMs: 50,
            fetchImpl: fetch404,
        });
        const res404 = await queue404.fetch('/api/lyric-proxy?url=missing');
        expect(res404.status).toBe(404);
        expect(fetch404).toHaveBeenCalledTimes(1);
    });

    it('attaches X-Folia-Cover-Priority: low only for low-priority /api/lyric-proxy requests', async () => {
        const calls: Array<{ url: string; headers?: HeadersInit }> = [];
        const fetchImpl = vi.fn((input: string | URL | Request, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            calls.push({ url, headers: init?.headers });
            return Promise.resolve(new Response('ok', { status: 200 }));
        }) as unknown as typeof fetch;

        const queue = createCoverProxyQueue({
            maxConcurrent: 2,
            lowPriorityMaxConcurrent: 1,
            fetchImpl,
        });

        await queue.fetch('/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2Flow.jpg', { priority: 'low' });
        await queue.fetch('/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2Fhigh.jpg', { priority: 'high' });
        await queue.fetch('https://p1.music.126.net/direct.jpg', { priority: 'low' });

        expect(calls).toEqual([
            {
                url: '/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2Flow.jpg',
                headers: { [COVER_PROXY_PRIORITY_HEADER]: 'low' },
            },
            {
                url: '/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2Fhigh.jpg',
                headers: undefined,
            },
            {
                url: 'https://p1.music.126.net/direct.jpg',
                headers: undefined,
            },
        ]);
    });
});
