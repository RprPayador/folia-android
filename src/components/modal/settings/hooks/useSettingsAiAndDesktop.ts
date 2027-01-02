import type React from 'react';
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { ElectronSettingsState } from '../pages/settingsPageContext';
import { getElectronBridge, hasElectronMethod, isAndroidRuntime } from '../../../../platform/runtime';
import {
    clearManagedAiApiKey,
    DEFAULT_MANAGED_AI_CREDENTIAL_STATUS,
    DEFAULT_MANAGED_AI_SETTINGS,
    loadManagedAiSettings,
    saveManagedAiSettings,
    usesManagedAiCredentials as isManagedAiPlatform,
    type ManagedAiCredentialStatus,
    type ManagedAiSettingsState,
} from '../../../../platform/aiCredentials';
import { openOutsideLink } from '../../../../utils/system/outsideLink';

// Manages cross-platform managed AI credentials/settings and Electron desktop IPC (updates, Discord Rich Presence).

const QUARK_DOWNLOAD_URL = 'https://pan.quark.cn/s/6e4c6fa3bc6f';
const BAIDU_DOWNLOAD_URL = 'https://pan.baidu.com/s/1f0x3g-8PMcNCO-TJ5z1rPw?pwd=flia';
const DEFAULT_UPDATE_CHANNEL: 'realeco' | 'limo' | 'cielo' | 'internal' = __APP_RELEASE_CHANNEL__ === 'limo'
    ? 'limo'
    : __APP_RELEASE_CHANNEL__ === 'cielo'
        ? 'cielo'
        : __APP_RELEASE_CHANNEL__ === 'internal'
            ? 'internal'
            : 'realeco';

type DesktopOnlySettingsState = Pick<
    ElectronSettingsState,
    | 'ENABLE_UPDATE_CHECK'
    | 'ENABLE_AUTO_UPDATE'
    | 'UPDATE_CHANNEL'
    | 'STAGE_MODE_SOURCE'
    | 'DISCORD_RICH_PRESENCE_ENABLED'
>;

export interface UseSettingsAiAndDesktopOptions {
    isElectron: boolean;
    isAndroid: boolean;
    t: TFunction;
    onInitialCacheDirectory?: (result: ElectronCacheDirectoryResult) => void;
}

