import { describe, expect, it, type Mock } from 'vitest';
import type { FoliumSourceAuth, FoliumSourceErrorCode } from '../../../src/mods/folium/sources/contract';

// Shared Folium 2 source contract helpers for error code grading and auth@1 failure/rollback assertions.

export interface FoliumErrorLike {
    code?: unknown;
    httpStatus?: unknown;
    message?: unknown;
}

export const expectFoliumSourceError = async (
    action: Promise<unknown> | (() => Promise<unknown>),
    expectedCode: FoliumSourceErrorCode,
    expectedHttpStatus?: number,
): Promise<FoliumErrorLike> => {
    let caught: unknown;
    try {
        await (typeof action === 'function' ? action() : action);
    } catch (error) {
        caught = error;
    }

    expect(caught, `Expected rejection with FoliumSourceErrorCode "${expectedCode}"`).toBeDefined();
    const errorObj = (typeof caught === 'object' && caught !== null ? caught : {}) as FoliumErrorLike;
    expect(errorObj.code).toBe(expectedCode);
    if (expectedHttpStatus !== undefined) {
        expect(errorObj.httpStatus).toBe(expectedHttpStatus);
    }
    return errorObj;
};

export interface AuthContractWebLoginResult {
    status: 'authenticated' | 'cancelled' | 'failed';
    hasCookie: boolean;
    updatedAt: number | null;
}

export interface AuthContractHarnessOptions {
    verifyCookie?: boolean;
    webLoginResult?: AuthContractWebLoginResult;
}

export interface AuthContractHarness {
    auth: FoliumSourceAuth;
    saveCookie: Mock;
    clearAuth: Mock;
    cleanup: () => void;
}

export const describeAuthContract = (
    suiteName: string,
    createHarness: (options: AuthContractHarnessOptions) => AuthContractHarness,
): void => {
    describe(`${suiteName} auth@1 failure & rollback contract`, () => {
        it('rejects empty or whitespace-only cookies with auth-required without calling saveCookie', async () => {
            const harness = createHarness({ verifyCookie: true });
            try {
                expect(harness.auth.submitLoginForm).toBeDefined();
                if (!harness.auth.submitLoginForm) return;

                await expectFoliumSourceError(
                    () => harness.auth.submitLoginForm?.({ cookie: '   ' }) ?? Promise.resolve(),
                    'auth-required',
                );
                expect(harness.saveCookie).not.toHaveBeenCalled();
                expect(harness.clearAuth).not.toHaveBeenCalled();
            } finally {
                harness.cleanup();
            }
        });

        it('rolls back saved cookie via clearAuth and throws auth-required when verification fails', async () => {
            const harness = createHarness({ verifyCookie: false });
            try {
                expect(harness.auth.submitLoginForm).toBeDefined();
                if (!harness.auth.submitLoginForm) return;

                await expectFoliumSourceError(
                    () => harness.auth.submitLoginForm?.({ cookie: 'invalid_token=deadbeef' }) ?? Promise.resolve(),
                    'auth-required',
                );
                expect(harness.saveCookie).toHaveBeenCalledTimes(1);
                expect(harness.clearAuth).toHaveBeenCalledTimes(1);
            } finally {
                harness.cleanup();
            }
        });

        it('transitions openLoginPage to expired(browser-closed-early) when web login is cancelled', async () => {
            const harness = createHarness({
                webLoginResult: { status: 'cancelled', hasCookie: false, updatedAt: null },
            });
            try {
                expect(harness.auth.startLogin).toBeDefined();
                expect(harness.auth.openLoginPage).toBeDefined();
                expect(harness.auth.checkLogin).toBeDefined();
                if (!harness.auth.startLogin || !harness.auth.openLoginPage || !harness.auth.checkLogin) return;

                const key = await harness.auth.startLogin();
                await harness.auth.openLoginPage(key);
                const state = await harness.auth.checkLogin(key);
                expect(state).toEqual({
                    state: 'expired',
                    failure: { case: 'browser-closed-early' },
                });
            } finally {
                harness.cleanup();
            }
        });

        it('transitions openLoginPage to error when web login fails or finishes without a cookie', async () => {
            const cases: AuthContractWebLoginResult[] = [
                { status: 'failed', hasCookie: false, updatedAt: null },
                { status: 'authenticated', hasCookie: false, updatedAt: null },
            ];
            for (const webLoginResult of cases) {
                const harness = createHarness({ webLoginResult });
                try {
                    expect(harness.auth.startLogin).toBeDefined();
                    expect(harness.auth.openLoginPage).toBeDefined();
                    expect(harness.auth.checkLogin).toBeDefined();
                    if (!harness.auth.startLogin || !harness.auth.openLoginPage || !harness.auth.checkLogin) return;

                    const key = await harness.auth.startLogin();
                    await harness.auth.openLoginPage(key);
                    const state = await harness.auth.checkLogin(key);
                    expect(state.state).toBe('error');
                    if (state.state === 'error') {
                        expect(typeof state.message === 'string' && state.message.length > 0).toBe(true);
                    }
                } finally {
                    harness.cleanup();
                }
            }
        });
    });
};
