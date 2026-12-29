import { serve } from '@hono/node-server';
import { D1Emulator } from './d1-emulator.js';
import app from './app.js';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
// sync-server/src/node.ts：独立 Node.js 同步服务启动入口，支持可注入配置的启停与信号优雅退出。

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BASE_DIR = path.resolve(__dirname, '..');

const LOGO = `
\x1b[35m  _____    _ _          \x1b[36m ____                  \x1b[0m
\x1b[35m |  ___|__| (_) __ _    \x1b[36m/ ___| _   _ _ __   ___ \x1b[0m
\x1b[35m | |_ / _ \\ | |/ _\` |   \x1b[36m\\___ \\| | | | '_ \\ / __|\x1b[0m
\x1b[35m |  _| (_) | | | (_| |  \x1b[36m ___) | |_| | | | | (__ \x1b[0m
\x1b[35m |_|  \\___/|_|_|\\__,_|  \x1b[36m|____/ \\__, |_| |_|\\___|\x1b[0m
\x1b[36m                               |___/            \x1b[0m
`;

export type NodeConfigErrorCode = 'MISSING_SYNC_TOKEN' | 'WEAK_SYNC_TOKEN';

export class NodeConfigError extends Error {
    readonly code: NodeConfigErrorCode;

    constructor(code: NodeConfigErrorCode, message: string) {
        super(message);
        this.name = 'NodeConfigError';
        this.code = code;
    }
}

export interface SyncServerNodeConfig {
    syncToken: string;
    dashboardToken?: string;
    port: number;
    dbPath: string;
}

export interface ClosableServer {
    close: (callback?: (err?: Error) => void) => void;
}

export interface ServeOptions {
    fetch: (req: Request) => Response | Promise<Response>;
    port: number;
    hostname?: string;
}

export type ServeFactory = (options: ServeOptions) => ClosableServer;

export interface SignalTarget {
    on: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown;
    off: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown;
}

export interface StartNodeServerOptions {
    env?: NodeJS.ProcessEnv;
    baseDir?: string;
    envPath?: string;
    loadDotEnv?: boolean;
    serveImpl?: ServeFactory;
    createDb?: (dbPath: string) => D1Emulator;
    logger?: Pick<Console, 'log' | 'error'>;
    hostname?: string;
}

export interface StartedNodeServer {
    config: SyncServerNodeConfig;
    db: D1Emulator;
    server: ClosableServer;
    fetch: (req: Request) => Response | Promise<Response>;
    shutdown: () => Promise<void>;
}

/** 读取基础 .env 文件并写入目标环境变量对象；文件不存在或读取失败时静默跳过。 */
export function loadEnvFile(
    envPath: string,
    targetEnv: Record<string, string | undefined> = process.env,
): boolean {
    try {
        if (!fs.existsSync(envPath)) {
            return false;
        }
        const envFile = fs.readFileSync(envPath, 'utf-8');
        for (const line of envFile.split(/\r?\n/)) {
            const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
            if (!match) {
                continue;
            }
            const key = match[1];
            let value = match[2].trim();
            if (
                value.length >= 2
                && ((value.startsWith('"') && value.endsWith('"'))
                    || (value.startsWith("'") && value.endsWith("'")))
            ) {
                value = value.slice(1, -1);
            }
            targetEnv[key] = value;
        }
        return true;
    } catch {
        return false;
    }
}

/** 从环境变量解析并校验同步服务启动配置。 */
export function resolveNodeConfig(
    env: NodeJS.ProcessEnv,
    baseDir = DEFAULT_BASE_DIR,
): SyncServerNodeConfig {
    const syncToken = env.SYNC_TOKEN;
    if (!syncToken) {
        throw new NodeConfigError(
            'MISSING_SYNC_TOKEN',
            'SYNC_TOKEN environment variable is missing.',
        );
    }
    if (syncToken.length < 8) {
        throw new NodeConfigError(
            'WEAK_SYNC_TOKEN',
            'SYNC_TOKEN is too weak. Must be at least 8 characters long.',
        );
    }

    const dashboardToken = env.DASHBOARD_TOKEN || undefined;
    const port = env.PORT ? parseInt(env.PORT, 10) : 3000;
    const dbPath = env.DB_PATH || path.resolve(baseDir, 'folia-sync.db');

    return {
        syncToken,
        dashboardToken,
        port,
        dbPath,
    };
}

function readPackageVersion(baseDir: string): string {
    try {
        const pkgPath = path.resolve(baseDir, 'package.json');
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: unknown };
        if (typeof pkg.version === 'string') {
            return pkg.version;
        }
    } catch {
        // Ignore
    }
    return 'unknown';
}

