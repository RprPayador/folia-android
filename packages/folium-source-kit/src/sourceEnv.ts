import {
    normalizeFoliumSourceErrorCode,
    type SourceErrorCode,
    type SourceErrorDetails,
} from './sourceErrors.ts';

// packages/folium-source-kit/src/sourceEnv.ts
// 无跨模组共享状态的音源环境闭包工厂：各音源在自身模块内独立实例化，不在 kit 顶层保存可变单例。

/** 桌面音源 Transport 所需的宿主能力（RPC 调用与标准错误构造）。 */
export interface SourceTransportEnv<TError extends Error = Error> {
    call<T>(name: string, ...args: unknown[]): Promise<T>;
    error(code: SourceErrorCode, message: string, details?: SourceErrorDetails): TError;
}

export interface SourceTransportEnvHandle<TEnv extends SourceTransportEnv> {
    connect: (next: TEnv) => void;
    host: () => TEnv;
    normalizeErrorCode: (code: unknown, fallback?: SourceErrorCode) => SourceErrorCode;
}

/** 创建桌面音源 Transport 环境守卫：封装 connect、未连接抛错守卫与错误码归一化。 */
export function createSourceTransportEnv<TEnv extends SourceTransportEnv>(
    label: string,
): SourceTransportEnvHandle<TEnv> {
    let current: TEnv | null = null;
    return {
        connect: (next: TEnv): void => {
            current = next;
        },
        host: (): TEnv => {
            if (!current) {
                throw new Error(`[${label}] the transport is not connected (activate has not run)`);
            }
            return current;
        },
        normalizeErrorCode: normalizeFoliumSourceErrorCode,
    };
}

/** 通用代理请求参数。 */
export interface BridgeProxyRequest {
    method?: 'GET' | 'POST';
    url: string;
    headers?: Record<string, string>;
    body?: string;
    includeAuth?: boolean;
    timeoutMs?: number;
}

/** 通用代理响应结构。 */
export interface BridgeProxyResponse {
    ok: boolean;
    status: number;
    statusText: string;
    bodyText: string;
    contentType?: string;
    finalUrl?: string;
    errorCode?: string;
    errorMessage?: string;
}

/** 通用代理鉴权状态。 */
export interface BridgeAuthStatus {
    hasCookie: boolean;
    updatedAt: number | null;
}

/** 通用代理网页登录结果。 */
export interface BridgeWebLoginResult extends BridgeAuthStatus {
    status: 'authenticated' | 'cancelled' | 'failed';
    errorCode?: string | null;
    errorMessage?: string | null;
    url?: string | null;
}

/** 通用代理传输接口。 */
export interface BridgeSourceTransport {
    request(input: BridgeProxyRequest): Promise<BridgeProxyResponse>;
    getAuthStatus(): Promise<BridgeAuthStatus>;
    saveCookie(cookie: string): Promise<BridgeAuthStatus>;
    clearAuth(): Promise<BridgeAuthStatus>;
    openWebLogin(): Promise<BridgeWebLoginResult>;
}

/** 注入代理类音源核心的环境契约。 */
export interface BridgeSourceEnv<
    TText = unknown,
    TError extends Error = Error,
    TPageStore = unknown,
    TTransport = BridgeSourceTransport,
> {
    modId: string;
    text(key: string, params?: Record<string, string | number>): TText;
    translate(key: string, params?: Record<string, string | number>): string;
    error(code: SourceErrorCode, message: string, details?: SourceErrorDetails): TError;
    isPureMusicText(text: string | null | undefined): boolean;
    pageStore(sourceId: string): TPageStore;
    transport?: TTransport;
}

export interface BridgeSourceEnvHandle<
    TText,
    TError extends Error,
    TPageStore,
    TTransport = BridgeSourceTransport,
> {
    setEnv: (env: BridgeSourceEnv<TText, TError, TPageStore, TTransport>) => void;
    getEnv: () => BridgeSourceEnv<TText, TError, TPageStore, TTransport>;
    textKey: (key: string, params?: Record<string, string | number>) => TText;
    translate: (key: string, params?: Record<string, string | number>) => string;
    error: (code: SourceErrorCode, message: string, details?: SourceErrorDetails) => TError;
}

/** 创建代理类音源环境包装：封装 setEnv/getEnv 未初始化守卫与文案、错误快捷转发。 */
export function createBridgeSourceEnv<
    TText,
    TError extends Error,
    TPageStore,
    TTransport = BridgeSourceTransport,
>(label: string): BridgeSourceEnvHandle<TText, TError, TPageStore, TTransport> {
    let currentEnv: BridgeSourceEnv<TText, TError, TPageStore, TTransport> | null = null;
    const getEnv = (): BridgeSourceEnv<TText, TError, TPageStore, TTransport> => {
        if (!currentEnv) {
            throw new Error(`[${label}] Source environment is not initialized`);
        }
        return currentEnv;
    };
    return {
        setEnv: (env: BridgeSourceEnv<TText, TError, TPageStore, TTransport>): void => {
            currentEnv = env;
        },
        getEnv,
        textKey: (key: string, params?: Record<string, string | number>): TText => getEnv().text(key, params),
        translate: (key: string, params?: Record<string, string | number>): string => getEnv().translate(key, params),
        error: (code: SourceErrorCode, message: string, details?: SourceErrorDetails): TError => (
            getEnv().error(code, message, details)
        ),
    };
}
