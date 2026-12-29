// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidCookieLoginDialog } from '@/components/android/AndroidCookieLoginDialog';
import i18n from '@/i18n/config';
import { useAndroidNativeBridge } from '@/hooks/useAndroidNativeBridge';
import type { LibraryAccountController } from '@/library/core/account/account.contract';
import { omni } from '@/services/onlineMusic/omni';
import type { AccountReadOutcome } from '@/services/onlineMusic/account/accountRead';
import { PlayerState } from '@/types';
import * as clipboard from '@/utils/system/clipboard';
import {
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    type AndroidSourceAuthChangedEvent,
} from '@/utils/androidRuntime';

// Verifies persistent root-level sourceAuthChanged delivery, seq deduplication, and account refresh above Home.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;

const BridgeHarness: React.FC = () => {
    useAndroidNativeBridge({
        currentSong: null,
        cachedCoverUrl: null,
        playerState: PlayerState.PAUSED,
        duration: 0,
        currentTime: motionValue(0),
        unknownArtistLabel: 'Unknown',
        currentView: 'player',
        isDaylight: false,
        onNavigateHome: () => undefined,
        onCloseOverlay: () => false,
        onPlay: () => undefined,
        onPause: () => undefined,
        onPrev: () => undefined,
        onNext: () => undefined,
        onSeek: () => undefined,
    });
    return null;
};

