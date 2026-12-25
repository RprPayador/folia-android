// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidCookieLoginDialog } from '@/components/android/AndroidCookieLoginDialog';
import { useAndroidNativeBridge } from '@/hooks/useAndroidNativeBridge';
import type { LibraryAccountController } from '@/library/core/account/account.contract';
import { omni } from '@/services/onlineMusic/omni';
import { PlayerState } from '@/types';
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
        const readAccountSpy = vi.spyOn(omni, 'readAccount').mockResolvedValue({
            kind: 'signed-in',
        } as unknown as Awaited<ReturnType<typeof omni.readAccount>>);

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
            expect(refreshedEvents).toEqual([retainedEvent]);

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
            expect(refreshedEvents).toEqual([retainedEvent, nextEvent]);
        } finally {
            window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);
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

        const primaryBtn = container.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        const fallbackBox = container.querySelector('[data-testid="android-dialog-embedded-webview-fallback"]');
        const fallbackBtn = container.querySelector('[data-testid="android-dialog-embedded-webview-btn-soundcloud"]') as HTMLButtonElement | null;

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
        const recoveryPanel = container.querySelector('[data-testid="android-dialog-no-browser-recovery"]');
        const copyBtn = container.querySelector('[data-testid="android-dialog-copy-recovery-url-btn"]');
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

        expect(container.querySelector('[data-testid="android-dialog-weblogin-btn-bandcamp"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="android-dialog-embedded-webview-fallback"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-dialog-fallback-disclosure"]')).toBeNull();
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

        const disclosure = container.querySelector('[data-testid="android-dialog-fallback-disclosure"]') as HTMLDetailsElement | null;
        const summary = container.querySelector('[data-testid="android-dialog-fallback-summary"]') as HTMLElement | null;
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
        const primaryBtn = container.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            primaryBtn?.click();
            await Promise.resolve();
        });
        expect(container.querySelector('[data-testid="android-dialog-no-browser-recovery"]')).not.toBeNull();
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

        expect(container.querySelector('[data-testid="android-dialog-no-browser-recovery"]')).not.toBeNull();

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

        const primaryBtn = container.querySelector('[data-testid="android-dialog-weblogin-btn-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            primaryBtn?.click();
            await Promise.resolve();
        });

        expect(onClose).not.toHaveBeenCalled();
        expect(container.querySelector('[data-testid="android-dialog-no-browser-recovery"]')).toBeNull();
        const errorBox = container.querySelector('[data-testid="android-dialog-oauth-error"]');
        expect(errorBox).not.toBeNull();
        expect(errorBox?.textContent?.trim().length).toBeGreaterThan(0);
    });
});
