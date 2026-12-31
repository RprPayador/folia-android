import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
    Check,
    ChevronDown,
    ChevronRight,
    Disc3,
    Grid3x3,
    HardDrive,
    LayoutGrid,
    Library,
    ListMusic,
    LogIn,
    LogOut,
    Pause,
    Play,
    Radio,
    RefreshCw,
    Search,
    Settings,
    Sparkles,
    X,
} from 'lucide-react';
import { PlayerState, type LocalSong, type SongResult } from '../../types';
import type { FoliaPlaylistSummary } from '../../types/foliaPlaylist';
import type { LibraryAccountController } from '../../library/core/account/account.contract';
import type { LibraryHomeResources } from '../../library/core/home/homeModel.contract';
import type { OnlineProviderId, ProviderCollection, ProviderUser } from '../../types/onlineMusic';
import { useLibraryAccountProviders } from '../../library/core/account/useLibraryAccount';
import { omni } from '../../services/onlineMusic/omni';
import { createAndroidSourceProxyClient } from '../../services/androidSourceProxy';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { selectDisplayDuration, usePlaybackStore } from '../../stores/usePlaybackStore';
import { currentTime as playbackCurrentTime } from '../../stores/motionSignals';
import { useLibraryPlayerOcclusionStore } from '../../stores/useLibraryPlayerOcclusionStore';
import { openSettings } from '../../stores/useSettingsModalStore';
import { useRovingTablist } from '../../hooks/useRovingTablist';
import { useDialogA11y } from '../shared/useDialogA11y';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { useSearchNavigationStore } from '../../stores/useSearchNavigationStore';
import { openLoginWindow } from '../login/loginWindowStore';
import { schedulePrewarmLatticeLyricsChunk } from '../app/lattice/lyrics/prewarmLatticeLyrics';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import {
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    isCapacitorNativeAndroid,
    type AndroidSourceAuthRefreshedEvent,
} from '../../platform/runtime';
import { resolveAndroidFoldLayout, resolveAndroidGridColumns } from '../../utils/android/viewport';
import { AndroidCollectionDetail } from './AndroidCollectionDetail';
import { isAccountReadVerified } from './androidSourceAuthHelpers';
import {
    AndroidCookieLoginDialog,
    type AndroidBrowserRecoveryState,
    type AndroidWebLoginTriggerOptions,
} from './AndroidCookieLoginDialog';
import {
    AndroidFoliaPlaylistsView,
    AndroidLocalLibraryView,
    AndroidStreamingSectionList,
} from './AndroidHomeSections';
import {
    resolveEffectiveStreamingSubTab,
    resolveSelectedStreamingSources,
    useAndroidUiStore,
    type AndroidHomeSection,
    type AndroidStreamingSubTab,
} from './androidUiStore';
import { useAndroidStreamingFeeds } from './useAndroidStreamingFeeds';
import { useAndroidVersionInfo } from './androidVersionStore';
import { useAndroidViewport } from './useAndroidViewport';
import './android.css';
import './androidLibrary.css';

// Touch-first adaptive Android home library with a single compact top header and collapsible
// Streaming submenu (Left Rail on tablets/landscape, dropdown drawer on portrait phones).

interface AndroidHomeSurfaceProps {
    account: LibraryAccountController;
    homeResources: LibraryHomeResources;
    user: ProviderUser | null;
    playlists: ProviderCollection[];
    localSongs: LocalSong[];
    localPlaylists: FoliaPlaylistSummary[];
    onRefreshLocalPlaylists: () => Promise<void> | void;
    onRefreshLocalSongs: () => Promise<void> | void;
    currentTrack?: SongResult | null;
    onPlaySong: (song: SongResult, playlistCtx?: SongResult[]) => void;
    onTogglePlayback?: () => void;
    onBackToPlayer: () => void;
    onOpenLattice?: () => void;
    onRefreshUser: () => void;
    onOpenSettings?: (initialTab?: 'help' | 'options') => void;
    isInteractive?: boolean;
}

const useActionsSnapshot = (actions: LibraryHomeResources['actions']) => (
    useSyncExternalStore(actions.subscribe, actions.getSnapshot, actions.getSnapshot)
);

/** Upstream Folia four-color block F brand mark (#f7c918 / #e3342a / #1f5bc6 / #ffffff). */
const FoliaBrandMark: React.FC<{ isDaylight: boolean; compact?: boolean }> = ({ isDaylight, compact = false }) => (
    <svg
        width={compact ? '20' : '26'}
        height={compact ? '26' : '34'}
        viewBox="0 0 250 340"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
    >
        <rect x="0" y="0" width="88" height="156" rx="16" fill="#e3342a" />
        <rect x="100" y="0" width="150" height="84" rx="16" fill="#f7c918" />
        <rect x="0" y="168" width="200" height="80" rx="16" fill="#1f5bc6" />
        <rect
            x="0"
            y="260"
            width="88"
            height="80"
            rx="16"
            fill={isDaylight ? '#18181b' : '#ffffff'}
        />
    </svg>
);

const MINI_COVER_PX = 96;
const LEFT_RAIL_WIDTH_PX = 216;
const BOOK_SPLIT_LEFT_RAIL_MIN_PANE_WIDTH_PX = LEFT_RAIL_WIDTH_PX + 360;
const SPLIT_PANE_WIDTH_PX = 436;
const MINI_PLAYER_RAIL_GAP_PX = 24;
const MINI_PLAYER_EDGE_GAP_PX = 16;
const HEADER_GROUP_GAP_PX = 8;
const MOBILE_SHEET_ANCHOR_GAP_PX = 6;
const MOBILE_SHEET_EDGE_GAP_PX = 12;
const MOBILE_SHEET_BOTTOM_CLEARANCE_PX = 60;

/** Zero-rerender 2px progress bar driven directly by the shared `currentTime` MotionValue. */
const MiniPlayerProgressBar: React.FC<{ fallbackDurationSec: number }> = React.memo(function MiniPlayerProgressBar({
    fallbackDurationSec,
}) {
    const storeDuration = usePlaybackStore(selectDisplayDuration);
    const effectiveDuration = storeDuration > 0 ? storeDuration : fallbackDurationSec;
    const fillRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        const apply = (timeSec: number) => {
            const node = fillRef.current;
            if (!node) return;
            const ratio = effectiveDuration > 0 && Number.isFinite(timeSec)
                ? Math.max(0, Math.min(1, timeSec / effectiveDuration))
                : 0;
            node.style.transform = `scaleX(${ratio})`;
        };
        apply(playbackCurrentTime.get());
        return playbackCurrentTime.on('change', apply);
    }, [effectiveDuration]);

    return (
        <div
            data-testid="android-mini-progress"
            className="android-mini-progress"
            aria-hidden="true"
        >
            <div ref={fillRef} className="android-mini-progress-fill" />
        </div>
    );
});

interface SubmenuSourceAvatarProps {
    providerId: OnlineProviderId;
    avatarUrl?: string;
    mark: { letter: string; color: string };
    size: 'sm' | 'md';
}

