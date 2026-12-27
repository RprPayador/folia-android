import diagnosticsChannel from 'node:diagnostics_channel';
import { AsyncLocalStorage } from 'node:async_hooks';

// packages/folium-source-kit/src/main/networkRecorder.ts
// 出站请求的连接层诊断记录器：通过 Node diagnostics_channel 订阅本线程的 http/https 请求，
// 按调用方传入的 providerHosts 归类，记录 DNS、Happy Eyeballs 尝试、TCP/TLS 耗时与失败阶段，
// 并支持经 AsyncLocalStorage 为一段异步调用打标签。

const DEFAULT_MAX_ENTRIES = 60;

export interface SocketErrorSummary {
    code: string | null;
    message: string;
}

export interface NetworkDnsRecord {
    address: string;
    family: 4 | 6 | null;
}

export interface NetworkAttemptRecord {
    address: string;
    family: 4 | 6 | null;
    outcome: 'pending' | 'connected' | 'failed' | 'timeout';
    error: SocketErrorSummary | null;
}

export interface NetworkErrorRecord extends SocketErrorSummary {
    phase: 'dns' | 'tcp' | 'tls' | 'request' | 'response';
}

export interface NetworkRecorderEntry {
    id: number;
    at: number;
    providerId: string;
    tag: string | null;
    method: string;
    host: string;
    path: string;
    secure: boolean;
    dns: NetworkDnsRecord[];
    dnsError: SocketErrorSummary | null;
    attempts: NetworkAttemptRecord[];
    remote: { address: string | null; family: 4 | 6 | null } | null;
    reusedSocket: boolean;
    connectMs: number | null;
    tlsMs: number | null;
    responseMs: number | null;
    totalMs: number | null;
    status: number | null;
    error: NetworkErrorRecord | null;
    settled: 'pending' | 'response' | 'error' | 'closed';
}

interface DiagnosticsChannelLike {
    subscribe(name: string, handler: (message: unknown) => void): void;
    unsubscribe(name: string, handler: (message: unknown) => void): void;
}

interface SocketLike {
    connecting?: boolean;
    remoteAddress?: string;
    remoteFamily?: string | number;
    on(event: string, listener: (...args: unknown[]) => void): void;
    once(event: string, listener: (...args: unknown[]) => void): void;
}

interface ClientRequestLike {
    host?: string;
    method?: string;
    path?: string;
    protocol?: string;
    reusedSocket?: boolean;
    agent?: { protocol?: string };
    once(event: string, listener: (...args: unknown[]) => void): void;
}

interface InternalEntry extends NetworkRecorderEntry {
    request: ClientRequestLike | null;
}

export interface NetworkRecorderOptions {
    providerHosts?: Record<string, readonly string[]>;
    maxEntries?: number;
    now?: () => number;
    channels?: DiagnosticsChannelLike;
}

export interface NetworkRecorder {
    start(): void;
    stop(): void;
    run<T>(tag: string, fn: () => T): T;
    entriesForTag(tag: string): NetworkRecorderEntry[];
    snapshot(providerId: string): NetworkRecorderEntry[];
}

const hostMatches = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

// 订阅者与 socket 监听里的异常会被 Node 转抛成未捕获异常：记录失败只能丢掉这一条，不能牵连请求本身。
const guarded = <TArgs extends unknown[]>(fn: (...args: TArgs) => void) => (...args: TArgs): void => {
    try {
        fn(...args);
    } catch (error) {
        console.warn('[NetworkRecorder] failed to record a request', error);
    }
};

/** 按域名后缀归类 provider；未匹配的域名返回 null（不记录）。 */
export const createHostClassifier = (
    providerHosts: Record<string, readonly string[]>,
) => (host: unknown): string | null => {
    const normalized = typeof host === 'string' ? host.toLowerCase().replace(/\.$/, '') : '';
    if (!normalized) return null;
    for (const [providerId, domains] of Object.entries(providerHosts)) {
        if (domains.some(domain => hostMatches(normalized, domain))) return providerId;
    }
    return null;
};

