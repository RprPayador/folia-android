// packages/folium-source-kit/src/pagedFetch.ts
// 有界并发分页拉取工具：按页索引顺序调度固定上限的工作协程池，保序归集并在异常或提前终止时停止派发后续分页。

export const DEFAULT_PAGED_FETCH_CONCURRENCY = 4;

export interface FetchPagesOptions<TPage, TResult> {
    /** 并发工作协程上限，默认 4，最小为 1。 */
    concurrency?: number;
    /** 判断某页是否命中提前终止（如空页、短页或已达末尾）；命中后停止派发更大索引的新分页，并截断该页之后的结果。 */
    shouldStop?: (result: TResult, page: TPage, index: number) => boolean;
}

export interface FetchPagesResult<TResult> {
    /** 按输入页索引顺序归集的已采用分页结果；若某页命中 shouldStop，则包含该页并在其后截断。 */
    pages: TResult[];
    /** 是否因某页命中 shouldStop 而提前截断。 */
    stoppedEarly: boolean;
    /** 命中 shouldStop 的最小页索引（若有）。 */
    stoppedAtIndex: number | null;
}

/** 按页索引以有界并发池拉取分页，结果按索引保序归集，遇异常或提前终止信号时停止派发后续新分页。 */
export async function fetchPagesConcurrently<TPage, TResult>(
    pages: readonly TPage[],
    fetcher: (page: TPage, index: number) => Promise<TResult>,
    options: FetchPagesOptions<TPage, TResult> = {},
): Promise<FetchPagesResult<TResult>> {
    if (pages.length === 0) {
        return { pages: [], stoppedEarly: false, stoppedAtIndex: null };
    }

    const rawConcurrency = options.concurrency;
    const concurrency = rawConcurrency !== undefined && Number.isFinite(rawConcurrency)
        ? Math.max(1, Math.floor(rawConcurrency))
        : DEFAULT_PAGED_FETCH_CONCURRENCY;
    const workerCount = Math.min(concurrency, pages.length);

    const results: Array<{ value: TResult } | undefined> = Array.from({ length: pages.length });
    const state: { nextIndex: number; stopIndex: number; hasError: boolean; firstError: unknown } = {
        nextIndex: 0,
        stopIndex: pages.length,
        hasError: false,
        firstError: undefined,
    };

    const fail = (error: unknown): void => {
        if (state.hasError) return;
        state.hasError = true;
        state.firstError = error;
    };

    const runWorker = async (): Promise<void> => {
        while (!state.hasError && state.nextIndex < state.stopIndex) {
            const index = state.nextIndex;
            state.nextIndex += 1;
            const page = pages[index];
            try {
                const value = await fetcher(page, index);
                results[index] = { value };
                if (options.shouldStop?.(value, page, index) && index < state.stopIndex) {
                    state.stopIndex = index;
                }
            } catch (error: unknown) {
                fail(error);
                return;
            }
        }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    if (state.hasError) {
        throw state.firstError;
    }

    const stoppedEarly = state.stopIndex < pages.length;
    const endExclusive = stoppedEarly ? state.stopIndex + 1 : pages.length;
    const ordered: TResult[] = [];
    for (let i = 0; i < endExclusive; i += 1) {
        const entry = results[i];
        if (entry !== undefined) {
            ordered.push(entry.value);
        }
    }

    return {
        pages: ordered,
        stoppedEarly,
        stoppedAtIndex: stoppedEarly ? state.stopIndex : null,
    };
}