describe('useAndroidNativeBridge sourceAuthChanged resilience', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
        vi.restoreAllMocks();
    });

    it('consumes retained Capacitor sourceAuthChanged events and deduplicates duplicate browser events by seq', async () => {
        const retainedEvent: AndroidSourceAuthChangedEvent = {
            sourceId: 'soundcloud',
            authenticated: true,
            seq: 42,
        };
        const listeners = new Map<string, (event: unknown) => void>();
        const readAccountSpy = vi.spyOn(omni, 'readAccount').mockResolvedValue('read');

        const refreshedEvents: AndroidSourceAuthChangedEvent[] = [];
        const onRefreshed = (event: Event) => {
            refreshedEvents.push((event as CustomEvent<AndroidSourceAuthChangedEvent>).detail);
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);

        try {
            (window as unknown as { Capacitor?: unknown }).Capacitor = {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: {
                    FoliaAndroid: {
                        updateMediaState: vi.fn().mockResolvedValue(undefined),
                        clearMediaState: vi.fn().mockResolvedValue(undefined),
                        moveTaskToBack: vi.fn().mockResolvedValue(undefined),
                        getSafeAreaInsets: vi.fn().mockResolvedValue({
                            top: 0, right: 0, bottom: 0, left: 0,
                            immersive: false, statusBarVisible: true, navigationBarVisible: true,
                        }),
                        setKeepScreenOn: vi.fn().mockResolvedValue(undefined),
                        setSystemBarAppearance: vi.fn().mockResolvedValue(undefined),
                        setImmersiveMode: vi.fn().mockResolvedValue({
                            top: 0, right: 0, bottom: 0, left: 0,
                            immersive: true, statusBarVisible: false, navigationBarVisible: false,
                        }),
                        getImmersiveMode: vi.fn().mockResolvedValue({
                            immersive: false, statusBarVisible: true, navigationBarVisible: true,
                        }),
                        addListener: vi.fn((eventName: string, cb: (event: unknown) => void) => {
                            listeners.set(eventName, cb);
                            // Simulate Capacitor delivering a retained cold-start event upon registration.
                            if (eventName === 'sourceAuthChanged') {
                                cb(retainedEvent);
                            }
                            return Promise.resolve({ remove: vi.fn() });
                        }),
                    },
                },
            };

            await act(async () => {
                root.render(React.createElement(BridgeHarness));
                await Promise.resolve();
            });

            expect(listeners.has('sourceAuthChanged')).toBe(true);
            expect(readAccountSpy).toHaveBeenCalledTimes(1);
            expect(readAccountSpy).toHaveBeenCalledWith('soundcloud', 'sign-in');
            expect(refreshedEvents).toEqual([{
                ...retainedEvent,
                authenticated: true,
                verified: true,
                readOutcome: 'read',
            }]);

            // Re-dispatching the same seq via the browser CustomEvent channel must be deduplicated.
            await act(async () => {
                window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, { detail: retainedEvent }));
                await Promise.resolve();
            });
            expect(readAccountSpy).toHaveBeenCalledTimes(1);

            // A new seq (e.g. shared verification link completing Bandcamp login) refreshes account state.
            const nextEvent: AndroidSourceAuthChangedEvent = {
                sourceId: 'bandcamp',
                authenticated: true,
                seq: 43,
            };
            await act(async () => {
                window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, { detail: nextEvent }));
                await Promise.resolve();
            });
            expect(readAccountSpy).toHaveBeenCalledTimes(2);
            expect(readAccountSpy).toHaveBeenLastCalledWith('bandcamp', 'sign-in');
            expect(refreshedEvents).toEqual([
                {
                    ...retainedEvent,
                    authenticated: true,
                    verified: true,
                    readOutcome: 'read',
                },
                {
                    ...nextEvent,
                    authenticated: true,
                    verified: true,
                    readOutcome: 'read',
                },
            ]);
        } finally {
            window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);
        }
    });

    it.each<AccountReadOutcome>(['unknown', 'nobody', 'ran out', 'not read'])(
        'dispatches unverified auth refresh event when omni.readAccount returns %s',
        async outcome => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const readAccountSpy = vi.spyOn(omni, 'readAccount').mockResolvedValue(outcome);
            const refreshedEvents: AndroidSourceAuthChangedEvent[] = [];
            const onRefreshed = (event: Event) => {
                refreshedEvents.push((event as CustomEvent<AndroidSourceAuthChangedEvent>).detail);
            };
            window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);

            try {
                (window as unknown as { Capacitor?: unknown }).Capacitor = {
                    isNativePlatform: () => true,
                    getPlatform: () => 'android',
                    Plugins: {
                        FoliaAndroid: {
                            updateMediaState: vi.fn().mockResolvedValue(undefined),
                            clearMediaState: vi.fn().mockResolvedValue(undefined),
                            moveTaskToBack: vi.fn().mockResolvedValue(undefined),
                            getSafeAreaInsets: vi.fn().mockResolvedValue({
                                top: 0, right: 0, bottom: 0, left: 0,
                                immersive: false, statusBarVisible: true, navigationBarVisible: true,
                            }),
                            setKeepScreenOn: vi.fn().mockResolvedValue(undefined),
                            setSystemBarAppearance: vi.fn().mockResolvedValue(undefined),
                            setImmersiveMode: vi.fn().mockResolvedValue({
                                top: 0, right: 0, bottom: 0, left: 0,
                                immersive: true, statusBarVisible: false, navigationBarVisible: false,
                            }),
                            getImmersiveMode: vi.fn().mockResolvedValue({
                                immersive: false, statusBarVisible: true, navigationBarVisible: true,
                            }),
                            addListener: vi.fn(() => Promise.resolve({ remove: vi.fn() })),
                        },
                    },
                };

                await act(async () => {
                    root.render(React.createElement(BridgeHarness));
                    await Promise.resolve();
                });

                await act(async () => {
                    window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                        detail: { sourceId: 'soundcloud', authenticated: true, seq: 88 },
                    }));
                    await Promise.resolve();
                });

                expect(readAccountSpy).toHaveBeenCalledWith('soundcloud', 'sign-in');
                expect(refreshedEvents).toEqual([{
                    sourceId: 'soundcloud',
                    authenticated: false,
                    verified: false,
                    readOutcome: outcome,
                    seq: 88,
                }]);
            } finally {
                window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);
                warnSpy.mockRestore();
            }
        },
    );

    it('processes authenticated: false native sign-out events via sync readAccount and dispatches expired refresh event', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const readAccountSpy = vi.spyOn(omni, 'readAccount').mockResolvedValue('ran out');
        const refreshedEvents: AndroidSourceAuthChangedEvent[] = [];
        const onRefreshed = (event: Event) => {
            refreshedEvents.push((event as CustomEvent<AndroidSourceAuthChangedEvent>).detail);
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);

        try {
            (window as unknown as { Capacitor?: unknown }).Capacitor = {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: {
                    FoliaAndroid: {
                        updateMediaState: vi.fn().mockResolvedValue(undefined),
                        clearMediaState: vi.fn().mockResolvedValue(undefined),
                        moveTaskToBack: vi.fn().mockResolvedValue(undefined),
                        getSafeAreaInsets: vi.fn().mockResolvedValue({
                            top: 0, right: 0, bottom: 0, left: 0,
                            immersive: false, statusBarVisible: true, navigationBarVisible: true,
                        }),
                        setKeepScreenOn: vi.fn().mockResolvedValue(undefined),
                        setSystemBarAppearance: vi.fn().mockResolvedValue(undefined),
                        setImmersiveMode: vi.fn().mockResolvedValue({
                            top: 0, right: 0, bottom: 0, left: 0,
                            immersive: true, statusBarVisible: false, navigationBarVisible: false,
                        }),
                        getImmersiveMode: vi.fn().mockResolvedValue({
                            immersive: false, statusBarVisible: true, navigationBarVisible: true,
                        }),
                        addListener: vi.fn(() => Promise.resolve({ remove: vi.fn() })),
                    },
                },
            };

            await act(async () => {
                root.render(React.createElement(BridgeHarness));
                await Promise.resolve();
            });

            await act(async () => {
                window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                    detail: { sourceId: 'soundcloud', authenticated: false, seq: 99 },
                }));
                // Duplicate seq must be ignored.
                window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                    detail: { sourceId: 'soundcloud', authenticated: false, seq: 99 },
                }));
                await Promise.resolve();
            });

            expect(readAccountSpy).toHaveBeenCalledTimes(1);
            expect(readAccountSpy).toHaveBeenCalledWith('soundcloud', 'sync');
            expect(warnSpy).not.toHaveBeenCalled();
            expect(refreshedEvents).toEqual([{
                sourceId: 'soundcloud',
                authenticated: false,
                reason: 'expired',
                readOutcome: 'ran out',
                seq: 99,
            }]);
        } finally {
            window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);
            warnSpy.mockRestore();
        }
    });
});

