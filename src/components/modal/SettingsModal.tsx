import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'framer-motion';
import type { MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import type {
    DualTheme,
    LyricData,
    NowPlayingConnectionStatus,
    ReplayGainMode,
    SongResult,
    StageSource,
    StageStatus,
    Theme,
    ThemeMode,
} from '../../types';
import type { LyricFilterDraft } from './LyricFilterSettingsModal';
import type { PlayerCapConnectionStatus } from '../../types/playerCap';
import type { ObsBrowserSourceStatus } from '../../types/obsBrowserSource';
import type { LyricApiStatus } from '../../types/lyricApi';
import type { ThemeCacheSongKey } from '../../services/themeCache';
import type { ThemeGenerationSource } from '../../services/themePreferences';
import type { SettingsModalState, SettingsSubviewId, VisualizerSettingsSection } from '../../stores/useSettingsModalStore';
import { PageHeader } from './settings/kit';
import { SettingsKitThemeContext, settingsTokens } from './settings/kit/kitTheme';
import { kitMotionTokens, useKitReducedMotion } from './settings/kit/motion';
import HelpPage from './settings/pages/HelpPage';
import { SettingsPageContext, type CacheCategory, type SettingsPageContextValue } from './settings/pages/settingsPageContext';
import meowImageUrl from '../../../build/miao.png';
import { SettingsAnchorProvider } from './settings/navigation/SettingsAnchorContext';
import SettingsSearchResults from './settings/navigation/SettingsSearchResults';
import SettingsSideList from './settings/navigation/SettingsSideList';
import SettingsCompactNav from './settings/navigation/SettingsCompactNav';
import { isSettingsSectionSubview } from './settings/navigation/settingsLastSection';
import { SettingsModalSubviews } from './settings/SettingsModalSubviews';
import { useSettingsNavigation } from './settings/hooks/useSettingsNavigation';
import { useSettingsAiAndDesktop } from './settings/hooks/useSettingsAiAndDesktop';
import { useSettingsNavidrome } from './settings/hooks/useSettingsNavidrome';
import { useSettingsCacheStorage } from './settings/hooks/useSettingsCacheStorage';
import { runsOnWindows } from '../../utils/platform';
import { getRuntimePlatform, registerAndroidBackHandler } from '../../platform/runtime';
import { useDialogA11y } from '../shared/useDialogA11y';
import { selectPlayerChromeSettingsSnapshot, usePlayerChromeSettingsStore } from '../../stores/usePlayerChromeSettingsStore';
import { selectThemeSettingsSnapshot, useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { selectDesktopSettingsSnapshot, useDesktopSettingsStore } from '../../stores/useDesktopSettingsStore';
import { useSettingsModalStore } from '../../stores/useSettingsModalStore';

// Settings dialog shell: handles safe-area layout, dialog a11y, Android back cascade, domain hook assembly, memoized page context, and subviews.

interface SettingsModalProps {
    onClose: () => void;
    returnFocusRef?: React.RefObject<HTMLElement | null>;
    initialTab?: 'help' | 'options';
    initialSubview?: SettingsSubviewId | null;
    initialVisualizerSection?: VisualizerSettingsSection | null;
    /** A section inside the subview to land on, rather than its top. */
    initialAnchor?: SettingsModalState['initialAnchor'];
    /** Changes with every openSettings call: the request is applied again even when it names the same subview. */
    requestSeq?: number;
    theme?: Theme;
    bgMode: ThemeMode;
    onApplyDefaultTheme: () => void;
    onApplyAiTheme?: () => void;
    hasAiTheme?: boolean;
    hasCustomTheme: boolean;
    isGeneratingTheme?: boolean;
    hasCurrentSong?: boolean;
    onGenerateSongTheme?: (() => Promise<unknown>) | (() => void);
    themeParkInitialTheme: DualTheme;
    isCustomThemePreferred: boolean;
    songThemeAutoSwitchEnabled: boolean;
    songThemeAutoGenerateEnabled: boolean;
    onSaveCustomTheme: (dualTheme: DualTheme) => void;
    onSaveAiTheme: (dualTheme: DualTheme, song: SongResult | null, songKey: ThemeCacheSongKey | null) => void;
    onApplyCustomTheme: () => void;
    onToggleCustomThemePreferred: (enabled: boolean) => void;
    onToggleSongThemeAutoSwitch: (enabled: boolean) => void;
    themeGenerationSource: ThemeGenerationSource;
    onChangeThemeGenerationSource: (source: ThemeGenerationSource, options?: { silent?: boolean }) => void;
    onToggleSongThemeAutoGenerate: (enabled: boolean) => void;
    onToggleNavidrome?: (enabled: boolean) => void;
    loadLyricFilterPreview: () => Promise<LyricData | null>;
    currentLyrics: LyricData | null;
    lyricCurrentTime: MotionValue<number>;
    currentSongTitle?: string | null;
    onSaveLyricFilterPattern: (draft: LyricFilterDraft) => Promise<void> | void;
    stageStatus?: StageStatus | null;
    stageSource?: StageSource | null;
    onToggleStageMode?: (enabled: boolean) => Promise<void> | void;
    onStageSourceChange?: (source: StageSource) => Promise<void> | void;
    onRegenerateStageToken?: () => Promise<void> | void;
    nowPlayingConnectionStatus?: NowPlayingConnectionStatus;
    playerCapConnectionStatus?: PlayerCapConnectionStatus;
    playerCapPlayers?: string[];
    obsBrowserSourceStatus?: ObsBrowserSourceStatus | null;
    onToggleObsBrowserSource?: (enabled: boolean) => Promise<void> | void;
    onRegenerateObsBrowserSourceToken?: () => Promise<void> | void;
    lyricApiStatus?: LyricApiStatus | null;
    onToggleLyricApi?: (enabled: boolean) => Promise<void> | void;
    onAudioOutputDeviceChange: (deviceId: string) => Promise<boolean> | boolean;
    replayGainMode: ReplayGainMode;
    onReplayGainModeChange: (mode: ReplayGainMode) => void;
    onToggleTransparentPlayerBackground?: (enabled: boolean) => Promise<void> | void;
    aiTheme?: DualTheme | null;
    customTheme?: DualTheme | null;
}

const EMPTY_PLAYER_CAP_PLAYERS: string[] = [];
const SHELL_TRANSITION = { duration: 0.24, ease: 'easeOut' as const };
// The move is one transform rather than y and scale. motion hands opacity and transform to the
// browser's compositor but steps y and scale itself on the page's frames, so when the page was
// busy while the window opened (opening on the options tab counts the cache, a 125-175 ms task
// on a used install), the window faded in standing still and then jumped into place. The rest
// value is written out: motion reads a 'none' target as the start with every number set to 0,
// which is scale(0).
const PANEL_MOTION = {
    initial: { opacity: 0, transform: 'translateY(20px) scale(0.98)' },
    animate: { opacity: 1, transform: 'translateY(0px) scale(1)' },
    exit: { opacity: 0, transform: 'translateY(16px) scale(0.985)' },
};

const SettingsModal: React.FC<SettingsModalProps> = ({
    onClose,
    returnFocusRef,
    initialTab = 'help',
    initialSubview = null,
    initialVisualizerSection = null,
    initialAnchor = null,
    requestSeq = 0,
    theme,
    bgMode,
    onApplyDefaultTheme,
    onApplyAiTheme,
    hasAiTheme = false,
    hasCustomTheme,
    isGeneratingTheme = false,
    hasCurrentSong = false,
    onGenerateSongTheme,
    themeParkInitialTheme,
    isCustomThemePreferred,
    songThemeAutoSwitchEnabled,
    songThemeAutoGenerateEnabled,
    onSaveCustomTheme,
    onSaveAiTheme,
    onApplyCustomTheme,
    onToggleCustomThemePreferred,
    onToggleSongThemeAutoSwitch,
    themeGenerationSource,
    onChangeThemeGenerationSource,
    onToggleSongThemeAutoGenerate,
    onToggleNavidrome,
    loadLyricFilterPreview,
    currentLyrics,
    lyricCurrentTime,
    currentSongTitle,
    onSaveLyricFilterPattern,
    stageStatus = null,
    stageSource = null,
    onToggleStageMode,
    onStageSourceChange,
    onRegenerateStageToken,
    nowPlayingConnectionStatus = 'disabled',
    playerCapConnectionStatus = 'idle',
    playerCapPlayers = EMPTY_PLAYER_CAP_PLAYERS,
    obsBrowserSourceStatus = null,
    onToggleObsBrowserSource,
    onRegenerateObsBrowserSourceToken,
    lyricApiStatus = null,
    onToggleLyricApi,
    onAudioOutputDeviceChange,
    replayGainMode,
    onReplayGainModeChange,
    onToggleTransparentPlayerBackground,
    aiTheme,
    customTheme,
}) => {
    const { t, i18n } = useTranslation();
    // Track the press origin per overlay so nested subview backdrops do not overwrite each other.
    const overlayMouseDownTargetsRef = useRef(new WeakSet<HTMLDivElement>());
    const {
        voiceInputPauseEnabled,
        openPlayerOnLaunch,
        handleToggleVoiceInputPause: onToggleVoiceInputPause,
        handleToggleOpenPlayerOnLaunch: onToggleOpenPlayerOnLaunch,
    } = useDesktopSettingsStore(useShallow(selectDesktopSettingsSnapshot));
    const { isDaylight } = useThemeSettingsStore(useShallow(selectThemeSettingsSnapshot));
    const {
        handleToggleTransparentPlayerBackground: onToggleTransparentPlayerBackgroundFromStore,
    } = usePlayerChromeSettingsStore(useShallow(selectPlayerChromeSettingsSnapshot));
    const runtimePlatform = getRuntimePlatform();
    const isElectron = runtimePlatform === 'electron';
    const isAndroid = runtimePlatform === 'android';

    const resolvedToggleTransparentPlayerBackground = onToggleTransparentPlayerBackground ?? onToggleTransparentPlayerBackgroundFromStore;
    const setIsSubSettingsViewOpen = useSettingsModalStore(state => state.setIsSubSettingsViewOpen);

    const navigation = useSettingsNavigation({
        initialTab,
        initialSubview,
        initialAnchor,
        requestSeq,
        isElectron,
        isAndroid,
        t,
        language: i18n.language,
    });
    const cacheStorage = useSettingsCacheStorage(navigation.activeTab);
    const aiAndDesktop = useSettingsAiAndDesktop({
        isElectron,
        isAndroid,
        t,
        onInitialCacheDirectory: cacheStorage.applyInitialCacheDirectory,
    });
    const navidrome = useSettingsNavidrome(onToggleNavidrome);

    const [showVisPlayground, setShowVisPlayground] = useState(false);
    const [showThemePark, setShowThemePark] = useState(false);
    const [showSceneWindow, setShowSceneWindow] = useState(false);
    const [showModsWindow, setShowModsWindow] = useState(false);
    const [showLyricFilterSettings, setShowLyricFilterSettings] = useState(false);
    const [showGlobalLyricOffset, setShowGlobalLyricOffset] = useState(false);
    const [showAiHelpPrompt, setShowAiHelpPrompt] = useState(false);
    const [showReleaseNotes, setShowReleaseNotes] = useState(false);
    const [, setAuthorClickCount] = useState(0);
    const [meowEasterEgg, setMeowEasterEgg] = useState<{ id: number } | null>(null);
    const shouldCloseModalOnSubviewBack = initialSubview !== null && !isSettingsSectionSubview(initialSubview);

    useEffect(() => {
        setShowVisPlayground(initialSubview === 'visualizer');
        setShowThemePark(initialSubview === 'themePark');
        setShowSceneWindow(initialSubview === 'scene');
        setShowModsWindow(initialSubview === 'modsWindow');
        setShowLyricFilterSettings(initialSubview === 'lyricFilter');
        setShowGlobalLyricOffset(initialSubview === 'globalLyricOffset');
        // requestSeq: a repeated request for the same subview is applied again (see useSettingsModalStore).
    }, [initialSubview, requestSeq]);

    useEffect(() => {
        if (aiAndDesktop.aiApiKeyStatus === 'missing' && themeGenerationSource === 'ai') {
            onChangeThemeGenerationSource('cover', { silent: true });
        }
    }, [aiAndDesktop.aiApiKeyStatus, onChangeThemeGenerationSource, themeGenerationSource]);

    const handleAuthorLabelClick = useCallback(() => {
        setAuthorClickCount((prev) => {
            const nextCount = prev + 1;

            if (nextCount >= 7) {
                const id = Date.now();
                setMeowEasterEgg({ id });
                window.setTimeout(() => {
                    setMeowEasterEgg((current) => (current?.id === id ? null : current));
                }, 2200);
                return 0;
            }

            return nextCount;
        });
    }, []);

    const overlayBackground = isDaylight ? 'rgba(0,0,0,0.32)' : 'rgba(0,0,0,0.5)';

    const handleOverlayMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) {
            overlayMouseDownTargetsRef.current.add(event.currentTarget);
            return;
        }

        overlayMouseDownTargetsRef.current.delete(event.currentTarget);
    }, []);

    // Close only the active overlay layer when its own backdrop is clicked.
    const handleBackdropClose = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        const wasMouseDownOnOverlay = overlayMouseDownTargetsRef.current.has(event.currentTarget);
        overlayMouseDownTargetsRef.current.delete(event.currentTarget);

        if (event.target !== event.currentTarget || !wasMouseDownOnOverlay) {
            return;
        }

        event.stopPropagation();
        onClose();
    }, [onClose]);

    const isAnySubviewOpen = showVisPlayground
        || showThemePark
        || showSceneWindow
        || showModsWindow
        || showLyricFilterSettings
        || showGlobalLyricOffset
        || showAiHelpPrompt
        || showReleaseNotes;

    const isPresent = useIsPresent();
    const panelRef = useRef<HTMLDivElement>(null);

    // Escape reaches this window only with none of its four dialogs open: they are sheets, and an
    // open sheet takes the key on the document and stops it (shared/Sheet.tsx). A menu or a pick
    // list that is open takes the key before this window hears it as well. The two work windows
    // leave Escape to their owner, so they are what it can find open here.
    const isWorkWindowOpen = showVisPlayground || showThemePark || showSceneWindow || showModsWindow;

    const closeSubviewOrModal = useCallback((closeSubview: () => void) => {
        if (shouldCloseModalOnSubviewBack) {
            onClose();
            return;
        }

        closeSubview();
    }, [onClose, shouldCloseModalOnSubviewBack]);

    const closeWorkWindows = useCallback(() => {
        if (shouldCloseModalOnSubviewBack) {
            onClose();
            return;
        }
        setShowVisPlayground(false);
        setShowThemePark(false);
        setShowSceneWindow(false);
        setShowModsWindow(false);
    }, [onClose, shouldCloseModalOnSubviewBack]);

    useDialogA11y({
        isOpen: isPresent,
        panelRef,
        onClose: () => {
            if (isWorkWindowOpen) {
                closeWorkWindows();
            } else {
                onClose();
            }
        },
        returnFocusRef,
        handleAndroidBack: false,
        trapFocus: !isWorkWindowOpen,
    });

    // Android hardware/gesture Back cascades through nested Settings subviews before closing Settings itself.
    useEffect(() => {
        if (!isAndroid || !isAnySubviewOpen) {
            return undefined;
        }
        return registerAndroidBackHandler(() => {
            if (showReleaseNotes) {
                setShowReleaseNotes(false);
                return true;
            }
            if (showAiHelpPrompt) {
                setShowAiHelpPrompt(false);
                return true;
            }
            if (showLyricFilterSettings) {
                closeSubviewOrModal(() => setShowLyricFilterSettings(false));
                return true;
            }
            if (showGlobalLyricOffset) {
                closeSubviewOrModal(() => setShowGlobalLyricOffset(false));
                return true;
            }
            closeWorkWindows();
            return true;
        });
    }, [
        isAndroid,
        isAnySubviewOpen,
        showReleaseNotes,
        showAiHelpPrompt,
        showLyricFilterSettings,
        showGlobalLyricOffset,
        closeSubviewOrModal,
        closeWorkWindows,
    ]);

    useEffect(() => {
        setIsSubSettingsViewOpen(isAnySubviewOpen);

        return () => {
            setIsSubSettingsViewOpen(false);
        };
    }, [isAnySubviewOpen, setIsSubSettingsViewOpen]);

    const handleOpenVisPlayground = useCallback(() => setShowVisPlayground(true), []);
    const handleOpenThemePark = useCallback(() => setShowThemePark(true), []);
    const handleOpenSceneWindow = useCallback(() => setShowSceneWindow(true), []);
    const handleOpenModsWindow = useCallback(() => setShowModsWindow(true), []);
    const handleOpenGlobalLyricOffsetSettings = useCallback(() => setShowGlobalLyricOffset(true), []);
    const handleOpenLyricFilterSettings = useCallback(() => setShowLyricFilterSettings(true), []);
    const handleOpenReleaseNotes = useCallback(() => setShowReleaseNotes(true), []);
    const handleOpenAiHelpPrompt = useCallback(() => setShowAiHelpPrompt(true), []);
    const handleCloseVisPlayground = useCallback(() => closeSubviewOrModal(() => setShowVisPlayground(false)), [closeSubviewOrModal]);
    const handleCloseThemePark = useCallback(() => closeSubviewOrModal(() => setShowThemePark(false)), [closeSubviewOrModal]);
    const handleDismissThemePark = useCallback(() => setShowThemePark(false), []);
    const handleCloseSceneWindow = useCallback(() => closeSubviewOrModal(() => setShowSceneWindow(false)), [closeSubviewOrModal]);
    const handleCloseModsWindow = useCallback(() => closeSubviewOrModal(() => setShowModsWindow(false)), [closeSubviewOrModal]);
    const handleCloseLyricFilterSettings = useCallback(() => closeSubviewOrModal(() => setShowLyricFilterSettings(false)), [closeSubviewOrModal]);
    const handleCloseGlobalLyricOffset = useCallback(() => closeSubviewOrModal(() => setShowGlobalLyricOffset(false)), [closeSubviewOrModal]);
    const handleCloseAiHelpPrompt = useCallback(() => setShowAiHelpPrompt(false), []);
    const handleCloseReleaseNotes = useCallback(() => setShowReleaseNotes(false), []);

    const {
        handleChooseCacheDirectory,
        handleClear: handleClearCache,
    } = cacheStorage;

    const handleToggleTransparentPlayerBackground = useCallback((enabled: boolean) => {
        void Promise.resolve(resolvedToggleTransparentPlayerBackground(enabled));
    }, [resolvedToggleTransparentPlayerBackground]);

    const handleChooseCacheDirectoryVoid = useCallback(() => {
        void handleChooseCacheDirectory();
    }, [handleChooseCacheDirectory]);

    const handleClearCacheVoid = useCallback((category: CacheCategory) => {
        void handleClearCache(category);
    }, [handleClearCache]);

    const handleToggleVoiceInputPauseAction = useCallback(() => {
        onToggleVoiceInputPause(!voiceInputPauseEnabled);
    }, [onToggleVoiceInputPause, voiceInputPauseEnabled]);

    const kitTheme = useMemo(() => ({ isDaylight, theme }), [isDaylight, theme]);
    const reducedKitMotion = useKitReducedMotion();
    const ActivePage = navigation.ActivePage;

    const pageContext: SettingsPageContextValue = useMemo(() => ({
        isElectron,
        isAndroid,
        themeControls: {
            bgMode,
            hasAiTheme,
            hasCustomTheme,
            isGeneratingTheme,
            hasCurrentSong,
            isCustomThemePreferred,
            songThemeAutoSwitchEnabled,
            songThemeAutoGenerateEnabled,
            themeGenerationSource,
            aiApiKeyStatus: aiAndDesktop.aiApiKeyStatus,
            onApplyDefaultTheme,
            onApplyAiTheme,
            onApplyCustomTheme,
            onGenerateSongTheme,
            onToggleCustomThemePreferred,
            onToggleSongThemeAutoSwitch,
            onToggleSongThemeAutoGenerate,
            onChangeThemeGenerationSource,
        },
        onOpenVisPlayground: handleOpenVisPlayground,
        onOpenThemePark: handleOpenThemePark,
        onOpenSceneWindow: handleOpenSceneWindow,
        onOpenModsWindow: handleOpenModsWindow,
        onToggleTransparentPlayerBackground: handleToggleTransparentPlayerBackground,
        viewProps: {
            appearance: {
                bgMode,
                isCustomThemePreferred,
                onApplyCustomTheme,
                onToggleSongThemeAutoGenerate,
                onToggleSongThemeAutoSwitch,
                onChangeThemeGenerationSource,
                onSaveCustomTheme,
                songThemeAutoSwitchEnabled,
                songThemeAutoGenerateEnabled,
                aiTheme,
                customTheme,
            },
            playback: {
                onAudioOutputDeviceChange,
                onOpenGlobalLyricOffsetSettings: handleOpenGlobalLyricOffsetSettings,
                onOpenLyricFilterSettings: handleOpenLyricFilterSettings,
                replayGainMode,
                onReplayGainModeChange,
            },
            integration: {
                navidrome: {
                    navidromeConfigured: navidrome.navidromeConfigured,
                    navidromeEnabled: navidrome.navidromeEnabled,
                    navidromePassword: navidrome.navidromePassword,
                    navidromeServerProfile: navidrome.navidromeServerProfile,
                    navidromeTestStatus: navidrome.navidromeTestStatus,
                    navidromeTestError: navidrome.navidromeTestError,
                    navidromeUrl: navidrome.navidromeUrl,
                    navidromeUsername: navidrome.navidromeUsername,
                    navidromeCanRestorePreset: navidrome.navidromeCanRestorePreset,
                    navidromeRestoreFailed: navidrome.navidromeRestoreFailed,
                    navidromeRestoring: navidrome.navidromeRestoring,
                    navidromeUsesPreset: navidrome.navidromeUsesPreset,
                    onRestoreNavidromePreset: navidrome.handleRestoreNavidromePreset,
                    onClearNavidrome: navidrome.handleClearNavidrome,
                    onToggleNavidrome: navidrome.handleToggleNavidromeEnabled,
                    setNavidromePassword: navidrome.setNavidromePassword,
                    setNavidromeUrl: navidrome.setNavidromeUrl,
                    setNavidromeUsername: navidrome.setNavidromeUsername,
                    testNavidromeConnection: navidrome.testNavidromeConnection,
                },
                discord: {
                    enabled: aiAndDesktop.desktopSettings.DISCORD_RICH_PRESENCE_ENABLED,
                    onToggle: aiAndDesktop.handleToggleDiscordPresence,
                    status: aiAndDesktop.discordPresenceStatus,
                },
                lyricApi: {
                    status: lyricApiStatus,
                    onToggle: onToggleLyricApi,
                },
                stage: {
                    nowPlayingConnectionStatus,
                    playerCapConnectionStatus,
                    playerCapPlayers,
                    obsBrowserSourceStatus,
                    onRegenerateObsBrowserSourceToken,
                    onRegenerateStageToken,
                    onStageSourceChange,
                    onToggleObsBrowserSource,
                    onToggleStageMode,
                    stageSource,
                    stageStatus,
                },
            },
            storage: {
                cacheDirectory: cacheStorage.cacheDirectory,
                cacheDirectoryIsDefault: cacheStorage.cacheDirectoryIsDefault,
                cacheDirectoryStatus: cacheStorage.cacheDirectoryStatus,
                cacheSizes: cacheStorage.cacheSizes,
                isCleaning: cacheStorage.isCleaning,
                mediaCount: cacheStorage.mediaCount,
                onChooseCacheDirectory: handleChooseCacheDirectoryVoid,
                onClear: handleClearCacheVoid,
                onRefreshCacheUsage: cacheStorage.fetchCacheUsage,
            },
            desktop: {
                model: {
                    canDownloadUpdate: aiAndDesktop.canDownloadUpdate,
                    canEnableAutoUpdate: aiAndDesktop.canEnableAutoUpdate,
                    electronSaveStatus: aiAndDesktop.electronSaveStatus,
                    electronSettings: aiAndDesktop.combinedElectronSettings,
                    onCheckForUpdates: aiAndDesktop.handleCheckForUpdates,
                    onClearAiApiKey: aiAndDesktop.handleClearAiApiKey,
                    onDownloadUpdate: aiAndDesktop.handleDownloadUpdate,
                    onInstallUpdate: aiAndDesktop.handleInstallUpdate,
                    onOpenBaiduDownload: aiAndDesktop.handleOpenBaiduDownload,
                    onOpenChinaDownload: aiAndDesktop.handleOpenChinaDownload,
                    onUpdateChannelChange: aiAndDesktop.handleUpdateChannelChange,
                    onSaveElectronSettings: aiAndDesktop.saveElectronSettings,
                    onToggleAutoUpdate: aiAndDesktop.handleToggleAutoUpdate,
                    onToggleUpdateCheck: aiAndDesktop.handleToggleUpdateCheck,
                    savedAiApiKeys: aiAndDesktop.savedAiApiKeys,
                    savedOpenAIKeyEndpoint: aiAndDesktop.savedOpenAIKeyEndpoint,
                    setElectronSettings: aiAndDesktop.setCombinedElectronSettings,
                    updateBadgeLabel: aiAndDesktop.updateBadgeLabel,
                    updateStatus: aiAndDesktop.updateStatus,
                },
                preferences: {
                    onToggleOpenPlayerOnLaunch,
                    openPlayerOnLaunch,
                },
            },
            lab: {
                voiceInputPause: {
                    enabled: voiceInputPauseEnabled,
                    supported: isElectron && runsOnWindows(),
                    onToggle: handleToggleVoiceInputPauseAction,
                },
            },
        },
    }), [
        isElectron,
        isAndroid,
        bgMode,
        hasAiTheme,
        hasCustomTheme,
        isGeneratingTheme,
        hasCurrentSong,
        isCustomThemePreferred,
        songThemeAutoSwitchEnabled,
        songThemeAutoGenerateEnabled,
        themeGenerationSource,
        aiAndDesktop.aiApiKeyStatus,
        aiAndDesktop.desktopSettings.DISCORD_RICH_PRESENCE_ENABLED,
        aiAndDesktop.handleToggleDiscordPresence,
        aiAndDesktop.discordPresenceStatus,
        aiAndDesktop.canDownloadUpdate,
        aiAndDesktop.canEnableAutoUpdate,
        aiAndDesktop.electronSaveStatus,
        aiAndDesktop.combinedElectronSettings,
        aiAndDesktop.handleCheckForUpdates,
        aiAndDesktop.handleClearAiApiKey,
        aiAndDesktop.handleDownloadUpdate,
        aiAndDesktop.handleInstallUpdate,
        aiAndDesktop.handleOpenBaiduDownload,
        aiAndDesktop.handleOpenChinaDownload,
        aiAndDesktop.handleUpdateChannelChange,
        aiAndDesktop.saveElectronSettings,
        aiAndDesktop.handleToggleAutoUpdate,
        aiAndDesktop.handleToggleUpdateCheck,
        aiAndDesktop.savedAiApiKeys,
        aiAndDesktop.savedOpenAIKeyEndpoint,
        aiAndDesktop.setCombinedElectronSettings,
        aiAndDesktop.updateBadgeLabel,
        aiAndDesktop.updateStatus,
        onApplyDefaultTheme,
        onApplyAiTheme,
        onApplyCustomTheme,
        onGenerateSongTheme,
        onToggleCustomThemePreferred,
        onToggleSongThemeAutoSwitch,
        onToggleSongThemeAutoGenerate,
        onChangeThemeGenerationSource,
        handleOpenVisPlayground,
        handleOpenThemePark,
        handleOpenSceneWindow,
        handleOpenModsWindow,
        handleToggleTransparentPlayerBackground,
        onSaveCustomTheme,
        aiTheme,
        customTheme,
        onAudioOutputDeviceChange,
        handleOpenGlobalLyricOffsetSettings,
        handleOpenLyricFilterSettings,
        replayGainMode,
        onReplayGainModeChange,
        navidrome.navidromeConfigured,
        navidrome.navidromeEnabled,
        navidrome.navidromePassword,
        navidrome.navidromeServerProfile,
        navidrome.navidromeTestStatus,
        navidrome.navidromeTestError,
        navidrome.navidromeUrl,
        navidrome.navidromeUsername,
        navidrome.navidromeCanRestorePreset,
        navidrome.navidromeRestoreFailed,
        navidrome.navidromeRestoring,
        navidrome.navidromeUsesPreset,
        navidrome.handleRestoreNavidromePreset,
        navidrome.handleClearNavidrome,
        navidrome.handleToggleNavidromeEnabled,
        navidrome.setNavidromePassword,
        navidrome.setNavidromeUrl,
        navidrome.setNavidromeUsername,
        navidrome.testNavidromeConnection,
        lyricApiStatus,
        onToggleLyricApi,
        nowPlayingConnectionStatus,
        playerCapConnectionStatus,
        playerCapPlayers,
        obsBrowserSourceStatus,
        onRegenerateObsBrowserSourceToken,
        onRegenerateStageToken,
        onStageSourceChange,
        onToggleObsBrowserSource,
        onToggleStageMode,
        stageSource,
        stageStatus,
        cacheStorage.cacheDirectory,
        cacheStorage.cacheDirectoryIsDefault,
        cacheStorage.cacheDirectoryStatus,
        cacheStorage.cacheSizes,
        cacheStorage.isCleaning,
        cacheStorage.mediaCount,
        cacheStorage.fetchCacheUsage,
        handleChooseCacheDirectoryVoid,
        handleClearCacheVoid,
        onToggleOpenPlayerOnLaunch,
        openPlayerOnLaunch,
        voiceInputPauseEnabled,
        handleToggleVoiceInputPauseAction,
    ]);

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={SHELL_TRANSITION}
            role="presentation"
            data-folia-keyboard-window="true"
            data-ponder-page-scope={navigation.activeTab === 'help' ? 'help-page' : 'settings-page'}
            className={isAndroid
                ? `fixed inset-0 z-[100] flex items-center justify-center ${navigation.isWideSettingsLayout ? '' : 'p-0'}`
                : 'fixed inset-0 z-[100] flex items-center justify-center px-4 py-8 sm:px-5 sm:py-12'}
            style={isAndroid && navigation.isWideSettingsLayout
                ? {
                    backgroundColor: overlayBackground,
                    paddingTop: 'calc(var(--folia-safe-top, 0px) + 12px)',
                    paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)',
                    paddingBottom: 'calc(var(--folia-safe-bottom, 0px) + 12px)',
                    paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)',
                }
                : { backgroundColor: overlayBackground }}
            onMouseDown={handleOverlayMouseDown}
            onClick={handleBackdropClose}
        >
            <motion.div
                ref={panelRef}
                {...PANEL_MOTION}
                transition={SHELL_TRANSITION}
                role="dialog"
                aria-modal="true"
                aria-label={t('options.settingsWindowName')}
                tabIndex={-1}
                data-android-settings={isAndroid ? 'true' : undefined}
                className={isAndroid
                    ? `st-window st-window-android relative overflow-hidden bg-[var(--st-win)] text-[color:var(--st-t1)] ${navigation.isWideSettingsLayout
                        ? 'grid h-full max-h-[860px] w-full max-w-[1040px] grid-cols-[264px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] rounded-2xl shadow-[0_36px_90px_rgba(0,0,0,0.5),0_0_0_1px_var(--st-line2)]'
                        : 'flex h-[100dvh] w-full flex-col rounded-none'}`
                    : 'st-window relative flex h-[90vh] w-full flex-col overflow-hidden rounded-2xl bg-[var(--st-win)] text-[color:var(--st-t1)] shadow-[0_36px_90px_rgba(0,0,0,0.5),0_0_0_1px_var(--st-line2)] md:grid md:h-[86vh] md:w-[960px] md:grid-cols-[212px_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]'}
                style={{ outline: 'none', ...settingsTokens(isDaylight, theme), ...kitMotionTokens(reducedKitMotion) }}
                onClick={(event) => event.stopPropagation()}
            >
                <SettingsKitThemeContext.Provider value={kitTheme}>
                    {/* 宽屏：左侧栏（搜索框 + 分类）常在。紧凑档：顶上只有菜单按钮和搜索框，
                        分类收进菜单按钮打开的抽屉里——抽屉就是同一个侧栏，不带搜索框。 */}
                    {navigation.isWideSettingsLayout ? (
                        <SettingsSideList
                            groups={navigation.settingsNavGroups}
                            activeId={navigation.isSearching ? null : navigation.activeTab === 'help' ? 'help' : navigation.resolvedSettingsSection}
                            onSelectSection={navigation.handleSelectSettingsSection}
                            onSelectHelp={navigation.handleSelectHelp}
                            query={navigation.searchQuery}
                            onQueryChange={navigation.handleSearchQueryChange}
                            onSubmitQuery={navigation.handleSubmitSearchQuery}
                        />
                    ) : (
                        <SettingsCompactNav
                            groups={navigation.settingsNavGroups}
                            activeId={navigation.isSearching ? null : navigation.activeTab === 'help' ? 'help' : navigation.resolvedSettingsSection}
                            onSelectSection={navigation.handleSelectSettingsSection}
                            onSelectHelp={navigation.handleSelectHelp}
                            query={navigation.searchQuery}
                            onQueryChange={navigation.handleSearchQueryChange}
                            onSubmitQuery={navigation.handleSubmitSearchQuery}
                            isDaylight={isDaylight}
                            onClose={onClose}
                            closeLabel={t('ui.close')}
                        />
                    )}
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                        <PageHeader
                            title={navigation.isSearching
                                ? t('options.settingsSearchTitle')
                                : navigation.activeTab === 'help' ? t('help.title') : navigation.activeSettingsNavItem?.label ?? ''}
                            contents={navigation.settingsAnchors}
                            activeId={navigation.activeAnchorId}
                            onSelect={navigation.landOnGroup}
                            summary={navigation.isSearching
                                ? (navigation.searchHits.length > 0 ? t('options.settingsSearchCount', { n: navigation.searchHits.length }) : t('options.settingsSearchEmpty'))
                                : undefined}
                            summaryAnnounceKey={navigation.isSearching ? navigation.searchQuery.trim() : undefined}
                            announceSummary={isPresent}
                            closeLabel={t('ui.close')}
                            onClose={onClose}
                            showClose={navigation.isWideSettingsLayout}
                            safeHorizontal={navigation.isAndroidSingleColumn}
                        />
                        <div
                            ref={navigation.contentScrollRef}
                            className={`relative min-h-0 flex-1 overflow-y-auto px-4 md:px-8 ${isAndroid ? 'android-scroll pb-[calc(var(--folia-safe-bottom,0px)+32px)] md:pb-12' : '[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-4 [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-[var(--st-fill2)] [&::-webkit-scrollbar-thumb]:bg-clip-content [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-3 pb-12 md:pb-16'}`}
                            style={navigation.isAndroidSingleColumn ? {
                                paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)',
                                paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)',
                            } : undefined}
                        >
                            {navigation.isSearching ? (
                                <SettingsSearchResults hits={navigation.searchHits} onSelect={navigation.handleSelectSearchHit} />
                            ) : navigation.activeTab === 'help' ? (
                                <SettingsPageContext.Provider value={pageContext}>
                                    <div className="st-page-in">
                                        <HelpPage
                                            onOpenReleaseNotes={handleOpenReleaseNotes}
                                            onOpenAiHelp={handleOpenAiHelpPrompt}
                                            onProjectLabelClick={handleAuthorLabelClick}
                                        />
                                    </div>
                                </SettingsPageContext.Provider>
                            ) : ActivePage ? (
                                <SettingsAnchorProvider store={navigation.settingsAnchorStore} section={navigation.resolvedSettingsSection}>
                                    <SettingsPageContext.Provider value={pageContext}>
                                        {/* Keyed by the category, so each page comes in with the kit's motion. */}
                                        <div key={navigation.resolvedSettingsSection} data-settings-active-section={navigation.resolvedSettingsSection} className="st-page-in">
                                            <Suspense fallback={null}>
                                                <ActivePage />
                                            </Suspense>
                                        </div>
                                    </SettingsPageContext.Provider>
                                </SettingsAnchorProvider>
                            ) : null}
                        </div>
                    </div>
                </SettingsKitThemeContext.Provider>

                {/* Footer (Empty now) */}
                {/* <div className="mt-8 pt-0 border-t-0 p-0" /> */}
                <AnimatePresence>
                    {meowEasterEgg && (
                        <motion.img
                            key={meowEasterEgg.id}
                            src={meowImageUrl}
                            alt=""
                            aria-hidden="true"
                            className="pointer-events-none absolute bottom-5 left-1/2 z-20 w-28 -translate-x-1/2 drop-shadow-[0_18px_32px_rgba(0,0,0,0.4)] select-none sm:w-32"
                            initial={{ opacity: 0, y: 140, scale: 0.92 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 120, scale: 0.96 }}
                            transition={{
                                duration: 0.6,
                                ease: [0.22, 1, 0.36, 1],
                            }}
                        />
                    )}
                </AnimatePresence>
            </motion.div>
            <SettingsModalSubviews
                theme={theme}
                isDaylight={isDaylight}
                initialVisualizerSection={initialVisualizerSection}
                themeParkInitialTheme={themeParkInitialTheme}
                currentSongTitle={currentSongTitle}
                currentLyrics={currentLyrics}
                lyricCurrentTime={lyricCurrentTime}
                loadLyricFilterPreview={loadLyricFilterPreview}
                onSaveLyricFilterPattern={onSaveLyricFilterPattern}
                onSaveCustomTheme={onSaveCustomTheme}
                onSaveAiTheme={onSaveAiTheme}
                showVisPlayground={showVisPlayground}
                showThemePark={showThemePark}
                showSceneWindow={showSceneWindow}
                showModsWindow={showModsWindow}
                showLyricFilterSettings={showLyricFilterSettings}
                showGlobalLyricOffset={showGlobalLyricOffset}
                showAiHelpPrompt={showAiHelpPrompt}
                showReleaseNotes={showReleaseNotes}
                onCloseVisPlayground={handleCloseVisPlayground}
                onCloseThemePark={handleCloseThemePark}
                onDismissThemePark={handleDismissThemePark}
                onCloseSceneWindow={handleCloseSceneWindow}
                onCloseModsWindow={handleCloseModsWindow}
                onCloseLyricFilterSettings={handleCloseLyricFilterSettings}
                onCloseGlobalLyricOffset={handleCloseGlobalLyricOffset}
                onCloseAiHelpPrompt={handleCloseAiHelpPrompt}
                onCloseReleaseNotes={handleCloseReleaseNotes}
            />
        </motion.div>
    );
};

export default SettingsModal;
