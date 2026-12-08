import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { List, type RowComponentProps } from 'react-window';
import {
    Disc3,
    Grid3x3,
    KeyRound,
    LayoutGrid,
    ListMusic,
    Loader2,
    LogIn,
    Pause,
    Play,
    QrCode,
    RefreshCw,
    Settings,
    Sparkles,
    User,
} from 'lucide-react';
import { PlayerState, type SongResult } from '../../types';
import type { LibraryAccountController } from '../../library/core/account/account.contract';
import type { LibraryHomeResources } from '../../library/core/home/homeModel.contract';
import type { ProviderCollection, ProviderUser } from '../../types/onlineMusic';
import { useLibraryAccountProviders } from '../../library/core/account/useLibraryAccount';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { useLibraryPlayerOcclusionStore } from '../../stores/useLibraryPlayerOcclusionStore';
import { openSettings } from '../../stores/useSettingsModalStore';
import { openLoginWindow } from '../login/loginWindowStore';
import { schedulePrewarmLatticeLyricsChunk } from '../app/lattice/lyrics/prewarmLatticeLyrics';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import {
    computeAndroidCollectionRowHeight,
    resolveAndroidGridColumns,
} from '../../utils/androidRuntime';
import { AndroidCollectionDetail } from './AndroidCollectionDetail';
import { AndroidCookieLoginDialog } from './AndroidCookieLoginDialog';
import { type AndroidLibraryTab, useAndroidUiStore } from './androidUiStore';
import { useAndroidVersionInfo } from './androidVersionStore';
import { useAndroidViewport } from './useAndroidViewport';
import './android.css';

// Touch-first adaptive Android home library scoped to collected playlists, collected albums, and personalized recommendations.

interface AndroidHomeSurfaceProps {
    account: LibraryAccountController;
    homeResources: LibraryHomeResources;
    user: ProviderUser | null;
    playlists: ProviderCollection[];
    currentTrack?: SongResult | null;
    onPlaySong: (song: SongResult, playlistCtx?: SongResult[]) => void;
    onTogglePlayback?: () => void;
    onBackToPlayer: () => void;
    onOpenLattice?: () => void;
    onRefreshUser: () => void;
    onOpenSettings?: (initialTab?: 'help' | 'options') => void;
}

const useFeedSnapshot = <T,>(resource: {
    subscribe: (listener: () => void) => () => void;
    getSnapshot: () => T;
}): T => useSyncExternalStore(resource.subscribe, resource.getSnapshot, resource.getSnapshot);