/** Renders a signed-in source's user avatar with automatic HTTPS normalization and mark fallback on error. */
const SubmenuSourceAvatar: React.FC<SubmenuSourceAvatarProps> = ({
    providerId,
    avatarUrl,
    mark,
    size,
}) => {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const normalized = avatarUrl ? avatarUrl.trim().replace(/^http:/i, 'https:') : '';
    const resolvedSrc = normalized ? (getSizedCoverUrl(normalized, 96) || normalized) : '';
    const showImage = Boolean(resolvedSrc) && failedUrl !== resolvedSrc;
    const sizeClass = size === 'sm' ? 'h-5 w-5 text-[10px]' : 'h-8 w-8 text-xs';

    if (showImage) {
        return (
            <img
                src={resolvedSrc}
                alt=""
                aria-hidden="true"
                decoding="async"
                data-testid={`android-submenu-avatar-${providerId}`}
                data-avatar-kind="image"
                onError={() => setFailedUrl(resolvedSrc)}
                className={`${sizeClass} shrink-0 rounded-full object-cover`}
            />
        );
    }

    return (
        <span
            aria-hidden="true"
            data-testid={`android-submenu-avatar-${providerId}`}
            data-avatar-kind="fallback"
            style={{ backgroundColor: mark.color }}
            className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full font-bold text-white`}
        >
            {mark.letter}
        </span>
    );
};

export const AndroidHomeSurface: React.FC<AndroidHomeSurfaceProps> = ({
    account,
    homeResources,
    playlists,
    localSongs,
    localPlaylists,
    onRefreshLocalPlaylists,
    onRefreshLocalSongs,
    currentTrack,
    onPlaySong,
    onTogglePlayback,
    onBackToPlayer,
    onOpenLattice,
    onRefreshUser,
    onOpenSettings,
    isInteractive = true,
}) => {
    const { t } = useTranslation();
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const playerState = usePlaybackStore(state => state.playerState);
    const viewport = useAndroidViewport();
    const versionInfo = useAndroidVersionInfo();
    const actionsSnap = useActionsSnapshot(homeResources.actions);

    const activeSection = useAndroidUiStore(state => state.activeSection);
    const setActiveSection = useAndroidUiStore(state => state.setActiveSection);
    const activeTab = useAndroidUiStore(state => state.activeTab);
    const setActiveTab = useAndroidUiStore(state => state.setActiveTab);
    const storedStreamingSources = useAndroidUiStore(state => state.selectedStreamingSources);
    const toggleStreamingSource = useAndroidUiStore(state => state.toggleStreamingSource);
    const isStreamingMenuExpanded = useAndroidUiStore(state => state.isStreamingMenuExpanded);
    const toggleStreamingMenuExpanded = useAndroidUiStore(state => state.toggleStreamingMenuExpanded);
    const streamingMultiSourceLayout = useAndroidUiStore(state => state.streamingMultiSourceLayout);
    const expandedCarouselSectionId = useAndroidUiStore(state => state.expandedCarouselSectionId);
    const setExpandedCarouselSectionId = useAndroidUiStore(state => state.setExpandedCarouselSectionId);
    const [isMobileStreamingMenuOpen, setMobileStreamingMenuOpen] = useState(false);
    const toggleMobileStreamingMenuOpen = useCallback(() => {
        setMobileStreamingMenuOpen(prev => !prev);
    }, []);
    const selectedCollection = useAndroidUiStore(state => state.selectedCollection);
    const setSelectedCollection = useAndroidUiStore(state => state.setSelectedCollection);
    const isCookieDialogOpen = useAndroidUiStore(state => state.isCookieDialogOpen);
    const cookieDialogProviderId = useAndroidUiStore(state => state.cookieDialogProviderId);
    const setCookieDialogOpen = useAndroidUiStore(state => state.setCookieDialogOpen);
    const setUseClassicGrid = useAndroidUiStore(state => state.setUseClassicGrid);

    const [webLoginBusyProvider, setWebLoginBusyProvider] = useState<OnlineProviderId | null>(null);
    const [browserRecoveryState, setBrowserRecoveryState] = useState<AndroidBrowserRecoveryState | null>(null);
    const [initialLoginError, setInitialLoginError] = useState<string | null>(null);

    // Report player occlusion while Home covers the viewport so hidden visualizers release GPU resources.
    useEffect(() => {
        const owner = { suiteId: 'android-touch-home' };
        const store = useLibraryPlayerOcclusionStore.getState();
        store.mount(owner);
        store.report(owner, true);
        return () => {
            useLibraryPlayerOcclusionStore.getState().release(owner);
        };
    }, []);

    useEffect(() => schedulePrewarmLatticeLyricsChunk(400), []);

    const { providers, activeProviderId } = useLibraryAccountProviders(account);
    const availableProviderIds = useMemo(
        () => providers.map(row => row.providerId),
        [providers],
    );
    const selectedSourceIds = useMemo(
        () => resolveSelectedStreamingSources(storedStreamingSources, availableProviderIds),
        [availableProviderIds, storedStreamingSources],
    );

    const selectedProviders = useMemo(
        () => selectedSourceIds
            .map(id => providers.find(row => row.providerId === id))
            .filter((row): row is NonNullable<typeof row> => Boolean(row)),
        [providers, selectedSourceIds],
    );

    const supportsPlaylists = useMemo(() => (
        selectedProviders.some(row => {
            try {
                return omni.getProviderCapabilities(row.providerId).playlists;
            } catch {
                return false;
            }
        })
    ), [selectedProviders]);

    const hasAnySignedInSelected = useMemo(
        () => selectedProviders.some(row => Boolean(row.user)),
        [selectedProviders],
    );

    const effectiveSubTab: AndroidStreamingSubTab = resolveEffectiveStreamingSubTab(
        activeTab,
        supportsPlaylists,
        hasAnySignedInSelected,
    );

    const streamingFeeds = useAndroidStreamingFeeds({
        enabled: activeSection === 'streaming',
        activeSubTab: effectiveSubTab,
        providers,
        selectedSourceIds,
        fallbackPlaylists: playlists,
    });

    const primaryProviderId: OnlineProviderId = selectedSourceIds[0]
        ?? activeProviderId
        ?? availableProviderIds[0]
        ?? '';
    const cookieTargetProviderId: OnlineProviderId = cookieDialogProviderId ?? primaryProviderId;

    const refreshStreamingFeeds = streamingFeeds.refresh;

    // Refresh feeds & show confirmation toast after the root Android bridge refreshes account state.
    useEffect(() => {
        const onNativeSourceAuthRefreshed = (event: Event) => {
            const detail = (event as CustomEvent<AndroidSourceAuthRefreshedEvent>).detail;
            if (!detail?.sourceId) return;
            if (detail.authenticated && detail.verified !== false) {
                setBrowserRecoveryState(null);
                setInitialLoginError(null);
                refreshStreamingFeeds();
                setStatusMessage({
                    type: 'success',
                    text: t('android.streaming.webLoginSucceeded', {
                        provider: omni.getProviderLabel(detail.sourceId),
                    }),
                });
                return;
            }
            if (detail.reason === 'expired') {
                refreshStreamingFeeds();
                if (detail.readOutcome === 'ran out') {
                    setStatusMessage({
                        type: 'error',
                        text: t('login.signInRanOut'),
                        providerId: detail.sourceId,
                    });
                }
                return;
            }
            if (detail.verified === false) {
                const errorText = t('android.streaming.webLoginFailed', {
                    provider: omni.getProviderLabel(detail.sourceId),
                });
                setInitialLoginError(errorText);
                setStatusMessage({
                    type: 'error',
                    text: errorText,
                });
                useAndroidUiStore.getState().setCookieDialogOpen(true, detail.sourceId);
            }
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onNativeSourceAuthRefreshed);
        return () => window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onNativeSourceAuthRefreshed);
    }, [refreshStreamingFeeds, t]);

    const handleTriggerWebLogin = useCallback(async (
        targetProviderId: OnlineProviderId,
        options?: string | AndroidWebLoginTriggerOptions,
    ) => {
        if (webLoginBusyProvider) return undefined;
        const resolvedOptions: AndroidWebLoginTriggerOptions = typeof options === 'string'
            ? { initialUrl: options }
            : (options ?? {});
        const initialUrl = resolvedOptions.initialUrl;
        const preferEmbeddedWebView = Boolean(resolvedOptions.preferEmbeddedWebView);
        setWebLoginBusyProvider(targetProviderId);
        setBrowserRecoveryState(null);
        setInitialLoginError(null);
        try {
            if (!isCapacitorNativeAndroid()) {
                setStatusMessage({
                    type: 'info',
                    text: t('android.streaming.webLoginNativeHint', { provider: omni.getProviderLabel(targetProviderId) }),
                });
                setCookieDialogOpen(true, targetProviderId);
                return undefined;
            }
            if (initialUrl || preferEmbeddedWebView || targetProviderId === 'soundcloud') {
                const result = await createAndroidSourceProxyClient(targetProviderId).openWebLogin(
                    initialUrl,
                    preferEmbeddedWebView ? { preferEmbeddedWebView: true } : undefined,
                );
                if (result.status === 'authenticated' && result.hasCookie) {
                    const readOutcome = await omni.readAccount(targetProviderId, 'sign-in');
                    if (isAccountReadVerified(readOutcome)) {
                        streamingFeeds.refresh();
                        setStatusMessage({
                            type: 'success',
                            text: t('android.streaming.webLoginSucceeded', { provider: omni.getProviderLabel(targetProviderId) }),
                        });
                    } else {
                        console.warn('[AndroidHome] Account verification failed after web login', {
                            targetProviderId,
                            readOutcome,
                        });
                        const providerLabel = omni.getProviderLabel(targetProviderId);
                        const errorKey = targetProviderId === 'soundcloud' && !preferEmbeddedWebView && !initialUrl
                            ? 'android.cookieDialog.oauthFailed'
                            : 'android.streaming.webLoginFailed';
                        const errorText = t(errorKey, { provider: providerLabel });
                        setInitialLoginError(errorText);
                        setStatusMessage({
                            type: 'error',
                            text: errorText,
                        });
                        setCookieDialogOpen(true, targetProviderId);
                        return {
                            ...result,
                            status: 'failed' as const,
                            hasCookie: false,
                            errorCode: 'account_verification_failed',
                        };
                    }
                } else if (result.status === 'failed' && result.errorCode === 'not_configured') {
                    setBrowserRecoveryState({
                        errorCode: 'not_configured',
                        url: null,
                    });
                    setCookieDialogOpen(true, targetProviderId);
                    setStatusMessage({
                        type: 'error',
                        text: t('android.cookieDialog.oauthNotConfiguredTitle'),
                    });
                } else if (result.status === 'failed' && (result.errorCode === 'no_browser_available' || result.url)) {
                    setBrowserRecoveryState({
                        errorCode: result.errorCode || 'no_browser_available',
                        url: result.url ?? null,
                    });
                    setCookieDialogOpen(true, targetProviderId);
                    setStatusMessage({
                        type: 'error',
                        text: t('android.cookieDialog.noBrowserTitle'),
                    });
                } else if (result.status === 'failed') {
                    const providerLabel = omni.getProviderLabel(targetProviderId);
                    const errorKey = targetProviderId === 'soundcloud' && !preferEmbeddedWebView && !initialUrl
                        ? (result.errorCode === 'token_exchange_failed'
                            ? 'android.cookieDialog.oauthTokenExchangeFailed'
                            : 'android.cookieDialog.oauthFailed')
                        : 'android.streaming.webLoginFailed';
                    const errorText = t(errorKey, { provider: providerLabel });
                    setInitialLoginError(errorText);
                    setStatusMessage({
                        type: 'error',
                        text: errorText,
                    });
                    setCookieDialogOpen(true, targetProviderId);
                }
                return result;
            }
            const { key } = await omni.startLogin(targetProviderId);
            await omni.openLoginPage(targetProviderId, key);
            const state = await omni.checkLogin(targetProviderId, key);
            if (state.state === 'confirmed') {
                const readOutcome = await omni.readAccount(targetProviderId, 'sign-in');
                if (isAccountReadVerified(readOutcome)) {
                    streamingFeeds.refresh();
                    setStatusMessage({
                        type: 'success',
                        text: t('android.streaming.webLoginSucceeded', { provider: omni.getProviderLabel(targetProviderId) }),
                    });
                } else {
                    console.warn('[AndroidHome] Account verification failed after browser login confirmation', {
                        targetProviderId,
                        readOutcome,
                    });
                    const errorText = t('android.streaming.webLoginFailed', {
                        provider: omni.getProviderLabel(targetProviderId),
                    });
                    setInitialLoginError(errorText);
                    setStatusMessage({
                        type: 'error',
                        text: errorText,
                    });
                    setCookieDialogOpen(true, targetProviderId);
                }
            } else if (state.state === 'error') {
                const errorText = t('android.streaming.webLoginFailed', {
                    provider: omni.getProviderLabel(targetProviderId),
                });
                setInitialLoginError(errorText);
                setStatusMessage({
                    type: 'error',
                    text: errorText,
                });
                setCookieDialogOpen(true, targetProviderId);
            }
            return undefined;
        } catch (error) {
            console.warn('[AndroidHome] WebView source login failed', { targetProviderId }, error);
            const errorText = t('android.streaming.webLoginFailed', { provider: omni.getProviderLabel(targetProviderId) });
            setInitialLoginError(errorText);
            setStatusMessage({
                type: 'error',
                text: errorText,
            });
            setCookieDialogOpen(true, targetProviderId);
            return undefined;
        } finally {
            setWebLoginBusyProvider(null);
        }
    }, [setCookieDialogOpen, streamingFeeds, t, webLoginBusyProvider]);

    const handleTriggerQrLogin = useCallback((targetProviderId: OnlineProviderId, anchor?: HTMLElement | null) => {
        openLoginWindow(targetProviderId, anchor ?? undefined);
    }, []);

    const handleTriggerCookieLogin = useCallback((targetProviderId: OnlineProviderId) => {
        setBrowserRecoveryState(null);
        setInitialLoginError(null);
        setCookieDialogOpen(true, targetProviderId);
    }, [setCookieDialogOpen]);

    const handleOpenSourceSignIn = useCallback((targetProviderId: OnlineProviderId, anchor?: HTMLElement | null) => {
        setMobileStreamingMenuOpen(false);
        const usesWebLogin = (() => {
            try {
                return omni.confirmsLoginInBrowser(targetProviderId);
            } catch {
                return false;
            }
        })();
        if (usesWebLogin) {
            setBrowserRecoveryState(null);
            setInitialLoginError(null);
            setCookieDialogOpen(true, targetProviderId);
        } else {
            openLoginWindow(targetProviderId, anchor ?? undefined);
        }
    }, [setCookieDialogOpen]);

    const handleLogoutSource = useCallback(async (targetProviderId: OnlineProviderId) => {
        await account.logout(targetProviderId);
        streamingFeeds.refresh();
    }, [account, streamingFeeds]);

    const handleRefresh = useCallback(() => {
        if (activeSection === 'folia') {
            void onRefreshLocalPlaylists();
        } else if (activeSection === 'local') {
            void homeResources.actions.refreshFolders();
            void onRefreshLocalSongs();
        } else {
            selectedSourceIds.forEach(id => {
                void omni.readAccount(id, 'sync');
            });
            if (!activeProviderId || !selectedSourceIds.includes(activeProviderId)) {
                onRefreshUser();
            }
            streamingFeeds.refreshFromStart();
        }
    }, [
        activeProviderId,
        activeSection,
        homeResources.actions,
        onRefreshLocalPlaylists,
        onRefreshLocalSongs,
        onRefreshUser,
        selectedSourceIds,
        streamingFeeds,
    ]);

    const foldLayout = resolveAndroidFoldLayout(viewport.width, viewport.height, viewport.fold);
    const isBookSplit = foldLayout.isBookSplitEligible;
    const useSplitPane = viewport.profile === 'tablet-landscape' || isBookSplit;
    const isPhoneLandscape = viewport.profile === 'phone-landscape';
    const isSplitOpen = useSplitPane && selectedCollection !== null;
    const isFullscreenCollectionOpen = !useSplitPane && selectedCollection !== null;
    const canFitBookSplitLeftRail = !isBookSplit || foldLayout.leftPaneWidth >= BOOK_SPLIT_LEFT_RAIL_MIN_PANE_WIDTH_PX;
    const useLeftRail = (viewport.isTablet || viewport.isLandscape) && canFitBookSplitLeftRail;
    const isBookSplitBottomMode = isBookSplit && isSplitOpen && !useLeftRail;
    const isCompactHeader = isPhoneLandscape || (isBookSplit && !useLeftRail);
    const columns = resolveAndroidGridColumns(viewport.width, viewport.height, isSplitOpen, viewport.fold, useLeftRail);

    const mobileStreamingPanelRef = useRef<HTMLDivElement | null>(null);
    const mobileStreamingPanelId = useId();
    const mobileStreamingTitleId = useId();
    const isMobileStreamingDrawerOpen = !useLeftRail && activeSection === 'streaming' && isMobileStreamingMenuOpen;
    const handleCloseMobileStreamingMenu = useCallback(() => {
        setMobileStreamingMenuOpen(false);
    }, []);

    useEffect(() => {
        if (useLeftRail || activeSection !== 'streaming' || !isInteractive) {
            setMobileStreamingMenuOpen(false);
        }
    }, [activeSection, isInteractive, useLeftRail]);

    useDialogA11y({
        isOpen: isMobileStreamingDrawerOpen && isInteractive,
        panelRef: mobileStreamingPanelRef,
        onClose: handleCloseMobileStreamingMenu,
    });

    const handleSelectCollection = useCallback((collection: ProviderCollection) => {
        setSelectedCollection(collection);
    }, [setSelectedCollection]);

    const handleCloseDetail = useCallback(() => {
        setSelectedCollection(null);
    }, [setSelectedCollection]);

    const topNavItems: Array<{ id: AndroidHomeSection; label: string; icon: React.ReactNode }> = [
        { id: 'folia', label: t('android.nav.folia'), icon: <Library size={18} /> },
        { id: 'local', label: t('android.nav.local'), icon: <HardDrive size={18} /> },
        { id: 'streaming', label: t('android.nav.streaming'), icon: <Radio size={18} /> },
    ];

    const streamingSubTabs = useMemo<Array<{ id: AndroidStreamingSubTab; label: string; icon: React.ReactNode }>>(() => {
        const tabs: Array<{ id: AndroidStreamingSubTab; label: string; icon: React.ReactNode }> = [];
        if (supportsPlaylists) {
            tabs.push({ id: 'playlists', label: t('android.streaming.tabs.playlists'), icon: <ListMusic size={14} /> });
        }
        tabs.push({ id: 'albums', label: t('android.streaming.tabs.albums'), icon: <Disc3 size={14} /> });
        tabs.push({ id: 'recommended', label: t('android.streaming.tabs.recommended'), icon: <Sparkles size={14} /> });
        return tabs;
    }, [supportsPlaylists, t]);

    const currentCover = currentTrack ? getSongCoverUrl(currentTrack) : null;
    const sizedMiniCover = currentCover ? getSizedCoverUrl(currentCover, MINI_COVER_PX) : '';
    const isPlaying = playerState === PlayerState.PLAYING;
    const isLocalBusy = actionsSnap.importingFolder || actionsSnap.refreshingFolders || Boolean(actionsSnap.scan);
    const isRefreshing = (activeSection === 'streaming' && streamingFeeds.isLoadingAny)
        || (activeSection === 'local' && isLocalBusy);

    const headerTitle = t(`android.nav.${activeSection}`);
    // 顶栏里有没有三级视图切换：只有左栏布局（平板 / 横屏）的流媒体页才有。
    const hasHeaderSubTabs = useLeftRail && activeSection === 'streaming' && selectedSourceIds.length > 0;

    const activeStreamingSections = effectiveSubTab === 'playlists'
        ? streamingFeeds.playlistSections
        : effectiveSubTab === 'albums'
            ? streamingFeeds.albumSections
            : streamingFeeds.recommendedSections;

    const streamingSubTablist = useRovingTablist({
        tabs: streamingSubTabs.map(tab => ({ id: tab.id })),
        activeId: effectiveSubTab,
        onSelect: setActiveTab,
        orientation: 'horizontal',
    });

    const renderSubTabs = (compact: boolean, ref?: React.Ref<HTMLDivElement>) => {
        if (activeSection !== 'streaming' || selectedSourceIds.length === 0) return null;
        return (
            <div
                ref={ref}
                data-testid="android-streaming-subtabs"
                {...streamingSubTablist.tablistProps}
                aria-label={t('a11y.streamingViews')}
                className={`android-subtabs${compact ? ' is-compact' : ''}`}
            >
                {streamingSubTabs.map(tab => {
                    const active = effectiveSubTab === tab.id;
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            {...streamingSubTablist.getTabProps(tab.id)}
                            title={tab.label}
                            data-testid={`android-tab-${tab.id}`}
                            onClick={() => setActiveTab(tab.id)}
                            className={`android-subtab${active ? ' is-active' : ''}`}
                        >
                            {tab.icon}
                            <span className="android-tab-full truncate">{tab.label}</span>
                            <span className="android-tab-short">{t(`android.streaming.shortTabs.${tab.id}`)}</span>
                        </button>
                    );
                })}
            </div>
        );
    };

    /**
     * 顶栏三组（标题 / 三级视图切换 / 操作键）能不能排在一行，按实测宽度决定，不按视口宽度写死断点：
     * 语言文案长短、是否有子标签都会改变宽度，任何固定断点都会在某些语言下误判。
     * 放得下就一行、切换器居中夹在中间；放不下就把切换器整块挪到第二行（比第二行还宽时那一行自己横向滑），
     * 标题和操作键留在第一行。
     */
    const headerRef = useRef<HTMLElement | null>(null);
    const headerTitleGroupRef = useRef<HTMLDivElement | null>(null);
    const headerSubTabsRef = useRef<HTMLDivElement | null>(null);
    const headerActionsRef = useRef<HTMLDivElement | null>(null);
    const mobileSubTabsStripRef = useRef<HTMLDivElement | null>(null);
    const railRef = useRef<HTMLElement | null>(null);
    const [isSubTabsStacked, setIsSubTabsStacked] = useState(false);
    const [mobileSheetTopPx, setMobileSheetTopPx] = useState<number | null>(null);
    const [railScrollState, setRailScrollState] = useState({ canScrollUp: false, canScrollDown: false });

    const updateRailScrollState = useCallback(() => {
        const el = railRef.current;
        if (!el) return;
        const canScrollUp = el.scrollTop > 2;
        const canScrollDown = el.scrollHeight - el.clientHeight - el.scrollTop > 2;
        setRailScrollState(prev => (
            prev.canScrollUp === canScrollUp && prev.canScrollDown === canScrollDown
                ? prev
                : { canScrollUp, canScrollDown }
        ));
    }, []);

    useLayoutEffect(() => {
        if (!useLeftRail) {
            setRailScrollState(prev => (
                prev.canScrollUp || prev.canScrollDown
                    ? { canScrollUp: false, canScrollDown: false }
                    : prev
            ));
            return undefined;
        }
        updateRailScrollState();
        const rail = railRef.current;
        if (!rail || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(updateRailScrollState);
        observer.observe(rail);
        for (const child of Array.from(rail.children)) {
            observer.observe(child);
        }
        return () => observer.disconnect();
    }, [
        isStreamingMenuExpanded,
        providers.length,
        updateRailScrollState,
        useLeftRail,
        viewport.height,
        viewport.profile,
        viewport.width,
    ]);

    useLayoutEffect(() => {
        if (useLeftRail || activeSection !== 'streaming' || !isMobileStreamingMenuOpen) {
            setMobileSheetTopPx(null);
            return undefined;
        }
        const updateAnchor = () => {
            const anchorEl = mobileSubTabsStripRef.current ?? headerRef.current;
            const mainEl = headerRef.current?.closest('main');
            if (!anchorEl || !mainEl) return;
            const anchorRect = anchorEl.getBoundingClientRect();
            const mainRect = mainEl.getBoundingClientRect();
            const bottomOffset = anchorRect.bottom - mainRect.top;
            if (bottomOffset <= 0) return;
            const next = Math.ceil(bottomOffset + MOBILE_SHEET_ANCHOR_GAP_PX);
            setMobileSheetTopPx(prev => (prev === next ? prev : next));
        };
        updateAnchor();
        let observer: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(updateAnchor);
            if (headerRef.current) observer.observe(headerRef.current);
            if (mobileSubTabsStripRef.current) observer.observe(mobileSubTabsStripRef.current);
        }
        window.addEventListener('resize', updateAnchor);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', updateAnchor);
        };
    }, [activeSection, isMobileStreamingMenuOpen, selectedSourceIds.length, useLeftRail, viewport.height, viewport.width]);

    useLayoutEffect(() => {
        const header = headerRef.current;
        if (!header || typeof ResizeObserver === 'undefined') {
            return;
        }

        const measure = () => {
            const titleGroup = headerTitleGroupRef.current;
            const subTabs = headerSubTabsRef.current;
            const actions = headerActionsRef.current;
            if (!titleGroup || !actions) {
                return;
            }
            // 没有切换器的顶栏（手机竖屏）不参与换行：标题组自己收缩、触发器文案省略。
            if (!subTabs) {
                setIsSubTabsStacked(false);
                return;
            }
            const headerStyle = getComputedStyle(header);
            const available = header.clientWidth
                - parseFloat(headerStyle.paddingLeft)
                - parseFloat(headerStyle.paddingRight);
            // 三组都不收缩，所以这里量到的都是自然宽度：标题组与操作键组取自身宽度，
            // 切换器取内层（不收缩的那颗）的宽度，而不是外层容器的宽度。
            const needed = titleGroup.offsetWidth
                + actions.offsetWidth
                + subTabs.offsetWidth
                + 2 * HEADER_GROUP_GAP_PX;
            // 留 1px 容差，避免亚像素舍入让一行在「放得下 / 放不下」之间来回抖动。
            setIsSubTabsStacked(current => {
                const next = needed > available + 1;
                return current === next ? current : next;
            });
        };

        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(header);
        // 切换器自己的宽度也会变（切语言、子标签增减）：不收缩时宽度变，但换行态下外层会跟着行宽变，
        // 所以只在它自身上再挂一个观察者，保证文案变化后一定重量一次。
        if (headerSubTabsRef.current) observer.observe(headerSubTabsRef.current);
        return () => observer.disconnect();
    }, [
        hasHeaderSubTabs,
        headerTitle,
        isPhoneLandscape,
        streamingSubTabs,
    ]);

    const renderSubmenuSourceRows = (variant: 'rail' | 'mobile') => (
        <div
            data-testid={variant === 'rail' ? 'android-streaming-submenu' : 'android-mobile-streaming-list'}
            role="group"
            aria-label={t('android.streaming.sourceSelectorLabel')}
            className={variant === 'rail' ? 'android-source-list' : 'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain'}
        >
            {providers.map(provider => {
                const selected = selectedSourceIds.includes(provider.providerId);
                const label = provider.shortName || provider.displayName || provider.providerId;
                const mark = omni.getProviderMark(provider.providerId) ?? {
                    letter: label.slice(0, 1).toUpperCase(),
                    color: '#71717a',
                };
                const signedIn = Boolean(provider.user);
                const accountTooltip = signedIn
                    ? `${t('android.sources.signedInAs', { name: provider.user!.nickname })} · ${t('android.streaming.signOut')}`
                    : `${label} · ${t('android.sources.signIn')}`;

                return (
                    <div
                        key={provider.providerId}
                        data-testid={`android-submenu-row-${provider.providerId}`}
                        className={variant === 'rail'
                            ? `android-source-row${selected ? ' is-selected' : ''}`
                            : `android-sheet-row${selected ? ' is-selected' : ''}`}
                    >
                        <button
                            type="button"
                            data-testid={`android-submenu-toggle-${provider.providerId}`}
                            aria-pressed={selected}
                            onClick={() => {
                                if (activeSection !== 'streaming') setActiveSection('streaming');
                                toggleStreamingSource(provider.providerId, availableProviderIds);
                            }}
                            className="android-source-toggle"
                        >
                            <span
                                className="android-source-check"
                                style={selected && variant === 'mobile' ? { backgroundColor: mark.color, borderColor: mark.color } : undefined}
                                aria-hidden="true"
                            >
                                {selected && <Check size={11} strokeWidth={3} />}
                            </span>
                            {signedIn && (
                                <SubmenuSourceAvatar
                                    providerId={provider.providerId}
                                    avatarUrl={provider.user?.avatarUrl}
                                    mark={mark}
                                    size={variant === 'rail' ? 'sm' : 'md'}
                                />
                            )}
                            <span className="android-source-name">{label}</span>
                            {variant === 'mobile' ? (
                                <span className="android-source-meta android-body-text">
                                    <span
                                        data-testid={`android-submenu-status-${provider.providerId}`}
                                        data-signed-in={signedIn ? 'true' : 'false'}
                                        aria-hidden="true"
                                        className={`android-source-status ${signedIn ? 'is-signed-in' : 'is-signed-out'}`}
                                        title={signedIn ? t('android.sources.statusSignedIn') : t('android.sources.statusSignedOut')}
                                    />
                                    {signedIn && <span className="sr-only">{t('android.sources.statusSignedIn')}</span>}
                                    <span className="min-w-0 truncate text-xs">
                                        {signedIn ? provider.user!.nickname : t('android.sources.statusSignedOut')}
                                    </span>
                                </span>
                            ) : (
                                <>
                                    <span
                                        data-testid={`android-submenu-status-${provider.providerId}`}
                                        data-signed-in={signedIn ? 'true' : 'false'}
                                        aria-hidden="true"
                                        className={`android-source-status ${signedIn ? 'is-signed-in' : 'is-signed-out'}`}
                                        title={signedIn ? t('android.sources.statusSignedIn') : t('android.sources.statusSignedOut')}
                                    />
                                    <span className="sr-only">
                                        {signedIn ? t('android.sources.statusSignedIn') : t('android.sources.statusSignedOut')}
                                    </span>
                                </>
                            )}
                        </button>

                        {signedIn ? (
                            <button
                                type="button"
                                data-testid={`android-submenu-logout-${provider.providerId}`}
                                onClick={() => { void handleLogoutSource(provider.providerId); }}
                                title={accountTooltip}
                                aria-label={accountTooltip}
                                className="android-source-action"
                            >
                                <LogOut size={14} />
                                {variant === 'mobile' && <span>{t('android.streaming.signOut')}</span>}
                            </button>
                        ) : (
                            <button
                                type="button"
                                data-testid={`android-submenu-login-${provider.providerId}`}
                                onClick={event => handleOpenSourceSignIn(provider.providerId, event.currentTarget)}
                                title={accountTooltip}
                                aria-label={accountTooltip}
                                className="android-source-action"
                            >
                                <LogIn size={14} />
                                {variant === 'mobile' && <span>{t('android.sources.signIn')}</span>}
                            </button>
                        )}
                    </div>
                );
            })}
        </div>
    );

    const renderMiniPlayer = () => {
        if (!currentTrack) return null;
        const miniPlayerRight = isSplitOpen
            ? (isBookSplit
                ? `calc(${foldLayout.rightPaneWidth + foldLayout.hingeGapWidth}px + ${MINI_PLAYER_EDGE_GAP_PX}px)`
                : `calc(var(--android-split-pane-width, ${SPLIT_PANE_WIDTH_PX}px) + var(--folia-safe-right) + ${MINI_PLAYER_EDGE_GAP_PX}px)`)
            : `calc(var(--folia-safe-right) + ${MINI_PLAYER_EDGE_GAP_PX}px)`;
        return (
            <div
                data-testid="android-mini-player"
                className="android-mini-player pointer-events-auto fixed z-40"
                style={{
                    left: useLeftRail
                        ? `calc(var(--folia-safe-left) + ${LEFT_RAIL_WIDTH_PX + MINI_PLAYER_RAIL_GAP_PX}px)`
                        : `calc(var(--folia-safe-left) + ${MINI_PLAYER_EDGE_GAP_PX}px)`,
                    right: miniPlayerRight,
                    bottom: useLeftRail
                        ? 'calc(var(--folia-safe-bottom) + 16px)'
                        : 'calc(var(--folia-safe-bottom) + 62px)',
                }}
            >
                <button
                    type="button"
                    onClick={onBackToPlayer}
                    className="android-mini-open"
                >
                    <div className="android-mini-cover">
                        {sizedMiniCover ? (
                            <img src={sizedMiniCover} alt="" decoding="async" />
                        ) : (
                            <Disc3 size={18} />
                        )}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="android-mini-title">{currentTrack.name}</div>
                        <div className="android-mini-artist">
                            {getSongArtistLabel(currentTrack) || t('player.unknownArtist')}
                        </div>
                    </div>
                </button>
                {onOpenLattice && (
                    <button
                        type="button"
                        onClick={onOpenLattice}
                        data-testid="android-mini-lattice-btn"
                        aria-label={t('home.lattice')}
                        title={t('home.lattice')}
                        className="android-chrome-button is-icon"
                    >
                        <LayoutGrid size={19} />
                    </button>
                )}
                {onTogglePlayback && (
                    <button
                        type="button"
                        onClick={onTogglePlayback}
                        aria-label={isPlaying ? t('player.pause') : t('player.play')}
                        className="android-chrome-button is-icon is-primary"
                    >
                        {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                    </button>
                )}
                <MiniPlayerProgressBar
                    fallbackDurationSec={currentTrack.durationMs && currentTrack.durationMs > 0 ? currentTrack.durationMs / 1000 : 0}
                />
            </div>
        );
    };

    return (
        <div
            data-testid="android-home-surface"
            data-android-viewport={viewport.profile}
            data-android-fold-posture={viewport.fold.posture}
            data-android-section={activeSection}
            className={`android-touch-home relative flex h-full w-full overflow-hidden${isDaylight ? ' is-daylight' : ''}`}
        >
            {/* Tablet (Portrait & Landscape) / Phone Landscape Left Navigation Rail */}
            {useLeftRail && (
                <aside
                    ref={railRef}
                    data-testid="android-left-rail"
                    data-rail-can-scroll-up={railScrollState.canScrollUp ? 'true' : 'false'}
                    data-rail-can-scroll-down={railScrollState.canScrollDown ? 'true' : 'false'}
                    onScroll={updateRailScrollState}
                    inert={isFullscreenCollectionOpen || undefined}
                    className="android-rail android-rail-scroll relative z-50 flex shrink-0 flex-col items-stretch justify-between overflow-y-auto"
                    style={{
                        width: `calc(${LEFT_RAIL_WIDTH_PX}px + var(--folia-safe-left))`,
                        paddingTop: 'calc(var(--folia-safe-top) + var(--android-rail-pad-top, 18px))',
                        paddingLeft: 'var(--folia-safe-left)',
                    }}
                >
                    <div className="flex shrink-0 flex-col items-stretch gap-6">
                        <div className="android-library-brand">
                            <FoliaBrandMark isDaylight={isDaylight} />
                            <strong>{t('android.nav.folia')}</strong>
                            <span
                                data-testid="android-rail-version"
                                className="android-eyebrow"
                            >
                                {versionInfo.isPreview
                                    ? t('android.versionPreviewShort', { version: versionInfo.version })
                                    : `v${versionInfo.version}`}
                            </span>
                        </div>
                        <nav className="flex flex-col items-stretch" aria-label={t('home.navMenu')}>
                            {topNavItems.map(item => {
                                const active = activeSection === item.id;
                                if (item.id === 'streaming') {
                                    return (
                                        <div key={item.id} data-testid="android-nav-streaming-group" className="flex flex-col">
                                            <div className="flex items-center">
                                                <button
                                                    type="button"
                                                    data-testid="android-nav-streaming"
                                                    data-android-rail-indicator={active ? 'active' : undefined}
                                                    aria-current={active ? 'page' : undefined}
                                                    onClick={() => {
                                                        if (activeSection === 'streaming') {
                                                            toggleStreamingMenuExpanded();
                                                        } else {
                                                            setActiveSection('streaming');
                                                        }
                                                    }}
                                                    className={`android-rail-item is-group min-w-0 flex-1${active ? ' is-active' : ''}`}
                                                >
                                                    {item.icon}
                                                    <span className="truncate whitespace-nowrap">{item.label}</span>
                                                    {!isStreamingMenuExpanded && (
                                                        <span
                                                            data-testid="android-streaming-count-badge"
                                                            className="android-rail-count"
                                                        >
                                                            {selectedSourceIds.length}
                                                        </span>
                                                    )}
                                                </button>
                                                <button
                                                    type="button"
                                                    data-testid="android-streaming-submenu-toggle"
                                                    aria-expanded={isStreamingMenuExpanded}
                                                    aria-label={t('android.streaming.toggleMenu')}
                                                    title={t('android.streaming.toggleMenu')}
                                                    onClick={toggleStreamingMenuExpanded}
                                                    className="android-chrome-button is-icon shrink-0"
                                                >
                                                    {isStreamingMenuExpanded
                                                        ? <ChevronDown size={16} />
                                                        : <ChevronRight size={16} />}
                                                </button>
                                            </div>
                                            {isStreamingMenuExpanded && renderSubmenuSourceRows('rail')}
                                        </div>
                                    );
                                }
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        data-testid={`android-nav-${item.id}`}
                                        data-android-rail-indicator={active ? 'active' : undefined}
                                        aria-current={active ? 'page' : undefined}
                                        onClick={() => setActiveSection(item.id)}
                                        className={`android-rail-item${active ? ' is-active' : ''}`}
                                    >
                                        {item.icon}
                                        <span className="truncate whitespace-nowrap">{item.label}</span>
                                    </button>
                                );
                            })}
                            <div className="android-rail-rule" aria-hidden="true" />
                            {onOpenLattice && (
                                <button
                                    type="button"
                                    data-testid="android-open-lattice-btn"
                                    onClick={onOpenLattice}
                                    title={t('home.lattice')}
                                    aria-label={t('home.lattice')}
                                    className="android-rail-item"
                                >
                                    <LayoutGrid size={19} />
                                    <span className="truncate whitespace-nowrap">{t('home.lattice')}</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setUseClassicGrid(true)}
                                data-testid="android-classic-grid-btn"
                                title={t('android.actions.classicGrid')}
                                aria-label={t('android.actions.classicGrid')}
                                className="android-rail-item"
                            >
                                <Grid3x3 size={19} />
                                <span className="truncate whitespace-nowrap">{t('android.actions.classicGrid')}</span>
                            </button>
                        </nav>
                    </div>

                    <div
                        data-testid="android-rail-footer"
                        className="mt-4 flex shrink-0 flex-col items-stretch"
                    >
                        {onOpenSettings && (
                            <div className="flex shrink-0 flex-col items-stretch">
                                <div className="android-rail-rule" aria-hidden="true" />
                                <button
                                    type="button"
                                    data-testid="android-rail-ai-btn"
                                    onClick={() => openSettings('options', 'ai')}
                                    title={t('options.settingsPageAi')}
                                    aria-label={t('options.settingsPageAi')}
                                    className="android-rail-item android-rail-ai-btn"
                                >
                                    <Sparkles size={18} />
                                    <span className="min-w-0 flex-1 truncate">{t('options.settingsPageAi')}</span>
                                </button>
                                <button
                                    type="button"
                                    data-testid="android-rail-settings-btn"
                                    onClick={() => onOpenSettings('options')}
                                    title={t('android.actions.settings')}
                                    aria-label={t('android.actions.settings')}
                                    className="android-rail-item android-rail-settings-btn"
                                >
                                    <Settings size={18} />
                                    <span className="min-w-0 flex-1 truncate">{t('android.actions.settings')}</span>
                                </button>
                            </div>
                        )}
                        <div
                            aria-hidden="true"
                            data-testid="android-rail-safe-bottom-spacer"
                            className="w-full shrink-0"
                            style={{ height: 'calc(var(--folia-safe-bottom) + var(--android-rail-safe-bottom-extra, 8px))' }}
                        />
                    </div>
                </aside>
            )}

            {/* Main content column */}
            <div className="flex min-w-0 flex-1 overflow-hidden">
                <main
                    id="main-content"
                    tabIndex={-1}
                    inert={isFullscreenCollectionOpen || undefined}
                    className="android-catalog relative flex min-w-0 flex-1 flex-col overflow-hidden"
                    style={{
                        paddingTop: 'var(--folia-safe-top)',
                        paddingRight: useSplitPane && selectedCollection ? '0px' : 'var(--folia-safe-right)',
                        paddingLeft: useLeftRail ? '0px' : 'var(--folia-safe-left)',
                    }}
                >
                    {/* Ultra-clean single-row top header */}
                    <header
                        data-testid="android-home-header"
                        ref={headerRef}
                        className={`android-home-header shrink-0${hasHeaderSubTabs ? ' has-subtabs' : ''}${isSubTabsStacked ? ' is-stacked' : ''}`}
                        style={{
                            paddingLeft: 'var(--android-gutter)',
                            paddingRight: 'var(--android-gutter)',
                        }}
                    >
                        <div className="android-home-title-group" ref={headerTitleGroupRef}>
                            {!useLeftRail && <FoliaBrandMark isDaylight={isDaylight} compact />}
                            {!useLeftRail && activeSection === 'streaming' ? (
                                <h1 className="m-0 flex min-w-0 items-center">
                                    <button
                                        type="button"
                                        data-testid="android-mobile-streaming-menu-trigger"
                                        aria-haspopup="dialog"
                                        aria-expanded={isMobileStreamingMenuOpen}
                                        aria-controls={isMobileStreamingDrawerOpen ? mobileStreamingPanelId : undefined}
                                        onClick={toggleMobileStreamingMenuOpen}
                                        className={`android-home-trigger${isMobileStreamingMenuOpen ? ' is-open' : ''}`}
                                    >
                                        <span className="truncate">
                                            {t('android.streaming.mobileTrigger', { count: selectedSourceIds.length })}
                                        </span>
                                        <ChevronDown
                                            size={16}
                                            aria-hidden="true"
                                            className={`shrink-0 transition-transform duration-150 ${
                                                isMobileStreamingMenuOpen ? 'rotate-180' : ''
                                            }`}
                                        />
                                    </button>
                                </h1>
                            ) : (
                                <h1 className="android-home-title">{headerTitle}</h1>
                            )}
                        </div>

                        {hasHeaderSubTabs && (
                            <div className="android-home-subtabs">
                                {renderSubTabs(false, headerSubTabsRef)}
                            </div>
                        )}

                        <div className="android-home-actions" ref={headerActionsRef}>
                            <button
                                type="button"
                                onClick={() => {
                                    const preferredSource = activeSection === 'local' && localSongs.length > 0
                                        ? 'local'
                                        : (primaryProviderId || undefined);
                                    useSearchNavigationStore.getState().openSearchOverlay(preferredSource);
                                }}
                                data-testid="android-header-search-btn"
                                aria-label={t('home.searchButton')}
                                title={t('home.searchButton')}
                                className={`android-chrome-button is-icon${isCompactHeader ? '' : ' is-wide-sm'}`}
                            >
                                <Search size={18} />
                                {!isCompactHeader && <span className="hidden sm:inline">{t('home.searchButton')}</span>}
                            </button>
                            <button
                                type="button"
                                data-testid="android-header-refresh-btn"
                                onClick={handleRefresh}
                                aria-label={t('android.actions.refresh')}
                                title={t('android.actions.refresh')}
                                className="android-chrome-button is-icon"
                            >
                                <RefreshCw size={18} className={isRefreshing ? 'animate-spin' : ''} />
                            </button>
                            {!useLeftRail && onOpenSettings && (
                                <button
                                    type="button"
                                    data-testid="android-header-settings-btn"
                                    onClick={() => onOpenSettings('options')}
                                    aria-label={t('android.actions.settings')}
                                    title={t('android.actions.settings')}
                                    className="android-chrome-button is-icon"
                                >
                                    <Settings size={18} />
                                </button>
                            )}
                        </div>
                    </header>

                    {/* Compact secondary view switcher for phone portrait only */}
                    {!useLeftRail && activeSection === 'streaming' && selectedSourceIds.length > 0 && (
                        <div
                            ref={mobileSubTabsStripRef}
                            data-testid="android-mobile-subtabs-strip"
                            className="android-mobile-subtabs-strip shrink-0"
                        >
                            {renderSubTabs(true)}
                        </div>
                    )}

                    {/* Phone portrait collapsible Streaming sources & accounts dropdown drawer */}
                    {isMobileStreamingDrawerOpen && (() => {
                        const mobileSheetTopOffset = mobileSheetTopPx !== null
                            ? `${mobileSheetTopPx}px`
                            : (selectedSourceIds.length > 0
                                ? '(var(--folia-safe-top) + 96px)'
                                : '(var(--folia-safe-top) + 56px)');
                        const mobileSheetTop = mobileSheetTopPx !== null
                            ? `${mobileSheetTopPx}px`
                            : `calc${mobileSheetTopOffset}`;
                        return (
                            <>
                                <button
                                    type="button"
                                    tabIndex={-1}
                                    aria-hidden="true"
                                    data-testid="android-mobile-streaming-backdrop"
                                    className="android-sheet-backdrop fixed inset-0 z-40 border-0 p-0"
                                    onClick={handleCloseMobileStreamingMenu}
                                />
                                <div
                                    ref={mobileStreamingPanelRef}
                                    id={mobileStreamingPanelId}
                                    role="dialog"
                                    aria-modal="true"
                                    aria-labelledby={mobileStreamingTitleId}
                                    tabIndex={-1}
                                    data-testid="android-mobile-streaming-panel"
                                    style={{
                                        top: mobileSheetTop,
                                        left: `calc(var(--folia-safe-left) + ${MOBILE_SHEET_EDGE_GAP_PX}px)`,
                                        right: isBookSplitBottomMode
                                            ? `${MOBILE_SHEET_EDGE_GAP_PX}px`
                                            : `calc(var(--folia-safe-right) + ${MOBILE_SHEET_EDGE_GAP_PX}px)`,
                                        maxHeight: `calc(100% - ${mobileSheetTopOffset} - var(--folia-safe-bottom) - ${MOBILE_SHEET_BOTTOM_CLEARANCE_PX}px)`,
                                    }}
                                    className="android-sheet absolute z-50 px-4 pb-2 pt-1"
                                >
                                    <div className="flex shrink-0 items-center justify-between">
                                        <span id={mobileStreamingTitleId} className="android-eyebrow">
                                            {t('android.streaming.mobileDrawerTitle')}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={handleCloseMobileStreamingMenu}
                                            aria-label={t('android.actions.close')}
                                            className="android-chrome-button is-icon"
                                        >
                                            <X size={16} />
                                        </button>
                                    </div>
                                    {renderSubmenuSourceRows('mobile')}
                                </div>
                            </>
                        );
                    })()}

                    {/* Primary body by top-level section */}
                    {activeSection === 'folia' ? (
                        <AndroidFoliaPlaylistsView
                            playlists={localPlaylists}
                            localSongs={localSongs}
                            columns={columns}
                            selectedCollection={selectedCollection}
                            hasMiniPlayer={Boolean(currentTrack)}
                            useLeftRail={useLeftRail}
                            onSelectCollection={handleSelectCollection}
                            onRefreshPlaylists={onRefreshLocalPlaylists}
                        />
                    ) : activeSection === 'local' ? (
                        <AndroidLocalLibraryView
                            localSongs={localSongs}
                            columns={columns}
                            selectedCollection={selectedCollection}
                            isBusy={isLocalBusy}
                            hasMiniPlayer={Boolean(currentTrack)}
                            useLeftRail={useLeftRail}
                            onSelectCollection={handleSelectCollection}
                            onImportFolder={() => { void homeResources.actions.importFolder(); }}
                            onRescanFolders={() => { void homeResources.actions.refreshFolders(); }}
                        />
                    ) : (
                        <AndroidStreamingSectionList
                            panelProps={selectedSourceIds.length > 0 ? streamingSubTablist.getPanelProps(effectiveSubTab) : undefined}
                            sections={activeStreamingSections}
                            columns={columns}
                            layoutMode={streamingMultiSourceLayout}
                            expandedCarouselSectionId={expandedCarouselSectionId}
                            onExpandedCarouselSectionChange={setExpandedCarouselSectionId}
                            hasMiniPlayer={Boolean(currentTrack)}
                            useLeftRail={useLeftRail}
                            showSourceBadges
                            selectedCollection={selectedCollection}
                            currentTrack={currentTrack}
                            onPlaySong={onPlaySong}
                            onSelectCollection={handleSelectCollection}
                            onTriggerWebLogin={id => { void handleTriggerWebLogin(id); }}
                            onTriggerQrLogin={handleTriggerQrLogin}
                            onTriggerCookieLogin={handleTriggerCookieLogin}
                            onRefresh={handleRefresh}
                            onRefreshProvider={providerId => {
                                void streamingFeeds.refreshProvider(providerId);
                            }}
                            onLoadMoreExplore={(providerId, sectionId, cursor) => {
                                void streamingFeeds.loadMoreExploreSection(providerId, sectionId, cursor);
                            }}
                            onLoadMoreAlbums={providerId => {
                                void streamingFeeds.loadMoreProviderAlbums(providerId);
                            }}
                        />
                    )}
                </main>

                {/* Physical hinge clearance spacer in book posture when detail split pane is open. */}
                {isBookSplit && isSplitOpen && (
                    <div
                        aria-hidden="true"
                        data-testid="android-fold-hinge-gap"
                        className="shrink-0"
                        style={{ width: `${foldLayout.hingeGapWidth}px` }}
                    />
                )}

                {/* Single collection detail slot: switches between right split pane and fullscreen sheet via container styles to preserve instance, loaded pages, and scroll position across viewport breakpoints. */}
                {selectedCollection && (
                    <div
                        data-testid="android-collection-detail-slot"
                        data-layout-mode={useSplitPane ? 'split' : 'fullscreen'}
                        data-fold-aligned={isBookSplit && useSplitPane ? 'book' : undefined}
                        className={useSplitPane ? 'shrink-0' : 'fixed inset-0 z-[60]'}
                        style={useSplitPane
                            ? {
                                width: isBookSplit
                                    ? `${foldLayout.rightPaneWidth}px`
                                    : `calc(var(--android-split-pane-width, ${SPLIT_PANE_WIDTH_PX}px) + var(--folia-safe-right))`,
                            }
                            : undefined}
                    >
                        <AndroidCollectionDetail
                            collection={selectedCollection}
                            providerId={selectedCollection.providerId || primaryProviderId}
                            localSongs={localSongs}
                            currentTrack={currentTrack}
                            isSplitPane={useSplitPane}
                            isInteractive={isInteractive}
                            onPlaySong={onPlaySong}
                            onClose={handleCloseDetail}
                        />
                    </div>
                )}
            </div>

            {/* Phone Portrait / Narrow Book-Split Bottom Navigation Bar */}
            {!useLeftRail && (
                <nav
                    aria-label={t('home.navMenu')}
                    data-fold-constrained={isBookSplitBottomMode ? 'book' : undefined}
                    inert={isFullscreenCollectionOpen || undefined}
                    className="android-bottom-nav fixed inset-x-0 bottom-0 z-30 flex items-stretch justify-around px-1"
                    style={{
                        right: isBookSplitBottomMode
                            ? `calc(${foldLayout.rightPaneWidth + foldLayout.hingeGapWidth}px)`
                            : undefined,
                        paddingBottom: 'calc(var(--folia-safe-bottom) + 2px)',
                    }}
                >
                    {topNavItems.map(item => {
                        const active = activeSection === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                data-testid={`android-nav-${item.id}`}
                                aria-current={active ? 'page' : undefined}
                                onClick={() => setActiveSection(item.id)}
                                className={`android-bottom-nav-item${active ? ' is-active' : ''}`}
                            >
                                {item.icon}
                                <span>{item.label}</span>
                            </button>
                        );
                    })}
                    {onOpenLattice && (
                        <button
                            type="button"
                            data-testid="android-open-lattice-btn"
                            onClick={onOpenLattice}
                            aria-label={t('home.lattice')}
                            className="android-bottom-nav-item"
                        >
                            <LayoutGrid size={18} />
                            <span>{t('android.nav.collage')}</span>
                        </button>
                    )}
                    <button
                        type="button"
                        data-testid="android-classic-grid-btn"
                        onClick={() => setUseClassicGrid(true)}
                        title={t('android.actions.classicGrid')}
                        className="android-bottom-nav-item"
                    >
                        <Grid3x3 size={18} />
                        <span>{t('libraryBravais.homeTitle')}</span>
                    </button>
                </nav>
            )}

            {renderMiniPlayer()}

            <AndroidCookieLoginDialog
                isOpen={isCookieDialogOpen}
                providerId={cookieTargetProviderId}
                account={account}
                isDaylight={isDaylight}
                onClose={() => {
                    setBrowserRecoveryState(null);
                    setInitialLoginError(null);
                    setCookieDialogOpen(false);
                }}
                onTriggerWebLogin={handleTriggerWebLogin}
                isWebLoginBusy={webLoginBusyProvider === cookieTargetProviderId}
                initialBrowserRecovery={browserRecoveryState}
                onClearBrowserRecovery={() => setBrowserRecoveryState(null)}
                initialLoginError={initialLoginError}
                onClearLoginError={() => setInitialLoginError(null)}
            />
        </div>
    );
};

export default AndroidHomeSurface;