describe('AndroidCookieLoginDialog SoundCloud OAuth hierarchy and no-browser recovery', () => {
    let container: HTMLDivElement;
    let root: Root;

    const fakeAccount = {
        submitFormLogin: vi.fn(async () => ({ outcome: 'signed-in' })),
    } as unknown as LibraryAccountController;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        vi.spyOn(omni, 'getProviderLabel').mockImplementation((id: string) => (
            id === 'soundcloud' ? 'SoundCloud' : 'Bandcamp'
        ));
        vi.spyOn(omni, 'getLoginForm').mockReturnValue(null);
        vi.spyOn(omni, 'confirmsLoginInBrowser').mockReturnValue(true);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('promotes browser-locked Custom Tabs OAuth for SoundCloud, surfaces no_browser_available recovery, and exposes explicit WebView fallback', async () => {
        const onClose = vi.fn();
        const onTriggerWebLogin = vi.fn()
            .mockResolvedValueOnce({
                sourceId: 'soundcloud',
                status: 'failed' as const,
                hasCookie: false,
                updatedAt: null,
                errorCode: 'no_browser_available',
                browserPackage: null,
                url: 'https://secure.soundcloud.com/authorize?client_id=test&state=recover',
            })
            .mockResolvedValueOnce(undefined);

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin,
                }),
            );
        });

        const primaryBtn = document.body.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        const fallbackBox = document.body.querySelector('[data-testid="android-dialog-embedded-webview-fallback"]');
        const fallbackBtn = document.body.querySelector('[data-testid="android-dialog-embedded-webview-btn-soundcloud"]') as HTMLButtonElement | null;

        expect(primaryBtn).not.toBeNull();
        expect(fallbackBox).not.toBeNull();
        expect(fallbackBtn).not.toBeNull();

        // Clicking primary CTA triggers browser-locked Custom Tabs OAuth without preferEmbeddedWebView.
        await act(async () => {
            primaryBtn?.click();
            await Promise.resolve();
        });
        expect(onTriggerWebLogin).toHaveBeenNthCalledWith(1, 'soundcloud');
        expect(onClose).not.toHaveBeenCalled();

        // Actionable no-browser recovery panel with Copy Authorization Link button must appear.
        const recoveryPanel = document.body.querySelector('[data-testid="android-dialog-no-browser-recovery"]');
        const copyBtn = document.body.querySelector('[data-testid="android-dialog-copy-recovery-url-btn"]');
        expect(recoveryPanel).not.toBeNull();
        expect(copyBtn).not.toBeNull();

        // Clicking explicit WebView fallback passes preferEmbeddedWebView: true.
        await act(async () => {
            fallbackBtn?.click();
            await Promise.resolve();
        });
        expect(onTriggerWebLogin).toHaveBeenNthCalledWith(2, 'soundcloud', { preferEmbeddedWebView: true });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('surfaces an explicit OAuth Client ID not configured notice instead of silently falling back to embedded WebView', async () => {
        const onClose = vi.fn();
        const onTriggerWebLogin = vi.fn()
            .mockResolvedValueOnce({
                sourceId: 'soundcloud',
                status: 'failed' as const,
                hasCookie: false,
                updatedAt: null,
                errorCode: 'not_configured',
                browserPackage: null,
            })
            .mockResolvedValueOnce(undefined);

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin,
                }),
            );
        });

        const primaryBtn = document.body.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            primaryBtn?.click();
            await Promise.resolve();
        });

        expect(onTriggerWebLogin).toHaveBeenNthCalledWith(1, 'soundcloud');
        expect(onClose).not.toHaveBeenCalled();

        const notConfiguredBanner = document.body.querySelector('[data-testid="android-dialog-oauth-not-configured"]');
        expect(notConfiguredBanner).not.toBeNull();
        expect(notConfiguredBanner?.textContent).toContain('FOLIA_SOUNDCLOUD_OAUTH_CLIENT_ID');
        expect(document.body.querySelector('[data-testid="android-dialog-copy-recovery-url-btn"]')).toBeNull();
        expect(document.body.querySelector('[data-testid="android-dialog-no-browser-recovery"]')).toBeNull();

        // Explicit WebView fallback remains directly accessible when user chooses it.
        const fallbackBtn = document.body.querySelector('[data-testid="android-dialog-embedded-webview-btn-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            fallbackBtn?.click();
            await Promise.resolve();
        });
        expect(onTriggerWebLogin).toHaveBeenNthCalledWith(2, 'soundcloud', { preferEmbeddedWebView: true });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps non-SoundCloud providers on standard built-in WebView layout without SoundCloud fallback section', async () => {
        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'bandcamp',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                }),
            );
        });

        expect(document.body.querySelector('[data-testid="android-dialog-weblogin-btn-bandcamp"]')).not.toBeNull();
        expect(document.body.querySelector('[data-testid="android-dialog-embedded-webview-fallback"]')).toBeNull();
        expect(document.body.querySelector('[data-testid="android-dialog-fallback-disclosure"]')).toBeNull();
    });

    it('collapses SoundCloud secondary fallbacks by default, toggles via summary, and auto-expands on browser recovery', async () => {
        const onClose = vi.fn();
        const onTriggerWebLogin = vi.fn().mockResolvedValueOnce({
            sourceId: 'soundcloud',
            status: 'failed' as const,
            hasCookie: false,
            updatedAt: null,
            errorCode: 'no_browser_available',
            browserPackage: null,
            url: 'https://secure.soundcloud.com/authorize?client_id=test&state=expand',
        });

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin,
                }),
            );
        });

        const disclosure = document.body.querySelector('[data-testid="android-dialog-fallback-disclosure"]') as HTMLDetailsElement | null;
        const summary = document.body.querySelector('[data-testid="android-dialog-fallback-summary"]') as HTMLElement | null;
        expect(disclosure).not.toBeNull();
        expect(summary).not.toBeNull();
        expect(disclosure?.open).toBe(false);

        // Clicking summary toggles open -> true and back to false.
        await act(async () => {
            summary?.click();
        });
        expect(disclosure?.open).toBe(true);

        await act(async () => {
            summary?.click();
        });
        expect(disclosure?.open).toBe(false);

        // Triggering no_browser_available recovery auto-expands the secondary disclosure panel.
        const primaryBtn = document.body.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            primaryBtn?.click();
            await Promise.resolve();
        });
        expect(document.body.querySelector('[data-testid="android-dialog-no-browser-recovery"]')).not.toBeNull();
        expect(disclosure?.open).toBe(true);
    });

    it('auto-closes and clears recovery state when matching ANDROID_SOURCE_AUTH_REFRESHED_EVENT arrives', async () => {
        const onClose = vi.fn();
        const onClearBrowserRecovery = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin: vi.fn(),
                    initialBrowserRecovery: {
                        errorCode: 'no_browser_available',
                        url: 'https://secure.soundcloud.com/authorize?client_id=test&state=async-ok',
                    },
                    onClearBrowserRecovery,
                }),
            );
        });

        expect(document.body.querySelector('[data-testid="android-dialog-no-browser-recovery"]')).not.toBeNull();

        // Ignore mismatched provider or unauthenticated refresh events.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: { sourceId: 'bandcamp', authenticated: true, seq: 90 },
            }));
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: { sourceId: 'soundcloud', authenticated: false, seq: 91 },
            }));
        });
        expect(onClose).not.toHaveBeenCalled();

        // Matching authenticated refresh event clears recovery state and closes dialog.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: { sourceId: 'soundcloud', authenticated: true, seq: 92 },
            }));
        });
        expect(onClearBrowserRecovery).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('displays localized error feedback for non-no_browser_available OAuth failures without closing', async () => {
        const onClose = vi.fn();
        const onTriggerWebLogin = vi.fn().mockResolvedValueOnce({
            sourceId: 'soundcloud',
            status: 'failed' as const,
            hasCookie: false,
            updatedAt: null,
            errorCode: 'token_exchange_failed',
            errorMessage: 'SoundCloud token exchange failed (500)',
            browserPackage: null,
            url: null,
        });

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin,
                }),
            );
        });

        const primaryBtn = document.body.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            primaryBtn?.click();
            await Promise.resolve();
        });

        expect(onClose).not.toHaveBeenCalled();
        expect(document.body.querySelector('[data-testid="android-dialog-no-browser-recovery"]')).toBeNull();
        const errorBox = document.body.querySelector('[data-testid="android-dialog-oauth-error"]');
        expect(errorBox).not.toBeNull();
        expect(errorBox?.textContent?.trim().length).toBeGreaterThan(0);
    });

    const setInputValue = (input: HTMLInputElement, value: string) => {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        descriptor?.set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    it('exposes accurate toggle label/pressed state, error ARIA linkage, and live regions across form interactions', async () => {
        const failingAccount = {
            submitFormLogin: vi.fn(async () => ({ outcome: 'refresh-failed' })),
        } as unknown as LibraryAccountController;
        vi.spyOn(clipboard, 'copyText').mockResolvedValue(undefined);
        vi.spyOn(clipboard, 'readText').mockResolvedValue('');

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: failingAccount,
                    isDaylight: false,
                    onClose: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    initialBrowserRecovery: {
                        errorCode: 'no_browser_available',
                        url: 'https://secure.soundcloud.com/authorize?client_id=test',
                    },
                }),
            );
        });

        // 1. Cookie visibility toggle button: accurate aria-label, aria-pressed, and aria-hidden icon.
        const cookieInput = document.body.querySelector('input[type="password"]') as HTMLInputElement | null;
        const toggleBtn = cookieInput?.parentElement?.querySelector('button[type="button"]') as HTMLButtonElement | null;
        expect(cookieInput).not.toBeNull();
        expect(toggleBtn).not.toBeNull();
        expect(toggleBtn?.getAttribute('aria-label')).toBe(i18n.t('android.cookieDialog.showCookie'));
        expect(toggleBtn?.getAttribute('aria-label')).not.toBe(i18n.t('android.cookieDialog.title'));
        expect(toggleBtn?.getAttribute('aria-pressed')).toBe('false');
        expect(toggleBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        await act(async () => {
            toggleBtn?.click();
        });
        expect(cookieInput?.type).toBe('text');
        expect(toggleBtn?.getAttribute('aria-label')).toBe(i18n.t('android.cookieDialog.hideCookie'));
        expect(toggleBtn?.getAttribute('aria-pressed')).toBe('true');
        expect(toggleBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        // 2. Live regions for no-browser recovery alert, recovery copy feedback, and clipboard feedback.
        const recoveryPanel = document.body.querySelector('[data-testid="android-dialog-no-browser-recovery"]');
        expect(recoveryPanel?.getAttribute('role')).toBe('alert');

        const recoveryFeedback = document.body.querySelector('[data-testid="android-dialog-copy-recovery-feedback"]');
        expect(recoveryFeedback?.getAttribute('role')).toBe('status');
        expect(recoveryFeedback?.getAttribute('aria-live')).toBe('polite');
        expect(recoveryFeedback?.getAttribute('aria-atomic')).toBe('true');
        expect(recoveryFeedback?.className).toContain('sr-only');

        const copyRecoveryBtn = document.body.querySelector('[data-testid="android-dialog-copy-recovery-url-btn"]') as HTMLButtonElement | null;
        await act(async () => {
            copyRecoveryBtn?.click();
            await Promise.resolve();
        });
        expect(recoveryFeedback?.textContent).toBe(i18n.t('android.cookieDialog.noBrowserCopied'));
        expect(recoveryFeedback?.className).not.toContain('sr-only');

        const clipboardFeedback = document.body.querySelector('[data-testid="android-dialog-clipboard-feedback"]');
        expect(clipboardFeedback?.getAttribute('role')).toBe('status');
        expect(clipboardFeedback?.getAttribute('aria-live')).toBe('polite');
        expect(clipboardFeedback?.getAttribute('aria-atomic')).toBe('true');
        expect(clipboardFeedback?.className).toContain('sr-only');

        const clipboardBtn = document.body.querySelector('[data-testid="android-dialog-clipboard-btn"]') as HTMLButtonElement | null;
        await act(async () => {
            clipboardBtn?.click();
            await Promise.resolve();
        });
        expect(clipboardFeedback?.textContent).toBe(i18n.t('android.cookieDialog.clipboardEmpty'));
        expect(clipboardFeedback?.className).not.toContain('sr-only');

        // 3. Verify link input: aria-invalid / aria-describedby / role="alert" lifecycle.
        const verifyInput = document.body.querySelector('[data-testid="android-dialog-verify-link-input"]') as HTMLInputElement | null;
        const openVerifyBtn = document.body.querySelector('[data-testid="android-dialog-open-verify-link-soundcloud"]') as HTMLButtonElement | null;
        expect(verifyInput?.getAttribute('aria-invalid')).toBeNull();
        expect(verifyInput?.getAttribute('aria-describedby')).toBeNull();

        await act(async () => {
            setInputValue(verifyInput!, 'not-a-valid-link');
        });
        await act(async () => {
            openVerifyBtn?.click();
        });
        const verifyErrorId = verifyInput?.getAttribute('aria-describedby');
        expect(verifyInput?.getAttribute('aria-invalid')).toBe('true');
        expect(verifyErrorId).toBeTruthy();
        const verifyErrorEl = verifyErrorId ? document.getElementById(verifyErrorId) : null;
        expect(verifyErrorEl?.getAttribute('role')).toBe('alert');

        await act(async () => {
            setInputValue(verifyInput!, 'https://soundcloud.com/verify');
        });
        expect(verifyInput?.getAttribute('aria-invalid')).toBeNull();
        expect(verifyInput?.getAttribute('aria-describedby')).toBeNull();
        expect(verifyErrorId ? document.getElementById(verifyErrorId) : null).toBeNull();

        // 4. Cookie input: aria-invalid / aria-describedby / role="alert" lifecycle.
        expect(cookieInput?.getAttribute('aria-invalid')).toBeNull();
        expect(cookieInput?.getAttribute('aria-describedby')).toBeNull();

        await act(async () => {
            setInputValue(cookieInput!, 'oauth_token=bad');
        });
        const form = cookieInput?.closest('form');
        await act(async () => {
            form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            await Promise.resolve();
        });
        const cookieErrorId = cookieInput?.getAttribute('aria-describedby');
        expect(cookieInput?.getAttribute('aria-invalid')).toBe('true');
        expect(cookieErrorId).toBeTruthy();
        const cookieErrorEl = cookieErrorId ? document.getElementById(cookieErrorId) : null;
        expect(cookieErrorEl?.getAttribute('role')).toBe('alert');

        await act(async () => {
            setInputValue(cookieInput!, 'oauth_token=updated');
        });
        expect(cookieInput?.getAttribute('aria-invalid')).toBeNull();
        expect(cookieInput?.getAttribute('aria-describedby')).toBeNull();
        expect(cookieErrorId ? document.getElementById(cookieErrorId) : null).toBeNull();
    });

    it('applies high-contrast semantic warning classes in daylight mode without low-contrast light amber text', async () => {
        const failingAccount = {
            submitFormLogin: vi.fn(async () => ({ outcome: 'refresh-failed' })),
        } as unknown as LibraryAccountController;
        vi.spyOn(clipboard, 'copyText').mockResolvedValue(undefined);

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: failingAccount,
                    isDaylight: true,
                    onClose: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    initialBrowserRecovery: {
                        errorCode: 'no_browser_available',
                        url: 'https://secure.soundcloud.com/authorize?client_id=test',
                    },
                }),
            );
        });

        // Trigger recovery copy feedback, verify link error, and cookie error in daylight mode.
        const copyRecoveryBtn = document.body.querySelector('[data-testid="android-dialog-copy-recovery-url-btn"]') as HTMLButtonElement | null;
        await act(async () => {
            copyRecoveryBtn?.click();
            await Promise.resolve();
        });

        const verifyInput = document.body.querySelector('[data-testid="android-dialog-verify-link-input"]') as HTMLInputElement | null;
        const openVerifyBtn = document.body.querySelector('[data-testid="android-dialog-open-verify-link-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            setInputValue(verifyInput!, 'invalid-url');
        });
        await act(async () => {
            openVerifyBtn?.click();
        });

        const cookieInput = document.body.querySelector('input[type="password"]') as HTMLInputElement | null;
        await act(async () => {
            setInputValue(cookieInput!, 'bad_cookie');
        });
        await act(async () => {
            cookieInput?.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            await Promise.resolve();
        });

        const recoveryPanel = document.body.querySelector('[data-testid="android-dialog-no-browser-recovery"]') as HTMLElement | null;
        const recoveryFeedback = document.body.querySelector('[data-testid="android-dialog-copy-recovery-feedback"]') as HTMLElement | null;
        const fallbackBox = document.body.querySelector('[data-testid="android-dialog-embedded-webview-fallback"]') as HTMLElement | null;
        const verifyErrorId = verifyInput?.getAttribute('aria-describedby');
        const verifyErrorEl = verifyErrorId ? document.getElementById(verifyErrorId) : null;
        const cookieErrorId = cookieInput?.getAttribute('aria-describedby');
        const cookieErrorEl = cookieErrorId ? document.getElementById(cookieErrorId) : null;

        const dialogRoot = document.body.querySelector('[data-testid="android-cookie-login-dialog"]') as HTMLElement | null;
        expect(dialogRoot).not.toBeNull();
        expect(dialogRoot?.className).toContain('android-surface-tokens');
        expect(dialogRoot?.className).toContain('is-daylight');
        expect(recoveryPanel?.className).toContain('android-warning-banner');
        expect(copyRecoveryBtn?.className).toContain('android-dialog-secondary-btn');
        expect(recoveryFeedback?.className).toContain('android-warning-text');
        expect(fallbackBox?.className).toContain('android-warning-banner');
        expect(fallbackBox?.querySelector('div')?.className).toContain('android-warning-text');
        expect(verifyErrorEl?.className).toContain('android-warning-text');
        expect(cookieErrorEl?.className).toContain('android-warning-banner');
        expect(dialogRoot?.innerHTML ?? '').not.toMatch(/text-amber-(100|200|300|400)/);
    });

    it('renders initialLoginError in the oauth error banner and clears it on retry or ANDROID_SOURCE_AUTH_REFRESHED_EVENT without duplicating alerts', async () => {
        const onClose = vi.fn();
        const onClearLoginError = vi.fn();
        const onTriggerWebLogin = vi.fn().mockResolvedValueOnce({
            sourceId: 'soundcloud',
            status: 'failed' as const,
            hasCookie: false,
            updatedAt: null,
            errorCode: 'token_exchange_failed',
            url: null,
        });

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin,
                    initialLoginError: i18n.t('android.cookieDialog.oauthTokenExchangeFailed', { provider: 'SoundCloud' }),
                    onClearLoginError,
                }),
            );
        });

        const initialAlerts = document.body.querySelectorAll('[data-testid="android-dialog-oauth-error"]');
        expect(initialAlerts).toHaveLength(1);
        expect(initialAlerts[0]?.getAttribute('role')).toBe('alert');
        expect(initialAlerts[0]?.textContent).toBe(
            i18n.t('android.cookieDialog.oauthTokenExchangeFailed', { provider: 'SoundCloud' }),
        );

        // Retrying clears parent initialLoginError and keeps a single alert banner on repeat failure.
        const primaryBtn = document.body.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            primaryBtn?.click();
            await Promise.resolve();
        });
        expect(onClearLoginError).toHaveBeenCalledTimes(1);
        expect(document.body.querySelectorAll('[data-testid="android-dialog-oauth-error"]')).toHaveLength(1);

        // Matching auth refresh event clears login error and closes the dialog.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: { sourceId: 'soundcloud', authenticated: true, verified: true, readOutcome: 'read', seq: 105 },
            }));
        });
        expect(onClearLoginError).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps dialog open and renders oauth error banner when ANDROID_SOURCE_AUTH_REFRESHED_EVENT reports verified: false', async () => {
        const onClose = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin: vi.fn(),
                }),
            );
        });

        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: {
                    sourceId: 'soundcloud',
                    authenticated: false,
                    verified: false,
                    readOutcome: 'nobody',
                    seq: 120,
                },
            }));
        });

        expect(onClose).not.toHaveBeenCalled();
        const errorBanner = document.body.querySelector('[data-testid="android-dialog-oauth-error"]');
        expect(errorBanner).not.toBeNull();
        expect(errorBanner?.getAttribute('role')).toBe('alert');
        expect(errorBanner?.textContent).toBe(
            i18n.t('android.streaming.webLoginFailed', { provider: 'SoundCloud' }),
        );
    });

    it('does not render web login error banner when ANDROID_SOURCE_AUTH_REFRESHED_EVENT reports background expiry', async () => {
        const onClose = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'soundcloud',
                    account: fakeAccount,
                    isDaylight: false,
                    onClose,
                    onTriggerWebLogin: vi.fn(),
                }),
            );
        });

        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: {
                    sourceId: 'soundcloud',
                    authenticated: false,
                    reason: 'expired',
                    readOutcome: 'ran out',
                    seq: 121,
                },
            }));
        });

        expect(onClose).not.toHaveBeenCalled();
        expect(document.body.querySelector('[data-testid="android-dialog-oauth-error"]')).toBeNull();
    });
});
