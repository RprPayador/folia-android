import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const rootDir = path.resolve(__dirname, '../../../');
const require = createRequire(import.meta.url);
const { createExternalUrlOpener } = require(
    path.join(rootDir, 'electron/externalUrlPolicy.cjs'),
) as {
    createExternalUrlOpener: (opts: {
        openExternal: (url: string) => Promise<void>;
        onBlocked?: (rawUrl: unknown) => void;
    }) => (rawUrl: unknown) => Promise<boolean>;
};
const updateChannels = require(path.join(rootDir, 'electron/updateChannels.cjs'));
const updateCheckMirrors = require(path.join(rootDir, 'electron/updateCheckMirrors.cjs'));
const updateDownloadPhaseModule = require(path.join(rootDir, 'electron/updateDownloadPhase.cjs'));
const { createUpdateCoordinator, normalizeUpdateChannelSelection } = require(
    path.join(rootDir, 'electron/updater/updateCoordinator.cjs'),
);

const SETTING_KEYS = {
    ENABLE_UPDATE_CHECK_SETTING_KEY: 'ENABLE_UPDATE_CHECK',
    ENABLE_AUTO_UPDATE_SETTING_KEY: 'ENABLE_AUTO_UPDATE',
    UPDATE_CHANNEL_SETTING_KEY: 'UPDATE_CHANNEL',
    LAST_SEEN_UPDATE_VERSION_SETTING_KEY: 'LAST_SEEN_UPDATE_VERSION',
};

function makeCoordinator(overrides: Record<string, unknown> = {}) {
    const storeMap = new Map<string, unknown>();
    const openExternal = vi.fn(async () => undefined);
    const onBlocked = vi.fn();
    const openExternalUrl = createExternalUrlOpener({ openExternal, onBlocked });
    const onStatusChanged = vi.fn();

    const coordinator = createUpdateCoordinator({
        app: {
            getVersion: () => '0.8.2',
            getAppPath: () => rootDir,
            isPackaged: true,
        },
        store: {
            get: (key: string) => storeMap.get(key),
            set: (key: string, value: unknown) => {
                storeMap.set(key, value);
            },
        },
        session: {
            fromPartition: () => ({
                setProxy: async () => undefined,
                forceReloadProxyConfig: async () => undefined,
                fetch: async () => ({
                    ok: false,
                    status: 500,
                    statusText: 'mock',
                    text: async () => '',
                }),
            }),
        },
        openExternalUrl,
        onStatusChanged,
        releasesUrl: 'https://github.com/chthollyphile/folia-major/releases',
        githubRepository: { owner: 'chthollyphile', repo: 'folia-major' },
        updateChannels,
        updateCheckMirrors,
        updateDownloadPhaseModule,
        settingKeys: SETTING_KEYS,
        env: {},
        platform: 'win32',
        ...overrides,
    });

    return { coordinator, storeMap, openExternal, onBlocked, onStatusChanged };
}

describe('updateCoordinator', () => {
    it('normalizeUpdateChannelSelection accepts known channels and rejects unknown values', () => {
        expect(normalizeUpdateChannelSelection('realeco')).toBe('realeco');
        expect(normalizeUpdateChannelSelection('  LIMO ')).toBe('limo');
        expect(normalizeUpdateChannelSelection('cielo')).toBe('cielo');
        expect(normalizeUpdateChannelSelection('beta')).toBeNull();
        expect(normalizeUpdateChannelSelection(null)).toBeNull();
    });

    it('openUpdateReleasePage allows https release URLs via openExternalUrl', async () => {
        const { coordinator, openExternal, onBlocked } = makeCoordinator();

        await expect(coordinator.openUpdateReleasePage('0.9.0')).resolves.toBe(true);
        expect(openExternal).toHaveBeenCalledTimes(1);
        expect(openExternal).toHaveBeenCalledWith(
            expect.stringMatching(/^https:\/\/github\.com\/chthollyphile\/folia-major\/releases\//),
        );
        expect(onBlocked).not.toHaveBeenCalled();
    });

    it('openUpdateReleasePage blocks file:// and javascript: URLs through openExternalUrl', async () => {
        const { coordinator, openExternal, onBlocked } = makeCoordinator({
            releasesUrl: 'file:///C:/Windows/System32/calc.exe',
        });

        await expect(coordinator.openUpdateReleasePage()).resolves.toBe(false);
        expect(openExternal).not.toHaveBeenCalled();
        expect(onBlocked).toHaveBeenCalledTimes(1);

        coordinator.setUpdateState({ updateUrl: 'javascript:alert(1)' });
        await expect(coordinator.openUpdateReleasePage()).resolves.toBe(false);
        expect(openExternal).not.toHaveBeenCalled();
        expect(onBlocked).toHaveBeenCalledTimes(2);
    });

    it('markUpdateSeen persists normalized version and publishes status', () => {
        const { coordinator, storeMap, onStatusChanged } = makeCoordinator();
        const status = coordinator.markUpdateSeen('v0.9.1');

        expect(storeMap.get(SETTING_KEYS.LAST_SEEN_UPDATE_VERSION_SETTING_KEY)).toBe('0.9.1');
        expect(status.lastSeenVersion).toBe('0.9.1');
        expect(onStatusChanged).toHaveBeenCalled();
    });

    it('quitAndInstall disables wallpaper mode before invoking updater.quitAndInstall', () => {
        const quitAndInstallSpy = vi.fn();
        const disableWallpaperMode = vi.fn();
        const { coordinator } = makeCoordinator({
            isWallpaperModeEnabled: () => true,
            disableWallpaperMode,
            loadAutoUpdater: () => ({
                autoDownload: false,
                autoInstallOnAppQuit: false,
                channel: null,
                allowPrerelease: false,
                setFeedURL: vi.fn(),
                on: vi.fn(),
                checkForUpdates: vi.fn(async () => undefined),
                downloadUpdate: vi.fn(async () => undefined),
                quitAndInstall: quitAndInstallSpy,
            }),
        });

        // Not downloaded yet -> false
        expect(coordinator.quitAndInstall()).toBe(false);
        expect(quitAndInstallSpy).not.toHaveBeenCalled();

        coordinator.setUpdateState({ status: 'downloaded' });
        expect(coordinator.quitAndInstall()).toBe(true);
        expect(disableWallpaperMode).toHaveBeenCalledTimes(1);
        expect(quitAndInstallSpy).toHaveBeenCalledWith(false, true);
    });
});
