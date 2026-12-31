import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    PlayerCapProvider,
    buildPlayerCapWsUrl,
    fetchPlayerCapServiceStatus,
} from '../../../src/services/playerCapProvider';
import type {
    PlayerCapConnectionStatus,
    PlayerCapEvent,
    PlayerCapServiceStatusData,
} from '../../../src/types/playerCap';

// test/unit/playercap/playerCapProvider.test.ts
// 覆盖 buildPlayerCapWsUrl、fetchPlayerCapServiceStatus 超时降级与 PlayerCapProvider 状态机（建连、重连、代际防并发、热切换防抖、断线语义与消息过滤）。

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

const createDeferred = <T>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const flushMicrotasks = async () => {
    for (let i = 0; i < 8; i += 1) {
        await Promise.resolve();
    }
};

class FakeWebSocket {
    static instances: FakeWebSocket[] = [];
    static throwOnConstruct = false;
    static constructError: Error = new Error('ws construct failed');

    readonly url: string;
    onopen: ((ev: Event) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    onclose: ((ev: Event) => void) | null = null;
    closeCount = 0;

    constructor(url: string) {
        if (FakeWebSocket.throwOnConstruct) {
            throw FakeWebSocket.constructError;
        }
        this.url = url;
        FakeWebSocket.instances.push(this);
    }

    close(): void {
        this.closeCount += 1;
    }

    emitOpen(): void {
        this.onopen?.(new Event('open'));
    }

    emitMessage(data: unknown): void {
        this.onmessage?.({ data });
    }

    emitError(): void {
        this.onerror?.(new Event('error'));
    }

    emitClose(): void {
        this.onclose?.(new Event('close'));
    }

    static reset(): void {
        FakeWebSocket.instances = [];
        FakeWebSocket.throwOnConstruct = false;
        FakeWebSocket.constructError = new Error('ws construct failed');
    }
}

const makeJsonResponse = (body: unknown, ok = true): Response => ({
    ok,
    json: async () => body,
}) as unknown as Response;

const sampleStatus: PlayerCapServiceStatusData = {
    version: '1.0.0',
    player_support: ['wesing', 'cloudmusic'],
};

describe('buildPlayerCapWsUrl', () => {
    it('falls back to localhost:8765 when host is empty and pins player path when provided', () => {
        expect(buildPlayerCapWsUrl('')).toBe('ws://localhost:8765/ws');
        expect(buildPlayerCapWsUrl('127.0.0.1:9000')).toBe('ws://127.0.0.1:9000/ws');
        expect(buildPlayerCapWsUrl('127.0.0.1:9000', 'wesing')).toBe('ws://127.0.0.1:9000/wesing/ws');
        expect(buildPlayerCapWsUrl('', 'cloudmusic')).toBe('ws://localhost:8765/cloudmusic/ws');
    });
});

describe('fetchPlayerCapServiceStatus', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('returns parsed data on 2xx response and clears timeout timer', async () => {
        const fetchMock = vi.fn(async () => makeJsonResponse({ code: 0, msg: 'ok', data: sampleStatus }));
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchPlayerCapServiceStatus('');

        expect(fetchMock).toHaveBeenCalledWith(
            'http://localhost:8765/service-status',
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        expect(result).toEqual(sampleStatus);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('returns null when 2xx payload has missing data, non-2xx status, network failure, or invalid JSON', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ code: 0, msg: 'empty' })));
        expect(await fetchPlayerCapServiceStatus('127.0.0.1:8765')).toBeNull();

        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ data: sampleStatus }, false)));
        expect(await fetchPlayerCapServiceStatus('127.0.0.1:8765')).toBeNull();

        vi.stubGlobal('fetch', vi.fn(async () => {
            throw new Error('ECONNREFUSED');
        }));
        expect(await fetchPlayerCapServiceStatus('127.0.0.1:8765')).toBeNull();

        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            json: async () => {
                throw new SyntaxError('Unexpected token');
            },
        }) as unknown as Response));
        expect(await fetchPlayerCapServiceStatus('127.0.0.1:8765')).toBeNull();
    });

    it('aborts request after 2000ms timeout and resolves to null', async () => {
        let observedSignal: AbortSignal | undefined;
        const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            observedSignal = init?.signal ?? undefined;
            init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted', 'AbortError'));
            });
        }));
        vi.stubGlobal('fetch', fetchMock);

        const pending = fetchPlayerCapServiceStatus('10.0.0.2:8765');
        expect(observedSignal?.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(1999);
        expect(observedSignal?.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(observedSignal?.aborted).toBe(true);
        expect(await pending).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('PlayerCapProvider', () => {
    const activeProviders: PlayerCapProvider[] = [];

    const track = (provider: PlayerCapProvider): PlayerCapProvider => {
        activeProviders.push(provider);
        return provider;
    };

    beforeEach(() => {
        vi.useFakeTimers();
        FakeWebSocket.reset();
        vi.stubGlobal('WebSocket', FakeWebSocket);
    });

    afterEach(() => {
        while (activeProviders.length > 0) {
            activeProviders.pop()?.destroy();
        }
        FakeWebSocket.reset();
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('transitions probing -> connecting -> connected and delivers service status on happy path', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ data: sampleStatus })));
        const statuses: PlayerCapConnectionStatus[] = [];
        const onServiceStatus = vi.fn();

        const provider = track(new PlayerCapProvider(
            { onConnectionStatusChange: (s) => statuses.push(s), onServiceStatus },
            { host: '127.0.0.1:9999', player: 'wesing' },
        ));
        provider.start();
        await flushMicrotasks();

        expect(statuses).toEqual(['probing', 'connecting']);
        expect(onServiceStatus).toHaveBeenCalledWith(sampleStatus);
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(FakeWebSocket.instances[0].url).toBe('ws://127.0.0.1:9999/wesing/ws');

        FakeWebSocket.instances[0].emitOpen();
        expect(statuses).toEqual(['probing', 'connecting', 'connected']);
    });

    it('transitions to unreachable on probe failure and retries after 2000ms', async () => {
        const fetchMock = vi.fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(makeJsonResponse({ data: sampleStatus }));
        vi.stubGlobal('fetch', fetchMock);
        const statuses: PlayerCapConnectionStatus[] = [];

        const provider = track(new PlayerCapProvider({
            onConnectionStatusChange: (s) => statuses.push(s),
        }));
        provider.start();
        await flushMicrotasks();

        expect(statuses).toEqual(['probing', 'unreachable']);
        expect(FakeWebSocket.instances).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1999);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        await flushMicrotasks();

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(statuses).toEqual(['probing', 'unreachable', 'probing', 'connecting']);
        expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('recovers from synchronous WebSocket constructor throw by scheduling a 2000ms reconnect', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ data: sampleStatus })));
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const statuses: PlayerCapConnectionStatus[] = [];

        FakeWebSocket.throwOnConstruct = true;
        const provider = track(new PlayerCapProvider({
            onConnectionStatusChange: (s) => statuses.push(s),
            debug: true,
        }));
        provider.start();
        await flushMicrotasks();

        expect(statuses).toEqual(['probing', 'connecting']);
        expect(FakeWebSocket.instances).toHaveLength(0);
        expect(warnSpy).toHaveBeenCalledWith('[PlayerCap] WS creation failed', FakeWebSocket.constructError);

        FakeWebSocket.throwOnConstruct = false;
        await vi.advanceTimersByTimeAsync(2000);
        await flushMicrotasks();

        expect(FakeWebSocket.instances).toHaveLength(1);
        FakeWebSocket.instances[0].emitOpen();
        expect(statuses).toEqual(['probing', 'connecting', 'probing', 'connecting', 'connected']);
    });

    it('enforces connectedOnce single-disconnect semantics and cleans up on stop/destroy', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ data: sampleStatus })));
        const statuses: PlayerCapConnectionStatus[] = [];
        const onDisconnect = vi.fn();

        const provider = track(new PlayerCapProvider({
            onConnectionStatusChange: (s) => statuses.push(s),
            onDisconnect,
        }));
        provider.start();
        await flushMicrotasks();

        // Closing before onopen must not fire onDisconnect.
        const firstSocket = FakeWebSocket.instances[0];
        firstSocket.emitClose();
        expect(onDisconnect).not.toHaveBeenCalled();
        expect(statuses[statuses.length - 1]).toBe('disconnected');

        // Reconnect succeeds and opens, then unexpectedly drops -> onDisconnect fires once.
        await vi.advanceTimersByTimeAsync(2000);
        await flushMicrotasks();
        const secondSocket = FakeWebSocket.instances[1];
        secondSocket.emitOpen();
        secondSocket.emitClose();

        expect(onDisconnect).toHaveBeenCalledTimes(1);
        expect(statuses[statuses.length - 1]).toBe('disconnected');

        // Next reconnect closes before onopen -> onDisconnect must not fire a second time.
        await vi.advanceTimersByTimeAsync(2000);
        await flushMicrotasks();
        const thirdSocket = FakeWebSocket.instances[2];
        thirdSocket.emitClose();
        expect(onDisconnect).toHaveBeenCalledTimes(1);

        // Next reconnect opens, then stop()/destroy() unbinds handlers, closes socket, clears timers, enters idle without firing onDisconnect.
        await vi.advanceTimersByTimeAsync(2000);
        await flushMicrotasks();
        const fourthSocket = FakeWebSocket.instances[3];
        fourthSocket.emitOpen();

        provider.stop();
        expect(fourthSocket.closeCount).toBe(1);
        expect(fourthSocket.onopen).toBeNull();
        expect(fourthSocket.onmessage).toBeNull();
        expect(fourthSocket.onerror).toBeNull();
        expect(fourthSocket.onclose).toBeNull();
        expect(statuses[statuses.length - 1]).toBe('idle');
        expect(onDisconnect).toHaveBeenCalledTimes(1);

        // Advancing timers after stop must not trigger reconnect.
        await vi.advanceTimersByTimeAsync(6000);
        expect(FakeWebSocket.instances).toHaveLength(4);
    });

    it('uses generation tokens to discard superseded in-flight probes across stop, start, and host/player hot switches', async () => {
        const probe1 = createDeferred<Response>();
        const probe2 = createDeferred<Response>();
        const probe3 = createDeferred<Response>();
        const fetchMock = vi.fn()
            .mockReturnValueOnce(probe1.promise)
            .mockReturnValueOnce(probe2.promise)
            .mockReturnValueOnce(probe3.promise);
        vi.stubGlobal('fetch', fetchMock);

        const onServiceStatus = vi.fn();
        const statuses: PlayerCapConnectionStatus[] = [];

        const provider = track(new PlayerCapProvider(
            { onServiceStatus, onConnectionStatusChange: (s) => statuses.push(s) },
            { host: 'host-a:8765', player: 'wesing' },
        ));

        // 1. In-flight probe superseded by stop() must not emit status or leak a socket.
        provider.start();
        provider.stop();
        probe1.resolve(makeJsonResponse({ data: sampleStatus }));
        await flushMicrotasks();

        expect(onServiceStatus).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(0);
        expect(statuses).toEqual(['probing', 'idle']);

        // 2. In-flight probe superseded by a newer start() ignores stale probe2 and honors probe3.
        provider.start();
        provider.start();
        probe2.resolve(makeJsonResponse({ data: { version: 'stale' } }));
        await flushMicrotasks();
        expect(onServiceStatus).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(0);

        probe3.resolve(makeJsonResponse({ data: { version: 'fresh', player_support: ['qqmusic'] } }));
        await flushMicrotasks();
        expect(onServiceStatus).toHaveBeenCalledTimes(1);
        expect(onServiceStatus).toHaveBeenCalledWith({ version: 'fresh', player_support: ['qqmusic'] });
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(FakeWebSocket.instances[0].url).toBe('ws://host-a:8765/wesing/ws');
    });

    it('debounces identical host/player writes, ignores writes while stopped, guards duplicate start, and hot-switches cleanly when active', async () => {
        const probe1 = createDeferred<Response>();
        const probe2 = createDeferred<Response>();
        const probe3 = createDeferred<Response>();
        const fetchMock = vi.fn()
            .mockReturnValueOnce(probe1.promise)
            .mockReturnValueOnce(probe2.promise)
            .mockReturnValueOnce(probe3.promise);
        vi.stubGlobal('fetch', fetchMock);

        const onDisconnect = vi.fn();
        const provider = track(new PlayerCapProvider({ onDisconnect }));

        // Writes while stopped update values without probing.
        provider.host = '127.0.0.1:8888';
        provider.player = 'wesing';
        expect(provider.host).toBe('127.0.0.1:8888');
        expect(provider.player).toBe('wesing');
        expect(fetchMock).toHaveBeenCalledTimes(0);

        // Start probe1, then immediately hot-switch host before probe1 resolves.
        provider.start();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Same-value writes are idempotent no-ops.
        provider.host = '127.0.0.1:8888';
        provider.player = 'wesing';
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Changing host supersedes probe1.
        provider.host = '';
        expect(provider.host).toBe('localhost:8765');
        expect(fetchMock).toHaveBeenCalledTimes(2);

        probe1.resolve(makeJsonResponse({ data: sampleStatus }));
        await flushMicrotasks();
        expect(FakeWebSocket.instances).toHaveLength(0);

        probe2.resolve(makeJsonResponse({ data: sampleStatus }));
        await flushMicrotasks();
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(FakeWebSocket.instances[0].url).toBe('ws://localhost:8765/wesing/ws');
        FakeWebSocket.instances[0].emitOpen();

        // Duplicate start() while socket is already open is guarded by `if (this.stopped || this.ws) return`.
        provider.start();
        await flushMicrotasks();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(FakeWebSocket.instances).toHaveLength(1);

        // Hot-switching player while connected closes old socket without firing onDisconnect and opens new URL.
        provider.player = 'cloudmusic';
        expect(FakeWebSocket.instances[0].closeCount).toBe(1);
        expect(onDisconnect).not.toHaveBeenCalled();

        probe3.resolve(makeJsonResponse({ data: sampleStatus }));
        await flushMicrotasks();
        expect(FakeWebSocket.instances).toHaveLength(2);
        expect(FakeWebSocket.instances[1].url).toBe('ws://localhost:8765/cloudmusic/ws');
    });

    it('filters invalid WebSocket messages silently and dispatches valid PlayerCap events', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ data: sampleStatus })));
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const events: PlayerCapEvent[] = [];

        const provider = track(new PlayerCapProvider({
            onEvent: (ev) => events.push(ev),
            debug: true,
        }));
        provider.start();
        await flushMicrotasks();

        const ws = FakeWebSocket.instances[0];
        ws.emitOpen();
        ws.emitError();
        expect(warnSpy).toHaveBeenCalledWith('[PlayerCap] WS error');

        // Non-string payloads
        ws.emitMessage(new ArrayBuffer(8));
        ws.emitMessage(null);
        ws.emitMessage(42);
        ws.emitMessage({ type: 'status_update', player: 'wesing', data: {} });

        // Malformed JSON
        ws.emitMessage('{invalid-json');
        expect(warnSpy).toHaveBeenCalledWith('[PlayerCap] message parse failed', expect.any(SyntaxError));

        // Valid JSON but invalid event shapes
        ws.emitMessage('null');
        ws.emitMessage('{}');
        ws.emitMessage(JSON.stringify({ type: 123, player: 'wesing', data: {} }));

        expect(events).toEqual([]);

        const validEvent: PlayerCapEvent = {
            type: 'status_update',
            player: 'wesing',
            data: { status: 'playing', detail: 'Song - Artist' },
        };
        ws.emitMessage(JSON.stringify(validEvent));

        expect(events).toEqual([validEvent]);
    });
});
