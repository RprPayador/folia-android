// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceErrorCode, FoliumSourceErrorDetails, FoliumSourcePageStore } from '@folia/folium';
import {
    createSource as createBandcampSource,
    disposeSource as disposeBandcampSource,
} from '../../../sources/bandcamp/core';
import { resetBandcampRuntimeCache } from '../../../sources/bandcamp/core/bandcampProvider';
import type { BandcampSourceEnv, BandcampTransport, BandcampWebLoginResult } from '../../../sources/bandcamp/core/bandcampEnv';
import {
    createSource as createSoundCloudSource,
    disposeSource as disposeSoundCloudSource,
} from '../../../sources/soundcloud/core';
import { resetSoundCloudRuntimeCache } from '../../../sources/soundcloud/core/soundcloudProvider';
import type { SoundCloudSourceEnv, SoundCloudTransport, SoundCloudWebLoginResult } from '../../../sources/soundcloud/core/soundcloudEnv';
import { AndroidHomeSurface } from '@/components/android/AndroidHomeSurface';
import { useAndroidUiStore } from '@/components/android/androidUiStore';
import i18n from '@/i18n/config';
import type { LibraryAccountController } from '@/library/core/account/account.contract';
import type { LibraryHomeResources } from '@/library/core/home/homeModel.contract';
import { omni } from '@/services/onlineMusic/omni';
import type { AccountReadOutcome } from '@/services/onlineMusic/account/accountRead';
import { setStatusMessage, useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { ANDROID_SOURCE_AUTH_REFRESHED_EVENT } from '@/utils/androidRuntime';

// Verifies structured login failure propagation from SoundCloud/Bandcamp providers and Home recovery dialog flows.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const streamingFeedsRefreshMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/components/android/AndroidHomeSections', () => ({
    AndroidFoliaPlaylistsView: () => null,
    AndroidLocalLibraryView: () => null,
    AndroidStreamingSectionList: (props: {
        onTriggerWebLogin?: (providerId: string) => void;
    }) => React.createElement(
        'div',
        { 'data-testid': 'mock-streaming-sections' },
        React.createElement(
            'button',
            {
                type: 'button',
                'data-testid': 'mock-home-weblogin-soundcloud',
                onClick: () => props.onTriggerWebLogin?.('soundcloud'),
            },
            'SoundCloud Login',
        ),
        React.createElement(
            'button',
            {
                type: 'button',
                'data-testid': 'mock-home-weblogin-bandcamp',
                onClick: () => props.onTriggerWebLogin?.('bandcamp'),
            },
            'Bandcamp Login',
        ),
    ),
}));

vi.mock('../../../src/components/android/useAndroidStreamingFeeds', () => ({
    useAndroidStreamingFeeds: () => ({
        playlistSections: [],
        albumSections: [],
        recommendedSections: [],
        isLoadingAny: false,
        refresh: streamingFeedsRefreshMock,
        refreshProvider: vi.fn(),
        loadMoreExploreSection: vi.fn(),
        loadMoreProviderAlbums: vi.fn(),
    }),
}));

const createMemoryPageStore = (): FoliumSourcePageStore => {
    const store = new Map<string, string>();
    return {
        get: key => store.get(key) ?? null,
        set: (key, value) => {
            if (value === null) {
                store.delete(key);
            } else {
                store.set(key, value);
            }
        },
        keys: () => Array.from(store.keys()),
    };
};

const createProviderEnvBase = (modId: string) => ({
    modId,
    text: (key: string) => ({ key, fallback: key }),
    translate: (key: string) => key,
    error: (code: FoliumSourceErrorCode, message: string, details?: FoliumSourceErrorDetails) => (
        Object.assign(new Error(message), { code, details })
    ),
    isPureMusicText: () => false,
    pageStore: () => createMemoryPageStore(),
});

