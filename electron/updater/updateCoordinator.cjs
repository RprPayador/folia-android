'use strict';

// electron/updater/updateCoordinator.cjs
// Desktop update coordinator extracted from electron/main.cjs: owns release-channel resolution,
// mirror-fallback metadata discovery, electron-updater wiring, release-page opening (through
// externalUrlPolicy), startup check scheduling, and settings-driven update transitions.

const fs = require('node:fs');
const path = require('node:path');

const LAST_SEEN_UPDATE_VERSION_SETTING_KEY = 'LAST_SEEN_UPDATE_VERSION';

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   updaterChannel: string | null,
 *   allowPrerelease: boolean,
 *   updateEnabled: boolean,
 *   rollingReleaseTag: string | null,
 * }} ReleaseChannelInfo
 * @typedef {{ owner: string, repo: string }} GithubRepositoryRef
 * @typedef {{ format: string, url: string }} UpdateDiscoveryConfig
 * @typedef {{
 *   compareVersions: (left: string, right: string) => number,
 *   getReleaseUrl: (channel: string, version: string, releasesUrl: string) => string,
 *   getUpdateDiscoveryConfig: (releaseChannel: ReleaseChannelInfo, github: GithubRepositoryRef) => UpdateDiscoveryConfig | null,
 *   getUpdateProviderConfig: (releaseChannel: ReleaseChannelInfo, github: GithubRepositoryRef) => Record<string, unknown> | null,
 *   resolveReleaseChannel: (version: string, declaredChannel: unknown) => ReleaseChannelInfo,
 * }} UpdateChannelsModule
 * @typedef {{
 *   discoverUpdateVersion: (params: {
 *     githubUrl: string,
 *     readText: (url: string, signal: AbortSignal) => Promise<string>,
 *     githubError?: unknown,
 *   }) => Promise<{ version: string, via: 'github' | 'mirror' }>,
 *   settleWithin: <T>(promise: Promise<T>, ms: number, message: string) => Promise<T>,
 * }} UpdateCheckMirrorsModule
 * @typedef {{
 *   setInstaller: (info: unknown) => void,
 *   restart: () => void,
 *   phaseOf: (progress: unknown) => { mode: 'differential' | 'full' | null, fallback: boolean },
 * }} UpdateDownloadPhaseTracker
 * @typedef {{
 *   createUpdateDownloadPhase: () => UpdateDownloadPhaseTracker,
 * }} UpdateDownloadPhaseModule
 * @typedef {{
 *   percent?: number,
 *   transferred?: number,
 *   total?: number,
 * }} RawDownloadProgress
 * @typedef {{
 *   percent: number,
 *   transferred?: number,
 *   total?: number,
 *   mode: 'differential' | 'full' | null,
 *   fallback: boolean,
 * }} UpdateDownloadProgress
 * @typedef {{
 *   status: string,
 *   currentVersion: string,
 *   availableVersion: string | null,
 *   updateUrl: string,
 *   error: string | null,
 *   lastCheckedAt: number | null,
 *   downloadProgress: UpdateDownloadProgress | null,
 *   checkedVia: 'github' | 'mirror' | null,
 *   githubFailed: boolean,
 * }} UpdateState
 * @typedef {{
 *   autoDownload: boolean,
 *   autoInstallOnAppQuit: boolean,
 *   channel: string | null,
 *   allowPrerelease: boolean,
 *   setFeedURL: (config: Record<string, unknown>) => void,
 *   on: (event: string, listener: (...args: unknown[]) => void) => void,
 *   checkForUpdates: () => Promise<unknown>,
 *   downloadUpdate: () => Promise<unknown>,
 *   quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void,
 * }} AutoUpdaterLike
 * @typedef {{
 *   getVersion: () => string,
 *   getAppPath: () => string,
 *   isPackaged: boolean,
 * }} UpdateAppLike
 * @typedef {{
 *   get: (key: string) => unknown,
 *   set: (key: string, value: unknown) => void,
 * }} UpdateStoreLike
 * @typedef {{
 *   setProxy: (config: { mode: string }) => Promise<void>,
 *   forceReloadProxyConfig: () => Promise<void>,
 *   fetch: (url: string, init: { headers: Record<string, string>, signal?: AbortSignal }) => Promise<{
 *     ok: boolean,
 *     status: number,
 *     statusText: string,
 *     text: () => Promise<string>,
 *   }>,
 * }} UpdateSessionPartitionLike
 * @typedef {{
 *   fromPartition: (partition: string) => UpdateSessionPartitionLike,
 * }} UpdateSessionLike
 * @typedef {{
 *   ENABLE_UPDATE_CHECK_SETTING_KEY: string,
 *   ENABLE_AUTO_UPDATE_SETTING_KEY: string,
 *   UPDATE_CHANNEL_SETTING_KEY: string,
 *   LAST_SEEN_UPDATE_VERSION_SETTING_KEY: string,
 * }} UpdateSettingKeys
 * @typedef {{
 *   app: UpdateAppLike,
 *   store: UpdateStoreLike,
 *   session: UpdateSessionLike,
 *   openExternalUrl: (url: unknown) => Promise<boolean>,
 *   onStatusChanged?: (status: Record<string, unknown>) => void,
 *   releasesUrl: string,
 *   githubRepository: GithubRepositoryRef,
 *   updaterCheckTimeoutMs?: number,
 *   settingKeys: UpdateSettingKeys,
 *   isWallpaperModeEnabled?: () => boolean,
 *   disableWallpaperMode?: () => void,
 *   loadAutoUpdater?: () => AutoUpdaterLike | null,
 *   updateChannels: UpdateChannelsModule,
 *   updateCheckMirrors: UpdateCheckMirrorsModule,
 *   updateDownloadPhaseModule: UpdateDownloadPhaseModule,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   fsModule?: Pick<typeof fs, 'readFileSync'>,
 *   setTimeoutImpl?: typeof setTimeout,
 *   logger?: Pick<Console, 'info' | 'warn' | 'error'>,
 * }} UpdateCoordinatorOptions
 */