/** 启动独立 Node.js 同步服务，并返回包含幂等优雅关闭函数的句柄。 */
export function startNodeServer(options: StartNodeServerOptions = {}): StartedNodeServer {
    const env = options.env ?? process.env;
    const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
    const envPath = options.envPath ?? path.resolve(baseDir, '.env');
    const loadDotEnv = options.loadDotEnv ?? true;
    const serveImpl: ServeFactory = options.serveImpl ?? ((serveOpts) => serve(serveOpts));
    const createDb = options.createDb ?? ((dbPath: string) => new D1Emulator(dbPath));
    const logger = options.logger ?? console;

    if (loadDotEnv) {
        loadEnvFile(envPath, env);
    }

    const config = resolveNodeConfig(env, baseDir);
    const db = createDb(config.dbPath);
    const version = readPackageVersion(baseDir);

    logger.log(LOGO);
    logger.log(`\x1b[32m[Folia Sync Server]\x1b[0m Starting Node.js standalone server (v${version})...`);
    logger.log(`- Port: \x1b[33m${config.port}\x1b[0m`);
    logger.log(`- Database: \x1b[33m${config.dbPath}\x1b[0m`);
    if (config.dashboardToken) {
        logger.log(`- Dashboard: \x1b[36mhttp://localhost:${config.port}/?token=${config.dashboardToken}\x1b[0m`);
    } else {
        logger.log(`- Dashboard: Disabled (DASHBOARD_TOKEN not set)`);
    }

    const fetchHandler = (req: Request): Response | Promise<Response> => app.fetch(req, {
        FOLIA_SYNC_DB: db,
        SYNC_TOKEN: config.syncToken,
        DASHBOARD_TOKEN: config.dashboardToken,
    });

    let server: ClosableServer;
    try {
        server = serveImpl({
            fetch: fetchHandler,
            port: config.port,
            ...(options.hostname ? { hostname: options.hostname } : {}),
        });
    } catch (error) {
        db.close();
        throw error;
    }

    let shutdownPromise: Promise<void> | null = null;
    const shutdown = (): Promise<void> => {
        if (shutdownPromise) {
            return shutdownPromise;
        }
        shutdownPromise = new Promise<void>((resolve, reject) => {
            server.close((err) => {
                if (err) {
                    reject(err);
                    return;
                }
                resolve();
            });
        }).finally(() => {
            db.close();
        });
        return shutdownPromise;
    };

    return {
        config,
        db,
        server,
        fetch: fetchHandler,
        shutdown,
    };
}

/** 注册 SIGINT / SIGTERM 优雅退出监听，先关闭 HTTP 服务再释放 SQLite 连接。 */
export function registerGracefulShutdown(
    shutdown: () => Promise<void>,
    signalTarget: SignalTarget = process,
    onExit: (code: number) => void = (code) => {
        process.exit(code);
    },
    logger: Pick<Console, 'error'> = console,
): () => void {
    let triggered = false;
    const handleSignal = () => {
        if (triggered) {
            return;
        }
        triggered = true;
        void shutdown().then(
            () => {
                onExit(0);
            },
            (error: unknown) => {
                logger.error('\x1b[31m[ERROR]\x1b[0m Failed to shut down cleanly:', error);
                onExit(1);
            },
        );
    };

    signalTarget.on('SIGINT', handleSignal);
    signalTarget.on('SIGTERM', handleSignal);

    return () => {
        signalTarget.off('SIGINT', handleSignal);
        signalTarget.off('SIGTERM', handleSignal);
    };
}

export interface RunNodeCliOptions extends StartNodeServerOptions {
    signalTarget?: SignalTarget;
    exit?: (code: number) => void;
}

/** CLI 入口：校验配置失败时打印既有错误文案并以退出码 1 退出，成功后绑定信号优雅退出。 */
export function runNodeCli(options: RunNodeCliOptions = {}): StartedNodeServer | null {
    const logger = options.logger ?? console;
    const exit = options.exit ?? ((code: number) => {
        process.exit(code);
    });

    try {
        const started = startNodeServer(options);
        registerGracefulShutdown(started.shutdown, options.signalTarget, exit, logger);
        return started;
    } catch (error) {
        if (error instanceof NodeConfigError) {
            logger.error(`\x1b[31m[ERROR]\x1b[0m ${error.message}`);
            if (error.code === 'MISSING_SYNC_TOKEN') {
                logger.error('Please set it via .env file or environment variable.');
            }
            exit(1);
            return null;
        }
        throw error;
    }
}

function isDirectExecution(): boolean {
    const entry = process.argv[1];
    if (!entry) {
        return false;
    }
    try {
        return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return path.resolve(entry) === fileURLToPath(import.meta.url);
    }
}

if (isDirectExecution()) {
    runNodeCli();
}