export const useSettingsAiAndDesktop = ({
    isElectron,
    isAndroid,
    t,
    onInitialCacheDirectory,
}: UseSettingsAiAndDesktopOptions) => {
    // Desktop-only Settings State (updates, Discord presence, Stage source).
    const [desktopSettings, setDesktopSettings] = useState<DesktopOnlySettingsState>({
        ENABLE_UPDATE_CHECK: true,
        ENABLE_AUTO_UPDATE: false,
        UPDATE_CHANNEL: DEFAULT_UPDATE_CHANNEL,
        STAGE_MODE_SOURCE: 'stage-api',
        DISCORD_RICH_PRESENCE_ENABLED: false,
    });
    // Cross-platform Managed AI Settings & Credential State (Electron IPC or Android Keystore/preview).
    const [managedAiSettings, setManagedAiSettings] = useState<ManagedAiSettingsState>(() => ({
        ...DEFAULT_MANAGED_AI_SETTINGS,
    }));
    const [managedAiSettingsLoaded, setManagedAiSettingsLoaded] = useState(false);
    // Keys stay in the host credential store; the renderer only knows which ones are saved, and the endpoint
    // the OpenAI-compatible key is bound to. The GEMINI_API_KEY / OPENAI_API_KEY fields in
    // managedAiSettings are drafts of a replacement key.
    const [savedManagedAiCredentials, setSavedManagedAiCredentials] = useState<ManagedAiCredentialStatus>(() => ({
        ...DEFAULT_MANAGED_AI_CREDENTIAL_STATUS,
    }));
    const [electronSaveStatus, setElectronSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
    const [updateStatus, setUpdateStatus] = useState<ElectronUpdateStatus | null>(null);
    const [discordPresenceStatus, setDiscordPresenceStatus] = useState<ElectronDiscordPresenceStatus | null>(null);
    const saveStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onInitialCacheDirectoryRef = useRef(onInitialCacheDirectory);
    onInitialCacheDirectoryRef.current = onInitialCacheDirectory;

    const combinedElectronSettings: ElectronSettingsState = useMemo(() => ({
        ...managedAiSettings,
        ...desktopSettings,
    }), [managedAiSettings, desktopSettings]);
    const latestCombinedSettingsRef = useRef<ElectronSettingsState>(combinedElectronSettings);
    latestCombinedSettingsRef.current = combinedElectronSettings;

    const setCombinedElectronSettings: React.Dispatch<React.SetStateAction<ElectronSettingsState>> = useCallback((action) => {
        const next = typeof action === 'function' ? action(latestCombinedSettingsRef.current) : action;
        latestCombinedSettingsRef.current = next;
        setManagedAiSettings({
            GEMINI_API_KEY: next.GEMINI_API_KEY,
            GEMINI_API_MODEL: next.GEMINI_API_MODEL,
            AI_PROVIDER_PRESET: next.AI_PROVIDER_PRESET,
            OPENAI_API_KEY: next.OPENAI_API_KEY,
            OPENAI_API_URL: next.OPENAI_API_URL,
            OPENAI_API_MODEL: next.OPENAI_API_MODEL,
            OPENAI_API_TEMPERATURE: next.OPENAI_API_TEMPERATURE,
            OPENAI_API_STREAM: next.OPENAI_API_STREAM,
            AI_PROVIDER: next.AI_PROVIDER,
            USE_SYSTEM_PROXY_FOR_AI: next.USE_SYSTEM_PROXY_FOR_AI,
        });
        setDesktopSettings({
            ENABLE_UPDATE_CHECK: next.ENABLE_UPDATE_CHECK,
            ENABLE_AUTO_UPDATE: next.ENABLE_AUTO_UPDATE,
            UPDATE_CHANNEL: next.UPDATE_CHANNEL,
            STAGE_MODE_SOURCE: next.STAGE_MODE_SOURCE,
            DISCORD_RICH_PRESENCE_ENABLED: next.DISCORD_RICH_PRESENCE_ENABLED,
        });
    }, []);

    const savedAiApiKey = savedManagedAiCredentials.AI_PROVIDER === 'openai'
        ? savedManagedAiCredentials.OPENAI_API_KEY
        : savedManagedAiCredentials.GEMINI_API_KEY;
    const usesManagedAiCredentials = isManagedAiPlatform();
    const aiApiKeyStatus: 'loading' | 'configured' | 'missing' = !usesManagedAiCredentials
        ? 'configured'
        : !managedAiSettingsLoaded
            ? 'loading'
            : savedAiApiKey
                ? 'configured'
                : 'missing';

    useEffect(() => () => {
        if (saveStatusTimerRef.current !== null) {
            clearTimeout(saveStatusTimerRef.current);
            saveStatusTimerRef.current = null;
        }
    }, []);

    // The four answers land while the window is still opening, and each one alone rendered the whole
    // window again. Read together and applied as one transition, they render it once, between frames.
    // Together also because the key's status is read from the settings and their "loaded" at once.
    useEffect(() => {
        const electron = getElectronBridge();
        let cancelled = false;
        if (!electron) {
            if (!isAndroidRuntime()) {
                return undefined;
            }
            void loadManagedAiSettings()
                .then((snapshot) => {
                    if (cancelled) return;
                    startTransition(() => {
                        if (snapshot) {
                            setManagedAiSettings(snapshot.settings);
                            setSavedManagedAiCredentials(snapshot.credentials);
                        }
                        setManagedAiSettingsLoaded(true);
                    });
                })
                .catch((error: unknown) => {
                    console.warn('[Settings] Failed to read Android AI credentials', error);
                    if (!cancelled) {
                        setManagedAiSettingsLoaded(true);
                    }
                });
            return () => {
                cancelled = true;
            };
        }
        const isCancelled = () => cancelled;
        void Promise.allSettled([
            electron.getSettings(),
            electron.getCacheDirectory(),
            hasElectronMethod('getUpdateStatus') ? electron.getUpdateStatus() : Promise.resolve(null),
            hasElectronMethod('getDiscordPresenceStatus') ? electron.getDiscordPresenceStatus() : Promise.resolve(null),
        ]).then(async ([settingsAnswer, cacheDirectoryAnswer, updateAnswer, discordAnswer]) => {
            if (isCancelled()) return;
            const rawSettings: unknown = settingsAnswer.status === 'fulfilled' ? settingsAnswer.value : null;
            const aiSnapshot = await loadManagedAiSettings(rawSettings);
            if (isCancelled()) return;
            const cacheDirectoryResult: ElectronCacheDirectoryResult | null = cacheDirectoryAnswer.status === 'fulfilled' ? cacheDirectoryAnswer.value : null;
            const rawRecord = rawSettings && typeof rawSettings === 'object' ? rawSettings as Record<string, unknown> : null;
            startTransition(() => {
                if (aiSnapshot) {
                    setManagedAiSettings(aiSnapshot.settings);
                    setSavedManagedAiCredentials(aiSnapshot.credentials);
                }
                if (rawRecord) {
                    setDesktopSettings(prev => ({
                        ENABLE_UPDATE_CHECK: typeof rawRecord.ENABLE_UPDATE_CHECK === 'boolean' ? rawRecord.ENABLE_UPDATE_CHECK : prev.ENABLE_UPDATE_CHECK,
                        ENABLE_AUTO_UPDATE: typeof rawRecord.ENABLE_AUTO_UPDATE === 'boolean' ? rawRecord.ENABLE_AUTO_UPDATE : prev.ENABLE_AUTO_UPDATE,
                        UPDATE_CHANNEL: rawRecord.UPDATE_CHANNEL === 'realeco'
                            || rawRecord.UPDATE_CHANNEL === 'limo'
                            || rawRecord.UPDATE_CHANNEL === 'cielo'
                            || rawRecord.UPDATE_CHANNEL === 'internal'
                            ? rawRecord.UPDATE_CHANNEL
                            : prev.UPDATE_CHANNEL,
                        STAGE_MODE_SOURCE: typeof rawRecord.STAGE_MODE_SOURCE === 'string' ? rawRecord.STAGE_MODE_SOURCE : prev.STAGE_MODE_SOURCE,
                        DISCORD_RICH_PRESENCE_ENABLED: typeof rawRecord.DISCORD_RICH_PRESENCE_ENABLED === 'boolean' ? rawRecord.DISCORD_RICH_PRESENCE_ENABLED : prev.DISCORD_RICH_PRESENCE_ENABLED,
                    }));
                }
                setManagedAiSettingsLoaded(true);
                if (cacheDirectoryResult) {
                    onInitialCacheDirectoryRef.current?.(cacheDirectoryResult);
                }
                if (updateAnswer.status === 'fulfilled' && updateAnswer.value) {
                    setUpdateStatus(updateAnswer.value);
                }
                if (discordAnswer.status === 'fulfilled' && discordAnswer.value) {
                    setDiscordPresenceStatus(discordAnswer.value);
                }
            });
        });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        const electron = getElectronBridge();
        if (!electron?.onUpdateStatusChanged) {
            return;
        }

        return electron.onUpdateStatusChanged((status) => {
            setUpdateStatus(status);
        });
    }, []);

    useEffect(() => {
        const electron = getElectronBridge();
        if (!electron?.onDiscordPresenceStatusChanged) {
            return;
        }

        return electron.onDiscordPresenceStatusChanged((status) => {
            setDiscordPresenceStatus(status);
        });
    }, []);

    useEffect(() => {
        const electron = getElectronBridge();
        if (!updateStatus?.availableVersion || updateStatus.updateSeen || !electron?.markUpdateSeen) {
            return;
        }

        let cancelled = false;
        electron.markUpdateSeen(updateStatus.availableVersion)
            .then((nextStatus) => {
                if (!cancelled) {
                    setUpdateStatus(nextStatus);
                }
            })
            .catch(() => {
                // Seeing the settings panel should never fail the panel itself.
            });
        return () => {
            cancelled = true;
        };
    }, [updateStatus?.availableVersion, updateStatus?.updateSeen]);

    const saveElectronSettings = useCallback(async () => {
        if (!isElectron && !isAndroid) {
            return;
        }
        setElectronSaveStatus('saving');
        try {
            const result = await saveManagedAiSettings(managedAiSettings, isElectron ? {
                desktopExtraEntries: [
                    ['ENABLE_UPDATE_CHECK', desktopSettings.ENABLE_UPDATE_CHECK],
                    ['ENABLE_AUTO_UPDATE', desktopSettings.ENABLE_AUTO_UPDATE],
                    ['UPDATE_CHANNEL', desktopSettings.UPDATE_CHANNEL],
                    ['DISCORD_RICH_PRESENCE_ENABLED', desktopSettings.DISCORD_RICH_PRESENCE_ENABLED],
                ],
            } : undefined);
            if (!result) {
                setElectronSaveStatus('idle');
                return;
            }
            setSavedManagedAiCredentials(result.credentials);
            // Drop the saved drafts so the field goes back to the "saved" placeholder; keep anything typed meanwhile.
            setManagedAiSettings(prev => ({
                ...prev,
                OPENAI_API_TEMPERATURE: result.normalizedTemperature,
                GEMINI_API_KEY: prev.GEMINI_API_KEY.trim() === result.clearedDrafts.geminiKeyDraft ? '' : prev.GEMINI_API_KEY,
                OPENAI_API_KEY: prev.OPENAI_API_KEY.trim() === result.clearedDrafts.openaiKeyDraft ? '' : prev.OPENAI_API_KEY,
            }));
            setElectronSaveStatus('saved');
            if (saveStatusTimerRef.current !== null) {
                clearTimeout(saveStatusTimerRef.current);
            }
            saveStatusTimerRef.current = setTimeout(() => {
                saveStatusTimerRef.current = null;
                setElectronSaveStatus('idle');
            }, 2000);
        } catch (error) {
            console.warn('[Settings] Failed to save managed AI settings', error);
            setElectronSaveStatus('idle');
        }
    }, [isElectron, isAndroid, managedAiSettings, desktopSettings]);

    const handleClearAiApiKey = useCallback(async (key: 'GEMINI_API_KEY' | 'OPENAI_API_KEY') => {
        const credentials = await clearManagedAiApiKey(key, savedManagedAiCredentials.AI_PROVIDER);
        if (!credentials) {
            return;
        }
        setSavedManagedAiCredentials(prev => ({
            ...prev,
            [key]: credentials[key],
            OPENAI_API_KEY_ENDPOINT: credentials.OPENAI_API_KEY_ENDPOINT,
        }));
        setManagedAiSettings(prev => ({ ...prev, [key]: '' }));
    }, [savedManagedAiCredentials.AI_PROVIDER]);

    const handleToggleDiscordPresence = useCallback(async (enabled: boolean) => {
        setDesktopSettings(prev => ({
            ...prev,
            DISCORD_RICH_PRESENCE_ENABLED: enabled,
        }));
        const electron = getElectronBridge();
        await electron?.saveSettings('DISCORD_RICH_PRESENCE_ENABLED', enabled);
        const status = electron && hasElectronMethod('getDiscordPresenceStatus')
            ? await electron.getDiscordPresenceStatus()
            : null;
        if (status) {
            setDiscordPresenceStatus(status);
        }
    }, []);

    const handleToggleUpdateCheck = useCallback(async () => {
        const electron = getElectronBridge();
        if (!electron) {
            return;
        }

        const nextEnabled = !desktopSettings.ENABLE_UPDATE_CHECK;
        const nextSettings = {
            ...desktopSettings,
            ENABLE_UPDATE_CHECK: nextEnabled,
            ENABLE_AUTO_UPDATE: nextEnabled ? desktopSettings.ENABLE_AUTO_UPDATE : false,
        };

        setDesktopSettings(nextSettings);
        await electron.saveSettings('ENABLE_UPDATE_CHECK', nextSettings.ENABLE_UPDATE_CHECK);
        if (!nextSettings.ENABLE_AUTO_UPDATE) {
            await electron.saveSettings('ENABLE_AUTO_UPDATE', false);
        }

        const status = hasElectronMethod('getUpdateStatus') ? await electron.getUpdateStatus() : null;
        if (status) {
            setUpdateStatus(status);
        }
    }, [desktopSettings]);

    const handleToggleAutoUpdate = useCallback(async () => {
        const electron = getElectronBridge();
        if (!electron || !desktopSettings.ENABLE_UPDATE_CHECK || !updateStatus?.autoUpdateSupported) {
            return;
        }

        const nextEnabled = !desktopSettings.ENABLE_AUTO_UPDATE;
        setDesktopSettings(prev => ({ ...prev, ENABLE_AUTO_UPDATE: nextEnabled }));
        await electron.saveSettings('ENABLE_AUTO_UPDATE', nextEnabled);

        const status = hasElectronMethod('getUpdateStatus') ? await electron.getUpdateStatus() : null;
        if (status) {
            setUpdateStatus(status);
        }
    }, [desktopSettings.ENABLE_UPDATE_CHECK, desktopSettings.ENABLE_AUTO_UPDATE, updateStatus?.autoUpdateSupported]);

    const handleUpdateChannelChange = useCallback(async (channel: 'realeco' | 'limo' | 'cielo') => {
        const electron = getElectronBridge();
        if (!electron) {
            return;
        }

        setDesktopSettings((current) => ({ ...current, UPDATE_CHANNEL: channel }));
        await electron.saveSettings('UPDATE_CHANNEL', channel);

        const status = hasElectronMethod('getUpdateStatus') ? await electron.getUpdateStatus() : null;
        if (status) {
            setUpdateStatus(status);
        }
    }, []);

    const handleCheckForUpdates = useCallback(async () => {
        const electron = getElectronBridge();
        if (!electron || !hasElectronMethod('checkForUpdates')) {
            return;
        }

        const status = await electron.checkForUpdates();
        setUpdateStatus(status);
    }, []);

    const handleDownloadUpdate = useCallback(async () => {
        const electron = getElectronBridge();
        if (!electron || !hasElectronMethod('downloadUpdate')) {
            return;
        }

        const status = await electron.downloadUpdate();
        setUpdateStatus(status);
    }, []);

    const handleInstallUpdate = useCallback(async () => {
        const electron = getElectronBridge();
        if (electron && hasElectronMethod('quitAndInstallUpdate')) {
            await electron.quitAndInstallUpdate();
        }
    }, []);

    const handleOpenChinaDownload = useCallback(() => openOutsideLink(QUARK_DOWNLOAD_URL), []);
    const handleOpenBaiduDownload = useCallback(() => openOutsideLink(BAIDU_DOWNLOAD_URL), []);

    const updateBadgeLabel = useMemo(() => {
        if (!desktopSettings.ENABLE_UPDATE_CHECK || updateStatus?.status === 'disabled') {
            return t('options.updateCheckDisabled') || 'Disabled';
        }

        if (updateStatus?.status === 'checking') {
            return t('options.updateChecking') || 'Checking...';
        }

        if (updateStatus?.availableVersion) {
            return `${t('options.updateAvailable') || 'Found'} v${updateStatus.availableVersion}`;
        }

        if (updateStatus?.status === 'latest') {
            return t('options.updateLatest') || 'Up to date';
        }

        if (updateStatus?.status === 'error') {
            return t('options.updateCheckFailed') || 'Check failed';
        }

        if (updateStatus?.status === 'unsupported') {
            return t('options.updateUnsupported') || 'Unavailable';
        }

        return t('options.updateLatest') || 'Up to date';
    }, [desktopSettings.ENABLE_UPDATE_CHECK, t, updateStatus]);

    const canDownloadUpdate = Boolean(
        desktopSettings.ENABLE_UPDATE_CHECK &&
        updateStatus?.autoUpdateSupported &&
        updateStatus.availableVersion &&
        updateStatus.status !== 'downloading' &&
        updateStatus.status !== 'downloaded',
    );
    const canEnableAutoUpdate = Boolean(desktopSettings.ENABLE_UPDATE_CHECK && updateStatus?.autoUpdateSupported);

    const savedAiApiKeys = useMemo(() => ({
        GEMINI_API_KEY: savedManagedAiCredentials.GEMINI_API_KEY,
        OPENAI_API_KEY: savedManagedAiCredentials.OPENAI_API_KEY,
    }), [savedManagedAiCredentials.GEMINI_API_KEY, savedManagedAiCredentials.OPENAI_API_KEY]);

    return {
        desktopSettings,
        combinedElectronSettings,
        setCombinedElectronSettings,
        savedAiApiKeys,
        savedOpenAIKeyEndpoint: savedManagedAiCredentials.OPENAI_API_KEY_ENDPOINT,
        aiApiKeyStatus,
        electronSaveStatus,
        updateStatus,
        discordPresenceStatus,
        updateBadgeLabel,
        canDownloadUpdate,
        canEnableAutoUpdate,
        saveElectronSettings,
        handleClearAiApiKey,
        handleToggleDiscordPresence,
        handleToggleUpdateCheck,
        handleToggleAutoUpdate,
        handleUpdateChannelChange,
        handleCheckForUpdates,
        handleDownloadUpdate,
        handleInstallUpdate,
        handleOpenChinaDownload,
        handleOpenBaiduDownload,
    };
};