describe('Provider openLoginPage structured FoliumSourceLoginFailure propagation', () => {
    afterEach(() => {
        disposeSoundCloudSource();
        resetSoundCloudRuntimeCache();
        disposeBandcampSource();
        resetBandcampRuntimeCache();
        vi.restoreAllMocks();
    });

    const runSoundCloudLogin = async (webLoginResult: SoundCloudWebLoginResult) => {
        const transport: SoundCloudTransport = {
            request: vi.fn(),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => webLoginResult),
        };
        const env: SoundCloudSourceEnv = {
            ...createProviderEnvBase('soundcloud'),
            transport,
        };
        const source = createSoundCloudSource(env);
        const auth = source.capabilities['auth@1']!;
        const key = await auth.startLogin!();
        await auth.openLoginPage!(key);
        return await auth.checkLogin!(key);
    };

    const runBandcampLogin = async (webLoginResult: BandcampWebLoginResult) => {
        const transport: BandcampTransport = {
            request: vi.fn(),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => webLoginResult),
        };
        const env: BandcampSourceEnv = {
            ...createProviderEnvBase('bandcamp'),
            transport,
        };
        const source = createBandcampSource(env);
        const auth = source.capabilities['auth@1']!;
        const key = await auth.startLogin!();
        await auth.openLoginPage!(key);
        return await auth.checkLogin!(key);
    };

    it('preserves structured failure code, case, and safe message in soundcloudProvider.openLoginPage', async () => {
        const tokenState = await runSoundCloudLogin({
            status: 'failed',
            hasCookie: false,
            updatedAt: null,
            errorCode: 'token_exchange_failed',
            errorMessage: 'SoundCloud token exchange failed (500)',
        });
        expect(tokenState).toEqual({
            state: 'error',
            message: 'SoundCloud token exchange failed (500)',
            failure: {
                case: 'unreachable',
                code: 'token_exchange_failed',
                message: 'SoundCloud token exchange failed (500)',
            },
        });

        const noBrowserState = await runSoundCloudLogin({
            status: 'failed',
            hasCookie: false,
            updatedAt: null,
            errorCode: 'no_browser_available',
            errorMessage: 'No browser available',
        });
        expect(noBrowserState).toEqual({
            state: 'error',
            message: 'No browser available',
            failure: {
                case: 'no-browser',
                code: 'no_browser_available',
                message: 'No browser available',
            },
        });
    });

    it('preserves structured failure code, case, and strips sensitive tokens in bandcampProvider.openLoginPage', async () => {
        const webviewState = await runBandcampLogin({
            status: 'failed',
            hasCookie: false,
            updatedAt: null,
            errorCode: 'webview_failed',
            errorMessage: 'WebView render process gone',
        });
        expect(webviewState).toEqual({
            state: 'error',
            message: 'WebView render process gone',
            failure: {
                case: 'unknown',
                code: 'webview_failed',
                message: 'WebView render process gone',
            },
        });

        const leakedState = await runBandcampLogin({
            status: 'failed',
            hasCookie: false,
            updatedAt: null,
            errorCode: 'native_bridge_error',
            errorMessage: 'Failed with identity=secret_cookie_value and Bearer abc123',
        });
        expect(leakedState).toEqual({
            state: 'error',
            message: 'Bandcamp web login did not complete',
            failure: {
                case: 'unknown',
                code: 'native_bridge_error',
            },
        });
    });
});

