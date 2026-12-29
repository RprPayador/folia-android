import React, { useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import type { Theme, UnifiedSong } from '../../../types';
import type { MediaId } from '../../../types/onlineMusic';
import {
    getSearchKinds,
    type SearchCollectionResult,
    type SearchKind,
    type SearchSource,
    useSearchNavigationStore,
} from '../../../stores/useSearchNavigationStore';
import SearchResultsList from './SearchResultsList';
import SearchComposition from './SearchComposition';
import SearchTabs, { useSearchSourceLabel } from './SearchTabs';
import { useCollectionNavigationStore } from '../../../stores/useCollectionNavigationStore';
import { supportsScratchpad } from '../../../platform/runtime';
import { useSearchSources } from './searchSources';
import { collectToScratchpad } from '../../../stores/useScratchpadStore';
import { canOpenPlaylistPickerFor, openAddSongsToPlaylist } from '../../../stores/useAddToPlaylistStore';
import { LiveStatus } from '../../shared/LiveStatus';
import { useDialogA11y } from '../../shared/useDialogA11y';
import './search.css';

// src/components/app/search/SearchWorkspace.tsx
// 搜索页：搜索框、来源（当前在线平台、已登录与无需登录的在线平台、有歌时的本地、配好了的 Navidrome，见 searchSources）、
// 种类（单曲 / 专辑 / 歌单，在线平台搜得到几种就有几种），结果是一张列表；底下压着一幅随种类换站位、换来源时整幅
// 转一下的至上主义构图（SearchComposition）。选着的来源不再可用时回落到当前平台。
// 单曲行尾悬停出现的「加入速记簿」「收藏到歌单」直接交给速记簿与应用的歌单选择器（与资料库卡片上的同一对），
// 速记簿里这一组的出处是「搜索「词」」。

/** Both Android Touch Home and Classic Grid mount GridViewOverlayHost, so Search yields whenever a collection is open. */
export const shouldSearchYieldToCollection = (
    hasCollectionInStack: boolean,
): boolean => hasCollectionInStack;

type SearchWorkspaceProps = {
    theme: Theme;
    isDaylight: boolean;
    onClose: () => void;
    onSubmitSearch: (source?: SearchSource, kind?: SearchKind) => void;
    onLoadMore: () => void;
    onPlayTrack: (track: UnifiedSong) => void;
    onAddTrackToQueue: (track: UnifiedSong) => void;
    onOpenArtist: (track: UnifiedSong, artistName: string, artistId?: MediaId, entityId?: string) => void;
    onOpenAlbum: (track: UnifiedSong, albumName: string, albumId?: MediaId, entityId?: string) => void;
    /** 打开搜到的一张专辑或一个歌单。 */
    onOpenCollection: (collection: SearchCollectionResult) => void;
    /**
     * 渲染前把结果重新套上当前的展示数据（本地曲目的歌手 / 专辑实体）。store 里的结果是提交那一刻的快照，
     * 本地曲库的实体目录在导入后要晚一拍才加载完，那之前搜到的行没有专辑、歌手链接是灰的；
     * 不在这里按当前目录重算，它们会一直停在那个状态，直到重新搜索。
     */
    resolveTrackDisplay?: (track: UnifiedSong) => UnifiedSong;
    /** 本地曲库里有没有歌：没有就不列「本地」这个来源。 */
    hasLocalSongs: boolean;
};

const PLACEHOLDER_KEYS: Record<SearchKind, string> = {
    song: 'search.placeholder',
    album: 'search.placeholderAlbum',
    playlist: 'search.placeholderPlaylist',
};

const SearchWorkspace: React.FC<SearchWorkspaceProps> = ({
    theme,
    isDaylight,
    onClose,
    onSubmitSearch,
    onLoadMore,
    onPlayTrack,
    onAddTrackToQueue,
    onOpenArtist,
    onOpenAlbum,
    onOpenCollection,
    resolveTrackDisplay,
    hasLocalSongs,
}) => {
    const { t } = useTranslation();
    const kindTabsId = useId();
    const panelRef = useRef<HTMLElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const {
        searchQuery,
        submittedQuery,
        searchSourceTab,
        searchKind,
        searchResults,
        collectionResults,
        resultTotal,
        isSearchOpen,
        isSearching,
        isLoadingMore,
        searchError,
        hasMore,
        scrollTop,
        setSearchQuery,
        setSearchScrollTop,
        selectSearchSource,
        selectSearchKind,
    } = useSearchNavigationStore(useShallow(state => ({
        searchQuery: state.searchQuery,
        submittedQuery: state.submittedQuery,
        searchSourceTab: state.searchSourceTab,
        searchKind: state.searchKind,
        searchResults: state.searchResults,
        collectionResults: state.collectionResults,
        resultTotal: state.resultTotal,
        isSearchOpen: state.isSearchOpen,
        isSearching: state.isSearching,
        isLoadingMore: state.isLoadingMore,
        searchError: state.searchError,
        hasMore: state.hasMore,
        scrollTop: state.scrollTop,
        setSearchQuery: state.setSearchQuery,
        setSearchScrollTop: state.setSearchScrollTop,
        selectSearchSource: state.selectSearchSource,
        selectSearchKind: state.selectSearchKind,
    })));
    const results = useMemo(() => {
        const raw = searchResults || [];
        return resolveTrackDisplay ? raw.map(resolveTrackDisplay) : raw;
    }, [resolveTrackDisplay, searchResults]);
    const collections = collectionResults || [];
    const isCollectionKind = searchKind !== 'song';
    const resultCount = isCollectionKind ? collections.length : results.length;
    const { sources, activeProviderId } = useSearchSources(hasLocalSongs);
    const kinds = useMemo(() => getSearchKinds(searchSourceTab), [searchSourceTab]);
    const hasCollectionInStack = useCollectionNavigationStore(state => Boolean(state.snapshot?.stack.length));
    const hasCollection = shouldSearchYieldToCollection(hasCollectionInStack);
    const getSourceLabel = useSearchSourceLabel();
    const scratchpadSupported = supportsScratchpad();
    const collectTrack = useCallback((track: UnifiedSong) => {
        if (!supportsScratchpad()) return;
        collectToScratchpad([track], submittedQuery.trim() ? { label: t('scratchpad.originSearch', { query: submittedQuery.trim() }) } : undefined);
    }, [submittedQuery, t]);
    const saveTrackToPlaylist = useCallback((track: UnifiedSong) => {
        if (canOpenPlaylistPickerFor(track)) openAddSongsToPlaylist([track]);
    }, []);
    const paperColor = isDaylight ? 'rgba(250,250,250,0.96)' : 'rgba(8,8,10,0.94)';
    const countLabel = resultTotal !== null && resultTotal >= resultCount
        ? String(resultTotal)
        : `${resultCount}${hasMore ? '+' : ''}`;

    // 选着的来源不再可用（退出了它的登录、mod 源关掉、本地曲库清空）：回落到当前平台，搜过词的话在那里再搜一遍。
    // 只在页面开着时看：启动时本地曲库还没读完，那时的「没有歌」不作数。
    useEffect(() => {
        if (!isSearchOpen) return;
        // The current platform, or the first source listed where the current one has no search.
        const fallback = sources.includes(activeProviderId) ? activeProviderId : (sources[0] ?? activeProviderId);
        const fellBack = useSearchNavigationStore.getState().keepSearchSourceWithin(sources, fallback);
        if (fellBack && submittedQuery.trim()) onSubmitSearch(fallback);
    }, [activeProviderId, isSearchOpen, onSubmitSearch, sources, submittedQuery]);

    useDialogA11y({
        isOpen: isSearchOpen && !hasCollection,
        panelRef,
        onClose,
    });

    return (
        <AnimatePresence>
            {isSearchOpen && (
                <motion.section
                    ref={panelRef}
                    data-testid="search-workspace"
                    role={hasCollection ? undefined : 'dialog'}
                    aria-modal={hasCollection ? undefined : true}
                    aria-label={t('home.searchButton')}
                    tabIndex={-1}
                    inert={hasCollection || undefined}
                    initial={{ opacity: 0, y: 28 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 28 }}
                    className={`search-workspace ${isDaylight ? 'is-daylight ' : ''}fixed inset-0 flex flex-col overflow-hidden pl-[calc(var(--folia-safe-left,0px)+1rem)] pr-[calc(var(--folia-safe-right,0px)+1rem)] sm:pl-[calc(var(--folia-safe-left,0px)+2rem)] sm:pr-[calc(var(--folia-safe-right,0px)+2rem)] ${
                        hasCollection ? 'z-[5]' : 'z-[140]'
                    }`}
                    style={{
                        color: theme.primaryColor,
                        backdropFilter: 'blur(24px)',
                        '--search-ink': theme.primaryColor,
                        '--search-accent': theme.accentColor,
                        '--search-paper': isDaylight ? 'var(--bg-color, #fafafa)' : 'var(--bg-color, #08080a)',
                        '--search-backdrop-fallback': paperColor,
                    } as React.CSSProperties}
                >
                    <SearchComposition
                        kind={searchKind}
                        query={submittedQuery}
                        source={searchSourceTab}
                        sourceIndex={sources.indexOf(searchSourceTab)}
                    />

                    <header className="search-header mx-auto flex w-full max-w-5xl shrink-0 flex-col">
                        <div className="flex items-center gap-4">
                            <form
                                action="#"
                                className="search-field flex-1"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    onSubmitSearch();
                                }}
                            >
                                <span className={`search-field-mark ${isSearching ? 'is-busy' : ''}`} aria-hidden="true" />
                                <input
                                    ref={inputRef}
                                    type="search"
                                    enterKeyHint="search"
                                    data-testid="search-input"
                                    data-autofocus=""
                                    aria-label={t(PLACEHOLDER_KEYS[searchKind])}
                                    value={searchQuery}
                                    onChange={event => setSearchQuery(event.target.value)}
                                    onKeyDown={(event) => {
                                        if ((event.key === 'Enter' || event.key === 'Search') && !event.nativeEvent.isComposing) {
                                            event.preventDefault();
                                            onSubmitSearch();
                                        }
                                    }}
                                    placeholder={t(PLACEHOLDER_KEYS[searchKind])}
                                    autoFocus
                                />
                                {searchQuery.length > 0 && (
                                    <button
                                        type="button"
                                        data-testid="search-clear-btn"
                                        aria-label={t('search.clear')}
                                        title={t('search.clear')}
                                        onClick={() => {
                                            setSearchQuery('');
                                            inputRef.current?.focus();
                                        }}
                                        className="search-clear-btn inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center"
                                    >
                                        <X size={16} aria-hidden="true" />
                                    </button>
                                )}
                                <button
                                    type="submit"
                                    data-testid="search-submit-btn"
                                    aria-label={t('home.searchButton')}
                                    className="search-submit-btn inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 text-xs font-semibold"
                                >
                                    <Search size={16} />
                                    <span className="hidden sm:inline">{t('home.searchButton')}</span>
                                </button>
                            </form>
                            <button
                                type="button"
                                onClick={onClose}
                                className="search-close"
                                aria-label={t('ui.backToHome')}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <SearchTabs
                            sources={sources}
                            source={searchSourceTab}
                            kinds={kinds}
                            kind={searchKind}
                            kindTabsIdPrefix={kindTabsId}
                            onSelectSource={(source) => {
                                const decision = selectSearchSource(source);
                                if (decision.shouldSearch) {
                                    onSubmitSearch(decision.sourceTab, decision.kind);
                                }
                            }}
                            onSelectKind={(kind) => {
                                const decision = selectSearchKind(kind);
                                if (decision.shouldSearch) {
                                    onSubmitSearch(decision.sourceTab, decision.kind);
                                }
                            }}
                        />

                        <div className="search-meta">
                            <span>{getSourceLabel(searchSourceTab)}</span>
                            <LiveStatus
                                as="span"
                                politeness="polite"
                                className="empty:-ml-3"
                                announceKey={!isSearching && resultCount > 0 ? `${searchSourceTab}:${searchKind}:${submittedQuery}:${countLabel}` : undefined}
                                data-testid="search-result-count-live"
                            >
                                {!isSearching && resultCount > 0 ? t('search.resultCount', { n: countLabel }) : null}
                            </LiveStatus>
                        </div>
                    </header>

                    <div
                        className="search-plane mx-auto min-h-0 w-full max-w-5xl flex-1"
                        id={kinds.length > 1 ? `${kindTabsId}-panel-${searchKind}` : undefined}
                        role={kinds.length > 1 ? 'tabpanel' : undefined}
                        aria-labelledby={kinds.length > 1 ? `${kindTabsId}-tab-${searchKind}` : undefined}
                    >
                        {isSearching ? (
                            <div className="flex h-full items-center justify-center">
                                <div className="search-loader" role="status" aria-live="polite" aria-label={t('localMusic.searching')}>
                                    <i />
                                    <i />
                                    <i />
                                </div>
                            </div>
                        ) : searchError && resultCount === 0 ? (
                            <div className="flex h-full flex-col items-center justify-center gap-6 text-center">
                                <div className="search-void" aria-hidden="true" />
                                <LiveStatus
                                    as="p"
                                    politeness="assertive"
                                    className="text-sm font-semibold opacity-70"
                                    data-testid="search-error-live"
                                >
                                    {t('search.error')}
                                </LiveStatus>
                                <button
                                    type="button"
                                    onClick={() => onSubmitSearch()}
                                    className="search-flat-button"
                                >
                                    {t('search.retry')}
                                </button>
                            </div>
                        ) : resultCount === 0 ? (
                            <div className="flex h-full flex-col items-center justify-center gap-6 text-center">
                                <div className="search-void" aria-hidden="true" />
                                {submittedQuery.trim() ? (
                                    <LiveStatus
                                        as="p"
                                        politeness="polite"
                                        announceKey={`${searchSourceTab}:${searchKind}:${submittedQuery.trim()}`}
                                        className="text-sm font-semibold opacity-60"
                                        data-testid="search-empty-live"
                                    >
                                        {t('home.noResults')}
                                    </LiveStatus>
                                ) : (
                                    <p className="text-sm font-semibold opacity-60">
                                        {t(PLACEHOLDER_KEYS[searchKind])}
                                    </p>
                                )}
                            </div>
                        ) : (
                            <div className="flex h-full flex-col">
                                <div className="min-h-0 flex-1">
                                    <SearchResultsList
                                        tracks={isCollectionKind ? undefined : results}
                                        collections={isCollectionKind ? collections : undefined}
                                        revealKey={`${searchSourceTab}:${searchKind}:${submittedQuery}`}
                                        scrollTop={scrollTop}
                                        onScrollTopChange={setSearchScrollTop}
                                        onPlayTrack={onPlayTrack}
                                        onAddTrackToQueue={onAddTrackToQueue}
                                        onCollectTrack={scratchpadSupported ? collectTrack : undefined}
                                        canSaveTrackToPlaylist={canOpenPlaylistPickerFor}
                                        onSaveTrackToPlaylist={saveTrackToPlaylist}
                                        onOpenArtist={onOpenArtist}
                                        onOpenAlbum={onOpenAlbum}
                                        onOpenCollection={onOpenCollection}
                                        onReachEnd={hasMore && !isLoadingMore && !searchError ? onLoadMore : undefined}
                                    />
                                </div>
                                {/* 靠右放：底部正中是播放进度条，居中会被它压住。滚到底也会自己加载下一页，按钮留作手动的那一下。 */}
                                {searchError ? (
                                    <div className="search-results-footer flex shrink-0 items-center justify-end gap-4 text-sm">
                                        <LiveStatus
                                            as="span"
                                            politeness="assertive"
                                            className="opacity-60"
                                            data-testid="search-load-more-error-live"
                                        >
                                            {t('search.error')}
                                        </LiveStatus>
                                        <button
                                            type="button"
                                            disabled={isLoadingMore}
                                            onClick={onLoadMore}
                                            className="search-flat-button"
                                        >
                                            {t('search.retry')}
                                        </button>
                                    </div>
                                ) : hasMore && (
                                    <div className="search-results-footer flex shrink-0 justify-end">
                                        <button
                                            type="button"
                                            disabled={isLoadingMore}
                                            onClick={onLoadMore}
                                            className="search-flat-button"
                                        >
                                            {isLoadingMore ? t('localMusic.searching') : t('home.loadMore')}
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </motion.section>
            )}
        </AnimatePresence>
    );
};

export default SearchWorkspace;