/** Upstream Folia four-color block F brand mark (#f7c918 / #e3342a / #1f5bc6 / #ffffff). */
const FoliaBrandMark: React.FC<{ isDaylight: boolean }> = ({ isDaylight }) => (
    <svg
        width="26"
        height="34"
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

const COLLECTION_GRID_BOTTOM_SPACER = 144;
const MINI_COVER_PX = 96;
const LEFT_RAIL_WIDTH_PX = 164;
const MINI_PLAYER_RAIL_GAP_PX = 28;

interface AndroidCollectionCardProps {
    collection: ProviderCollection;
    isSelected: boolean;
    coverSize: number;
    cardTheme: string;
    activeCardTheme: string;
    subtleText: string;
    tracksCountLabel: string | null;
    onSelect: (collection: ProviderCollection) => void;
}

const AndroidCollectionCard = React.memo(function AndroidCollectionCard({
    collection,
    isSelected,
    coverSize,
    cardTheme,
    activeCardTheme,
    subtleText,
    tracksCountLabel,
    onSelect,
}: AndroidCollectionCardProps) {
    const coverSrc = collection.coverUrl ? getSizedCoverUrl(collection.coverUrl, coverSize) : '';
    const creatorLabel = collection.artists?.map(artist => artist.name).filter(Boolean).join(', ')
        || collection.creator?.nickname
        || collection.description
        || '';

    return (
        <button
            type="button"
            onClick={() => onSelect(collection)}
            data-testid="android-collection-card"
            className={`android-card-item group flex h-full flex-col overflow-hidden rounded-2xl border p-2.5 text-left transition-transform duration-120 active:scale-[0.97] ${
                isSelected ? activeCardTheme : cardTheme
            }`}
        >
            <div className="relative aspect-square w-full shrink-0 overflow-hidden rounded-xl bg-white/5">
                {coverSrc ? (
                    <img
                        src={coverSrc}
                        alt={collection.name}
                        loading="lazy"
                        decoding="async"
                        className="android-card-cover h-full w-full object-cover"
                    />
                ) : (
                    <div className="flex h-full w-full items-center justify-center opacity-30">
                        <Disc3 size={34} />
                    </div>
                )}
                {tracksCountLabel && (
                    <span className="absolute bottom-2 right-2 rounded-full bg-black/75 px-2.5 py-0.5 text-xs font-medium text-white">
                        {tracksCountLabel}
                    </span>
                )}
            </div>
            <div className="mt-2.5 line-clamp-2 text-sm font-semibold leading-snug sm:text-[15px]">
                {collection.name}
            </div>
            {creatorLabel && (
                <div className={`mt-1 truncate text-xs sm:text-[13px] ${subtleText}`}>
                    {creatorLabel}
                </div>
            )}
        </button>
    );
});

interface CollectionGridRowData {
    items: ProviderCollection[];
    columns: number;
    totalRows: number;
    selectedCollection: ProviderCollection | null;
    cardCoverSize: number;
    cardTheme: string;
    activeCardTheme: string;
    subtleText: string;
    formatTrackCount: (count: number) => string;
    onSelectCollection: (collection: ProviderCollection) => void;
}

const AndroidCollectionGridRow = ({
    index,
    style,
    items,
    columns,
    totalRows,
    selectedCollection,
    cardCoverSize,
    cardTheme,
    activeCardTheme,
    subtleText,
    formatTrackCount,
    onSelectCollection,
}: RowComponentProps<CollectionGridRowData>): React.ReactElement | null => {
    if (index >= totalRows) {
        return <div style={style} aria-hidden="true" />;
    }
    const startIndex = index * columns;
    const rowItems = items.slice(startIndex, startIndex + columns);
    return (
        <div style={style} className="px-4 pb-4 sm:px-7 sm:pb-5">
            <div
                className="grid h-full gap-4 sm:gap-5"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
            >
                {rowItems.map((collection, offset) => {
                    const isSelected = selectedCollection !== null
                        && selectedCollection.id === collection.id
                        && selectedCollection.type === collection.type;
                    const tracksCountLabel = collection.trackCount !== undefined && collection.trackCount > 0
                        ? formatTrackCount(collection.trackCount)
                        : null;
                    return (
                        <AndroidCollectionCard
                            key={`${collection.type}:${collection.id}:${startIndex + offset}`}
                            collection={collection}
                            isSelected={isSelected}
                            coverSize={cardCoverSize}
                            cardTheme={cardTheme}
                            activeCardTheme={activeCardTheme}
                            subtleText={subtleText}
                            tracksCountLabel={tracksCountLabel}
                            onSelect={onSelectCollection}
                        />
                    );
                })}
            </div>
        </div>
    );
};

export const AndroidHomeSurface: React.FC<AndroidHomeSurfaceProps> = ({
    account,
    homeResources,
    user,
    playlists,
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

    const activeTab = useAndroidUiStore(state => state.activeTab);
    const setActiveTab = useAndroidUiStore(state => state.setActiveTab);
    const selectedCollection = useAndroidUiStore(state => state.selectedCollection);
    const setSelectedCollection = useAndroidUiStore(state => state.setSelectedCollection);
    const isCookieDialogOpen = useAndroidUiStore(state => state.isCookieDialogOpen);
    const setCookieDialogOpen = useAndroidUiStore(state => state.setCookieDialogOpen);
    const setUseClassicGrid = useAndroidUiStore(state => state.setUseClassicGrid);

    // AndroidHomeSurface paints an opaque full-viewport background; reporting player occlusion lets
    // App unmount the hidden Visualizer canvases while browsing Home, freeing Graphics VRAM and 60fps work.
    useEffect(() => {
        const owner = { suiteId: 'android-touch-home' };
        const store = useLibraryPlayerOcclusionStore.getState();
        store.mount(owner);
        store.report(owner, true);
        return () => {
            useLibraryPlayerOcclusionStore.getState().release(owner);
        };
    }, []);

    // Warm the Lattice lyric/Pixi JS chunk off the enter path (module parse/eval only, zero WebGL
    // context or GPU textures) so opening the poster wall does not stall for ~150ms on module eval.
    useEffect(() => schedulePrewarmLatticeLyricsChunk(400), []);

    const { providers, activeProviderId } = useLibraryAccountProviders(account);
    const activeProvider = providers.find(row => row.providerId === activeProviderId) ?? providers.at(0);
    const providerId = activeProvider ? activeProvider.providerId : activeProviderId;
    const effectiveUser = activeProvider ? (activeProvider.user ?? user) : user;
    const effectivePlaylists = useMemo(() => {
        const source = activeProvider && activeProvider.collections.length > 0
            ? activeProvider.collections
            : playlists;
        return source.filter(item => item.type !== 'cloud' && item.type !== 'listening_rank');
    }, [activeProvider, playlists]);

    const albumsSnap = useFeedSnapshot(homeResources.favoriteAlbums);
    const radioSnap = useFeedSnapshot(homeResources.radioFeed);

    const feedOwner = useMemo(() => (
        effectiveUser
            ? { providerId, userId: effectiveUser.id }
            : null
    ), [effectiveUser, providerId]);

    useEffect(() => {
        homeResources.favoriteAlbums.setOwner(feedOwner);
    }, [feedOwner, homeResources.favoriteAlbums]);

    useEffect(() => {
        homeResources.radioFeed.setOwner(feedOwner);
    }, [feedOwner, homeResources.radioFeed]);

    useEffect(() => {
        if (!effectiveUser) return;
        if (activeTab === 'albums') {
            void homeResources.favoriteAlbums.ensure();
        } else if (activeTab === 'recommended') {
            void homeResources.radioFeed.ensure();
        }
    }, [activeTab, effectiveUser, homeResources.favoriteAlbums, homeResources.radioFeed]);

    const handleRefresh = () => {
        if (activeTab === 'playlists') {
            onRefreshUser();
        } else if (activeTab === 'albums' && effectiveUser) {
            void homeResources.favoriteAlbums.reload();
        } else if (activeTab === 'recommended' && effectiveUser) {
            void homeResources.radioFeed.reload();
        }
    };

    const items: ProviderCollection[] = useMemo(() => {
        if (activeTab === 'playlists') return effectivePlaylists;
        if (activeTab === 'albums') return albumsSnap.data;
        const radio = radioSnap.data;
        if (!radio) return [];
        const personalList: ProviderCollection[] = [];
        if (radio.supportsDailySongs !== false && radio.dailyCount > 0) {
            personalList.push({
                id: 'daily_recommendations',
                providerId,
                name: t('home.dailyRecommendations'),
                type: 'daily_recommendations',
                ...(radio.dailyCoverUrl ? { coverUrl: radio.dailyCoverUrl } : {}),
                description: t('home.dailyRecommendationsDescription'),
                trackCount: radio.dailyCount,
            });
        }
        personalList.push(...radio.recommended);
        return personalList;
    }, [activeTab, albumsSnap.data, effectivePlaylists, providerId, radioSnap.data, t]);

    const isLoading = (activeTab === 'albums' && albumsSnap.status === 'loading')
        || (activeTab === 'recommended' && radioSnap.status === 'loading');

    const needsSignInForTab = !effectiveUser;
    const useSplitPane = viewport.profile === 'tablet-landscape';
    const isSplitOpen = useSplitPane && selectedCollection !== null;
    // Tablets (both landscape and portrait) and landscape phones use a left rail; portrait phones use bottom nav.
    const useLeftRail = viewport.isTablet || viewport.isLandscape;
    const columns = resolveAndroidGridColumns(viewport.width, viewport.height, isSplitOpen);
    // Align Home card sizes with Detail Hero and 2×2 wall tiles (256px) so Home, Detail, and
    // Poster Wall share one compact decoded bitmap per artwork instead of duplicating 384/512 textures.
    const cardCoverSize = 256;
    const isWideViewport = viewport.width >= 640;
    const estimatedGridWidth = Math.max(
        240,
        viewport.width - (useLeftRail ? LEFT_RAIL_WIDTH_PX : 0) - (isSplitOpen ? 436 : 0),
    );
    const [measuredGrid, setMeasuredGrid] = useState<{ splitOpen: boolean; width: number } | null>(null);
    const gridWidth = measuredGrid && measuredGrid.splitOpen === isSplitOpen
        ? measuredGrid.width
        : estimatedGridWidth;
    const totalRows = Math.ceil(items.length / columns);
    const collectionRowHeight = computeAndroidCollectionRowHeight(gridWidth, columns, isWideViewport);

    const handleSelectCollection = useCallback((collection: ProviderCollection) => {
        setSelectedCollection(collection);
    }, [setSelectedCollection]);

    const handleCloseDetail = useCallback(() => {
        setSelectedCollection(null);
    }, [setSelectedCollection]);

    const handleGridResize = useCallback((size: { width: number; height: number }) => {
        const rounded = Math.round(size.width);
        if (rounded > 0) {
            setMeasuredGrid(prev => (
                prev && prev.splitOpen === isSplitOpen && prev.width === rounded
                    ? prev
                    : { splitOpen: isSplitOpen, width: rounded }
            ));
        }
    }, [isSplitOpen]);

    const formatTrackCount = useCallback(
        (count: number) => t('android.meta.tracksCount', { count }),
        [t],
    );

    const getCollectionRowHeight = useCallback((index: number) => (
        index < totalRows ? collectionRowHeight : COLLECTION_GRID_BOTTOM_SPACER
    ), [collectionRowHeight, totalRows]);

    const navItems: Array<{ id: AndroidLibraryTab; label: string; icon: React.ReactNode }> = [
        { id: 'playlists', label: t('android.tabs.playlists'), icon: <ListMusic size={20} /> },
        { id: 'albums', label: t('android.tabs.albums'), icon: <Disc3 size={20} /> },
        { id: 'recommended', label: t('android.tabs.recommended'), icon: <Sparkles size={20} /> },
    ];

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
    // 选中的导航项：只有左缘一道白条 + 高亮文字，不画圆角方块底。图标与文字左对齐到同一条线上，
    // 三个标签（收藏歌单 / 收藏专辑 / 个性推荐）都是四字，不会再被挤成竖排。
    const activeNavTheme = isDaylight
        ? 'text-zinc-950 font-semibold'
        : 'text-white font-semibold';
    const navMarkTheme = isDaylight ? 'bg-zinc-950' : 'bg-white';
    const navIdleTheme = isDaylight ? 'text-zinc-500 font-medium' : 'text-zinc-400 font-medium';
    const primaryBtnTheme = isDaylight
        ? 'bg-zinc-900 text-white shadow-lg shadow-black/15'
        : 'bg-white text-zinc-950 shadow-lg shadow-black/35';
    const subtleText = isDaylight ? 'text-zinc-600' : 'text-zinc-400';

    const currentCover = currentTrack ? getSongCoverUrl(currentTrack) : null;
    const sizedMiniCover = currentCover ? getSizedCoverUrl(currentCover, MINI_COVER_PX) : '';
    const isPlaying = playerState === PlayerState.PLAYING;

    const collectionRowProps = useMemo<CollectionGridRowData>(() => ({
        items,
        columns,
        totalRows,
        selectedCollection,
        cardCoverSize,
        cardTheme,
        activeCardTheme,
        subtleText,
        formatTrackCount,
        onSelectCollection: handleSelectCollection,
    }), [
        activeCardTheme,
        cardCoverSize,
        cardTheme,
        columns,
        formatTrackCount,
        handleSelectCollection,
        items,
        selectedCollection,
        subtleText,
        totalRows,
    ]);

    const showVirtualizedGrid = !needsSignInForTab && !(isLoading && items.length === 0) && items.length > 0;

    const renderCollectionGrid = () => {
        if (needsSignInForTab) {
            return (
                <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
                    <div className={`flex h-16 w-16 items-center justify-center rounded-3xl ${isDaylight ? 'bg-zinc-900/8 text-zinc-900' : 'bg-white/10 text-white'}`}>
                        <LogIn size={28} />
                    </div>
                    <h2 className="mt-5 text-xl font-bold tracking-tight sm:text-2xl">
                        {t('android.empty.signInTitle')}
                    </h2>
                    <p className={`mt-2 max-w-md text-sm leading-relaxed sm:text-[15px] ${subtleText}`}>
                        {t('android.empty.signInHint')}
                    </p>
                    <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                        <button
                            type="button"
                            onClick={event => openLoginWindow(providerId, event.currentTarget)}
                            data-testid="android-qr-login-btn"
                            className={`android-touch-target inline-flex items-center gap-2 rounded-2xl px-5 text-sm font-semibold transition-transform active:scale-[0.97] ${primaryBtnTheme}`}
                        >
                            <QrCode size={18} />
                            <span>{t('android.actions.qrLogin')}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setCookieDialogOpen(true)}
                            data-testid="android-cookie-login-btn"
                            className={`android-touch-target inline-flex items-center gap-2 rounded-2xl border px-5 text-sm font-semibold transition-transform active:scale-[0.97] ${cardTheme}`}
                        >
                            <KeyRound size={18} />
                            <span>{t('android.actions.cookieLogin')}</span>
                        </button>
                    </div>
                </div>
            );
        }

        if (isLoading && items.length === 0) {
            return (
                <div className={`flex flex-1 flex-col items-center justify-center gap-3 py-20 text-sm sm:text-[15px] ${subtleText}`}>
                    <Loader2 size={28} className="animate-spin" />
                    <span>{t('android.meta.loadingTracks')}</span>
                </div>
            );
        }

        if (items.length === 0) {
            return (
                <div className={`flex flex-1 flex-col items-center justify-center gap-4 py-20 text-sm sm:text-[15px] ${subtleText}`}>
                    <span>{t(`android.empty.${activeTab}`)}</span>
                    <button
                        type="button"
                        onClick={handleRefresh}
                        className={`android-touch-target inline-flex items-center gap-2 rounded-full border px-5 text-sm font-medium ${cardTheme}`}
                    >
                        <RefreshCw size={16} />
                        <span>{t('android.actions.refresh')}</span>
                    </button>
                </div>
            );
        }

        return (
            <List
                className="android-scroll"
                data-testid="android-collection-grid"
                rowCount={totalRows + 1}
                rowHeight={getCollectionRowHeight}
                rowComponent={AndroidCollectionGridRow}
                rowProps={collectionRowProps}
                overscanCount={1}
                defaultHeight={Math.max(400, viewport.height - 120)}
                onResize={handleGridResize}
                style={{ height: '100%', width: '100%' }}
            />
        );
    };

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
            className={`relative flex h-full w-full overflow-hidden ${rootTheme}`}
        >
            {/* Tablet (Portrait & Landscape) / Phone Landscape Navigation Rail */}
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
                                className={`max-w-[132px] truncate text-center text-xs font-medium ${subtleText}`}
                            >
                                {versionInfo.isPreview
                                    ? t('android.versionPreviewShort', { version: versionInfo.version })
                                    : `v${versionInfo.version}`}
                            </span>
                        </div>
                        <nav className="flex flex-col items-stretch gap-1" aria-label={t('home.navMenu')}>
                            {navItems.map(item => {
                                const active = activeTab === item.id;
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        data-testid={`android-tab-${item.id}`}
                                        aria-current={active ? 'page' : undefined}
                                        onClick={() => setActiveTab(item.id)}
                                        className={`android-rail-item android-touch-target relative flex w-full flex-row items-center gap-3 py-2.5 pl-4 pr-3 text-[13px] leading-5 transition-colors ${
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
                                    className={`android-rail-item android-touch-target relative flex w-full flex-row items-center gap-3 py-2.5 pl-4 pr-3 text-[13px] leading-5 transition-colors active:scale-95 ${navIdleTheme}`}
                                >
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center"><LayoutGrid size={20} /></span>
                                    <span className="truncate whitespace-nowrap">{t('home.lattice')}</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setUseClassicGrid(true)}
                                data-testid="android-classic-grid-btn"
                                title={t('android.actions.classicGrid')}
                                aria-label={t('android.actions.classicGrid')}
                                className={`android-rail-item android-touch-target relative flex w-full flex-row items-center gap-3 py-2.5 pl-4 pr-3 text-[13px] leading-5 transition-colors active:scale-95 ${navIdleTheme}`}
                            >
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center"><Grid3x3 size={20} /></span>
                                <span className="truncate whitespace-nowrap">{t('android.actions.classicGrid')}</span>
                            </button>
                        </nav>
                    </div>

                    {/* Full-width labelled bottom rail groups: Account/Login clearly separated from AI Theme & Settings
                        to eliminate dead hit wings and accidental Cookie-login mis-taps near system navigation bars.
                        An explicit non-shrinking safe-bottom spacer replaces flex-scroll paddingBottom so Android
                        WebView never compresses or shifts bottom button hitboxes across safe-bottom 0/48/56px. */}
                    <div
                        data-testid="android-rail-footer"
                        className="mt-4 flex shrink-0 flex-col items-stretch"
                    >
                        <div
                            className={`flex shrink-0 flex-col items-stretch gap-1 border-t pt-3 ${
                                isDaylight ? 'border-black/10' : 'border-white/10'
                            }`}
                        >
                            <button
                                type="button"
                                data-testid="android-rail-account-btn"
                                onClick={event => openLoginWindow(providerId, event.currentTarget)}
                                title={effectiveUser?.nickname ?? t('android.actions.switchAccount')}
                                aria-label={effectiveUser?.nickname ?? t('android.actions.switchAccount')}
                                className={`android-rail-item android-touch-target flex w-full shrink-0 flex-row items-center gap-3 py-2.5 pl-4 pr-3 text-left text-[13px] leading-5 transition-colors ${navIdleTheme}`}
                            >
                                <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/15 bg-white/8">
                                    {effectiveUser?.avatarUrl ? (
                                        <img
                                            src={getSizedCoverUrl(effectiveUser.avatarUrl, 96)}
                                            alt={effectiveUser.nickname}
                                            decoding="async"
                                            className="h-6 w-6 rounded-full object-cover"
                                        />
                                    ) : (
                                        <User size={16} />
                                    )}
                                </span>
                                <span className="min-w-0 flex-1 truncate">
                                    {effectiveUser?.nickname ?? t('android.actions.switchAccount')}
                                </span>
                            </button>
                            <button
                                type="button"
                                data-testid="android-rail-cookie-btn"
                                onClick={() => setCookieDialogOpen(true)}
                                title={t('android.actions.cookieLogin')}
                                aria-label={t('android.actions.cookieLogin')}
                                className={`android-rail-item android-touch-target flex w-full shrink-0 flex-row items-center gap-3 py-2.5 pl-4 pr-3 text-left text-[13px] leading-5 transition-colors ${navIdleTheme}`}
                            >
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center"><KeyRound size={18} /></span>
                                <span className="min-w-0 flex-1 truncate">{t('android.actions.cookieLogin')}</span>
                            </button>
                        </div>

                        {onOpenSettings && (
                            <div
                                className={`mt-3 flex shrink-0 flex-col items-stretch gap-2 border-t pt-3 ${
                                    isDaylight ? 'border-black/10' : 'border-white/10'
                                }`}
                            >
                                <button
                                    type="button"
                                    data-testid="android-rail-ai-btn"
                                    onClick={() => openSettings('options', 'ai')}
                                    title={t('options.settingsPageAi')}
                                    aria-label={t('options.settingsPageAi')}
                                    className={`android-rail-item android-touch-target android-rail-ai-btn flex w-full shrink-0 flex-row items-center gap-3 py-2.5 pl-4 pr-3 text-left text-[13px] leading-5 transition-colors ${navIdleTheme}`}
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
                                    className={`android-rail-item android-touch-target android-rail-settings-btn flex w-full shrink-0 flex-row items-center gap-3 py-3 pl-4 pr-3 text-left text-[13px] font-medium leading-5 transition-colors ${
                                        isDaylight ? 'text-zinc-900' : 'text-white'
                                    }`}
                                >
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center"><Settings size={19} /></span>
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
                    className="flex min-w-0 flex-1 flex-col overflow-hidden"
                    style={{
                        paddingTop: 'var(--folia-safe-top)',
                        paddingRight: useSplitPane && selectedCollection ? '0px' : 'var(--folia-safe-right)',
                        paddingLeft: useLeftRail ? '0px' : 'var(--folia-safe-left)',
                    }}
                >
                    {/* Top header */}
                    <header className="flex shrink-0 items-center justify-between gap-3 px-4 py-3.5 sm:px-7">
                        <div className="min-w-0">
                            <div className="flex min-w-0 items-center gap-2.5">
                                {!useLeftRail && <FoliaBrandMark isDaylight={isDaylight} />}
                                <h1 className="min-w-0 truncate text-xl font-bold tracking-tight sm:text-2xl">
                                    {t(`android.tabs.${activeTab}`)}
                                </h1>
                                <span
                                    data-testid="android-header-version-badge"
                                    className={`hidden shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium sm:inline-flex ${cardTheme}`}
                                >
                                    {versionInfo.isPreview
                                        ? t('android.versionPreviewBadge', { version: versionInfo.version })
                                        : t('android.versionBadge', { version: versionInfo.version })}
                                </span>
                            </div>
                            <p className={`mt-0.5 truncate text-xs sm:text-sm ${subtleText}`}>
                                {effectiveUser ? `${effectiveUser.nickname} · ` : ''}{t(`android.subtitle.${activeTab}`)}
                            </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                            {onOpenLattice && (
                                <button
                                    type="button"
                                    onClick={onOpenLattice}
                                    data-testid="android-header-lattice-btn"
                                    aria-label={t('home.lattice')}
                                    title={t('home.lattice')}
                                    className={`android-touch-target hidden items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-transform active:scale-95 sm:inline-flex ${cardTheme}`}
                                >
                                    <LayoutGrid size={18} />
                                    <span>{t('home.lattice')}</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={handleRefresh}
                                aria-label={t('android.actions.refresh')}
                                className="android-touch-target flex items-center justify-center rounded-full opacity-80 transition-opacity hover:opacity-100"
                            >
                                <RefreshCw size={20} className={isLoading ? 'animate-spin' : ''} />
                            </button>
                            {!useLeftRail && (
                                <>
                                    <button
                                        type="button"
                                        data-testid="android-header-cookie-btn"
                                        onClick={() => setCookieDialogOpen(true)}
                                        aria-label={t('android.actions.cookieLogin')}
                                        className="android-touch-target flex items-center justify-center rounded-full opacity-80 transition-opacity hover:opacity-100"
                                    >
                                        <KeyRound size={20} />
                                    </button>
                                    <button
                                        type="button"
                                        data-testid="android-header-account-btn"
                                        onClick={event => openLoginWindow(providerId, event.currentTarget)}
                                        aria-label={t('android.actions.switchAccount')}
                                        className="android-touch-target flex items-center justify-center overflow-hidden rounded-full border border-white/15 bg-white/8"
                                    >
                                        {effectiveUser?.avatarUrl ? (
                                            <img
                                                src={getSizedCoverUrl(effectiveUser.avatarUrl, 96)}
                                                alt={effectiveUser.nickname}
                                                decoding="async"
                                                className="h-9 w-9 rounded-full object-cover"
                                            />
                                        ) : (
                                            <User size={19} />
                                        )}
                                    </button>
                                    {onOpenSettings && (
                                        <button
                                            type="button"
                                            data-testid="android-header-settings-btn"
                                            onClick={() => onOpenSettings('options')}
                                            aria-label={t('android.actions.settings')}
                                            className="android-touch-target flex items-center justify-center rounded-full opacity-80 transition-opacity hover:opacity-100"
                                        >
                                            <Settings size={20} />
                                        </button>
                                    )}
                                </>
                            )}
                        </div>
                    </header>

                    {/* Scrollable collection grid */}
                    {showVirtualizedGrid ? (
                        <div className="min-h-0 flex-1 overflow-hidden">
                            {renderCollectionGrid()}
                        </div>
                    ) : (
                        <div className="android-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-4 sm:px-7">
                            {renderCollectionGrid()}
                        </div>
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
                            providerId={providerId}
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
                        providerId={providerId}
                        currentTrack={currentTrack}
                        isDaylight={isDaylight}
                        isSplitPane={false}
                        onPlaySong={onPlaySong}
                        onClose={handleCloseDetail}
                    />
                </div>
            )}

            {/* Phone Portrait Bottom Navigation Bar (opaque rich surface, no full-width blur cost) */}
            {!useLeftRail && (
                <nav
                    aria-label={t('home.navMenu')}
                    className={`fixed inset-x-0 bottom-0 z-30 flex items-center justify-around gap-1 border-t px-1.5 pt-1.5 ${railTheme}`}
                    style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 8px)' }}
                >
                    {navItems.map(item => {
                        const active = activeTab === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                data-testid={`android-tab-${item.id}`}
                                aria-current={active ? 'page' : undefined}
                                onClick={() => setActiveTab(item.id)}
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
                providerId={providerId}
                account={account}
                isDaylight={isDaylight}
                onClose={() => setCookieDialogOpen(false)}
            />
        </div>
    );
};

export default AndroidHomeSurface;