/**
 * Normalizes a release version string by trimming whitespace and a leading `v`.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeVersion(value) {
    return typeof value === 'string' ? value.trim().replace(/^v/i, '') : '';
}

/**
 * Normalizes a user-selected update channel name; returns null for unknown values.
 * @param {unknown} value
 * @returns {'realeco' | 'limo' | 'cielo' | null}
 */
function normalizeUpdateChannelSelection(value) {
    const channel = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return channel === 'realeco' || channel === 'limo' || channel === 'cielo' ? channel : null;
}

/**
 * Creates the desktop update coordinator with explicit dependency injection.
 * @param {UpdateCoordinatorOptions} options
 */
function createUpdateCoordinator(options) {
    const {
        app,
        store,
        session,
        openExternalUrl,
        onStatusChanged,
        releasesUrl,
        githubRepository,
        updaterCheckTimeoutMs = 20000,
        updateChannels,
        updateCheckMirrors,
        updateDownloadPhaseModule,
        settingKeys,
        isWallpaperModeEnabled = () => false,
        disableWallpaperMode = () => {},
        loadAutoUpdater,
        env = process.env,
        platform = process.platform,
        fsModule = fs,
        setTimeoutImpl = setTimeout,
        logger = console,
    } = options;

    const {
        compareVersions,
        getReleaseUrl,
        getUpdateDiscoveryConfig,
        getUpdateProviderConfig,
        resolveReleaseChannel,
    } = updateChannels;
    const {
        discoverUpdateVersion,
        settleWithin,
    } = updateCheckMirrors;
    const {
        createUpdateDownloadPhase,
    } = updateDownloadPhaseModule;

    /** @type {AutoUpdaterLike | false | null} */
    let autoUpdater = null;
    let updaterCheckRunning = false;

    // Which of the updater's downloads (only the changed blocks, or the whole installer) is running.
    const updateDownloadPhase = createUpdateDownloadPhase();
    /** @type {'differential' | 'full' | null} */
    let lastUpdateDownloadMode = null;

    /** @type {UpdateState} */
    const updateState = {
        status: 'idle',
        currentVersion: normalizeVersion(app.getVersion()),
        availableVersion: null,
        updateUrl: releasesUrl,
        error: null,
        lastCheckedAt: null,
        downloadProgress: null,
        // Where the last found version came from: 'github', or 'mirror' when GitHub could not be read and a
        // public proxy answered instead. The updater can only download what it has read from GitHub itself.
        checkedVia: null,
        // The last request to GitHub for this update (the check, or the download) failed: the settings
        // page then offers the two network drives up front.
        githubFailed: false,
    };

    function getUpdateCheckEnabled() {
        const configured = store.get(settingKeys.ENABLE_UPDATE_CHECK_SETTING_KEY);
        return configured === undefined ? true : Boolean(configured);
    }

    function getAutoUpdateEnabled() {
        return Boolean(store.get(settingKeys.ENABLE_AUTO_UPDATE_SETTING_KEY));
    }

    /** @type {(text: string) => unknown} */
    const parseJsonUnknown = JSON.parse;

    /**
     * @returns {unknown}
     */
    function getPackagedReleaseChannel() {
        try {
            const packageJsonPath = path.join(app.getAppPath(), 'package.json');
            const parsed = parseJsonUnknown(fsModule.readFileSync(packageJsonPath, 'utf8'));
            if (!parsed || typeof parsed !== 'object') {
                return null;
            }
            const packageJson = /** @type {{ foliaReleaseChannel?: unknown }} */ (parsed);
            return packageJson.foliaReleaseChannel ?? null;
        } catch {
            return null;
        }
    }

    function getCurrentReleaseChannel() {
        return resolveReleaseChannel(
            app.getVersion(),
            store.get(settingKeys.UPDATE_CHANNEL_SETTING_KEY) || getPackagedReleaseChannel(),
        );
    }

    function getUpdateCheckSupportReason() {
        return getCurrentReleaseChannel().updateEnabled ? null : 'channel';
    }

    function isUpdateCheckSupported() {
        return getUpdateCheckSupportReason() === null;
    }

    function isDevUpdatePreviewEnabled() {
        return env.ELECTRON_DEV === 'true' && env.FOLIA_DEV_UPDATE_PREVIEW === 'true';
    }

    // The preview's version as if GitHub could not be read and a mirror found it: the download then fails.
    function isDevUpdatePreviewGithubFailed() {
        return isDevUpdatePreviewEnabled() && env.FOLIA_DEV_UPDATE_PREVIEW_GITHUB_FAILED === 'true';
    }

    // Builds a believable next patch version so the preview stays aligned with package metadata.
    function getDevUpdatePreviewVersion() {
        const currentVersion = normalizeVersion(app.getVersion());
        const match = /^(\d+)\.(\d+)\.(\d+)/.exec(currentVersion);

        if (!match) {
            return '999.0.0';
        }

        return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
    }

    function isAutoUpdaterSupported() {
        return (
            platform === 'win32'
            && isUpdateCheckSupported()
            && app.isPackaged
            && env.ELECTRON_DEV !== 'true'
            && env.NODE_ENV !== 'development'
        );
    }

    function getAutoUpdateSupportReason() {
        if (!getCurrentReleaseChannel().updateEnabled) {
            return 'channel';
        }
        return platform === 'win32' ? null : 'system';
    }

    function isPackagedUpdateRuntime() {
        return app.isPackaged && env.ELECTRON_DEV !== 'true' && env.NODE_ENV !== 'development';
    }

    function getUpdateStatus() {
        const availableVersion = updateState.availableVersion;
        const isDevPreview = isDevUpdatePreviewEnabled();
        const storedLastSeen = store.get(settingKeys.LAST_SEEN_UPDATE_VERSION_SETTING_KEY);
        const lastSeenVersion = typeof storedLastSeen === 'string' && storedLastSeen ? storedLastSeen : null;

        return {
            ...updateState,
            supported: isDevPreview || isAutoUpdaterSupported(),
            updateCheckSupported: isDevPreview || isUpdateCheckSupported(),
            updateCheckSupportReason: isDevPreview ? null : getUpdateCheckSupportReason(),
            platform,
            updateCheckEnabled: getUpdateCheckEnabled(),
            autoUpdateEnabled: getAutoUpdateEnabled(),
            autoUpdateSupported: isDevPreview || isAutoUpdaterSupported(),
            autoUpdateSupportReason: isDevPreview ? null : getAutoUpdateSupportReason(),
            lastSeenVersion,
            updateSeen: Boolean(availableVersion && lastSeenVersion === availableVersion),
        };
    }

    function publishUpdateStatus() {
        if (typeof onStatusChanged === 'function') {
            onStatusChanged(getUpdateStatus());
        }
    }

    /**
     * @param {Partial<UpdateState>} patch
     */
    function setUpdateState(patch) {
        Object.assign(updateState, patch);
        publishUpdateStatus();
    }

    // Load electron-updater lazily so updater failures don't block the main window.
    /**
     * @returns {AutoUpdaterLike | null}
     */
    function ensureAutoUpdater() {
        if (autoUpdater !== null) {
            return autoUpdater || null;
        }

        try {
            if (typeof loadAutoUpdater === 'function') {
                autoUpdater = loadAutoUpdater() || false;
            } else {
                const mod = /** @type {{ autoUpdater?: AutoUpdaterLike }} */ (/** @type {unknown} */ (require('electron-updater')));
                autoUpdater = mod.autoUpdater || false;
            }
        } catch (error) {
            logger.error('[Updater] Failed to load electron-updater', error);
            autoUpdater = false;
        }

        return autoUpdater || null;
    }

    /**
     * @param {AutoUpdaterLike} updater
     */
    function configureAutoUpdaterChannel(updater) {
        const releaseChannel = getCurrentReleaseChannel();
        updater.channel = releaseChannel.updaterChannel;
        updater.allowPrerelease = releaseChannel.allowPrerelease;

        const providerConfig = getUpdateProviderConfig(releaseChannel, githubRepository);
        if (providerConfig) {
            updater.setFeedURL(providerConfig);
        }
    }

    // Runs the updater's check of GitHub, waiting at most updaterCheckTimeoutMs for it. A check that
    // is given up on keeps running; the updater hands it to the next caller instead of starting another.
    /**
     * @param {AutoUpdaterLike} updater
     */
    function runUpdaterCheck(updater) {
        updaterCheckRunning = true;
        const check = Promise.resolve(updater.checkForUpdates()).finally(() => {
            updaterCheckRunning = false;
        });
        return settleWithin(check, updaterCheckTimeoutMs, 'GitHub update check timed out.');
    }

    function setupAutoUpdater() {
        const updater = ensureAutoUpdater();
        if (!updater) {
            setUpdateState({
                status: isAutoUpdaterSupported() ? 'error' : 'idle',
                error: isAutoUpdaterSupported() ? 'Failed to initialize auto updater.' : null,
                downloadProgress: null,
            });
            return;
        }

        updater.autoDownload = false;
        if (getCurrentReleaseChannel().updateEnabled) {
            configureAutoUpdaterChannel(updater);
        }
        updater.autoInstallOnAppQuit = false;

        updater.on('checking-for-update', () => {
            setUpdateState({ status: 'checking', error: null, downloadProgress: null });
        });

        updater.on('update-available', (rawInfo) => {
            const info = /** @type {{ version?: unknown } | null | undefined} */ (rawInfo);
            const version = normalizeVersion(info?.version);
            updateDownloadPhase.setInstaller(info);
            if (updateState.status !== 'downloading') {
                // No download running: the next one, started by the updater itself when auto-update is on, is new.
                updateDownloadPhase.restart();
                lastUpdateDownloadMode = null;
            }
            setUpdateState({
                status: 'available',
                availableVersion: version || null,
                updateUrl: getReleaseUrl(getCurrentReleaseChannel().id, version, releasesUrl),
                error: null,
                lastCheckedAt: Date.now(),
                downloadProgress: null,
                checkedVia: 'github',
                githubFailed: false,
            });
        });

        updater.on('update-not-available', () => {
            setUpdateState({
                status: 'latest',
                availableVersion: null,
                updateUrl: releasesUrl,
                error: null,
                lastCheckedAt: Date.now(),
                downloadProgress: null,
                checkedVia: 'github',
                githubFailed: false,
            });
        });

        updater.on('download-progress', (rawProgress) => {
            const progress = /** @type {RawDownloadProgress} */ (rawProgress ?? {});
            const { mode, fallback } = updateDownloadPhase.phaseOf(progress);
            if (mode !== null && mode !== lastUpdateDownloadMode) {
                logger.info(fallback
                    ? '[Updater] Differential download failed, downloading the full installer'
                    : `[Updater] Downloading the update: ${mode}`);
                lastUpdateDownloadMode = mode;
            }
            setUpdateState({
                status: 'downloading',
                error: null,
                downloadProgress: {
                    percent: typeof progress.percent === 'number' ? progress.percent : 0,
                    transferred: progress.transferred,
                    total: progress.total,
                    mode,
                    fallback,
                },
                githubFailed: false,
            });
        });

        updater.on('update-downloaded', (rawInfo) => {
            const info = /** @type {{ version?: unknown } | null | undefined} */ (rawInfo);
            setUpdateState({
                status: 'downloaded',
                availableVersion: normalizeVersion(info?.version) || updateState.availableVersion,
                error: null,
                downloadProgress: null,
                githubFailed: false,
            });
        });

        updater.on('error', (error) => {
            if (updaterCheckRunning) {
                return;
            }
            setUpdateState({
                status: 'error',
                error: error instanceof Error ? error.message : String(error),
                downloadProgress: null,
                githubFailed: true,
            });
        });
    }

    // Reads one update metadata file through its own session, so refreshing proxy state cannot interrupt
    // playback, provider requests or other live connections on the default one.
    /**
     * @param {string} url
     * @param {AbortSignal} signal
     * @returns {Promise<string>}
     */
    async function readUpdateMetadataText(url, signal) {
        const ses = session.fromPartition('folia-update-check');
        const response = await ses.fetch(url, {
            headers: {
                Accept: 'text/yaml, text/plain',
                'User-Agent': `Folia/${app.getVersion()}`,
            },
            signal,
        });
        if (!response.ok) {
            throw new Error(`Update metadata request to ${new URL(url).host} failed: ${response.status} ${response.statusText}`);
        }
        return response.text();
    }

    // Finds the newest version without the updater: from GitHub, then from the public proxies when GitHub
    // cannot be read. `githubError` says the updater has just failed to read GitHub, which is not tried again.
    /**
     * @param {{ githubError?: unknown }} [params]
     */
    async function checkForManualUpdateAvailability({ githubError = null } = {}) {
        const releaseChannel = getCurrentReleaseChannel();
        const discovery = getUpdateDiscoveryConfig(releaseChannel, githubRepository);
        if (!discovery) {
            setUpdateState({ status: 'unsupported', error: null, availableVersion: null, downloadProgress: null });
            return getUpdateStatus();
        }

        setUpdateState({ status: 'checking', error: null, downloadProgress: null });

        let found;
        try {
            const ses = session.fromPartition('folia-update-check');
            await ses.setProxy({ mode: 'system' });
            await ses.forceReloadProxyConfig();
            found = await discoverUpdateVersion({ githubUrl: discovery.url, readText: readUpdateMetadataText, githubError });
        } catch (error) {
            setUpdateState({
                status: 'error',
                error: error instanceof Error ? error.message : String(error),
                lastCheckedAt: Date.now(),
                downloadProgress: null,
                githubFailed: true,
            });
            return getUpdateStatus();
        }

        const hasUpdate = compareVersions(found.version, app.getVersion()) > 0;
        setUpdateState({
            status: hasUpdate ? 'available' : 'latest',
            availableVersion: hasUpdate ? found.version : null,
            updateUrl: hasUpdate
                ? getReleaseUrl(releaseChannel.id, found.version, releasesUrl)
                : releasesUrl,
            error: null,
            lastCheckedAt: Date.now(),
            downloadProgress: null,
            checkedVia: found.via,
            githubFailed: found.via === 'mirror',
        });

        return getUpdateStatus();
    }

    /**
     * @param {{ manual?: boolean }} [params]
     */
    async function checkForUpdates({ manual = false } = {}) {
        if (isDevUpdatePreviewEnabled()) {
            const availableVersion = getDevUpdatePreviewVersion();
            setUpdateState({
                status: 'available',
                availableVersion,
                updateUrl: getReleaseUrl(getCurrentReleaseChannel().id, availableVersion, releasesUrl),
                error: null,
                lastCheckedAt: Date.now(),
                downloadProgress: null,
                checkedVia: isDevUpdatePreviewGithubFailed() ? 'mirror' : 'github',
                githubFailed: isDevUpdatePreviewGithubFailed(),
            });
            return getUpdateStatus();
        }

        if (!getUpdateCheckEnabled() && !manual) {
            setUpdateState({ status: 'disabled', error: null, downloadProgress: null });
            return getUpdateStatus();
        }

        if (!isUpdateCheckSupported()) {
            setUpdateState({ status: 'unsupported', error: null, downloadProgress: null });
            return getUpdateStatus();
        }

        if (!isPackagedUpdateRuntime()) {
            setUpdateState({ status: 'idle', error: null, downloadProgress: null });
            return getUpdateStatus();
        }

        if (!isAutoUpdaterSupported()) {
            return checkForManualUpdateAvailability();
        }

        try {
            const updater = ensureAutoUpdater();
            if (!updater) {
                throw new Error('Failed to initialize auto updater.');
            }

            updater.autoDownload = getAutoUpdateEnabled();
            await runUpdaterCheck(updater);
        } catch (error) {
            // GitHub could not be read: the public proxies can still say whether there is a new version.
            logger.warn('[Updater] GitHub update check failed, asking the mirrors', error);
            return checkForManualUpdateAvailability({ githubError: error });
        }

        return getUpdateStatus();
    }

    async function downloadAvailableUpdate() {
        if (isDevUpdatePreviewEnabled()) {
            setUpdateState(isDevUpdatePreviewGithubFailed()
                ? { status: 'error', error: 'net::ERR_CONNECTION_RESET', downloadProgress: null, githubFailed: true }
                : { status: 'downloaded', error: null, downloadProgress: null });
            return getUpdateStatus();
        }

        if (!isAutoUpdaterSupported()) {
            setUpdateState({ status: 'unsupported', error: null });
            return getUpdateStatus();
        }

        const updater = ensureAutoUpdater();
        if (!updater) {
            setUpdateState({
                status: 'error',
                error: 'Failed to initialize auto updater.',
                downloadProgress: null,
            });
            return getUpdateStatus();
        }

        if (!updateState.availableVersion) {
            await checkForUpdates({ manual: true });
        } else if (updateState.checkedVia === 'mirror') {
            // The version came through a proxy: the updater downloads only against metadata it has read
            // from GitHub itself, so it reads it now. Failing here leaves the found version and the drives.
            try {
                updater.autoDownload = false;
                await runUpdaterCheck(updater);
            } catch (error) {
                logger.warn('[Updater] GitHub still unreachable before download', error);
                setUpdateState({
                    status: 'error',
                    error: error instanceof Error ? error.message : String(error),
                    downloadProgress: null,
                    githubFailed: true,
                });
            }
        }

        if (!updateState.availableVersion || updateState.checkedVia !== 'github') {
            return getUpdateStatus();
        }

        try {
            // The updater hands back the running download instead of starting another: only a new one starts over.
            if (updateState.status !== 'downloading') {
                updateDownloadPhase.restart();
                lastUpdateDownloadMode = null;
            }
            setUpdateState({ status: 'downloading', error: null, downloadProgress: null });
            await updater.downloadUpdate();
        } catch (error) {
            setUpdateState({
                status: 'error',
                error: error instanceof Error ? error.message : String(error),
                downloadProgress: null,
                githubFailed: true,
            });
        }

        return getUpdateStatus();
    }

    /**
     * @param {unknown} version
     */
    function markUpdateSeen(version) {
        const normalizedVersion = normalizeVersion(version || updateState.availableVersion);

        if (normalizedVersion) {
            store.set(
                settingKeys.LAST_SEEN_UPDATE_VERSION_SETTING_KEY || LAST_SEEN_UPDATE_VERSION_SETTING_KEY,
                normalizedVersion,
            );
        }

        publishUpdateStatus();
        return getUpdateStatus();
    }

    /**
     * Opens the update release page through the injected http(s) allowlist opener (D609).
     * @param {unknown} [version]
     * @returns {Promise<boolean>}
     */
    async function openUpdateReleasePage(version) {
        const normalizedVersion = normalizeVersion(version || updateState.availableVersion);
        const url = normalizedVersion
            ? getReleaseUrl(getCurrentReleaseChannel().id, normalizedVersion, releasesUrl)
            : updateState.updateUrl || releasesUrl;

        return openExternalUrl(url);
    }

    function scheduleStartupUpdateCheck() {
        if (isDevUpdatePreviewEnabled()) {
            void checkForUpdates({ manual: true });
            return;
        }

        if (!getUpdateCheckEnabled()) {
            setUpdateState({ status: 'disabled', error: null });
            return;
        }

        if (!isUpdateCheckSupported()) {
            setUpdateState({ status: 'unsupported', error: null });
            return;
        }

        if (!isPackagedUpdateRuntime()) {
            setUpdateState({ status: 'idle', error: null });
            return;
        }

        setTimeoutImpl(() => {
            checkForUpdates().catch((/** @type {unknown} */ error) => {
                setUpdateState({
                    status: 'error',
                    error: error instanceof Error ? error.message : String(error),
                });
            });
        }, 4500);
    }

    /**
     * Handles `save-settings` updates for update check, auto-update, and channel keys.
     * @param {string} key
     * @param {unknown} nextValue
     */
    function handleSettingChanged(key, nextValue) {
        if (key === settingKeys.ENABLE_UPDATE_CHECK_SETTING_KEY) {
            if (nextValue) {
                checkForUpdates().catch((/** @type {unknown} */ error) => {
                    setUpdateState({
                        status: 'error',
                        error: error instanceof Error ? error.message : String(error),
                    });
                });
            } else {
                setUpdateState({
                    status: 'disabled',
                    error: null,
                    availableVersion: null,
                    downloadProgress: null,
                    checkedVia: null,
                    githubFailed: false,
                });
            }
            return;
        }

        if (key === settingKeys.ENABLE_AUTO_UPDATE_SETTING_KEY) {
            publishUpdateStatus();
            if (Boolean(nextValue) && updateState.availableVersion) {
                downloadAvailableUpdate().catch((/** @type {unknown} */ error) => {
                    setUpdateState({
                        status: 'error',
                        error: error instanceof Error ? error.message : String(error),
                    });
                });
            }
            return;
        }

        if (key === settingKeys.UPDATE_CHANNEL_SETTING_KEY) {
            const updater = ensureAutoUpdater();
            if (updater) {
                configureAutoUpdaterChannel(updater);
            }

            setUpdateState({
                status: getUpdateCheckEnabled() && isUpdateCheckSupported() ? 'idle' : 'unsupported',
                availableVersion: null,
                updateUrl: releasesUrl,
                error: null,
                downloadProgress: null,
                checkedVia: null,
                githubFailed: false,
            });

            if (getUpdateCheckEnabled() && isPackagedUpdateRuntime() && isUpdateCheckSupported()) {
                checkForUpdates().catch((/** @type {unknown} */ error) => {
                    setUpdateState({
                        status: 'error',
                        error: error instanceof Error ? error.message : String(error),
                    });
                });
            }
        }
    }

    function quitAndInstall() {
        const updater = ensureAutoUpdater();
        if (!isAutoUpdaterSupported() || !updater || updateState.status !== 'downloaded') {
            return false;
        }

        // Wallpaper mode is process-wide state: quitAndInstall relaunches the app without letting us
        // clear env, and a wrapped session's WAYLAND_SOCKET is a dead fd after restart. Drop the mode
        // first so the updated app comes back as a normal window.
        if (isWallpaperModeEnabled()) {
            disableWallpaperMode();
        }

        updater.quitAndInstall(false, true);
        return true;
    }

    return {
        getCurrentReleaseChannel,
        getUpdateStatus,
        setUpdateState,
        publishUpdateStatus,
        setupAutoUpdater,
        checkForUpdates,
        downloadAvailableUpdate,
        markUpdateSeen,
        openUpdateReleasePage,
        scheduleStartupUpdateCheck,
        handleSettingChanged,
        quitAndInstall,
    };
}

module.exports = {
    createUpdateCoordinator,
    normalizeUpdateChannelSelection,
    normalizeVersion,
};
