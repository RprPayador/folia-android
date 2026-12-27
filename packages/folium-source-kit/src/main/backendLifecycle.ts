import net from 'node:net';
import type { AddressInfo } from 'node:net';

// packages/folium-source-kit/src/main/backendLifecycle.ts
// 内嵌后端的生命周期与诊断工具：
// - createBackendStatus：后端状态的唯一来源，每次变化都通过 broadcast 通知调用方；
// - createStartupRecorder：将一次拉起拆成有名字的步骤，逐步记录耗时、结果与错误供日志和诊断报告使用；
// - describeError：错误的完整文字（含 Node 错误码与 cause）；
// - waitUntilListening / findFreePort / keepServerErrorsLogged：端口绑定与监听期错误收敛。

const MAX_STARTUP_RUNS = 3;

export interface BackendStatusSnapshot {
    status: string;
    port: number | null;
    error: string | null;
    updatedAt: number;
    [key: string]: unknown;
}

export interface BackendStatusOptions {
    channel: string;
    broadcast: (channel: string, status: BackendStatusSnapshot) => void;
    now?: () => number;
    initialStatus?: string;
}

export interface StartupStepEntry {
    id: string;
    startedAt: number;
    durationMs: number | null;
    outcome: 'running' | 'ok' | 'failed';
    detail: Record<string, unknown>;
    error: string | null;
}

export interface StartupRunEntry {
    startedAt: number;
    finishedAt: number | null;
    outcome: string;
    steps: StartupStepEntry[];
}

export interface StartupLoggerLike {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
}

export interface StartupRecorderOptions {
    name: string;
    now?: () => number;
    logger?: StartupLoggerLike;
}

/** 错误的完整描述：message 不含错误码时补上，cause 接在后面。 */
export function describeError(error: unknown): string {
    if (typeof error === 'string') return error.trim() || 'Unknown error';
    if (!(error instanceof Error)) {
        if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
            return error.message;
        }
        return 'Unknown error';
    }
    const rawCode: unknown = (error as { code?: unknown }).code;
    const code = typeof rawCode === 'string' ? rawCode : typeof rawCode === 'number' ? String(rawCode) : '';
    const message = error.message || error.name || 'Unknown error';
    const head = code && !message.includes(code) ? `${code}: ${message}` : message;
    const cause = error.cause instanceof Error ? describeError(error.cause) : '';
    return cause && !head.includes(cause) ? `${head} (cause: ${cause})` : head;
}

/** 后端状态：`{ status, port, error, updatedAt }`。`update` 合并字段并广播；`get` 返回当前值。 */
export function createBackendStatus({ channel, broadcast, now = Date.now, initialStatus = 'starting' }: BackendStatusOptions) {
    let status: BackendStatusSnapshot = { status: initialStatus, port: null, error: null, updatedAt: now() };
    return {
        get: (): BackendStatusSnapshot => status,
        update(patch: Partial<BackendStatusSnapshot>): BackendStatusSnapshot {
            status = { ...status, ...patch, updatedAt: now() };
            try {
                broadcast(channel, status);
            } catch (error) {
                console.warn(`[Backend] failed to broadcast ${channel}`, error);
            }
            return status;
        },
    };
}

/**
 * 拉起步骤记录：`begin()` 开始一轮，`step(id, fn)` 运行并记录一步（`fn` 收到 `note(detail)` 补充细节），
 * `finish(outcome)` 结束一轮。保留最近 3 轮，`snapshot()` 给诊断报告。
 */
export function createStartupRecorder({ name, now = Date.now, logger = console }: StartupRecorderOptions) {
    const runs: StartupRunEntry[] = [];
    let current: StartupRunEntry | null = null;

    const begin = (): StartupRunEntry => {
        current = { startedAt: now(), finishedAt: null, outcome: 'running', steps: [] };
        runs.push(current);
        if (runs.length > MAX_STARTUP_RUNS) runs.shift();
        logger.info(`[${name}] startup begin`);
        return current;
    };

    const step = async <T>(id: string, fn: (note: (detail: Record<string, unknown>) => void) => Promise<T> | T): Promise<T> => {
        const run = current ?? begin();
        const entry: StartupStepEntry = { id, startedAt: now(), durationMs: null, outcome: 'running', detail: {}, error: null };
        run.steps.push(entry);
        const note = (detail: Record<string, unknown>): void => {
            Object.assign(entry.detail, detail);
        };
        try {
            const result = await fn(note);
            entry.outcome = 'ok';
            return result;
        } catch (error) {
            entry.outcome = 'failed';
            entry.error = describeError(error);
            throw error;
        } finally {
            entry.durationMs = now() - entry.startedAt;
            const level = entry.outcome === 'failed' ? 'warn' : 'info';
            logger[level](`[${name}] startup step ${id}: ${entry.outcome} (${entry.durationMs}ms)`, {
                ...entry.detail,
                ...(entry.error ? { error: entry.error } : {}),
            });
        }
    };

    const finish = (outcome: string): void => {
        if (!current) return;
        current.outcome = outcome;
        current.finishedAt = now();
        logger[outcome === 'failed' ? 'warn' : 'info'](`[${name}] startup ${outcome} (${current.finishedAt - current.startedAt}ms)`);
        current = null;
    };

    const snapshot = (): StartupRunEntry[] => runs.map(run => ({
        ...run,
        steps: run.steps.map(entry => ({ ...entry, detail: { ...entry.detail } })),
    }));

    return { begin, step, finish, snapshot };
}

/** 等 server 真正开始监听，将绑定失败的 `'error'` 事件转为 rejection。 */
export function waitUntilListening<TServer extends net.Server>(server: TServer): Promise<TServer> {
    return new Promise((resolve, reject) => {
        if (server.listening) {
            resolve(server);
            return;
        }

        const onListening = (): void => {
            server.removeListener('error', onError);
            resolve(server);
        };

        const onError = (error: Error): void => {
            server.removeListener('listening', onListening);
            reject(error);
        };

        server.once('listening', onListening);
        server.once('error', onError);
    });
}

/** 向系统申请一个临时空闲端口（真正 listen 时仍需配合 `waitUntilListening` 处理端口竞争）。 */
export function findFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, () => {
            const address = probe.address() as AddressInfo | null;
            const port = address?.port ?? 0;
            probe.close((error) => {
                if (error) reject(error);
                else resolve(port);
            });
        });
    });
}

/** 绑定成功之后，server 上再出的连接层异常只记日志，不引发未捕获异常退出进程。 */
export function keepServerErrorsLogged(server: net.Server, label: string): void {
    server.on('error', (error: Error) => {
        console.error('[BackendLifecycle] server error', label, error);
    });
}
