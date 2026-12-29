import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { D1Emulator } from '../src/d1-emulator.js';
import {
    NodeConfigError,
    loadEnvFile,
    registerGracefulShutdown,
    resolveNodeConfig,
    runNodeCli,
    startNodeServer,
    type ClosableServer,
    type ServeOptions,
    type StartedNodeServer,
} from '../src/node.js';
// sync-server/test/node.test.ts：覆盖独立 Node 同步服务的 .env 解析、令牌校验、SQLite 绑定、路由响应与 SIGINT/SIGTERM 优雅关闭。

const VALID_SYNC_TOKEN = 'node-entry-sync-token-1234';
const VALID_DASHBOARD_TOKEN = 'node-entry-dashboard-token';

const createSilentLogger = () => ({
    log: vi.fn(),
    error: vi.fn(),
});

describe('sync-server node entry', () => {
    const tempDirs: string[] = [];
    const startedServers: StartedNodeServer[] = [];
    const disposers: Array<() => void> = [];

    const createTempDir = (): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-sync-node-test-'));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(async () => {
        while (disposers.length > 0) {
            disposers.pop()?.();
        }
        while (startedServers.length > 0) {
            const instance = startedServers.pop();
            if (instance) {
                await instance.shutdown();
            }
        }
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            if (dir) {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        }
    });

    it('loadEnvFile 解析键值与双引号/单引号去壳，文件不存在时跳过', () => {
        const dir = createTempDir();
        const missingPath = path.join(dir, 'does-not-exist.env');
        const missingTarget: Record<string, string | undefined> = {};
        expect(loadEnvFile(missingPath, missingTarget)).toBe(false);
        expect(missingTarget).toEqual({});

        const envPath = path.join(dir, '.env');
        fs.writeFileSync(
            envPath,
            [
                '# comment line',
                'SYNC_TOKEN="quoted-sync-token-123"',
                "DASHBOARD_TOKEN='single-quoted-dash'",
                'PORT=4123',
                'DB_PATH=./custom.db',
            ].join('\n'),
            'utf-8',
        );

        const target: Record<string, string | undefined> = {};
        expect(loadEnvFile(envPath, target)).toBe(true);
        expect(target).toEqual({
            SYNC_TOKEN: 'quoted-sync-token-123',
            DASHBOARD_TOKEN: 'single-quoted-dash',
            PORT: '4123',
            DB_PATH: './custom.db',
        });
    });

    it('resolveNodeConfig 校验 SYNC_TOKEN 缺失与长度小于 8，并保留默认端口和数据库路径', () => {
        const dir = createTempDir();

        expect(() => resolveNodeConfig({}, dir)).toThrowError(NodeConfigError);
        try {
            resolveNodeConfig({}, dir);
        } catch (error) {
            expect(error).toBeInstanceOf(NodeConfigError);
            expect((error as NodeConfigError).code).toBe('MISSING_SYNC_TOKEN');
        }

        expect(() => resolveNodeConfig({ SYNC_TOKEN: '1234567' }, dir)).toThrowError(NodeConfigError);
        try {
            resolveNodeConfig({ SYNC_TOKEN: '1234567' }, dir);
        } catch (error) {
            expect(error).toBeInstanceOf(NodeConfigError);
            expect((error as NodeConfigError).code).toBe('WEAK_SYNC_TOKEN');
        }

        const resolved = resolveNodeConfig({ SYNC_TOKEN: VALID_SYNC_TOKEN }, dir);
        expect(resolved).toEqual({
            syncToken: VALID_SYNC_TOKEN,
            dashboardToken: undefined,
            port: 3000,
            dbPath: path.resolve(dir, 'folia-sync.db'),
        });
    });

    it('runNodeCli 在 SYNC_TOKEN 缺失或过弱时打印错误并以退出码 1 退出', () => {
        const dir = createTempDir();
        const logger = createSilentLogger();
        const exit = vi.fn();

        const missingResult = runNodeCli({
            env: {},
            baseDir: dir,
            loadDotEnv: false,
            logger,
            exit,
        });
        expect(missingResult).toBeNull();
        expect(exit).toHaveBeenCalledWith(1);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('SYNC_TOKEN environment variable is missing.'));

        logger.error.mockClear();
        exit.mockClear();

        const weakResult = runNodeCli({
            env: { SYNC_TOKEN: 'short77' },
            baseDir: dir,
            loadDotEnv: false,
            logger,
            exit,
        });
        expect(weakResult).toBeNull();
        expect(exit).toHaveBeenCalledWith(1);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('SYNC_TOKEN is too weak'));
    });

    it('startNodeServer 绑定指定临时 SQLite 路径，并正确处理 /health、鉴权路由与 DASHBOARD_TOKEN 条件启用', async () => {
        const dir = createTempDir();
        const dbPath = path.join(dir, 'custom-sync.db');
        let capturedServeOptions: ServeOptions | null = null;
        const fakeServer: ClosableServer = {
            close: (cb) => {
                cb?.();
            },
        };

        const startedWithoutDashboard = startNodeServer({
            env: {
                SYNC_TOKEN: VALID_SYNC_TOKEN,
                DB_PATH: dbPath,
                PORT: '4567',
            },
            baseDir: dir,
            loadDotEnv: false,
            logger: createSilentLogger(),
            serveImpl: (opts) => {
                capturedServeOptions = opts;
                return fakeServer;
            },
        });
        startedServers.push(startedWithoutDashboard);

        expect(fs.existsSync(dbPath)).toBe(true);
        expect(capturedServeOptions).not.toBeNull();
        expect(capturedServeOptions!.port).toBe(4567);

        const healthRes = await startedWithoutDashboard.fetch(new Request('http://127.0.0.1/health'));
        expect(healthRes.status).toBe(200);
        expect(await healthRes.json()).toEqual({
            ok: true,
            schemaVersion: 1,
            backend: 'hono-sync',
        });

        const unauthRes = await startedWithoutDashboard.fetch(new Request('http://127.0.0.1/state'));
        expect(unauthRes.status).toBe(401);

        const authRes = await startedWithoutDashboard.fetch(new Request('http://127.0.0.1/state', {
            headers: { Authorization: `Bearer ${VALID_SYNC_TOKEN}` },
        }));
        expect(authRes.status).toBe(200);
        expect(await authRes.json()).toMatchObject({ schemaVersion: 1, themeCount: 0 });

        const disabledDashRes = await startedWithoutDashboard.fetch(new Request('http://127.0.0.1/'));
        expect(disabledDashRes.status).toBe(404);

        const startedWithDashboard = startNodeServer({
            env: {
                SYNC_TOKEN: VALID_SYNC_TOKEN,
                DASHBOARD_TOKEN: VALID_DASHBOARD_TOKEN,
                DB_PATH: ':memory:',
            },
            baseDir: dir,
            loadDotEnv: false,
            logger: createSilentLogger(),
            serveImpl: () => fakeServer,
        });
        startedServers.push(startedWithDashboard);

        const wrongDashRes = await startedWithDashboard.fetch(new Request('http://127.0.0.1/?token=wrong'));
        expect(wrongDashRes.status).toBe(404);

        const okDashRes = await startedWithDashboard.fetch(
            new Request(`http://127.0.0.1/?token=${VALID_DASHBOARD_TOKEN}`),
        );
        expect(okDashRes.status).toBe(200);
        expect(await okDashRes.text()).toContain('Folia Sync');
    });

    it('支持在本地环回随机端口（PORT=0）启动真实 HTTP 服务并响应请求', async () => {
        const dir = createTempDir();
        const dbPath = path.join(dir, 'loopback.db');
        let resolvePort: ((port: number) => void) | null = null;
        const portPromise = new Promise<number>((resolve) => {
            resolvePort = resolve;
        });

        const started = startNodeServer({
            env: {
                SYNC_TOKEN: VALID_SYNC_TOKEN,
                DB_PATH: dbPath,
                PORT: '0',
            },
            baseDir: dir,
            loadDotEnv: false,
            hostname: '127.0.0.1',
            logger: createSilentLogger(),
            serveImpl: (opts) => serve(opts, (info: AddressInfo) => {
                resolvePort?.(info.port);
            }),
        });
        startedServers.push(started);

        const boundPort = await portPromise;
        expect(boundPort).toBeGreaterThan(0);

        const healthRes = await fetch(`http://127.0.0.1:${boundPort}/health`);
        expect(healthRes.status).toBe(200);
        expect(await healthRes.json()).toEqual({
            ok: true,
            schemaVersion: 1,
            backend: 'hono-sync',
        });

        const stateRes = await fetch(`http://127.0.0.1:${boundPort}/state`, {
            headers: { Authorization: `Bearer ${VALID_SYNC_TOKEN}` },
        });
        expect(stateRes.status).toBe(200);
        expect(await stateRes.json()).toMatchObject({ schemaVersion: 1 });
    });

    it.each(['SIGINT', 'SIGTERM'] as const)(
        '收到 %s 时依次关闭 HTTP 服务并调用 D1Emulator.close() 且幂等退出',
        async (signal) => {
            const dir = createTempDir();
            const callOrder: string[] = [];
            const db = new D1Emulator(path.join(dir, `${signal.toLowerCase()}.db`));
            const originalClose = db.close.bind(db);
            const dbCloseSpy = vi.spyOn(db, 'close').mockImplementation(() => {
                callOrder.push('db.close');
                originalClose();
            });

            const fakeServer: ClosableServer = {
                close: (cb) => {
                    callOrder.push('server.close:start');
                    setTimeout(() => {
                        callOrder.push('server.close:done');
                        cb?.();
                    }, 5);
                },
            };

            const started = startNodeServer({
                env: {
                    SYNC_TOKEN: VALID_SYNC_TOKEN,
                },
                baseDir: dir,
                loadDotEnv: false,
                logger: createSilentLogger(),
                createDb: () => db,
                serveImpl: () => fakeServer,
            });
            startedServers.push(started);

            const emitter = new EventEmitter();
            let resolveExit: ((code: number) => void) | null = null;
            const exitPromise = new Promise<number>((resolve) => {
                resolveExit = resolve;
            });
            const exitCalls: number[] = [];

            const dispose = registerGracefulShutdown(
                started.shutdown,
                emitter,
                (code) => {
                    exitCalls.push(code);
                    resolveExit?.(code);
                },
                createSilentLogger(),
            );
            disposers.push(dispose);

            emitter.emit(signal);
            emitter.emit(signal);

            const exitCode = await exitPromise;
            expect(exitCode).toBe(0);
            expect(exitCalls).toEqual([0]);
            expect(dbCloseSpy).toHaveBeenCalledTimes(1);
            expect(callOrder).toEqual(['server.close:start', 'server.close:done', 'db.close']);

            // 确认数据库已关闭，后续查询会报错而非泄漏句柄
            await expect(db.prepare('SELECT 1').first()).rejects.toThrow();
        },
    );
});
