// src/utils/coverProxyQueue.ts
// Two-tier priority, bounded-concurrency scheduler with 503 jittered backoff retry for cover proxy requests.

export type CoverProxyPriority = 'high' | 'low';

export interface CoverProxyFetchOptions {
    priority?: CoverProxyPriority;
    signal?: AbortSignal;
}

export interface CoverProxyQueueOptions {
    /** Total concurrent in-flight cover requests (aligned with Android native 4-permit cap). */
    maxConcurrent?: number;
    /** Max concurrent low-priority requests so high-priority covers always keep reserved headroom. */
    lowPriorityMaxConcurrent?: number;
    /** Max retry attempts after an HTTP 503 response. */
    maxRetries?: number;
    /** Base delay (ms) for exponential backoff when retrying 503 responses. */
    baseDelayMs?: number;
    /** Upper cap (ms) on any single 503 backoff / Retry-After delay. */
    maxDelayMs?: number;
    /** Symmetric random jitter ratio (0..1) applied to backoff delays to avoid retry storms. */
    jitterRatio?: number;
    /** Injectable RNG for deterministic unit tests. */
    random?: () => number;
    /** Injectable fetch implementation for unit tests; defaults to globalThis.fetch dynamically. */
    fetchImpl?: typeof fetch;
}

export interface CoverProxyFetchHandle {
    promise: Promise<Response>;
    /** Promotes a queued low-priority request to high priority immediately. */
    promote: () => void;
}

export interface CoverProxyQueueStats {
    activeTotal: number;
    activeLow: number;
    queuedHigh: number;
    queuedLow: number;
}

export interface CoverProxyQueue {
    fetch: (url: string, options?: CoverProxyFetchOptions) => Promise<Response>;
    enqueue: (url: string, options?: CoverProxyFetchOptions) => CoverProxyFetchHandle;
    getStats: () => CoverProxyQueueStats;
}

export const DEFAULT_COVER_PROXY_MAX_CONCURRENT = 4;
export const DEFAULT_COVER_PROXY_LOW_MAX_CONCURRENT = 2;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 180;
const DEFAULT_MAX_DELAY_MS = 1500;
const DEFAULT_JITTER_RATIO = 0.3;

const COVER_PROXY_PATH_MARKER = '/api/lyric-proxy';
export const COVER_PROXY_PRIORITY_HEADER = 'X-Folia-Cover-Priority';

/** Returns true when a request URL targets the same-origin `/api/lyric-proxy` endpoint. */
export const isCoverProxyUrl = (url: string): boolean => {
    const trimmed = url.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith(`${COVER_PROXY_PATH_MARKER}?`) || trimmed === COVER_PROXY_PATH_MARKER) {
        return true;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.pathname === COVER_PROXY_PATH_MARKER;
    } catch {
        return false;
    }
};

const createAbortError = (): Error => {
    if (typeof DOMException !== 'undefined') {
        return new DOMException('Cover proxy request aborted', 'AbortError');
    }
    const err = new Error('Cover proxy request aborted');
    err.name = 'AbortError';
    return err;
};

/** Returns true when an error represents an aborted cover proxy request. */
export const isAbortError = (error: unknown): boolean => (
    error instanceof Error && error.name === 'AbortError'
);

/** Parses a numeric Retry-After header (seconds) into milliseconds, returning null if absent/invalid. */
export const parseRetryAfterMs = (headerValue: string | null | undefined): number | null => {
    if (!headerValue) return null;
    const trimmed = headerValue.trim();
    if (!trimmed) return null;
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.round(seconds * 1000);
    }
    const dateMs = Date.parse(trimmed);
    if (Number.isFinite(dateMs)) {
        return Math.max(0, dateMs - Date.now());
    }
    return null;
};

interface QueuedTask {
    url: string;
    priority: CoverProxyPriority;
    signal?: AbortSignal;
    attempt: number;
    settled: boolean;
    inQueue: boolean;
    retryTimer: ReturnType<typeof setTimeout> | null;
    onAbort?: () => void;
    resolve: (response: Response) => void;
    reject: (error: unknown) => void;
}

const readRetryAfterHeader = (response: Response): string | null => {
    const candidate = response as Partial<Pick<Response, 'headers'>>;
    if (!candidate.headers || typeof candidate.headers.get !== 'function') {
        return null;
    }
    return candidate.headers.get('Retry-After');
};

