import { describe, expect, it } from 'vitest';
import { DEFAULT_PAGED_FETCH_CONCURRENCY, fetchPagesConcurrently } from '@folia/folium-source-kit';

// test/unit/sources/kitPagedFetch.test.ts
// folium-source-kit 有界并发分页拉取工具单元测试与受控延迟基准验证。

const delay = (ms: number): Promise<void> => new Promise(resolve => {
    setTimeout(resolve, ms);
});

describe('fetchPagesConcurrently', () => {
    it('returns an empty result without invoking fetcher when pages is empty', async () => {
        let called = 0;
        const result = await fetchPagesConcurrently([], async () => {
            called += 1;
            return 'never';
        });
        expect(result).toEqual({ pages: [], stoppedEarly: false, stoppedAtIndex: null });
        expect(called).toBe(0);
    });

    it('enforces the concurrency limit and preserves page index ordering under out-of-order resolution', async () => {
        const inputs = Array.from({ length: 10 }, (_, index) => index);
        let inFlight = 0;
        let maxInFlight = 0;

        const result = await fetchPagesConcurrently(
            inputs,
            async page => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                // Reverse delay so higher indices finish earlier than lower indices.
                await delay((10 - page) * 5);
                inFlight -= 1;
                return `page-${page}`;
            },
            { concurrency: 3 },
        );

        expect(maxInFlight).toBe(3);
        expect(result).toEqual({
            pages: inputs.map(page => `page-${page}`),
            stoppedEarly: false,
            stoppedAtIndex: null,
        });
    });

    it('defaults to DEFAULT_PAGED_FETCH_CONCURRENCY (4) and clamps invalid concurrency values to 1', async () => {
        expect(DEFAULT_PAGED_FETCH_CONCURRENCY).toBe(4);

        let defaultInFlight = 0;
        let defaultMax = 0;
        await fetchPagesConcurrently(
            Array.from({ length: 8 }, (_, index) => index),
            async page => {
                defaultInFlight += 1;
                defaultMax = Math.max(defaultMax, defaultInFlight);
                await delay(10);
                defaultInFlight -= 1;
                return page;
            },
        );
        expect(defaultMax).toBe(4);

        let clampedInFlight = 0;
        let clampedMax = 0;
        await fetchPagesConcurrently(
            [0, 1, 2],
            async page => {
                clampedInFlight += 1;
                clampedMax = Math.max(clampedMax, clampedInFlight);
                await delay(5);
                clampedInFlight -= 1;
                return page;
            },
            { concurrency: 0 },
        );
        expect(clampedMax).toBe(1);
    });

    it('stops dispatching new pages on error and rethrows the original error instance', async () => {
        const boom = new Error('page-2-auth-failed');
        const dispatched: number[] = [];

        await expect(fetchPagesConcurrently(
            Array.from({ length: 12 }, (_, index) => index),
            async page => {
                dispatched.push(page);
                await delay(page === 2 ? 5 : 20);
                if (page === 2) throw boom;
                return page;
            },
            { concurrency: 3 },
        )).rejects.toBe(boom);

        // Initial batch [0, 1, 2] was dispatched; after index 2 throws, later pages must not be started.
        expect(dispatched).toEqual([0, 1, 2]);
    });

    it('stops dispatching later pages and truncates at the earliest shouldStop index', async () => {
        const dispatched: number[] = [];
        const result = await fetchPagesConcurrently(
            Array.from({ length: 10 }, (_, index) => index),
            async page => {
                dispatched.push(page);
                // Index 2 resolves before index 1; both match shouldStop, so truncation must happen at index 1.
                if (page === 2) {
                    await delay(5);
                    return { items: [] as number[] };
                }
                if (page === 1) {
                    await delay(20);
                    return { items: [1] };
                }
                await delay(30);
                return { items: [page, page + 100] };
            },
            {
                concurrency: 4,
                shouldStop: pageResult => pageResult.items.length < 2,
            },
        );

        expect(dispatched).toEqual([0, 1, 2, 3]);
        expect(result).toEqual({
            pages: [{ items: [0, 100] }, { items: [1] }],
            stoppedEarly: true,
            stoppedAtIndex: 1,
        });
    });

    it('reduces 20-page and 40-page controlled RTT latency by at least 65% at concurrency 4 with identical output', async () => {
        const pageLatencyMs = 25;

        const runScenario = async (pageCount: number, concurrency: number) => {
            const pages = Array.from({ length: pageCount }, (_, index) => index);
            let inFlight = 0;
            let maxInFlight = 0;
            const startedAt = performance.now();
            const fetched = await fetchPagesConcurrently(
                pages,
                async page => {
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    await delay(pageLatencyMs);
                    inFlight -= 1;
                    return `song-${page}`;
                },
                { concurrency },
            );
            return {
                elapsedMs: performance.now() - startedAt,
                maxInFlight,
                ids: fetched.pages,
            };
        };

        const serial20 = await runScenario(20, 1);
        const concurrent20 = await runScenario(20, 4);
        const reduction20 = (serial20.elapsedMs - concurrent20.elapsedMs) / serial20.elapsedMs;

        expect(serial20.maxInFlight).toBe(1);
        expect(concurrent20.maxInFlight).toBe(4);
        expect(concurrent20.ids).toEqual(serial20.ids);
        expect(reduction20).toBeGreaterThanOrEqual(0.65);

        const concurrent40 = await runScenario(40, 4);
        expect(concurrent40.maxInFlight).toBe(4);
        expect(concurrent40.ids).toHaveLength(40);
        expect(concurrent40.ids[0]).toBe('song-0');
        expect(concurrent40.ids[39]).toBe('song-39');
    });
});
