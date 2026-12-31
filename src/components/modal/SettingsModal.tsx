import React, { lazy, Suspense, useCallback, useState, useEffect, useMemo, useRef, startTransition } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'framer-motion';
import type { MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { getCacheUsageByCategory, clearCacheByCategory } from '../../services/db';
import { forgetSettledDrumHits } from '../../services/analysis/drumHits';
import { clearBalanceRuntime } from '../../services/volumeBalance/balanceRecords';
import { DualTheme, StageStatus, StageSource, Theme, ThemeMode, type NowPlayingConnectionStatus, type ReplayGainMode } from '../../types';
import { getNavidromeConfig, saveNavidromeConfig, clearNavidromeConfig, hashPassword, navidromeApi, setNavidromeEnabled, getCachedNavidromeServerProfile, refreshNavidromeServerProfile, getNavidromeConfigOrigin, dismissNavidromeServerPreset, toNavidromeErrorInfo, isSameNavidromeServerIdentity } from '../../services/navidromeService';
import { fetchNavidromeServerPreset, markNavidromeConfigAsPresetIfMatching, restoreNavidromeServerPreset } from '../../services/navidromeServerPreset';
import { NavidromeConfig, NavidromeErrorInfo, NavidromeServerProfile } from '../../types/navidrome';
import { useSearchNavigationStore } from '../../stores/useSearchNavigationStore';
import VisPlayground from '../visualizer/window/VisPlayground';
import { useVisualizerTunings } from '../visualizer/useVisualizerTunings';
import ThemePark from './ThemePark';
import SceneWindow from '../scenes/settings/SceneWindow';
// The mods window (installed mods and the market), loaded when it is first opened.
const ModsWindow = lazy(() => import('../../mods/market/ModsWindow'));
import LyricFilterSettingsModal from './LyricFilterSettingsModal';
import type { LyricFilterDraft } from './LyricFilterSettingsModal';
import GlobalLyricOffsetModal from './settings/GlobalLyricOffsetModal';
import type { PlayerCapConnectionStatus } from '../../types/playerCap';
import { PageHeader } from './settings/kit';
import { SettingsKitThemeContext, settingsTokens } from './settings/kit/kitTheme';
import { kitMotionTokens, useKitReducedMotion } from './settings/kit/motion';
import { SETTINGS_PAGES, SETTINGS_PAGE_OPTIONS } from './settings/pages';
import HelpPage from './settings/pages/HelpPage';
import { SettingsPageContext, type CacheCategory, type ElectronSettingsState, type SettingsPageContextValue } from './settings/pages/settingsPageContext';
import { AiHelpPromptModal } from './AiHelpPromptModal';
import ReleaseNotesDialog from './ReleaseNotesDialog';
import meowImageUrl from '../../../build/miao.png';
import type { LyricData } from '../../types';
import { type SettingsModalState, type SettingsSubviewId, type VisualizerSettingsSection } from '../../stores/useSettingsModalStore';
import { SettingsAnchorProvider, useSettingsAnchorList, useSettingsAnchorStore } from './settings/navigation/SettingsAnchorContext';
import SettingsSearchResults from './settings/navigation/SettingsSearchResults';
import SettingsSideList from './settings/navigation/SettingsSideList';
import SettingsCompactNav from './settings/navigation/SettingsCompactNav';
import { settingsAnchorSubview } from '../../utils/settingsAnchorModel';
import { buildSettingsNavGroups, findSettingsNavItem, type SettingsSectionId } from './settings/navigation/settingsNavModel';
import { buildSettingsSearchEntries, searchSettings, type SettingsSearchEntry } from './settings/navigation/settingsNavSearch';
import { DEFAULT_SETTINGS_SECTION, getAvailableSettingsSectionIds, isSettingsSectionSubview, readLastSettingsSection, resolveInitialSettingsSection, sectionForSettingsSubview, writeLastSettingsSection } from './settings/navigation/settingsLastSection';
import { useSettingsLanding, type SettingsLandingTarget } from './settings/navigation/useSettingsLanding';
import { runsOnWindows } from '../../utils/platform';
import {
    getElectronBridge,
    getRuntimePlatform,
    hasElectronMethod,
    isAndroidRuntime,
    isElectronRuntime,
    registerAndroidBackHandler,
} from '../../platform/runtime';
import {
    clearManagedAiApiKey,
    DEFAULT_MANAGED_AI_CREDENTIAL_STATUS,
    DEFAULT_MANAGED_AI_SETTINGS,
    loadManagedAiSettings,
    saveManagedAiSettings,
    usesManagedAiCredentials as isManagedAiPlatform,
    type ManagedAiCredentialStatus,
    type ManagedAiSettingsState,
} from '../../platform/aiCredentials';
import { useAndroidUiStore } from '../android/androidUiStore';
import { useDialogA11y } from '../shared/useDialogA11y';
import { openOutsideLink } from '../../utils/system/outsideLink';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useSettingsScrollSpy } from '../../hooks/useSettingsScrollSpy';
import { useReducedMotionFor } from '../../hooks/useReducedMotionFor';
import { useShallow } from 'zustand/react/shallow';
import type { ObsBrowserSourceStatus } from '../../types/obsBrowserSource';
import type { LyricApiStatus } from '../../types/lyricApi';
import type { SongResult } from '../../types';
import type { ThemeCacheSongKey } from '../../services/themeCache';
import type { ThemeGenerationSource } from '../../services/themePreferences';
import { selectVisualizerSettingsSnapshot, useVisualizerSettingsStore } from '../../stores/useVisualizerSettingsStore';
import { backgroundTuningConfig } from '../visualizer/tuningRegistry';
import { selectVisualizerAssetSnapshot, useVisualizerAssetStore } from '../../stores/useVisualizerAssetStore';
import { selectLyricSettingsSnapshot, useLyricSettingsStore } from '../../stores/useLyricSettingsStore';
import { selectTypographySettingsSnapshot, useTypographySettingsStore } from '../../stores/useTypographySettingsStore';
import { selectPlayerChromeSettingsSnapshot, usePlayerChromeSettingsStore } from '../../stores/usePlayerChromeSettingsStore';
import { selectThemeSettingsSnapshot, useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { selectDesktopSettingsSnapshot, useDesktopSettingsStore } from '../../stores/useDesktopSettingsStore';
import { useSettingsModalStore } from '../../stores/useSettingsModalStore';
import { setNavidromeEnabledState, useLibraryStore } from '../../stores/useLibraryStore';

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
    onGenerateSongTheme?: () => Promise<unknown> | void;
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
    playerCapPlayers = [],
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
    const {
        useCoverColorBg,
        staticMode,
        isDaylight,
        handleToggleCoverColorBg: onToggleCoverColorBg,
    } = useThemeSettingsStore(useShallow(selectThemeSettingsSnapshot));
    const {
        transparentPlayerBackground,
        handleToggleTransparentPlayerBackground: onToggleTransparentPlayerBackgroundFromStore,
    } = usePlayerChromeSettingsStore(useShallow(selectPlayerChromeSettingsSnapshot));
    const {
        lyricsCustomFontFamily,
        lyricsCustomFontLabel,
    } = useTypographySettingsStore(useShallow(selectTypographySettingsSnapshot));
    const {
        hidePlayerTranslationSubtitle,
        showSubtitleTranslation,
        subtitleContentMode,
        subtitleOverlayLayout,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        showHarmonySubtitle,
        harmonySubtitleBackground,
        lyricsFontStyle,
        lyricsFontScale,
        subtitleFontScale,
        lyricsFontWeight,
        lyricsFontFallbackFamilies,
        subtitleFontInheritsLyrics,
        subtitleFontStyle,
        subtitleFontWeight,
        subtitleFontFamily,
        subtitleFontFallbackFamilies,
        handleToggleHidePlayerTranslationSubtitle: onToggleHidePlayerTranslationSubtitle,
        handleToggleShowSubtitleTranslation: onToggleShowSubtitleTranslation,
        handleSetSubtitleContentMode: onSubtitleContentModeChange,
        handleSetSubtitleOverlayLayout: onSubtitleOverlayLayoutChange,
        handleSetSubtitleOverlayOpacity: setSubtitleOverlayOpacity,
        handleToggleSubtitleOverlayBackground: onToggleSubtitleOverlayBackground,
        handleToggleSubtitleUpcomingLyricsBlur: onToggleSubtitleUpcomingLyricsBlur,
        handleToggleShowHarmonySubtitle: onToggleShowHarmonySubtitle,
        handleToggleHarmonySubtitleBackground: onToggleHarmonySubtitleBackground,
        handleSetLyricsFontStyle: onLyricsFontStyleChange,
        handleSetLyricsFontScale: onLyricsFontScaleChange,
        handleSetSubtitleFontScale: onSubtitleFontScaleChange,
        handleSetLyricsFontWeight: onLyricsFontWeightChange,
        handleSetLyricsCustomFont: onLyricsCustomFontChange,
        handleUploadLyricsCustomFont: onLyricsCustomFontUpload,
        handleSetLyricsFontFallbackFamilies: onLyricsFontFallbackFamiliesChange,
        handleSetSubtitleFontInheritsLyrics: onSubtitleFontInheritsLyricsChange,
        handleSetSubtitleFontStyle: onSubtitleFontStyleChange,
        handleSetSubtitleFontWeight: onSubtitleFontWeightChange,
        handleSetSubtitleFontFamily: onSubtitleFontFamilyChange,
        handleSetSubtitleFontFallbackFamilies: onSubtitleFontFallbackFamiliesChange,
    } = useTypographySettingsStore(useShallow(selectTypographySettingsSnapshot));
    const {
        lyricLineRules,
        lyricStaffPolicy,
        lyricStaffMinDwellSeconds,
        lyricStaffAbsorbMode,
        lyricStaffPattern,
    } = useLyricSettingsStore(useShallow(selectLyricSettingsSnapshot));
    const {
        handleToggleDisableVisualizerVignette: onToggleDisableVisualizerVignette,
        handleToggleDisableVisualizerGeometricBackground: onToggleDisableVisualizerGeometricBackground,
        handleSetBackgroundOpacity: setBackgroundOpacity,
        handleSetVisualizerOpacity: setVisualizerOpacity,
        handleSetVisualizerBackgroundMode: onVisualizerBackgroundModeChange,
        handleSetVisualizerMode: onVisualizerModeChange,
        handleUploadMonetBackgroundImage: onUploadMonetBackgroundImage,
        handleClearMonetBackgroundImage: onClearMonetBackgroundImage,
        handleAddUrlBackgroundItem: onAddUrlBackgroundItem,
        handleUpdateUrlBackgroundItem: onUpdateUrlBackgroundItem,
        handleDeleteUrlBackgroundItem: onDeleteUrlBackgroundItem,
        handleSetUrlBackgroundSelectedId: onSetUrlBackgroundSelectedId,
    } = useVisualizerSettingsStore(useShallow(selectVisualizerSettingsSnapshot));
    const {
        disableVisualizerVignette,
        disableVisualizerGeometricBackground,
        backgroundOpacity,
        visualizerOpacity,
        visualizerBackgroundMode,
        visualizerMode,
        urlBackgroundList,
        urlBackgroundSelectedId,
    } = useVisualizerSettingsStore(useShallow(selectVisualizerSettingsSnapshot));
    // The store's fields as one object: the backgrounds' tunings are taken from it by their declarations.
    const visualizerSettings = useVisualizerSettingsStore(useShallow(selectVisualizerSettingsSnapshot));
    const visualizerTunings = useVisualizerTunings();
    const {
        cappellaCustomEmojiImages,
        cappellaCustomAvatarImages,
        monetBackgroundImage,
        isLoadingMonetBackgroundImage,
        monetPortraitImage,
    } = useVisualizerAssetStore(useShallow(selectVisualizerAssetSnapshot));
    const runtimePlatform = getRuntimePlatform();
    const isElectron = runtimePlatform === 'electron';
    const isAndroid = runtimePlatform === 'android';

    const resolvedToggleTransparentPlayerBackground = onToggleTransparentPlayerBackground ?? onToggleTransparentPlayerBackgroundFromStore;
    const setIsSubSettingsViewOpen = useSettingsModalStore(state => state.setIsSubSettingsViewOpen);
    // Help is a page of the same window, reached from the foot of the side list.
    const [activeTab, setActiveTab] = useState<'help' | 'options'>(initialTab);
    // A bare open (no subview, no anchor) restores the last section the user entered; any named target wins.
    // On Android, AI Services has its own dedicated sidebar entry, so a bare Settings open never
    // lands on a previously remembered 'ai' section instead of general Settings.
    const [activeSettingsSection, setActiveSettingsSection] = useState<SettingsSectionId>(() => {
        const resolved = resolveInitialSettingsSection({
            initialSubview,
            hasInitialAnchor: initialAnchor !== null,
            isElectron,
            isAndroid,
        });
        return isAndroid && !initialSubview && initialAnchor === null && resolved === 'ai'
            ? 'appearance'
            : resolved;
    });
    const [searchQuery, setSearchQuery] = useState('');
    const isSearching = searchQuery.trim() !== '';
    // The group or row the dialog is asked to land on, from outside (a command, a link) or a search hit.
    const [landingTarget, setLandingTarget] = useState<SettingsLandingTarget | null>(null);
    const landingSeqRef = useRef(0);
    const landOn = (id: string, groupId?: string) => {
        landingSeqRef.current += 1;
        setLandingTarget({ id, groupId, seq: landingSeqRef.current });
    };
    const handleSelectSettingsSection = (section: SettingsSectionId) => {
        setActiveTab('options');
        setSearchQuery('');
        setLandingTarget(null);
        setActiveSettingsSection(section);
        writeLastSettingsSection(section, { isElectron, isAndroid });
    };
    const handleSelectHelp = () => {
        setActiveTab('help');
        setSearchQuery('');
        setLandingTarget(null);
    };
    const handleSearchQueryChange = (query: string) => {
        setSearchQuery(query);
        setLandingTarget(null);
    };
    const handleSelectSearchHit = (hit: SettingsSearchEntry) => {
        handleSelectSettingsSection(hit.sectionId);
        if (hit.targetId) {
            landOn(hit.targetId, hit.groupId);
        }
    };
    const contentScrollRef = useRef<HTMLDivElement>(null);
    // Matches the md: split of the window: under it the categories go into the drawer the menu
    // button opens, and only that bar (menu button + search) stays on top. On Android, short
    // landscape viewports (<500px tall, e.g. 844x390) also fall back to the single-column drawer.
    const isWideSettingsLayout = useMediaQuery(
        isAndroid ? '(min-width: 768px) and (min-height: 500px)' : '(min-width: 768px)',
    );
    const isAndroidSingleColumn = isAndroid && !isWideSettingsLayout;
    const settingsAnchorStore = useSettingsAnchorStore();
    const settingsAnchors = useSettingsAnchorList(settingsAnchorStore);

    const [showVisPlayground, setShowVisPlayground] = useState(false);
    const [showThemePark, setShowThemePark] = useState(false);
    const [showSceneWindow, setShowSceneWindow] = useState(false);
    const [showModsWindow, setShowModsWindow] = useState(false);
    const [showLyricFilterSettings, setShowLyricFilterSettings] = useState(false);
    const [showGlobalLyricOffset, setShowGlobalLyricOffset] = useState(false);
    const [showAiHelpPrompt, setShowAiHelpPrompt] = useState(false);
    const [showReleaseNotes, setShowReleaseNotes] = useState(false);
    const [, setAuthorClickCount] = useState(0);
    const [meowEasterEgg, setMeowEasterEgg] = useState<{ id: number; } | null>(null);
    const shouldCloseModalOnSubviewBack = initialSubview !== null && !isSettingsSectionSubview(initialSubview);

    useEffect(() => {
        setActiveTab(initialTab);
        setShowVisPlayground(initialSubview === 'visualizer');
        setShowThemePark(initialSubview === 'themePark');
        setShowSceneWindow(initialSubview === 'scene');
        setShowModsWindow(initialSubview === 'modsWindow');
        setShowLyricFilterSettings(initialSubview === 'lyricFilter');
        setShowGlobalLyricOffset(initialSubview === 'globalLyricOffset');

        const availability = { isElectron: isElectronRuntime(), isAndroid: isAndroidRuntime() };
        const availableSections = getAvailableSettingsSectionIds(availability);
        const targetSection = sectionForSettingsSubview(initialSubview);
        if (targetSection && availableSections.includes(targetSection)) {
            // 这两个是播放页歌词区里的二级面板，关掉后应该落回它们的入口所在分区。
            setActiveSettingsSection(targetSection);
            // 只有真正进入某个分区页才记忆；二级面板和调参台不算「进入」分区。
            // On Android, the dedicated AI Services sidebar button must not hijack the general Settings
            // button's last-section memory.
            if (isSettingsSectionSubview(initialSubview) && !(availability.isAndroid && targetSection === 'ai')) {
                writeLastSettingsSection(targetSection, availability);
            }
        } else if (availability.isAndroid) {
            const remembered = readLastSettingsSection(availability);
            setActiveSettingsSection(remembered && remembered !== 'ai' ? remembered : DEFAULT_SETTINGS_SECTION);
        } else {
            setActiveSettingsSection(prev => (availableSections.includes(prev) ? prev : DEFAULT_SETTINGS_SECTION));
        }
        // requestSeq: a repeated request for the same subview is applied again (see useSettingsModalStore).
    }, [initialSubview, initialTab, requestSeq]);

    // A request for one place in the settings: show the page settingsAnchorModel puts it on, then
    // land on it. Each request has its own seq, so naming the same place again lands again.
    useEffect(() => {
        if (!initialAnchor) {
            return;
        }
        const availableSections = getAvailableSettingsSectionIds({ isElectron: isElectronRuntime(), isAndroid: isAndroidRuntime() });
        const section = sectionForSettingsSubview(settingsAnchorSubview(initialAnchor.id));
        if (section) {
            setActiveSettingsSection(availableSections.includes(section) ? section : DEFAULT_SETTINGS_SECTION);
        }
        setActiveTab('options');
        setSearchQuery('');
        // A request may name one row of the section; the section is where it lands while that row is not drawn.
        landOn(initialAnchor.rowId ?? initialAnchor.id, initialAnchor.id);
    }, [initialAnchor]);

    // Cache State
    const [cacheSizes, setCacheSizes] = useState({
        playlist: '0 B',
        lyrics: '0 B',
        cover: '0 B',
        media: '0 B',
        analysis: '0 B',
        volumeBalance: '0 B'
    });
    const [mediaCount, setMediaCount] = useState(0);
    const [isCleaning, setIsCleaning] = useState<CacheCategory | null>(null);

    // Desktop-only Settings State (updates, Discord presence, Stage source, cache directory).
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
    const [cacheDirectory, setCacheDirectory] = useState<string>('');
    const [cacheDirectoryIsDefault, setCacheDirectoryIsDefault] = useState(true);
    const [cacheDirectoryStatus, setCacheDirectoryStatus] = useState<'idle' | 'choosing'>('idle');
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

    useEffect(() => {
        if (aiApiKeyStatus === 'missing' && themeGenerationSource === 'ai') {
            onChangeThemeGenerationSource('cover', { silent: true });
        }
    }, [aiApiKeyStatus, onChangeThemeGenerationSource, themeGenerationSource]);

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
                if (cacheDirectoryResult?.path) {
                    setCacheDirectory(cacheDirectoryResult.path);
                    setCacheDirectoryIsDefault(cacheDirectoryResult.isDefault);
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

        electron.markUpdateSeen(updateStatus.availableVersion).then(setUpdateStatus).catch(() => {
            // Seeing the settings panel should never fail the panel itself.
        });
    }, [updateStatus?.availableVersion, updateStatus?.updateSeen]);

    const handleAuthorLabelClick = () => {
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
    };

    const saveElectronSettings = async () => {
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
            setTimeout(() => setElectronSaveStatus('idle'), 2000);
        } catch (error) {
            console.warn('[Settings] Failed to save managed AI settings', error);
            setElectronSaveStatus('idle');
        }
    };

    const handleClearAiApiKey = async (key: 'GEMINI_API_KEY' | 'OPENAI_API_KEY') => {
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
    };

    const handleToggleDiscordPresence = async (enabled: boolean) => {
        const nextSettings = {
            ...desktopSettings,
            DISCORD_RICH_PRESENCE_ENABLED: enabled,
        };
        setDesktopSettings(nextSettings);
        const electron = getElectronBridge();
        await electron?.saveSettings('DISCORD_RICH_PRESENCE_ENABLED', enabled);
        const status = electron && hasElectronMethod('getDiscordPresenceStatus')
            ? await electron.getDiscordPresenceStatus()
            : null;
        if (status) {
            setDiscordPresenceStatus(status);
        }
    };

    const handleToggleUpdateCheck = async () => {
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
    };

    const handleToggleAutoUpdate = async () => {
        const electron = getElectronBridge();
        if (!electron || !desktopSettings.ENABLE_UPDATE_CHECK || !updateStatus?.autoUpdateSupported) {
            return;
        }

        const nextEnabled = !desktopSettings.ENABLE_AUTO_UPDATE;
        setDesktopSettings({ ...desktopSettings, ENABLE_AUTO_UPDATE: nextEnabled });
        await electron.saveSettings('ENABLE_AUTO_UPDATE', nextEnabled);

        const status = hasElectronMethod('getUpdateStatus') ? await electron.getUpdateStatus() : null;
        if (status) {
            setUpdateStatus(status);
        }
    };

    const handleUpdateChannelChange = async (channel: 'realeco' | 'limo' | 'cielo') => {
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
    };


    const handleCheckForUpdates = async () => {
        const electron = getElectronBridge();
        if (!electron || !hasElectronMethod('checkForUpdates')) {
            return;
        }

        const status = await electron.checkForUpdates();
        setUpdateStatus(status);
    };

    const handleDownloadUpdate = async () => {
        const electron = getElectronBridge();
        if (!electron || !hasElectronMethod('downloadUpdate')) {
            return;
        }

        const status = await electron.downloadUpdate();
        setUpdateStatus(status);
    };

    const handleInstallUpdate = async () => {
        const electron = getElectronBridge();
        if (electron && hasElectronMethod('quitAndInstallUpdate')) {
            await electron.quitAndInstallUpdate();
        }
    };

    const handleOpenChinaDownload = () => openOutsideLink(QUARK_DOWNLOAD_URL);
    const handleOpenBaiduDownload = () => openOutsideLink(BAIDU_DOWNLOAD_URL);

    // Navidrome Settings State
    // One truth: this used to be a second copy kept in step with App.tsx's by hand.
    const navidromeEnabled = useLibraryStore(state => state.navidromeEnabled);
    const [navidromeUrl, setNavidromeUrl] = useState('');
    const [navidromeUsername, setNavidromeUsername] = useState('');
    const [navidromePassword, setNavidromePassword] = useState('');
    const [navidromeTestStatus, setNavidromeTestStatus] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
    const [navidromeTestError, setNavidromeTestError] = useState<NavidromeErrorInfo | null>(null);
    const [navidromeConfigured, setNavidromeConfigured] = useState(false);
    const [navidromeServerProfile, setNavidromeServerProfile] = useState<NavidromeServerProfile | null>(null);
    // Docker 部署预置了凭据时，手动配置可以随时切回预置。
    const [navidromePresetAvailable, setNavidromePresetAvailable] = useState(false);
    const [navidromeUsesPreset, setNavidromeUsesPreset] = useState(false);
    const [navidromeRestoreFailed, setNavidromeRestoreFailed] = useState(false);
    const [navidromeRestoring, setNavidromeRestoring] = useState(false);
    const navidromeActionEpochRef = useRef(0);

    // Load Navidrome config on mount
    useEffect(() => {
        const config = getNavidromeConfig();
        if (config) {
            setNavidromeUrl(config.serverUrl);
            setNavidromeUsername(config.username);
            setNavidromeConfigured(true);
            setNavidromeServerProfile(getCachedNavidromeServerProfile());
            setNavidromeUsesPreset(getNavidromeConfigOrigin() === 'server');
        }

        let cancelled = false;
        void fetchNavidromeServerPreset().then((preset) => {
            if (!cancelled) setNavidromePresetAvailable(Boolean(preset));
        });
        return () => {
            cancelled = true;
            navidromeActionEpochRef.current += 1;
        };
    }, []);

    const refreshServerProfile = (config: NavidromeConfig, epoch: number) => {
        void refreshNavidromeServerProfile(config)
            .then((profile) => {
                if (epoch !== navidromeActionEpochRef.current) return;
                if (profile) setNavidromeServerProfile(profile);
            })
            .catch((error: unknown) => {
                if (epoch !== navidromeActionEpochRef.current) return;
                console.warn('[Settings] Failed to refresh Navidrome server profile:', error);
                setNavidromeServerProfile(null);
            });
    };

    // Test Navidrome connection
    const testNavidromeConnection = async () => {
        if (!navidromeUrl || !navidromeUsername || !navidromePassword) {
            setNavidromeTestError(null);
            setNavidromeTestStatus('failed');
            return;
        }

        const epoch = ++navidromeActionEpochRef.current;
        setNavidromeTestError(null);
        setNavidromeTestStatus('testing');
        const config: NavidromeConfig = {
            serverUrl: navidromeUrl.replace(/\/$/, ''), // Remove trailing slash
            username: navidromeUsername,
            passwordHash: hashPassword(navidromePassword)
        };

        const result = await navidromeApi.pingDetailed(config);
        if (epoch !== navidromeActionEpochRef.current) return;
        if (result.ok) {
            const previousConfig = getNavidromeConfig();
            // 先按手动配置立刻存下，不让预置请求挡住保存；填的正好是预置的话，预置返回后再改标。
            saveNavidromeConfig(config);
            if (!isSameNavidromeServerIdentity(previousConfig, config)) {
                setNavidromeServerProfile(null);
            }
            useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
            setNavidromeConfigured(true);
            setNavidromeUsesPreset(false);
            setNavidromeTestError(null);
            setNavidromeTestStatus('success');
            refreshServerProfile(config, epoch);
            void markNavidromeConfigAsPresetIfMatching(config).then((marked) => {
                if (epoch !== navidromeActionEpochRef.current) return;
                if (marked) setNavidromeUsesPreset(true);
            });
        } else {
            setNavidromeTestError(toNavidromeErrorInfo(result.error, 'ping'));
            setNavidromeTestStatus('failed');
        }
    };

    // Toggle Navidrome enabled
    const handleToggleNavidromeEnabled = (enabled: boolean) => {
        setNavidromeEnabled(enabled);
        setNavidromeEnabledState(enabled);
        if (onToggleNavidrome) {
            onToggleNavidrome(enabled);
        }
    };

    // Clear Navidrome config
    const handleClearNavidrome = () => {
        navidromeActionEpochRef.current += 1;
        clearNavidromeConfig();
        useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
        dismissNavidromeServerPreset();
        setNavidromeUrl('');
        setNavidromeUsername('');
        setNavidromePassword('');
        setNavidromeConfigured(false);
        setNavidromeUsesPreset(false);
        setNavidromeServerProfile(null);
        setNavidromeTestError(null);
        setNavidromeTestStatus('idle');
        setNavidromeRestoring(false);
    };

    // Drop the manual config and go back to the Docker preset
    const handleRestoreNavidromePreset = async () => {
        if (navidromeRestoring) return;
        const epoch = ++navidromeActionEpochRef.current;
        setNavidromeRestoreFailed(false);
        setNavidromeRestoring(true);
        const config = await restoreNavidromeServerPreset().finally(() => {
            if (epoch === navidromeActionEpochRef.current) {
                setNavidromeRestoring(false);
            }
        });
        if (epoch !== navidromeActionEpochRef.current) return;
        if (!config) {
            setNavidromeRestoreFailed(true);
            return;
        }
        useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
        setNavidromeTestError(null);
        setNavidromeUrl(config.serverUrl);
        setNavidromeUsername(config.username);
        setNavidromePassword('');
        setNavidromeConfigured(true);
        setNavidromeUsesPreset(true);
        setNavidromeTestStatus('idle');
        setNavidromeServerProfile(getCachedNavidromeServerProfile());
        refreshServerProfile(config, epoch);
    };

    const formatBytes = (bytes: number) => {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    };

    const applyCacheUsage = (usage: Awaited<ReturnType<typeof getCacheUsageByCategory>>) => {
        setCacheSizes({
            playlist: formatBytes(usage.playlist),
            lyrics: formatBytes(usage.lyrics),
            cover: formatBytes(usage.cover),
            media: formatBytes(usage.media),
            analysis: formatBytes(usage.analysis),
            volumeBalance: formatBytes(usage.volumeBalance)
        });
        setMediaCount(usage.mediaCount);
    };

    const fetchCacheUsage = async () => {
        applyCacheUsage(await getCacheUsageByCategory());
    };

    useEffect(() => {
        if (activeTab === 'options') {
            // Like the answers above, it lands while the window is opening.
            void getCacheUsageByCategory().then(usage => startTransition(() => applyCacheUsage(usage)));
        }
    }, [activeTab]);

    const handleClear = async (category: CacheCategory) => {
        setIsCleaning(category);
        // 智能平衡's readings held in memory go with its stored ones, or they would be written back. First, so
        // a write already sent lands before the clear and none is sent after it.
        if (category === 'volumeBalance') clearBalanceRuntime();
        await clearCacheByCategory(category);
        // The drum hits' memory of which tracks are stored goes with the stored analyses.
        if (category === 'analysis') forgetSettledDrumHits();
        await fetchCacheUsage();
        setIsCleaning(null);
    };

    const handleChooseCacheDirectory = async () => {
        const electron = getElectronBridge();
        if (!electron) {
            return;
        }

        setCacheDirectoryStatus('choosing');
        try {
            const result = await electron.chooseCacheDirectory();
            if (result.path) {
                setCacheDirectory(result.path);
                setCacheDirectoryIsDefault(result.isDefault);
            }
        } finally {
            setCacheDirectoryStatus('idle');
        }
    };

    // const isDaylight = theme?.name === 'Daylight Default'; // Deprecated, passed as prop
    const overlayBackground = isDaylight ? 'rgba(0,0,0,0.32)' : 'rgba(0,0,0,0.5)';
    const shellTransition = { duration: 0.24, ease: 'easeOut' as const };
    // The move is one transform rather than y and scale. motion hands opacity and transform to the
    // browser's compositor but steps y and scale itself on the page's frames, so when the page was
    // busy while the window opened (opening on the options tab counts the cache, a 125-175 ms task
    // on a used install), the window faded in standing still and then jumped into place. The rest
    // value is written out: motion reads a 'none' target as the start with every number set to 0,
    // which is scale(0).
    const panelMotion = {
        initial: { opacity: 0, transform: 'translateY(20px) scale(0.98)' },
        animate: { opacity: 1, transform: 'translateY(0px) scale(1)' },
        exit: { opacity: 0, transform: 'translateY(16px) scale(0.985)' },
    };

    const handleOverlayMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) {
            overlayMouseDownTargetsRef.current.add(event.currentTarget);
            return;
        }

        overlayMouseDownTargetsRef.current.delete(event.currentTarget);
    };

    // Close only the active overlay layer when its own backdrop is clicked.
    const handleBackdropClose = (event: React.MouseEvent<HTMLDivElement>, onCloseOverlay: () => void) => {
        const wasMouseDownOnOverlay = overlayMouseDownTargetsRef.current.has(event.currentTarget);
        overlayMouseDownTargetsRef.current.delete(event.currentTarget);

        if (event.target !== event.currentTarget || !wasMouseDownOnOverlay) {
            return;
        }

        event.stopPropagation();
        onCloseOverlay();
    };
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

    const closeWorkWindows = () => {
        if (shouldCloseModalOnSubviewBack) {
            onClose();
            return;
        }
        setShowVisPlayground(false);
        setShowThemePark(false);
        setShowSceneWindow(false);
        setShowModsWindow(false);
    };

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
        shouldCloseModalOnSubviewBack,
        onClose,
    ]);

    useEffect(() => {
        setIsSubSettingsViewOpen(isAnySubviewOpen);

        return () => {
            setIsSubSettingsViewOpen(false);
        };
    }, [isAnySubviewOpen, setIsSubSettingsViewOpen]);

    const closeSubviewOrModal = (closeSubview: () => void) => {
        if (shouldCloseModalOnSubviewBack) {
            onClose();
            return;
        }

        closeSubview();
    };
    const updateBadgeLabel = (() => {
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
    })();
    const canDownloadUpdate = Boolean(
        desktopSettings.ENABLE_UPDATE_CHECK &&
        updateStatus?.autoUpdateSupported &&
        updateStatus?.availableVersion &&
        updateStatus.status !== 'downloading' &&
        updateStatus.status !== 'downloaded'
    );
    const canEnableAutoUpdate = Boolean(desktopSettings.ENABLE_UPDATE_CHECK && updateStatus?.autoUpdateSupported);

    const settingsNavGroups = useMemo(
        () => buildSettingsNavGroups(t, { isElectron, isAndroid }),
        [t, isElectron, isAndroid],
    );
    const fallbackSettingsNavItem = findSettingsNavItem(settingsNavGroups, DEFAULT_SETTINGS_SECTION) ?? settingsNavGroups.at(0)?.items.at(0);
    const activeSettingsNavItem = findSettingsNavItem(settingsNavGroups, activeSettingsSection) ?? fallbackSettingsNavItem;
    const resolvedSettingsSection = activeSettingsNavItem ? activeSettingsNavItem.id : activeSettingsSection;
    // A category this build does not list (a desktop-only one on web) falls back to an available section.
    const ActivePage = activeSettingsNavItem ? SETTINGS_PAGES[resolvedSettingsSection] : null;
    const useClassicGrid = useAndroidUiStore(state => state.useClassicGrid);
    const searchEntries = useMemo(
        () => buildSettingsSearchEntries(settingsNavGroups, SETTINGS_PAGE_OPTIONS, t, { isElectron, isAndroid, useClassicGrid }),
        [settingsNavGroups, t, isElectron, isAndroid, useClassicGrid],
    );
    const searchHits = useMemo(
        () => searchSettings(searchEntries, searchQuery, i18n.language),
        [searchEntries, searchQuery, i18n.language],
    );
    const kitTheme = useMemo(() => ({ isDaylight, theme }), [isDaylight, theme]);
    const prefersReducedMotion = useReducedMotionFor('settingsScroll');
    const reducedKitMotion = useKitReducedMotion();
    const { activeAnchorId, scrollToAnchor } = useSettingsScrollSpy({
        containerRef: contentScrollRef,
        anchors: settingsAnchors,
        enabled: activeTab === 'options' && !isSearching,
        reducedMotion: prefersReducedMotion,
    });

    // Switching page swaps the whole column; keeping the old offset would land mid-content and
    // leave the contents line marking a group that is no longer on screen.
    useEffect(() => {
        if (contentScrollRef.current) {
            contentScrollRef.current.scrollTop = 0;
        }
    }, [activeSettingsSection, activeTab, isSearching]);

    // It runs after the reset above on purpose — that reset fires on the same commit the page
    // changes on, and a scrollTop write would abort the smooth scroll a landing starts.
    const landOnGroup = useSettingsLanding(landingTarget, contentScrollRef, settingsAnchors, scrollToAnchor, prefersReducedMotion);

    const pageContext: SettingsPageContextValue = {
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
            aiApiKeyStatus,
            onApplyDefaultTheme,
            onApplyAiTheme,
            onApplyCustomTheme,
            onGenerateSongTheme,
            onToggleCustomThemePreferred,
            onToggleSongThemeAutoSwitch,
            onToggleSongThemeAutoGenerate,
            onChangeThemeGenerationSource,
        },
        onOpenVisPlayground: () => setShowVisPlayground(true),
        onOpenThemePark: () => setShowThemePark(true),
        onOpenSceneWindow: () => setShowSceneWindow(true),
        onOpenModsWindow: () => setShowModsWindow(true),
        onToggleTransparentPlayerBackground: resolvedToggleTransparentPlayerBackground,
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
                onOpenGlobalLyricOffsetSettings: () => setShowGlobalLyricOffset(true),
                onOpenLyricFilterSettings: () => setShowLyricFilterSettings(true),
                replayGainMode,
                onReplayGainModeChange,
            },
            integration: {
                navidrome: {
                    navidromeConfigured,
                    navidromeEnabled,
                    navidromePassword,
                    navidromeServerProfile,
                    navidromeTestStatus,
                    navidromeTestError,
                    navidromeUrl,
                    navidromeUsername,
                    navidromeCanRestorePreset: navidromePresetAvailable && !navidromeUsesPreset,
                    navidromeRestoreFailed,
                    navidromeRestoring,
                    navidromeUsesPreset,
                    onRestoreNavidromePreset: handleRestoreNavidromePreset,
                    onClearNavidrome: handleClearNavidrome,
                    onToggleNavidrome: handleToggleNavidromeEnabled,
                    setNavidromePassword,
                    setNavidromeUrl,
                    setNavidromeUsername,
                    testNavidromeConnection,
                },
                discord: {
                    enabled: desktopSettings.DISCORD_RICH_PRESENCE_ENABLED,
                    onToggle: handleToggleDiscordPresence,
                    status: discordPresenceStatus,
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
                cacheDirectory,
                cacheDirectoryIsDefault,
                cacheDirectoryStatus,
                cacheSizes,
                isCleaning,
                mediaCount,
                onChooseCacheDirectory: () => { void handleChooseCacheDirectory(); },
                onClear: (...args) => { void handleClear(...args); },
                onRefreshCacheUsage: fetchCacheUsage,
            },
            desktop: {
                model: {
                    canDownloadUpdate,
                    canEnableAutoUpdate,
                    electronSaveStatus,
                    electronSettings: combinedElectronSettings,
                    onCheckForUpdates: handleCheckForUpdates,
                    onClearAiApiKey: handleClearAiApiKey,
                    onDownloadUpdate: handleDownloadUpdate,
                    onInstallUpdate: handleInstallUpdate,
                    onOpenBaiduDownload: handleOpenBaiduDownload,
                    onOpenChinaDownload: handleOpenChinaDownload,
                    onUpdateChannelChange: handleUpdateChannelChange,
                    onSaveElectronSettings: saveElectronSettings,
                    onToggleAutoUpdate: handleToggleAutoUpdate,
                    onToggleUpdateCheck: handleToggleUpdateCheck,
                    savedAiApiKeys: {
                        GEMINI_API_KEY: savedManagedAiCredentials.GEMINI_API_KEY,
                        OPENAI_API_KEY: savedManagedAiCredentials.OPENAI_API_KEY,
                    },
                    savedOpenAIKeyEndpoint: savedManagedAiCredentials.OPENAI_API_KEY_ENDPOINT,
                    setElectronSettings: setCombinedElectronSettings,
                    updateBadgeLabel,
                    updateStatus,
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
                    onToggle: () => onToggleVoiceInputPause(!voiceInputPauseEnabled),
                },
            },
        },
    };


    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={shellTransition}
            data-folia-keyboard-window="true"
            data-ponder-page-scope={activeTab === 'help' ? 'help-page' : 'settings-page'}
            className={isAndroid
                ? `fixed inset-0 z-[100] flex items-center justify-center ${isWideSettingsLayout ? '' : 'p-0'}`
                : 'fixed inset-0 z-[100] flex items-center justify-center px-4 py-8 sm:px-5 sm:py-12'}
            style={isAndroid && isWideSettingsLayout
                ? {
                    backgroundColor: overlayBackground,
                    paddingTop: 'calc(var(--folia-safe-top, 0px) + 12px)',
                    paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)',
                    paddingBottom: 'calc(var(--folia-safe-bottom, 0px) + 12px)',
                    paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)',
                }
                : { backgroundColor: overlayBackground }}
            onMouseDown={handleOverlayMouseDown}
            onClick={(event) => handleBackdropClose(event, onClose)}
        >
            <motion.div
                ref={panelRef}
                {...panelMotion}
                transition={shellTransition}
                role="dialog"
                aria-modal="true"
                aria-label={t('options.settingsWindowName')}
                tabIndex={-1}
                data-android-settings={isAndroid ? 'true' : undefined}
                className={isAndroid
                    ? `st-window st-window-android relative overflow-hidden bg-[var(--st-win)] text-[color:var(--st-t1)] ${isWideSettingsLayout
                        ? 'grid h-full max-h-[860px] w-full max-w-[1040px] grid-cols-[264px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] rounded-2xl shadow-[0_36px_90px_rgba(0,0,0,0.5),0_0_0_1px_var(--st-line2)]'
                        : 'flex h-[100dvh] w-full flex-col rounded-none'}`
                    : 'st-window relative flex h-[90vh] w-full flex-col overflow-hidden rounded-2xl bg-[var(--st-win)] text-[color:var(--st-t1)] shadow-[0_36px_90px_rgba(0,0,0,0.5),0_0_0_1px_var(--st-line2)] md:grid md:h-[86vh] md:w-[960px] md:grid-cols-[212px_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]'}
                style={{ outline: 'none', ...settingsTokens(isDaylight, theme), ...kitMotionTokens(reducedKitMotion) }}
                onClick={(event) => event.stopPropagation()}
            >
                <SettingsKitThemeContext.Provider value={kitTheme}>
                    {/* 宽屏：左侧栏（搜索框 + 分类）常在。紧凑档：顶上只有菜单按钮和搜索框，
                        分类收进菜单按钮打开的抽屉里——抽屉就是同一个侧栏，不带搜索框。 */}
                    {isWideSettingsLayout ? (
                        <SettingsSideList
                            groups={settingsNavGroups}
                            activeId={isSearching ? null : activeTab === 'help' ? 'help' : resolvedSettingsSection}
                            onSelectSection={handleSelectSettingsSection}
                            onSelectHelp={handleSelectHelp}
                            query={searchQuery}
                            onQueryChange={handleSearchQueryChange}
                            onSubmitQuery={() => {
                                if (searchHits.length > 0) handleSelectSearchHit(searchHits[0]);
                            }}
                        />
                    ) : (
                        <SettingsCompactNav
                            groups={settingsNavGroups}
                            activeId={isSearching ? null : activeTab === 'help' ? 'help' : resolvedSettingsSection}
                            onSelectSection={handleSelectSettingsSection}
                            onSelectHelp={handleSelectHelp}
                            query={searchQuery}
                            onQueryChange={handleSearchQueryChange}
                            onSubmitQuery={() => {
                                if (searchHits.length > 0) handleSelectSearchHit(searchHits[0]);
                            }}
                            isDaylight={isDaylight}
                            onClose={onClose}
                            closeLabel={t('ui.close')}
                        />
                    )}
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                        <PageHeader
                            title={isSearching
                                ? t('options.settingsSearchTitle')
                                : activeTab === 'help' ? t('help.title') : activeSettingsNavItem?.label ?? ''}
                            contents={settingsAnchors}
                            activeId={activeAnchorId}
                            onSelect={landOnGroup}
                            summary={isSearching
                                ? (searchHits.length > 0 ? t('options.settingsSearchCount', { n: searchHits.length }) : t('options.settingsSearchEmpty'))
                                : undefined}
                            summaryAnnounceKey={isSearching ? searchQuery.trim() : undefined}
                            announceSummary={isPresent}
                            closeLabel={t('ui.close')}
                            onClose={onClose}
                            showClose={isWideSettingsLayout}
                            safeHorizontal={isAndroidSingleColumn}
                        />
                        <div
                            ref={contentScrollRef}
                            className={`relative min-h-0 flex-1 overflow-y-auto px-4 md:px-8 ${isAndroid ? 'android-scroll pb-[calc(var(--folia-safe-bottom,0px)+32px)] md:pb-12' : '[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-4 [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-[var(--st-fill2)] [&::-webkit-scrollbar-thumb]:bg-clip-content [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-3 pb-12 md:pb-16'}`}
                            style={isAndroidSingleColumn ? {
                                paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)',
                                paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)',
                            } : undefined}
                        >
                            {isSearching ? (
                                <SettingsSearchResults hits={searchHits} onSelect={handleSelectSearchHit} />
                            ) : activeTab === 'help' ? (
                                <SettingsPageContext.Provider value={pageContext}>
                                    <div className="st-page-in">
                                        <HelpPage
                                            onOpenReleaseNotes={() => setShowReleaseNotes(true)}
                                            onOpenAiHelp={() => setShowAiHelpPrompt(true)}
                                            onProjectLabelClick={handleAuthorLabelClick}
                                        />
                                    </div>
                                </SettingsPageContext.Provider>
                            ) : ActivePage ? (
                                <SettingsAnchorProvider store={settingsAnchorStore} section={resolvedSettingsSection}>
                                    <SettingsPageContext.Provider value={pageContext}>
                                        {/* Keyed by the category, so each page comes in with the kit's motion. */}
                                        <div key={resolvedSettingsSection} data-settings-active-section={resolvedSettingsSection} className="st-page-in">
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
            <AnimatePresence>
                {showVisPlayground && (
                    <VisPlayground
                        theme={theme}
                        isDaylight={isDaylight}
                        visualizerMode={visualizerMode}
                        initialEditSection={initialVisualizerSection ?? 'visualizer'}
                        visualizerOpacity={visualizerOpacity}
                        staticMode={staticMode}
                        backgroundConfig={{
                            mode: visualizerBackgroundMode,
                            transparent: transparentPlayerBackground,
                            common: {
                                useCoverColorBg,
                                opacity: backgroundOpacity,
                                disableVignette: disableVisualizerVignette,
                                disableGeometricBackground: disableVisualizerGeometricBackground,
                            },
                            customImage: monetBackgroundImage,
                            ...backgroundTuningConfig(visualizerSettings),
                            url: {
                                items: urlBackgroundList,
                                selectedId: urlBackgroundSelectedId,
                            },
                        }}
                        backgroundActions={{
                            onModeChange: onVisualizerBackgroundModeChange,
                            common: {
                                onCoverColorChange: onToggleCoverColorBg,
                                onOpacityChange: setBackgroundOpacity,
                                onDisableVignetteChange: onToggleDisableVisualizerVignette,
                                onDisableGeometricChange: onToggleDisableVisualizerGeometricBackground,
                            },
                            customImage: {
                                onUpload: onUploadMonetBackgroundImage,
                                onClear: onClearMonetBackgroundImage,
                                isLoading: isLoadingMonetBackgroundImage,
                            },
                            url: {
                                onAdd: onAddUrlBackgroundItem,
                                onUpdate: onUpdateUrlBackgroundItem,
                                onDelete: onDeleteUrlBackgroundItem,
                                onSelect: onSetUrlBackgroundSelectedId,
                            },
                        }}
                        hideTranslationSubtitle={hidePlayerTranslationSubtitle}
                        showSubtitleTranslation={showSubtitleTranslation}
                        subtitleContentMode={subtitleContentMode}
                        subtitleOverlayLayout={subtitleOverlayLayout}
                        subtitleOverlayOpacity={subtitleOverlayOpacity}
                        subtitleOverlayBackground={subtitleOverlayBackground}
                        subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
                        showHarmonySubtitle={showHarmonySubtitle}
                        harmonySubtitleBackground={harmonySubtitleBackground}
                        fontStyle={lyricsFontStyle}
                        fontScale={lyricsFontScale}
                        subtitleFontScale={subtitleFontScale}
                        fontWeight={lyricsFontWeight}
                        customFontFamily={lyricsCustomFontFamily}
                        customFontLabel={lyricsCustomFontLabel}
                        fontFallbackFamilies={lyricsFontFallbackFamilies}
                        subtitleFontInheritsLyrics={subtitleFontInheritsLyrics}
                        subtitleFontStyle={subtitleFontStyle}
                        subtitleFontWeight={subtitleFontWeight}
                        subtitleFontFamily={subtitleFontFamily}
                        subtitleFontFallbackFamilies={subtitleFontFallbackFamilies}
                        onFontStyleChange={onLyricsFontStyleChange}
                        onFontScaleChange={onLyricsFontScaleChange}
                        onSubtitleFontScaleChange={onSubtitleFontScaleChange}
                        onFontWeightChange={onLyricsFontWeightChange}
                        onCustomFontChange={onLyricsCustomFontChange}
                        onUploadCustomFont={onLyricsCustomFontUpload}
                        onFontFallbackFamiliesChange={onLyricsFontFallbackFamiliesChange}
                        onSubtitleFontInheritsLyricsChange={onSubtitleFontInheritsLyricsChange}
                        onSubtitleFontStyleChange={onSubtitleFontStyleChange}
                        onSubtitleFontWeightChange={onSubtitleFontWeightChange}
                        onSubtitleFontFamilyChange={onSubtitleFontFamilyChange}
                        onSubtitleFontFallbackFamiliesChange={onSubtitleFontFallbackFamiliesChange}
                        onVisualizerModeChange={onVisualizerModeChange}
                        onVisualizerOpacityChange={setVisualizerOpacity}
                        onToggleHideTranslationSubtitle={onToggleHidePlayerTranslationSubtitle}
                        onToggleShowSubtitleTranslation={onToggleShowSubtitleTranslation}
                        onSubtitleContentModeChange={onSubtitleContentModeChange}
                        onSubtitleOverlayLayoutChange={onSubtitleOverlayLayoutChange}
                        onSubtitleOverlayOpacityChange={setSubtitleOverlayOpacity}
                        onToggleSubtitleOverlayBackground={onToggleSubtitleOverlayBackground}
                        onToggleSubtitleUpcomingLyricsBlur={onToggleSubtitleUpcomingLyricsBlur}
                        onToggleShowHarmonySubtitle={onToggleShowHarmonySubtitle}
                        onToggleHarmonySubtitleBackground={onToggleHarmonySubtitleBackground}
                        onClose={() => closeSubviewOrModal(() => setShowVisPlayground(false))}
                    />
                )}
            </AnimatePresence>
            <AnimatePresence>
                {showThemePark && (
                    <ThemePark
                        initialTheme={themeParkInitialTheme}
                        isDaylight={isDaylight}
                        visualizerMode={visualizerMode}
                        visualizerTunings={visualizerTunings}
                        staticMode={staticMode}
                        visualizerOpacity={visualizerOpacity}
                        backgroundConfig={{
                            mode: visualizerBackgroundMode,
                            common: {
                                useCoverColorBg,
                                opacity: backgroundOpacity,
                                disableVignette: disableVisualizerVignette,
                                disableGeometricBackground: disableVisualizerGeometricBackground,
                            },
                            customImage: monetBackgroundImage,
                            ...backgroundTuningConfig(visualizerSettings),
                            url: {
                                items: urlBackgroundList,
                                selectedId: urlBackgroundSelectedId,
                            },
                        }}
                        cappellaCustomEmojiImages={cappellaCustomEmojiImages}
                        cappellaCustomAvatarImages={cappellaCustomAvatarImages}
                        monetPortraitImage={monetPortraitImage}
                        showSubtitleTranslation={showSubtitleTranslation}
                        subtitleContentMode={subtitleContentMode}
                        subtitleOverlayLayout={subtitleOverlayLayout}
                        lyricsFontStyle={lyricsFontStyle}
                        lyricsFontScale={lyricsFontScale}
                        lyricsFontWeight={lyricsFontWeight}
                        lyricsCustomFontFamily={lyricsCustomFontFamily}
                        onSaveCustomTheme={(dualTheme) => {
                            onSaveCustomTheme(dualTheme);
                            setShowThemePark(false);
                        }}
                        onSaveAiTheme={(dualTheme, song, songKey) => {
                            onSaveAiTheme(dualTheme, song, songKey);
                            setShowThemePark(false);
                        }}
                        onClose={() => closeSubviewOrModal(() => setShowThemePark(false))}
                    />
                )}
            </AnimatePresence>
            <AnimatePresence>
                {showSceneWindow && (
                    <SceneWindow
                        isDaylight={isDaylight}
                        theme={theme}
                        onClose={() => closeSubviewOrModal(() => setShowSceneWindow(false))}
                    />
                )}
            </AnimatePresence>
            <AnimatePresence>
                {showModsWindow && (
                    <Suspense fallback={null}>
                        <ModsWindow
                            isDaylight={isDaylight}
                            theme={theme ?? null}
                            onClose={() => closeSubviewOrModal(() => setShowModsWindow(false))}
                        />
                    </Suspense>
                )}
            </AnimatePresence>

            <LyricFilterSettingsModal
                isOpen={showLyricFilterSettings}
                isDaylight={isDaylight}
                currentSongTitle={currentSongTitle}
                initialRules={lyricLineRules}
                initialStaffPolicy={lyricStaffPolicy}
                initialStaffMinDwellSeconds={lyricStaffMinDwellSeconds}
                initialStaffAbsorbMode={lyricStaffAbsorbMode}
                initialStaffPattern={lyricStaffPattern}
                loadPreviewLyrics={loadLyricFilterPreview}
                onClose={() => closeSubviewOrModal(() => setShowLyricFilterSettings(false))}
                onSave={onSaveLyricFilterPattern}
            />
            <GlobalLyricOffsetModal
                isOpen={showGlobalLyricOffset}
                isDaylight={isDaylight}
                lyrics={currentLyrics}
                lyricCurrentTime={lyricCurrentTime}
                onClose={() => closeSubviewOrModal(() => setShowGlobalLyricOffset(false))}
            />
            <AiHelpPromptModal
                isOpen={showAiHelpPrompt}
                isDaylight={isDaylight}
                onClose={() => setShowAiHelpPrompt(false)}
            />
            <ReleaseNotesDialog
                isOpen={showReleaseNotes}
                isDaylight={isDaylight}
                onClose={() => setShowReleaseNotes(false)}
            />
        </motion.div>
    );
};

export default SettingsModal;
