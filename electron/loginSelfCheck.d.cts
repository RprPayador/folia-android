// electron/loginSelfCheck.d.cts
// Type declarations for electron/loginSelfCheck.cjs used by incremental Electron typechecking.

export interface LoginSelfCheckOptions {
    providerId?: string;
    backend?: unknown;
    hosts?: readonly string[];
    resolveSystemProxy?: ((url: string) => Promise<string>) | null;
    timeoutMs?: number;
}

export function runLoginSelfCheck(options?: LoginSelfCheckOptions): Promise<Record<string, unknown>>;