describe('AndroidHomeSurface login failure recovery flows', () => {
    const originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;
    let container: HTMLDivElement;
    let root: Root;

    const accountSnapshot = {
        activeProviderId: 'soundcloud',
        providers: [
            { providerId: 'soundcloud', user: null, status: 'signed-out', isLoading: false },
            { providerId: 'bandcamp', user: null, status: 'signed-out', isLoading: false },
        ],
    };

    const fakeAccount: LibraryAccountController = {
        getSnapshot: () => accountSnapshot,
        subscribe: () => () => undefined,
        selectProvider: vi.fn(),
        refresh: vi.fn(async () => undefined),
        logout: vi.fn(async () => undefined),
        submitFormLogin: vi.fn(async () => ({ outcome: 'signed-in' as const })),
    } as unknown as LibraryAccountController;

    const actionsSnapshot = {
        canRefresh: true,
        isRefreshing: false,
        refresh: vi.fn(),
    };

    const fakeHomeResources: LibraryHomeResources = {
        actions: {
            getSnapshot: () => actionsSnapshot,
            subscribe: () => () => undefined,
        },
    } as unknown as LibraryHomeResources;

    const mountNativeHome = async (openSourceWebLoginMock: ReturnType<typeof vi.fn>) => {
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: {
                    openSourceWebLogin: openSourceWebLoginMock,
                },
            },
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidHomeSurface, {
                    account: fakeAccount,
                    homeResources: fakeHomeResources,
                    user: null,
                    playlists: [],
                    localSongs: [],
                    localPlaylists: [],
                    onRefreshLocalPlaylists: vi.fn(),
                    onRefreshLocalSongs: vi.fn(),
                    onPlaySong: vi.fn(),
                    onBackToPlayer: vi.fn(),
                    onRefreshUser: vi.fn(),
                }),
            );
            await Promise.resolve();
        });
    };

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        streamingFeedsRefreshMock.mockReset();
        setStatusMessage(null);
        useAndroidUiStore.setState({
            activeSection: 'streaming',
            isCookieDialogOpen: false,
            cookieDialogProviderId: null,
            selectedStreamingSources: ['soundcloud', 'bandcamp'],
        });
        vi.spyOn(omni, 'getProviderLabel').mockImplementation((id: string) => (
            id === 'soundcloud' ? 'SoundCloud' : 'Bandcamp'
        ));
        vi.spyOn(omni, 'getLoginForm').mockReturnValue(null);
        vi.spyOn(omni, 'confirmsLoginInBrowser').mockReturnValue(true);
        vi.spyOn(omni, 'getProviderCapabilities').mockReturnValue({ playlists: true } as ReturnType<typeof omni.getProviderCapabilities>);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
        setStatusMessage(null);
        vi.restoreAllMocks();
    });

    it('surfaces SoundCloud token_exchange_failed from home card with status toast and recovery dialog', async () => {
        const openSourceWebLogin = vi.fn().mockResolvedValue({
            sourceId: 'soundcloud',
            status: 'failed',
            hasCookie: false,
            updatedAt: null,
            errorCode: 'token_exchange_failed',
            url: null,
        });
        await mountNativeHome(openSourceWebLogin);

        const homeBtn = document.body.querySelector('[data-testid="mock-home-weblogin-soundcloud"]') as HTMLButtonElement | null;
        expect(homeBtn).not.toBeNull();

        await act(async () => {
            homeBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });

        const expectedText = i18n.t('android.cookieDialog.oauthTokenExchangeFailed', { provider: 'SoundCloud' });
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: expectedText,
        });
        const dialog = document.body.querySelector('[data-testid="android-cookie-login-dialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('data-provider-id')).toBe('soundcloud');

        const errorBanner = document.body.querySelector('[data-testid="android-dialog-oauth-error"]');
        expect(errorBanner).not.toBeNull();
        expect(errorBanner?.getAttribute('role')).toBe('alert');
        expect(errorBanner?.textContent).toBe(expectedText);
    });

    it('surfaces Bandcamp checkLogin error with status toast and re-opens recovery dialog with manual Cookie fallback', async () => {
        const openSourceWebLogin = vi.fn();
        vi.spyOn(omni, 'startLogin').mockResolvedValue({ key: 'bc_login_1', imageUrl: '' });
        vi.spyOn(omni, 'openLoginPage').mockResolvedValue(undefined);
        vi.spyOn(omni, 'checkLogin').mockResolvedValue({
            state: 'error',
            message: 'WebView failed',
            failure: { case: 'unknown', code: 'webview_failed' },
        });
        await mountNativeHome(openSourceWebLogin);

        const homeBtn = document.body.querySelector('[data-testid="mock-home-weblogin-bandcamp"]') as HTMLButtonElement | null;
        expect(homeBtn).not.toBeNull();

        await act(async () => {
            homeBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });

        const expectedText = i18n.t('android.streaming.webLoginFailed', { provider: 'Bandcamp' });
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: expectedText,
        });
        const dialog = document.body.querySelector('[data-testid="android-cookie-login-dialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('data-provider-id')).toBe('bandcamp');

        const errorBanner = document.body.querySelector('[data-testid="android-dialog-oauth-error"]');
        expect(errorBanner).not.toBeNull();
        expect(errorBanner?.textContent).toBe(expectedText);
        expect(document.body.querySelector('[data-testid="android-dialog-weblogin-btn-bandcamp"]')).not.toBeNull();
        expect(document.body.querySelector('input[type="password"]')).not.toBeNull();
    });

    it('stays silent without error toast or dialog when SoundCloud is cancelled or Bandcamp returns expired', async () => {
        const openSourceWebLogin = vi.fn().mockResolvedValue({
            sourceId: 'soundcloud',
            status: 'cancelled',
            hasCookie: false,
            updatedAt: null,
        });
        vi.spyOn(omni, 'startLogin').mockResolvedValue({ key: 'bc_login_2', imageUrl: '' });
        vi.spyOn(omni, 'openLoginPage').mockResolvedValue(undefined);
        vi.spyOn(omni, 'checkLogin').mockResolvedValue({
            state: 'expired',
            failure: { case: 'browser-closed-early' },
        });
        await mountNativeHome(openSourceWebLogin);

        const scBtn = document.body.querySelector('[data-testid="mock-home-weblogin-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            scBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toBeNull();
        expect(document.body.querySelector('[data-testid="android-cookie-login-dialog"]')).toBeNull();

        const bcBtn = document.body.querySelector('[data-testid="mock-home-weblogin-bandcamp"]') as HTMLButtonElement | null;
        await act(async () => {
            bcBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toBeNull();
        expect(document.body.querySelector('[data-testid="android-cookie-login-dialog"]')).toBeNull();
    });

    it.each<AccountReadOutcome>(['unknown', 'nobody', 'ran out', 'not read'])(
        'rejects SoundCloud and Bandcamp login success when omni.readAccount returns %s',
        async outcome => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const openSourceWebLogin = vi.fn().mockResolvedValue({
                sourceId: 'soundcloud',
                status: 'authenticated',
                hasCookie: true,
                updatedAt: Date.now(),
            });
            vi.spyOn(omni, 'startLogin').mockResolvedValue({ key: `bc_${outcome}`, imageUrl: '' });
            vi.spyOn(omni, 'openLoginPage').mockResolvedValue(undefined);
            vi.spyOn(omni, 'checkLogin').mockResolvedValue({ state: 'confirmed' });
            vi.spyOn(omni, 'readAccount').mockResolvedValue(outcome);
            await mountNativeHome(openSourceWebLogin);

            // SoundCloud branch
            const scBtn = document.body.querySelector('[data-testid="mock-home-weblogin-soundcloud"]') as HTMLButtonElement | null;
            await act(async () => {
                scBtn?.click();
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(streamingFeedsRefreshMock).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toMatchObject({
                type: 'error',
                text: i18n.t('android.cookieDialog.oauthFailed', { provider: 'SoundCloud' }),
            });
            expect(document.body.querySelector('[data-testid="android-cookie-login-dialog"]')?.getAttribute('data-provider-id')).toBe('soundcloud');
            expect(document.body.querySelector('[data-testid="android-dialog-oauth-error"]')).not.toBeNull();

            // Close dialog & reset status before testing Bandcamp branch
            await act(async () => {
                useAndroidUiStore.getState().setCookieDialogOpen(false);
                setStatusMessage(null);
            });

            const bcBtn = document.body.querySelector('[data-testid="mock-home-weblogin-bandcamp"]') as HTMLButtonElement | null;
            await act(async () => {
                bcBtn?.click();
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(streamingFeedsRefreshMock).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toMatchObject({
                type: 'error',
                text: i18n.t('android.streaming.webLoginFailed', { provider: 'Bandcamp' }),
            });
            expect(document.body.querySelector('[data-testid="android-cookie-login-dialog"]')?.getAttribute('data-provider-id')).toBe('bandcamp');
            expect(document.body.querySelector('[data-testid="android-dialog-oauth-error"]')).not.toBeNull();
            warnSpy.mockRestore();
        },
    );

    it('refreshes feeds and announces success only when omni.readAccount returns read, and handles verified/unverified bridge events', async () => {
        const openSourceWebLogin = vi.fn().mockResolvedValue({
            sourceId: 'soundcloud',
            status: 'authenticated',
            hasCookie: true,
            updatedAt: Date.now(),
        });
        vi.spyOn(omni, 'startLogin').mockResolvedValue({ key: 'bc_ok', imageUrl: '' });
        vi.spyOn(omni, 'openLoginPage').mockResolvedValue(undefined);
        vi.spyOn(omni, 'checkLogin').mockResolvedValue({ state: 'confirmed' });
        vi.spyOn(omni, 'readAccount').mockResolvedValue('read');
        await mountNativeHome(openSourceWebLogin);

        const scBtn = document.body.querySelector('[data-testid="mock-home-weblogin-soundcloud"]') as HTMLButtonElement | null;
        await act(async () => {
            scBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(streamingFeedsRefreshMock).toHaveBeenCalledTimes(1);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'success',
            text: i18n.t('android.streaming.webLoginSucceeded', { provider: 'SoundCloud' }),
        });

        const bcBtn = document.body.querySelector('[data-testid="mock-home-weblogin-bandcamp"]') as HTMLButtonElement | null;
        await act(async () => {
            bcBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(streamingFeedsRefreshMock).toHaveBeenCalledTimes(2);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'success',
            text: i18n.t('android.streaming.webLoginSucceeded', { provider: 'Bandcamp' }),
        });

        // Bridge event with verified: false opens dialog with error instead of refreshing feeds
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: {
                    sourceId: 'bandcamp',
                    authenticated: false,
                    verified: false,
                    readOutcome: 'ran out',
                    seq: 501,
                },
            }));
        });
        expect(streamingFeedsRefreshMock).toHaveBeenCalledTimes(2);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: i18n.t('android.streaming.webLoginFailed', { provider: 'Bandcamp' }),
        });
        expect(document.body.querySelector('[data-testid="android-cookie-login-dialog"]')?.getAttribute('data-provider-id')).toBe('bandcamp');
        expect(document.body.querySelector('[data-testid="android-dialog-oauth-error"]')).not.toBeNull();
    });

    it('refreshes feeds and surfaces login.signInRanOut without opening login dialog on background expiry', async () => {
        const openSourceWebLogin = vi.fn();
        await mountNativeHome(openSourceWebLogin);

        // 1) Signed-in user whose token expired in background -> refresh feeds + signInRanOut toast, no dialog.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: {
                    sourceId: 'soundcloud',
                    authenticated: false,
                    reason: 'expired',
                    readOutcome: 'ran out',
                    seq: 601,
                },
            }));
        });
        expect(streamingFeedsRefreshMock).toHaveBeenCalledTimes(1);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: i18n.t('login.signInRanOut'),
            providerId: 'soundcloud',
        });
        expect(document.body.querySelector('[data-testid="android-cookie-login-dialog"]')).toBeNull();

        // 2) Already anonymous user (readOutcome: 'nobody') -> refresh feeds without spurious signInRanOut error.
        setStatusMessage(null);
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, {
                detail: {
                    sourceId: 'soundcloud',
                    authenticated: false,
                    reason: 'expired',
                    readOutcome: 'nobody',
                    seq: 602,
                },
            }));
        });
        expect(streamingFeedsRefreshMock).toHaveBeenCalledTimes(2);
        expect(useStatusMessageStore.getState().message).toBeNull();
        expect(document.body.querySelector('[data-testid="android-cookie-login-dialog"]')).toBeNull();
    });
});
