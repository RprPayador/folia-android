import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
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
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { useLibraryPlayerOcclusionStore } from '../../stores/useLibraryPlayerOcclusionStore';
import { openSettings } from '../../stores/useSettingsModalStore';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { useSearchNavigationStore } from '../../stores/useSearchNavigationStore';
import { openLoginWindow } from '../login/loginWindowStore';
import { schedulePrewarmLatticeLyricsChunk } from '../app/lattice/lyrics/prewarmLatticeLyrics';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import {
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    isCapacitorNativeAndroid,
    resolveAndroidGridColumns,
    type AndroidSourceAuthChangedEvent,
} from '../../utils/androidRuntime';
import { AndroidCollectionDetail } from './AndroidCollectionDetail';
import { AndroidCookieLoginDialog } from './AndroidCookieLoginDialog';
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
const LEFT_RAIL_WIDTH_PX = 204;
const MINI_PLAYER_RAIL_GAP_PX = 24;

interface SubmenuSourceAvatarProps {
    providerId: OnlineProviderId;
    avatarUrl?: string;
    mark: { letter: string; color: string };
    sizeClass: string;
    textSizeClass: string;
}

/** Renders a signed-in source's user avatar with automatic HTTPS normalization and mark fallback on error. */
const SubmenuSourceAvatar: React.FC<SubmenuSourceAvatarProps> = ({
    providerId,
    avatarUrl,
    mark,
    sizeClass,
    textSizeClass,
}) => {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const normalized = avatarUrl ? avatarUrl.trim().replace(/^http:/i, 'https:') : '';
    const resolvedSrc = normalized ? (getSizedCoverUrl(normalized, 96) || normalized) : '';
    const showImage = Boolean(resolvedSrc) && failedUrl !== resolvedSrc;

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
                className={`${sizeClass} shrink-0 rounded-full bg-white/10 object-cover`}
            />
        );
    }

    return (
        <span
            aria-hidden="true"
            data-testid={`android-submenu-avatar-${providerId}`}
            data-avatar-kind="fallback"
            style={{ backgroundColor: mark.color }}
            className={`${sizeClass} ${textSizeClass} flex shrink-0 items-center justify-center rounded-full font-bold text-white`}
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
    const isMobileStreamingMenuOpen = useAndroidUiStore(state => state.isMobileStreamingMenuOpen);
    const setMobileStreamingMenuOpen = useAndroidUiStore(state => state.setMobileStreamingMenuOpen);
    const toggleMobileStreamingMenuOpen = useAndroidUiStore(state => state.toggleMobileStreamingMenuOpen);
    const selectedCollection = useAndroidUiStore(state => state.selectedCollection);
    const setSelectedCollection = useAndroidUiStore(state => state.setSelectedCollection);
    const isCookieDialogOpen = useAndroidUiStore(state => state.isCookieDialogOpen);
    const cookieDialogProviderId = useAndroidUiStore(state => state.cookieDialogProviderId);
    const setCookieDialogOpen = useAndroidUiStore(state => state.setCookieDialogOpen);
    const setUseClassicGrid = useAndroidUiStore(state => state.setUseClassicGrid);

    const [webLoginBusyProvider, setWebLoginBusyProvider] = useState<OnlineProviderId | null>(null);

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

    // Refresh account & feeds automatically when a shared verification link completes sign-in natively.
    useEffect(() => {
        const onNativeSourceAuthChanged = (event: Event) => {
            const detail = (event as CustomEvent<AndroidSourceAuthChangedEvent>).detail;
            if (!detail?.authenticated || !detail.sourceId) return;
            void omni.readAccount(detail.sourceId, 'sign-in')
                .then(() => {
                    streamingFeeds.refresh();
                    setStatusMessage({
                        type: 'success',
                        text: t('android.streaming.webLoginSucceeded', {
                            provider: omni.getProviderLabel(detail.sourceId),
                        }),
                    });
                })
                .catch(error => {
                    console.warn('[AndroidHome] Failed to refresh account after shared verification sign-in', error);
                });
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onNativeSourceAuthChanged);
        return () => window.removeEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onNativeSourceAuthChanged);
    }, [streamingFeeds, t]);

    const handleTriggerWebLogin = useCallback(async (targetProviderId: OnlineProviderId, initialUrl?: string) => {
        if (webLoginBusyProvider) return;
        setWebLoginBusyProvider(targetProviderId);
        try {
            if (!isCapacitorNativeAndroid()) {
                setStatusMessage({
                    type: 'info',
                    text: t('android.streaming.webLoginNativeHint', { provider: omni.getProviderLabel(targetProviderId) }),
                });
                setCookieDialogOpen(true, targetProviderId);
                return;
            }
            if (initialUrl) {
                const result = await createAndroidSourceProxyClient(targetProviderId).openWebLogin(initialUrl);
                if (result.status === 'authenticated' && result.hasCookie) {
                    await omni.readAccount(targetProviderId, 'sign-in');
                    streamingFeeds.refresh();
                    setStatusMessage({
                        type: 'success',
                        text: t('android.streaming.webLoginSucceeded', { provider: omni.getProviderLabel(targetProviderId) }),
                    });
                }
                return;
            }
            const { key } = await omni.startLogin(targetProviderId);
            await omni.openLoginPage(targetProviderId, key);
            const state = await omni.checkLogin(targetProviderId, key);
            if (state.state === 'confirmed') {
                await omni.readAccount(targetProviderId, 'sign-in');
                streamingFeeds.refresh();
                setStatusMessage({
                    type: 'success',
                    text: t('android.streaming.webLoginSucceeded', { provider: omni.getProviderLabel(targetProviderId) }),
                });
            }
        } catch (error) {
            console.warn('[AndroidHome] WebView source login failed', { targetProviderId }, error);
            setStatusMessage({
                type: 'error',
                text: t('android.streaming.webLoginFailed', { provider: omni.getProviderLabel(targetProviderId) }),
            });
        } finally {
            setWebLoginBusyProvider(null);
        }
    }, [setCookieDialogOpen, streamingFeeds, t, webLoginBusyProvider]);

    const handleTriggerQrLogin = useCallback((targetProviderId: OnlineProviderId, anchor?: HTMLElement | null) => {
        openLoginWindow(targetProviderId, anchor ?? undefined);
    }, []);

    const handleTriggerCookieLogin = useCallback((targetProviderId: OnlineProviderId) => {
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
            setCookieDialogOpen(true, targetProviderId);
        } else {
            openLoginWindow(targetProviderId, anchor ?? undefined);
        }
    }, [setCookieDialogOpen, setMobileStreamingMenuOpen]);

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
            streamingFeeds.refresh();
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

    const useSplitPane = viewport.profile === 'tablet-landscape';
    const isSplitOpen = useSplitPane && selectedCollection !== null;
    const useLeftRail = viewport.isTablet || viewport.isLandscape;
    const columns = resolveAndroidGridColumns(viewport.width, viewport.height, isSplitOpen);

    const handleSelectCollection = useCallback((collection: ProviderCollection) => {
        setSelectedCollection(collection);
    }, [setSelectedCollection]);

    const handleCloseDetail = useCallback(() => {
        setSelectedCollection(null);
    }, [setSelectedCollection]);

    const topNavItems: Array<{ id: AndroidHomeSection; label: string; icon: React.ReactNode }> = [
        { id: 'folia', label: t('android.nav.folia'), icon: <Library size={19} /> },
        { id: 'local', label: t('android.nav.local'), icon: <HardDrive size={19} /> },
        { id: 'streaming', label: t('android.nav.streaming'), icon: <Radio size={19} /> },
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

    const rootTheme = isDaylight
        ? 'bg-[#f5f5f7] text-zinc-900'
        : 'bg-[#09090b] text-[#e4e4e7]';
    const railTheme = isDaylight
        ? 'bg-white/95 border-black/10'
        : 'bg-[#0e0e12]/96 border-white/10';
    const cardTheme = isDaylight
        ? 'bg-white border-black/8 active:bg-zinc-100'
        : 'bg-white/[0.04] border-white/[0.08] active:bg-white/[0.09]';
    const activeCardTheme = isDaylight
        ? 'border-zinc-900/50 bg-zinc-900/[0.07]'
        : 'border-white/40 bg-white/[0.12]';
    const activeNavTheme = isDaylight
        ? 'text-zinc-950 font-semibold'
        : 'text-white font-semibold';
    const navMarkTheme = isDaylight ? 'bg-zinc-950' : 'bg-white';
    const navIdleTheme = isDaylight ? 'text-zinc-500 font-medium' : 'text-zinc-400 font-medium';
    const primaryBtnTheme = isDaylight
        ? 'bg-zinc-900 text-white shadow-lg shadow-black/15'
        : 'bg-white text-zinc-950 shadow-lg shadow-black/35';
    const subtleText = isDaylight ? 'text-zinc-600' : 'text-zinc-400';

    const themeTokens = useMemo(() => ({
        isDaylight,
        cardTheme,
        activeCardTheme,
        primaryBtnTheme,
        subtleText,
    }), [activeCardTheme, cardTheme, isDaylight, primaryBtnTheme, subtleText]);

    const currentCover = currentTrack ? getSongCoverUrl(currentTrack) : null;
    const sizedMiniCover = currentCover ? getSizedCoverUrl(currentCover, MINI_COVER_PX) : '';
    const isPlaying = playerState === PlayerState.PLAYING;
    const isLocalBusy = actionsSnap.importingFolder || actionsSnap.refreshingFolders || Boolean(actionsSnap.scan);
    const isRefreshing = (activeSection === 'streaming' && streamingFeeds.isLoadingAny)
        || (activeSection === 'local' && isLocalBusy);

    const headerTitle = t(`android.nav.${activeSection}`);

    const activeStreamingSections = effectiveSubTab === 'playlists'
        ? streamingFeeds.playlistSections
        : effectiveSubTab === 'albums'
            ? streamingFeeds.albumSections
            : streamingFeeds.recommendedSections;

    const renderSubTabs = (compact: boolean) => {
        if (activeSection !== 'streaming' || selectedSourceIds.length === 0) return null;
        return (
            <div
                data-testid="android-streaming-subtabs"
                role="tablist"
                className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 ${cardTheme} ${
                    compact ? 'w-full justify-between' : ''
                }`}
            >
                {streamingSubTabs.map(tab => {
                    const active = effectiveSubTab === tab.id;
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            data-testid={`android-tab-${tab.id}`}
                            onClick={() => setActiveTab(tab.id)}
                            className={`inline-flex min-h-[32px] items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${
                                compact ? 'flex-1' : ''
                            } ${
                                active
                                    ? (isDaylight ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-950')
                                    : subtleText
                            }`}
                        >
                            {tab.icon}
                            <span className="truncate">{tab.label}</span>
                        </button>
                    );
                })}
            </div>
        );
    };

    const renderSubmenuSourceRows = (variant: 'rail' | 'mobile') => (
        <div
            data-testid={variant === 'rail' ? 'android-streaming-submenu' : 'android-mobile-streaming-list'}
            role="group"
            aria-label={t('android.streaming.sourceSelectorLabel')}
            className={variant === 'rail'
                ? `ml-3.5 mt-0.5 flex flex-col gap-0.5 border-l pl-2 pr-1.5 ${isDaylight ? 'border-black/10' : 'border-white/10'}`
                : 'flex flex-col gap-1.5'}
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
                            ? `flex min-h-[38px] items-center justify-between gap-1 rounded-xl px-1.5 transition-colors ${
                                selected
                                    ? (isDaylight ? 'bg-zinc-900/[0.06]' : 'bg-white/[0.07]')
                                    : 'opacity-70 hover:opacity-100'
                            }`
                            : `flex min-h-[46px] items-center justify-between gap-2 rounded-xl border px-3 py-1.5 ${
                                selected ? activeCardTheme : cardTheme
                            }`}
                    >
                        <button
                            type="button"
                            data-testid={`android-submenu-toggle-${provider.providerId}`}
                            aria-pressed={selected}
                            onClick={() => {
                                if (activeSection !== 'streaming') setActiveSection('streaming');
                                toggleStreamingSource(provider.providerId, availableProviderIds);
                            }}
                            className="flex min-h-[36px] min-w-0 flex-1 items-center gap-2 text-left"
                        >
                            <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
                                    selected
                                        ? 'border-transparent text-white'
                                        : (isDaylight ? 'border-zinc-400/70 bg-transparent' : 'border-white/25 bg-transparent')
                                }`}
                                style={selected ? { backgroundColor: mark.color } : undefined}
                                aria-hidden="true"
                            >
                                {selected && <Check size={11} strokeWidth={3} />}
                            </span>
                            {signedIn && (
                                <SubmenuSourceAvatar
                                    providerId={provider.providerId}
                                    avatarUrl={provider.user?.avatarUrl}
                                    mark={mark}
                                    sizeClass={variant === 'rail' ? 'h-5 w-5' : 'h-8 w-8'}
                                    textSizeClass={variant === 'rail' ? 'text-[10px]' : 'text-xs'}
                                />
                            )}
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                    <span className={`truncate ${variant === 'rail' ? 'text-xs font-medium' : 'text-sm font-semibold'}`}>
                                        {label}
                                    </span>
                                    <span
                                        data-testid={`android-submenu-status-${provider.providerId}`}
                                        data-signed-in={signedIn ? 'true' : 'false'}
                                        className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                                            signedIn ? 'bg-emerald-400' : (isDaylight ? 'bg-zinc-300' : 'bg-zinc-600')
                                        }`}
                                        title={signedIn ? t('android.sources.statusSignedIn') : t('android.sources.statusSignedOut')}
                                    />
                                </div>
                                {variant === 'mobile' && (
                                    <div className={`truncate text-[11px] ${subtleText}`}>
                                        {signedIn
                                            ? provider.user!.nickname
                                            : t('android.sources.statusSignedOut')}
                                    </div>
                                )}
                            </div>
                        </button>

                        {signedIn ? (
                            <button
                                type="button"
                                data-testid={`android-submenu-logout-${provider.providerId}`}
                                onClick={() => { void handleLogoutSource(provider.providerId); }}
                                title={accountTooltip}
                                aria-label={accountTooltip}
                                className={variant === 'rail'
                                    ? `flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
                                        isDaylight ? 'text-zinc-500 hover:bg-black/8 hover:text-zinc-900' : 'text-zinc-400 hover:bg-white/10 hover:text-white'
                                    }`
                                    : `inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-medium ${cardTheme}`}
                            >
                                <LogOut size={13} />
                                {variant === 'mobile' && <span>{t('android.streaming.signOut')}</span>}
                            </button>
                        ) : (
                            <button
                                type="button"
                                data-testid={`android-submenu-login-${provider.providerId}`}
                                onClick={event => handleOpenSourceSignIn(provider.providerId, event.currentTarget)}
                                title={accountTooltip}
                                aria-label={accountTooltip}
                                className={variant === 'rail'
                                    ? `flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
                                        isDaylight ? 'text-zinc-600 hover:bg-black/8 hover:text-zinc-950' : 'text-zinc-300 hover:bg-white/10 hover:text-white'
                                    }`
                                    : `inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full px-3 text-xs font-semibold ${primaryBtnTheme}`}
                            >
                                <LogIn size={13} />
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
        const splitRightOffset = useSplitPane && selectedCollection ? 452 : 16;
        return (
            <div
                data-testid="android-mini-player"
                className={`pointer-events-auto fixed z-40 flex items-center gap-3 rounded-full border py-1.5 pl-2 pr-3 shadow-2xl ${
                    isDaylight
                        ? 'border-black/10 bg-white/96 text-zinc-900'
                        : 'border-white/12 bg-[#14141a]/96 text-white'
                }`}
                style={{
                    left: useLeftRail ? `calc(var(--folia-safe-left) + ${LEFT_RAIL_WIDTH_PX + MINI_PLAYER_RAIL_GAP_PX}px)` : 'calc(var(--folia-safe-left) + 12px)',
                    right: `calc(var(--folia-safe-right) + ${splitRightOffset}px)`,
                    bottom: useLeftRail
                        ? 'calc(var(--folia-safe-bottom) + 16px)'
                        : 'calc(var(--folia-safe-bottom) + 80px)',
                }}
            >
                <button
                    type="button"
                    onClick={onBackToPlayer}
                    className="flex min-h-[48px] min-w-0 flex-1 items-center gap-3 text-left"
                >
                    <div className="h-12 w-12 shrink-0 overflow-hidden rounded-full bg-white/10">
                        {sizedMiniCover ? (
                            <img src={sizedMiniCover} alt="" decoding="async" className="h-full w-full object-cover" />
                        ) : (
                            <div className="flex h-full w-full items-center justify-center opacity-50">
                                <Disc3 size={20} />
                            </div>
                        )}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold sm:text-[15px]">{currentTrack.name}</div>
                        <div className={`truncate text-xs sm:text-[13px] ${subtleText}`}>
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
                        className={`android-touch-target flex items-center justify-center rounded-full border transition-transform active:scale-95 ${cardTheme}`}
                    >
                        <LayoutGrid size={19} />
                    </button>
                )}
                {onTogglePlayback && (
                    <button
                        type="button"
                        onClick={onTogglePlayback}
                        aria-label={isPlaying ? t('android.meta.paused') : t('android.meta.nowPlaying')}
                        className={`android-touch-target flex items-center justify-center rounded-full transition-transform active:scale-95 ${primaryBtnTheme}`}
                    >
                        {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                    </button>
                )}
            </div>
        );
    };

    return (
        <div
            data-testid="android-home-surface"
            data-android-viewport={viewport.profile}
            data-android-section={activeSection}
            className={`relative flex h-full w-full overflow-hidden ${rootTheme}`}
        >
            {/* Tablet (Portrait & Landscape) / Phone Landscape Left Navigation Rail */}
            {useLeftRail && (
                <aside
                    data-testid="android-left-rail"
                    className={`android-rail-scroll relative z-50 flex shrink-0 flex-col items-stretch justify-between overflow-y-auto border-r ${railTheme}`}
                    style={{
                        width: `calc(${LEFT_RAIL_WIDTH_PX}px + var(--folia-safe-left))`,
                        paddingTop: 'calc(var(--folia-safe-top) + 16px)',
                        paddingLeft: 'var(--folia-safe-left)',
                    }}
                >
                    <div className="flex shrink-0 flex-col items-stretch gap-5">
                        <div className="flex flex-col items-center gap-1.5">
                            <FoliaBrandMark isDaylight={isDaylight} />
                            <span
                                data-testid="android-rail-version"
                                className={`max-w-[152px] truncate text-center text-xs font-medium ${subtleText}`}
                            >
                                {versionInfo.isPreview
                                    ? t('android.versionPreviewShort', { version: versionInfo.version })
                                    : `v${versionInfo.version}`}
                            </span>
                        </div>
                        <nav className="flex flex-col items-stretch gap-0.5" aria-label={t('home.navMenu')}>
                            {topNavItems.map(item => {
                                const active = activeSection === item.id;
                                if (item.id === 'streaming') {
                                    return (
                                        <div key={item.id} data-testid="android-nav-streaming-group" className="flex flex-col">
                                            <div className="relative flex items-center">
                                                {active && (
                                                    <span
                                                        aria-hidden="true"
                                                        data-android-rail-indicator="active"
                                                        className={`pointer-events-none absolute inset-y-2 left-0 w-[3px] rounded-r-full ${navMarkTheme}`}
                                                    />
                                                )}
                                                <button
                                                    type="button"
                                                    data-testid="android-nav-streaming"
                                                    aria-current={active ? 'page' : undefined}
                                                    onClick={() => {
                                                        if (activeSection === 'streaming') {
                                                            toggleStreamingMenuExpanded();
                                                        } else {
                                                            setActiveSection('streaming');
                                                        }
                                                    }}
                                                    className={`android-rail-item android-touch-target flex min-w-0 flex-1 flex-row items-center gap-2.5 py-2.5 pl-4 pr-1 text-[13px] leading-5 transition-colors ${
                                                        active ? activeNavTheme : navIdleTheme
                                                    }`}
                                                >
                                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center">{item.icon}</span>
                                                    <span className="truncate whitespace-nowrap">{item.label}</span>
                                                    {!isStreamingMenuExpanded && (
                                                        <span
                                                            data-testid="android-streaming-count-badge"
                                                            className={`ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                                                isDaylight ? 'bg-black/6 text-zinc-600' : 'bg-white/10 text-zinc-300'
                                                            }`}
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
                                                    className={`flex h-10 w-9 shrink-0 items-center justify-center pr-2 transition-colors ${
                                                        active ? activeNavTheme : navIdleTheme
                                                    }`}
                                                >
                                                    {isStreamingMenuExpanded
                                                        ? <ChevronDown size={15} />
                                                        : <ChevronRight size={15} />}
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
                                        aria-current={active ? 'page' : undefined}
                                        onClick={() => setActiveSection(item.id)}
                                        className={`android-rail-item android-touch-target relative flex w-full flex-row items-center gap-2.5 py-2.5 pl-4 pr-3 text-[13px] leading-5 transition-colors ${
                                            active ? activeNavTheme : navIdleTheme
                                        }`}
                                    >
                                        {active && (
                                            <span
                                                aria-hidden="true"
                                                data-android-rail-indicator="active"
                                                className={`pointer-events-none absolute inset-y-2 left-0 w-[3px] rounded-r-full ${navMarkTheme}`}
                                            />
                                        )}
                                        <span className="flex h-5 w-5 shrink-0 items-center justify-center">{item.icon}</span>
                                        <span className="truncate whitespace-nowrap">{item.label}</span>
                                    </button>
                                );
                            })}
                            {onOpenLattice && (
                                <button
                                    type="button"
                                    data-testid="android-open-lattice-btn"
                                    onClick={onOpenLattice}
                                    title={t('home.lattice')}
                                    aria-label={t('home.lattice')}
                                    className={`android-rail-item android-touch-target relative flex w-full flex-row items-center gap-2.5 py-2.5 pl-4 pr-3 text-[13px] leading-5 transition-colors active:scale-95 ${navIdleTheme}`}
                                >
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center"><LayoutGrid size={19} /></span>
                                    <span className="truncate whitespace-nowrap">{t('home.lattice')}</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setUseClassicGrid(true)}
                                data-testid="android-classic-grid-btn"
                                title={t('android.actions.classicGrid')}
                                aria-label={t('android.actions.classicGrid')}
                                className={`android-rail-item android-touch-target relative flex w-full flex-row items-center gap-2.5 py-2.5 pl-4 pr-3 text-[13px] leading-5 transition-colors active:scale-95 ${navIdleTheme}`}
                            >
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center"><Grid3x3 size={19} /></span>
                                <span className="truncate whitespace-nowrap">{t('android.actions.classicGrid')}</span>
                            </button>
                        </nav>
                    </div>

                    <div
                        data-testid="android-rail-footer"
                        className="mt-4 flex shrink-0 flex-col items-stretch"
                    >
                        {onOpenSettings && (
                            <div
                                className={`flex shrink-0 flex-col items-stretch gap-1 border-t pt-3 ${
                                    isDaylight ? 'border-black/10' : 'border-white/10'
                                }`}
                            >
                                <button
                                    type="button"
                                    data-testid="android-rail-ai-btn"
                                    onClick={() => openSettings('options', 'ai')}
                                    title={t('options.settingsPageAi')}
                                    aria-label={t('options.settingsPageAi')}
                                    className={`android-rail-item android-touch-target android-rail-ai-btn flex w-full shrink-0 flex-row items-center gap-2.5 py-2.5 pl-4 pr-3 text-left text-[13px] leading-5 transition-colors ${navIdleTheme}`}
                                >
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center"><Sparkles size={18} /></span>
                                    <span className="min-w-0 flex-1 truncate">{t('options.settingsPageAi')}</span>
                                </button>
                                <button
                                    type="button"
                                    data-testid="android-rail-settings-btn"
                                    onClick={() => onOpenSettings('options')}
                                    title={t('android.actions.settings')}
                                    aria-label={t('android.actions.settings')}
                                    className={`android-rail-item android-touch-target android-rail-settings-btn flex w-full shrink-0 flex-row items-center gap-2.5 py-2.5 pl-4 pr-3 text-left text-[13px] font-medium leading-5 transition-colors ${
                                        isDaylight ? 'text-zinc-900' : 'text-white'
                                    }`}
                                >
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center"><Settings size={18} /></span>
                                    <span className="min-w-0 flex-1 truncate">{t('android.actions.settings')}</span>
                                </button>
                            </div>
                        )}
                        <div
                            aria-hidden="true"
                            data-testid="android-rail-safe-bottom-spacer"
                            className="w-full shrink-0"
                            style={{ height: 'calc(var(--folia-safe-bottom) + 8px)' }}
                        />
                    </div>
                </aside>
            )}

            {/* Main content column */}
            <div className="flex min-w-0 flex-1 overflow-hidden">
                <main
                    className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
                    style={{
                        paddingTop: 'var(--folia-safe-top)',
                        paddingRight: useSplitPane && selectedCollection ? '0px' : 'var(--folia-safe-right)',
                        paddingLeft: useLeftRail ? '0px' : 'var(--folia-safe-left)',
                    }}
                >
                    {/* Ultra-clean single-row top header */}
                    <header
                        data-testid="android-home-header"
                        className="flex shrink-0 items-center justify-between gap-2.5 px-4 py-2.5 sm:px-7"
                    >
                        <div className="flex min-w-0 items-center gap-2.5">
                            {!useLeftRail && <FoliaBrandMark isDaylight={isDaylight} compact />}
                            {!useLeftRail && activeSection === 'streaming' ? (
                                <button
                                    type="button"
                                    data-testid="android-mobile-streaming-menu-trigger"
                                    aria-expanded={isMobileStreamingMenuOpen}
                                    onClick={toggleMobileStreamingMenuOpen}
                                    className={`inline-flex h-10 items-center gap-1.5 rounded-full border px-3 text-sm font-bold tracking-tight touch-manipulation [-webkit-tap-highlight-color:transparent] transition-colors ${
                                        isMobileStreamingMenuOpen ? activeCardTheme : cardTheme
                                    }`}
                                >
                                    <span className="truncate">
                                        {t('android.streaming.mobileTrigger', { count: selectedSourceIds.length })}
                                    </span>
                                    <ChevronDown
                                        size={15}
                                        className={`shrink-0 transition-transform duration-150 ${
                                            isMobileStreamingMenuOpen ? 'rotate-180' : ''
                                        }`}
                                    />
                                </button>
                            ) : (
                                <h1 className="min-w-0 truncate text-lg font-bold tracking-tight sm:text-xl">
                                    {headerTitle}
                                </h1>
                            )}
                        </div>

                        {useLeftRail && (
                            <div className="flex min-w-0 items-center justify-center">
                                {renderSubTabs(false)}
                            </div>
                        )}

                        <div className="flex shrink-0 items-center gap-2">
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
                                className={`relative inline-flex h-10 w-10 items-center justify-center rounded-full border px-0 text-xs font-semibold touch-manipulation [-webkit-tap-highlight-color:transparent] transition-transform active:scale-95 before:absolute before:-inset-1 before:content-[''] sm:w-auto sm:gap-1.5 sm:px-3.5 sm:text-sm ${cardTheme}`}
                            >
                                <Search size={18} className="shrink-0" />
                                <span className="hidden sm:inline">{t('home.searchButton')}</span>
                            </button>
                            <button
                                type="button"
                                data-testid="android-header-refresh-btn"
                                onClick={handleRefresh}
                                aria-label={t('android.actions.refresh')}
                                title={t('android.actions.refresh')}
                                className={`relative inline-flex h-10 w-10 items-center justify-center rounded-full border touch-manipulation [-webkit-tap-highlight-color:transparent] transition-transform active:scale-95 before:absolute before:-inset-1 before:content-[''] ${cardTheme}`}
                            >
                                <RefreshCw size={18} className={isRefreshing ? 'shrink-0 animate-spin' : 'shrink-0'} />
                            </button>
                            {!useLeftRail && onOpenSettings && (
                                <button
                                    type="button"
                                    data-testid="android-header-settings-btn"
                                    onClick={() => onOpenSettings('options')}
                                    aria-label={t('android.actions.settings')}
                                    title={t('android.actions.settings')}
                                    className={`relative inline-flex h-10 w-10 items-center justify-center rounded-full border touch-manipulation [-webkit-tap-highlight-color:transparent] transition-transform active:scale-95 before:absolute before:-inset-1 before:content-[''] ${cardTheme}`}
                                >
                                    <Settings size={18} className="shrink-0" />
                                </button>
                            )}
                        </div>
                    </header>

                    {/* Compact secondary view switcher for phone portrait only */}
                    {!useLeftRail && activeSection === 'streaming' && selectedSourceIds.length > 0 && (
                        <div className="shrink-0 px-4 pb-2">
                            {renderSubTabs(true)}
                        </div>
                    )}

                    {/* Phone portrait collapsible Streaming sources & accounts dropdown drawer */}
                    {!useLeftRail && activeSection === 'streaming' && isMobileStreamingMenuOpen && (
                        <>
                            <div
                                data-testid="android-mobile-streaming-backdrop"
                                className="fixed inset-0 z-40 bg-black/45"
                                onClick={() => setMobileStreamingMenuOpen(false)}
                            />
                            <div
                                data-testid="android-mobile-streaming-panel"
                                style={{ top: 'calc(var(--folia-safe-top) + 60px)' }}
                                className={`absolute left-3 right-3 z-50 rounded-2xl border p-3 shadow-2xl ${
                                    isDaylight
                                        ? 'border-black/10 bg-white/98 text-zinc-900'
                                        : 'border-white/12 bg-[#14141b]/98 text-[#e4e4e7]'
                                }`}
                            >
                                <div className="mb-2.5 flex items-center justify-between px-1">
                                    <span className="text-xs font-semibold tracking-tight">
                                        {t('android.streaming.mobileDrawerTitle')}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setMobileStreamingMenuOpen(false)}
                                        aria-label={t('android.actions.close')}
                                        className="flex h-7 w-7 items-center justify-center rounded-full opacity-75 hover:opacity-100"
                                    >
                                        <X size={16} />
                                    </button>
                                </div>
                                {renderSubmenuSourceRows('mobile')}
                            </div>
                        </>
                    )}

                    {/* Primary body by top-level section */}
                    {activeSection === 'folia' ? (
                        <AndroidFoliaPlaylistsView
                            playlists={localPlaylists}
                            localSongs={localSongs}
                            columns={columns}
                            selectedCollection={selectedCollection}
                            theme={themeTokens}
                            onSelectCollection={handleSelectCollection}
                            onRefreshPlaylists={onRefreshLocalPlaylists}
                        />
                    ) : activeSection === 'local' ? (
                        <AndroidLocalLibraryView
                            localSongs={localSongs}
                            columns={columns}
                            selectedCollection={selectedCollection}
                            theme={themeTokens}
                            isBusy={isLocalBusy}
                            onSelectCollection={handleSelectCollection}
                            onImportFolder={() => { void homeResources.actions.importFolder(); }}
                            onRescanFolders={() => { void homeResources.actions.refreshFolders(); }}
                        />
                    ) : (
                        <AndroidStreamingSectionList
                            sections={activeStreamingSections}
                            columns={columns}
                            layoutMode={streamingMultiSourceLayout}
                            expandedCarouselSectionId={expandedCarouselSectionId}
                            onExpandedCarouselSectionChange={setExpandedCarouselSectionId}
                            hasMiniPlayer={Boolean(currentTrack)}
                            useLeftRail={useLeftRail}
                            showSourceBadges
                            selectedCollection={selectedCollection}
                            theme={themeTokens}
                            onSelectCollection={handleSelectCollection}
                            onTriggerWebLogin={id => { void handleTriggerWebLogin(id); }}
                            onTriggerQrLogin={handleTriggerQrLogin}
                            onTriggerCookieLogin={handleTriggerCookieLogin}
                            onRefresh={handleRefresh}
                            onLoadMoreExplore={(providerId, sectionId, cursor) => {
                                void streamingFeeds.loadMoreExploreSection(providerId, sectionId, cursor);
                            }}
                            onLoadMoreAlbums={providerId => {
                                void streamingFeeds.loadMoreProviderAlbums(providerId);
                            }}
                        />
                    )}
                </main>

                {/* Tab S8 Ultra Landscape Split Detail Pane */}
                {useSplitPane && selectedCollection && (
                    <div
                        className="w-[436px] shrink-0"
                        style={{ paddingTop: 'var(--folia-safe-top)', paddingRight: 'var(--folia-safe-right)' }}
                    >
                        <AndroidCollectionDetail
                            collection={selectedCollection}
                            providerId={selectedCollection.providerId || primaryProviderId}
                            localSongs={localSongs}
                            currentTrack={currentTrack}
                            isDaylight={isDaylight}
                            isSplitPane
                            onPlaySong={onPlaySong}
                            onClose={handleCloseDetail}
                        />
                    </div>
                )}
            </div>

            {/* Phone Portrait Full-Screen Collection Sheet */}
            {!useSplitPane && selectedCollection && (
                <div className="fixed inset-0 z-50">
                    <AndroidCollectionDetail
                        collection={selectedCollection}
                        providerId={selectedCollection.providerId || primaryProviderId}
                        localSongs={localSongs}
                        currentTrack={currentTrack}
                        isDaylight={isDaylight}
                        isSplitPane={false}
                        onPlaySong={onPlaySong}
                        onClose={handleCloseDetail}
                    />
                </div>
            )}

            {/* Phone Portrait Bottom Navigation Bar */}
            {!useLeftRail && (
                <nav
                    aria-label={t('home.navMenu')}
                    className={`fixed inset-x-0 bottom-0 z-30 flex items-center justify-around gap-1 border-t px-1.5 pt-1.5 ${railTheme}`}
                    style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 8px)' }}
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
                                className={`android-bottom-nav-item android-touch-target relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 py-1.5 text-[11px] transition-colors ${
                                    active ? activeNavTheme : navIdleTheme
                                }`}
                            >
                                <span
                                    aria-hidden="true"
                                    className={`absolute inset-x-3 top-0 h-[2px] rounded-b-full transition-opacity ${navMarkTheme} ${
                                        active ? 'opacity-100' : 'opacity-0'
                                    }`}
                                />
                                {item.icon}
                                <span className="max-w-full truncate">{item.label}</span>
                            </button>
                        );
                    })}
                    {onOpenLattice && (
                        <button
                            type="button"
                            data-testid="android-open-lattice-btn"
                            onClick={onOpenLattice}
                            aria-label={t('home.lattice')}
                            className={`android-bottom-nav-item android-touch-target flex min-w-0 flex-1 flex-col items-center justify-center gap-1 py-1.5 text-[11px] transition-colors ${navIdleTheme}`}
                        >
                            <LayoutGrid size={21} />
                            <span className="max-w-full truncate">{t('home.lattice')}</span>
                        </button>
                    )}
                    <button
                        type="button"
                        data-testid="android-classic-grid-btn"
                        onClick={() => setUseClassicGrid(true)}
                        title={t('android.actions.classicGrid')}
                        className={`android-bottom-nav-item android-touch-target flex min-w-0 flex-1 flex-col items-center justify-center gap-1 py-1.5 text-[11px] transition-colors ${navIdleTheme}`}
                    >
                        <Grid3x3 size={21} />
                        <span className="max-w-full truncate">{t('libraryBravais.homeTitle')}</span>
                    </button>
                </nav>
            )}

            {renderMiniPlayer()}

            <AndroidCookieLoginDialog
                isOpen={isCookieDialogOpen}
                providerId={cookieTargetProviderId}
                account={account}
                isDaylight={isDaylight}
                onClose={() => setCookieDialogOpen(false)}
                onTriggerWebLogin={handleTriggerWebLogin}
                isWebLoginBusy={webLoginBusyProvider === cookieTargetProviderId}
            />
        </div>
    );
};

export default AndroidHomeSurface;
