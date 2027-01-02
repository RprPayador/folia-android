import { afterEach, describe, expect, it, vi } from 'vitest';
import { omni } from '@/services/onlineMusic/omni';
import { registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import type { UnifiedSong } from '@/types';
import type {
    LoginSelfCheckResult,
    OnlineAuthProvider,
    OnlineMusicProvider,
    ProviderCapabilities,
    ProviderSetupView,
} from '@/types/onlineMusic';

// test/unit/onlineMusic/omniLoginSetup.test.ts
// Unit tests for login browser-page delegation, cancellation, self-check, and post-login setup flows.

const providerId = 'omni-login-setup-test';
const missingProviderId = 'omni-login-setup-missing-test';

const baseCapabilities: ProviderCapabilities = {
    search: false,
    playback: false,
    lyrics: false,
    auth: true,
    userLibrary: false,
    playlists: false,
    albums: false,
    artists: false,
    recommendations: false,
    mutations: false,
    wordByWordLyrics: false,
};

const dummySong: UnifiedSong = {
    id: '1',
    name: 'Song',
    artists: [],
    album: { id: '', name: '' },
    durationMs: 1,
    sourceRef: { kind: 'online', providerId, mediaId: '1' },
};

const makeAuth = (overrides: Partial<OnlineAuthProvider> = {}): OnlineAuthProvider => ({
    getLoginStatus: async () => null,
    logout: async () => undefined,
    ...overrides,
});

const makeProvider = (auth: OnlineMusicProvider['auth']): OnlineMusicProvider => ({
    id: providerId,
    displayName: 'Login Setup Test',
    capabilities: baseCapabilities,
    normalizeSong: () => dummySong,
    auth,
});

afterEach(() => {
    unregisterOnlineMusicProvider(providerId);
});

describe('omni login self-check and setup flows', () => {
    it('routes opensLoginPageItself and cancelLogin to the provider auth module', async () => {
        const opensLoginPageItself = vi.fn((key: string) => key === 'auto-key');
        const cancelLogin = vi.fn(async () => undefined);

        registerOnlineMusicProvider(makeProvider(makeAuth({
            opensLoginPageItself,
            cancelLogin,
        })));

        expect(omni.opensLoginPageItself(providerId, 'auto-key')).toBe(true);
        expect(omni.opensLoginPageItself(providerId, 'manual-key')).toBe(false);

        await omni.cancelLogin(providerId, 'auto-key');
        expect(cancelLogin).toHaveBeenCalledWith('auto-key');

        // Without cancelLogin, cancelLogin is a silent no-op.
        unregisterOnlineMusicProvider(providerId);
        registerOnlineMusicProvider(makeProvider(makeAuth()));
        expect(omni.opensLoginPageItself(providerId, 'auto-key')).toBe(false);
        await expect(omni.cancelLogin(providerId, 'auto-key')).resolves.toBeUndefined();
    });

    it('routes canRunLoginSelfCheck and runLoginSelfCheck', async () => {
        const selfCheckResult: LoginSelfCheckResult = {
            providerId,
            runtime: 'web',
            startedAt: 1,
            durationMs: 10,
            backend: null,
            proxy: null,
            hosts: [],
        };
        const runLoginSelfCheck = vi.fn(async () => selfCheckResult);

        registerOnlineMusicProvider(makeProvider(makeAuth({
            canRunLoginSelfCheck: () => true,
            runLoginSelfCheck,
        })));

        expect(omni.canRunLoginSelfCheck(providerId)).toBe(true);
        await expect(omni.runLoginSelfCheck(providerId)).resolves.toBe(selfCheckResult);
        expect(runLoginSelfCheck).toHaveBeenCalledTimes(1);

        unregisterOnlineMusicProvider(providerId);
        registerOnlineMusicProvider(makeProvider(makeAuth()));
        expect(omni.canRunLoginSelfCheck(providerId)).toBe(false);
        await expect(omni.runLoginSelfCheck(providerId)).resolves.toBeNull();
    });

    it('routes checksAfterLogin, checkAfterLogin, getSetup, and runSetupAction', async () => {
        const setupView: ProviderSetupView = {
            titleKey: 'setup.title',
            steps: [],
            complete: false,
        };
        const updatedView: ProviderSetupView = {
            titleKey: 'setup.done',
            steps: [],
            complete: true,
        };
        const checkAfterLogin = vi.fn(async () => setupView);
        const getSetup = vi.fn(async () => setupView);
        const runSetupAction = vi.fn(async () => updatedView);

        registerOnlineMusicProvider(makeProvider(makeAuth({
            getLoginStatus: async () => ({ id: 'u1', nickname: 'Listener' }),
            checkAfterLogin,
            getSetup,
            runSetupAction,
        })));

        expect(omni.checksAfterLogin(providerId)).toBe(true);
        expect(omni.checksAfterLogin(missingProviderId)).toBe(false);

        await expect(omni.checkAfterLogin(providerId, 'qr')).resolves.toBe(setupView);
        expect(checkAfterLogin).toHaveBeenCalledWith('qr');

        await expect(omni.getSetup(providerId)).resolves.toBe(setupView);
        expect(getSetup).toHaveBeenCalledTimes(1);

        await expect(omni.runSetupAction(providerId, 'step-1', 'apply', 'val-1')).resolves.toBe(updatedView);
        expect(runSetupAction).toHaveBeenCalledWith('step-1', 'apply', 'val-1');

        // Without setup support, checkAfterLogin/getSetup return null and runSetupAction throws unsupported.
        unregisterOnlineMusicProvider(providerId);
        registerOnlineMusicProvider(makeProvider(makeAuth({
            getLoginStatus: async () => ({ id: 'u1', nickname: 'Listener' }),
        })));
        expect(omni.checksAfterLogin(providerId)).toBe(false);
        await expect(omni.checkAfterLogin(providerId, null)).resolves.toBeNull();
        await expect(omni.getSetup(providerId)).resolves.toBeNull();
        await expect(omni.runSetupAction(providerId, 'step-1', 'apply')).rejects.toMatchObject({
            code: 'unsupported',
            providerId,
        });
    });
});