const familyOf = (value: unknown): 4 | 6 | null => {
    if (value === 4 || value === 'IPv4') return 4;
    if (value === 6 || value === 'IPv6') return 6;
    return null;
};

const describeSocketError = (error: unknown): SocketErrorSummary => ({
    code: typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : null,
    message: error instanceof Error ? error.message : typeof error === 'string' ? error : '',
});

// 错误发生时请求走到了哪一步：没连上之前看有没有 DNS 结果；连上之后看 TLS 握手完没完、响应来没来。
const errorPhaseOf = (entry: NetworkRecorderEntry): NetworkErrorRecord['phase'] => {
    if (entry.status !== null) return 'response';
    if (entry.tlsMs !== null) return 'request';
    if (entry.connectMs !== null) return entry.secure ? 'tls' : 'request';
    if (entry.dns.length === 0 && !entry.reusedSocket) return 'dns';
    return 'tcp';
};

/**
 * 创建连接层记录器。`start()` 开始订阅，`stop()` 取消订阅；
 * `snapshot(providerId)` 给诊断报告，`entriesForTag(tag)` 给按标签对号的调用方。
 */
export function createNetworkRecorder({
    providerHosts = {},
    maxEntries = DEFAULT_MAX_ENTRIES,
    now = Date.now,
    channels = diagnosticsChannel,
}: NetworkRecorderOptions = {}): NetworkRecorder {
    const classify = createHostClassifier(providerHosts);
    const tags = new AsyncLocalStorage<string>();
    const entriesByProvider = new Map<string, InternalEntry[]>();
    const byRequest = new WeakMap<object, InternalEntry>();
    let seq = 0;
    let subscriptions: Array<[string, (message: unknown) => void]> | null = null;

    const record = (entry: InternalEntry): void => {
        const entries = entriesByProvider.get(entry.providerId) ?? [];
        entries.push(entry);
        if (entries.length > maxEntries) entries.shift();
        entriesByProvider.set(entry.providerId, entries);
    };
    const allEntries = (): InternalEntry[] => [...entriesByProvider.values()].flat();

    const watchSocket = (entry: InternalEntry, socket: SocketLike, startedAt: number): void => {
        entry.reusedSocket = Boolean(entry.request?.reusedSocket);
        // 复用的连接不会再有 lookup / connect：远端地址直接从 socket 上读。
        if (entry.reusedSocket || (!socket.connecting && socket.remoteAddress)) {
            entry.remote = { address: socket.remoteAddress || null, family: familyOf(socket.remoteFamily) };
            return;
        }
        socket.on('lookup', guarded((error, address, family) => {
            if (error) {
                entry.dnsError = describeSocketError(error);
                return;
            }
            if (typeof address === 'string' && address) entry.dns.push({ address, family: familyOf(family) });
        }));
        socket.on('connectionAttempt', guarded((address, _port, family) => {
            if (typeof address === 'string') {
                entry.attempts.push({ address, family: familyOf(family), outcome: 'pending', error: null });
            }
        }));
        const settleAttempt = (address: string, outcome: NetworkAttemptRecord['outcome'], error: SocketErrorSummary | null = null): void => {
            const attempt = [...entry.attempts].reverse().find(item => item.address === address && item.outcome === 'pending');
            if (attempt) Object.assign(attempt, { outcome, error });
        };
        socket.on('connectionAttemptFailed', guarded((address, _port, _family, error) => {
            if (typeof address === 'string') settleAttempt(address, 'failed', describeSocketError(error));
        }));
        socket.on('connectionAttemptTimeout', guarded((address) => {
            if (typeof address === 'string') settleAttempt(address, 'timeout');
        }));
        socket.once('connect', guarded(() => {
            entry.connectMs = now() - startedAt;
            entry.remote = { address: socket.remoteAddress || null, family: familyOf(socket.remoteFamily) };
            if (entry.remote.address) settleAttempt(entry.remote.address, 'connected');
        }));
        socket.once('secureConnect', guarded(() => {
            entry.tlsMs = now() - startedAt;
        }));
    };

    const onCreated = guarded((message: unknown) => {
        const request = (message as { request?: ClientRequestLike } | null)?.request;
        if (!request) return;
        const host = request.host;
        const providerId = classify(host);
        if (!providerId) return;
        const startedAt = now();
        const rawPath = typeof request.path === 'string' ? request.path : '';
        const entry: InternalEntry = {
            id: ++seq,
            at: startedAt,
            providerId,
            tag: tags.getStore() ?? null,
            method: request.method || 'GET',
            host: String(host).toLowerCase(),
            // query 只会让一行变得很长，路径足够认出是哪个接口。
            path: rawPath.split('?')[0] || '/',
            secure: request.protocol === 'https:' || request.agent?.protocol === 'https:',
            dns: [],
            dnsError: null,
            attempts: [],
            remote: null,
            reusedSocket: false,
            connectMs: null,
            tlsMs: null,
            responseMs: null,
            totalMs: null,
            status: null,
            error: null,
            settled: 'pending',
            request,
        };
        byRequest.set(request, entry);
        record(entry);
        request.once('socket', guarded((socket) => {
            if (socket && typeof socket === 'object') watchSocket(entry, socket as SocketLike, startedAt);
        }));
        request.once('close', guarded(() => {
            entry.totalMs = now() - startedAt;
            if (entry.settled === 'pending') entry.settled = entry.status !== null ? 'response' : 'closed';
            // 结算后不再持有 request，记录只剩可序列化的字段。
            entry.request = null;
        }));
    });

    const onError = guarded((message: unknown) => {
        const { request, error } = (message as { request?: object; error?: unknown } | null) ?? {};
        if (!request) return;
        const entry = byRequest.get(request);
        if (!entry || entry.error) return;
        entry.error = { ...describeSocketError(error), phase: errorPhaseOf(entry) };
        entry.settled = 'error';
    });

    const onResponse = guarded((message: unknown) => {
        const { request, response } = (message as { request?: object; response?: { statusCode?: unknown } } | null) ?? {};
        if (!request) return;
        const entry = byRequest.get(request);
        if (!entry) return;
        entry.status = Number(response?.statusCode) || null;
        entry.responseMs = now() - entry.at;
        entry.settled = 'response';
    });

    const start = (): void => {
        if (subscriptions) return;
        subscriptions = [
            ['http.client.request.created', onCreated],
            ['http.client.request.error', onError],
            ['http.client.response.finish', onResponse],
        ];
        for (const [name, handler] of subscriptions) channels.subscribe(name, handler);
    };

    const stop = (): void => {
        if (!subscriptions) return;
        for (const [name, handler] of subscriptions) channels.unsubscribe(name, handler);
        subscriptions = null;
    };

    const toPlain = ({ request: _request, ...entry }: InternalEntry): NetworkRecorderEntry => ({
        ...entry,
        dns: entry.dns.map(item => ({ ...item })),
        attempts: entry.attempts.map(item => ({ ...item })),
        remote: entry.remote ? { ...entry.remote } : null,
        error: entry.error ? { ...entry.error } : null,
        dnsError: entry.dnsError ? { ...entry.dnsError } : null,
    });

    return {
        start,
        stop,
        /** 在标签下运行 fn：fn 里（含其后的异步续体）发出的请求都带这个标签。 */
        run: <T>(tag: string, fn: () => T): T => tags.run(tag, fn),
        entriesForTag: (tag: string): NetworkRecorderEntry[] => allEntries()
            .filter(entry => entry.tag === tag)
            .sort((a, b) => a.id - b.id)
            .map(toPlain),
        snapshot: (providerId: string): NetworkRecorderEntry[] => (entriesByProvider.get(providerId) ?? []).map(toPlain),
    };
}