/** Creates a bounded two-tier priority queue with 503 jittered backoff retry for cover fetches. */
export const createCoverProxyQueue = (options: CoverProxyQueueOptions = {}): CoverProxyQueue => {
    const maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? DEFAULT_COVER_PROXY_MAX_CONCURRENT));
    const lowPriorityMaxConcurrent = Math.max(
        1,
        Math.min(Math.floor(options.lowPriorityMaxConcurrent ?? DEFAULT_COVER_PROXY_LOW_MAX_CONCURRENT), maxConcurrent),
    );
    const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
    const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);
    const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS);
    const jitterRatio = Math.max(0, Math.min(1, options.jitterRatio ?? DEFAULT_JITTER_RATIO));
    const random = options.random ?? Math.random;

    const highQueue: QueuedTask[] = [];
    const lowQueue: QueuedTask[] = [];
    let activeTotal = 0;
    let activeLow = 0;

    const computeBackoffMs = (attempt: number, retryAfterHeader: string | null): number => {
        const expDelay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
        const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
        const target = retryAfterMs !== null
            ? Math.min(maxDelayMs, Math.max(expDelay, retryAfterMs))
            : expDelay;
        if (target <= 0 || jitterRatio <= 0) return Math.round(target);
        const spread = target * jitterRatio;
        const jittered = target - spread + random() * spread * 2;
        return Math.max(0, Math.round(jittered));
    };

    const removeFromQueues = (task: QueuedTask): boolean => {
        const queue = task.priority === 'high' ? highQueue : lowQueue;
        const idx = queue.indexOf(task);
        if (idx >= 0) {
            queue.splice(idx, 1);
            task.inQueue = false;
            return true;
        }
        return false;
    };

    const cleanupSignal = (task: QueuedTask): void => {
        if (task.signal && task.onAbort) {
            task.signal.removeEventListener('abort', task.onAbort);
            task.onAbort = undefined;
        }
        if (task.retryTimer !== null) {
            globalThis.clearTimeout(task.retryTimer);
            task.retryTimer = null;
        }
    };

    const settleResolve = (task: QueuedTask, response: Response): void => {
        if (task.settled) return;
        task.settled = true;
        cleanupSignal(task);
        task.resolve(response);
    };

    const settleReject = (task: QueuedTask, error: unknown): void => {
        if (task.settled) return;
        task.settled = true;
        cleanupSignal(task);
        task.reject(error);
    };

    const enqueueInternal = (task: QueuedTask): void => {
        if (task.settled) return;
        if (task.signal?.aborted) {
            settleReject(task, createAbortError());
            return;
        }
        task.inQueue = true;
        if (task.priority === 'high') {
            highQueue.push(task);
        } else {
            lowQueue.push(task);
        }
        pump();
    };

    const runTask = (task: QueuedTask, startedAsLow: boolean): void => {
        const releaseSlot = (): void => {
            activeTotal -= 1;
            if (startedAsLow) activeLow -= 1;
            pump();
        };

        if (task.settled || task.signal?.aborted) {
            releaseSlot();
            settleReject(task, createAbortError());
            return;
        }

        const fetchFn = options.fetchImpl ?? globalThis.fetch;
        const init: RequestInit = task.signal ? { mode: 'cors', signal: task.signal } : { mode: 'cors' };
        if (startedAsLow && isCoverProxyUrl(task.url)) {
            init.headers = { [COVER_PROXY_PRIORITY_HEADER]: 'low' };
        }

        let fetchPromise: Promise<Response>;
        try {
            fetchPromise = Promise.resolve(fetchFn(task.url, init));
        } catch (error) {
            releaseSlot();
            settleReject(task, task.signal?.aborted ? createAbortError() : error);
            return;
        }

        void fetchPromise
            .then((response) => {
                if (task.settled) {
                    releaseSlot();
                    return;
                }
                if (response.status === 503 && task.attempt < maxRetries) {
                    const delayMs = computeBackoffMs(task.attempt, readRetryAfterHeader(response));
                    task.attempt += 1;
                    releaseSlot();
                    if (task.signal?.aborted) {
                        settleReject(task, createAbortError());
                        return;
                    }
                    task.retryTimer = globalThis.setTimeout(() => {
                        task.retryTimer = null;
                        enqueueInternal(task);
                    }, delayMs);
                    return;
                }
                releaseSlot();
                settleResolve(task, response);
            })
            .catch((error: unknown) => {
                releaseSlot();
                settleReject(task, task.signal?.aborted ? createAbortError() : error);
            });
    };

    const pump = (): void => {
        while (activeTotal < maxConcurrent) {
            let next: QueuedTask | undefined;
            let startedAsLow = false;
            if (highQueue.length > 0) {
                next = highQueue.shift();
            } else if (lowQueue.length > 0 && activeLow < lowPriorityMaxConcurrent) {
                next = lowQueue.shift();
                startedAsLow = true;
            } else {
                break;
            }
            if (!next) break;
            next.inQueue = false;
            if (next.settled || next.signal?.aborted) {
                settleReject(next, createAbortError());
                continue;
            }
            activeTotal += 1;
            if (startedAsLow) activeLow += 1;
            runTask(next, startedAsLow);
        }
    };

    const enqueue = (url: string, fetchOptions: CoverProxyFetchOptions = {}): CoverProxyFetchHandle => {
        const priority: CoverProxyPriority = fetchOptions.priority ?? 'high';
        const signal = fetchOptions.signal;

        if (signal?.aborted) {
            return {
                promise: Promise.reject(createAbortError()),
                promote: () => undefined,
            };
        }

        let task!: QueuedTask;
        const promise = new Promise<Response>((resolve, reject) => {
            task = {
                url,
                priority,
                signal,
                attempt: 0,
                settled: false,
                inQueue: false,
                retryTimer: null,
                resolve,
                reject,
            };

            if (signal) {
                const onAbort = (): void => {
                    if (task.inQueue) {
                        removeFromQueues(task);
                    }
                    settleReject(task, createAbortError());
                    pump();
                };
                task.onAbort = onAbort;
                signal.addEventListener('abort', onAbort, { once: true });
            }

            enqueueInternal(task);
        });

        const promote = (): void => {
            if (task.settled || task.priority === 'high') return;
            if (task.inQueue) {
                const idx = lowQueue.indexOf(task);
                if (idx >= 0) {
                    lowQueue.splice(idx, 1);
                    task.priority = 'high';
                    highQueue.push(task);
                    pump();
                    return;
                }
            }
            task.priority = 'high';
        };

        return { promise, promote };
    };

    return {
        fetch: (url, fetchOptions) => enqueue(url, fetchOptions).promise,
        enqueue,
        getStats: () => ({
            activeTotal,
            activeLow,
            queuedHigh: highQueue.length,
            queuedLow: lowQueue.length,
        }),
    };
};

export const coverProxyQueue: CoverProxyQueue = createCoverProxyQueue();

/** Fetches a cover URL through the shared two-tier priority queue with 503 backoff retry. */
export const fetchCoverThroughQueue = (
    url: string,
    options?: CoverProxyFetchOptions,
): Promise<Response> => coverProxyQueue.fetch(url, options);
