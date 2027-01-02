import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useTransform } from 'framer-motion';
import { X, Play, Plus, NotebookPen } from 'lucide-react';
import { List as VirtualList, type ListImperativeAPI, type RowComponentProps } from 'react-window';
import { useTranslation } from 'react-i18next';
import type { SongResult } from '../../types';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { useSidePanelBottomPx } from '../../hooks/usePlayerBottomBarBottomPx';
import { useAndroidBackDismiss } from '../../hooks/useAndroidBackDismiss';
import { IconButton } from './IconButton';
import { InteractiveSurface } from './InteractiveSurface';

export interface SidePanelListProps<T> {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    items: T[];
    renderItem: (item: T, index: number, style: React.CSSProperties) => React.ReactNode;
    itemHeight: number;
    isDaylight: boolean;
    focusedIndex?: number;
    /** A change of this number scrolls to the focused row again, though it is the row it was. */
    revealTimes?: number;
    hideTitle?: boolean;
    headerLeadingActions?: React.ReactNode;
    headerActions?: React.ReactNode;
}

interface SidePanelRowProps<T> {
    items: T[];
    renderItem: (item: T, index: number, style: React.CSSProperties) => React.ReactNode;
}

const RowComponent = <T,>({ index, style, items, renderItem }: RowComponentProps<SidePanelRowProps<T>>): React.ReactElement => {
    return <>{renderItem(items[index], index, style)}</>;
};

export function SidePanelList<T>({
    isOpen,
    onClose,
    title,
    items,
    renderItem,
    itemHeight,
    isDaylight,
    focusedIndex,
    revealTimes,
    hideTitle = false,
    headerLeadingActions,
    headerActions,
}: SidePanelListProps<T>) {
    const { t } = useTranslation();
    const [listHeight, setListHeight] = useState(400);
    const listContainerRef = useRef<HTMLDivElement>(null);
    const virtualListRef = useRef<ListImperativeAPI>(null);
    const bottomBarBottomPx = useSidePanelBottomPx();
    const panelBottom = useTransform(
        bottomBarBottomPx,
        (px) => `calc(var(--folia-safe-bottom, 0px) + ${px}px)`,
    );

    useAndroidBackDismiss(isOpen, onClose);

    const rowProps = React.useMemo(() => ({ items, renderItem }), [items, renderItem]);

    // Measure list container height for react-window
    useEffect(() => {
        if (isOpen && listContainerRef.current) {
            const el = listContainerRef.current;
            setListHeight(el.clientHeight);
            const observer = new ResizeObserver(() => {
                const next = el.clientHeight;
                setListHeight(prev => (prev === next ? prev : next));
            });
            observer.observe(el);
            return () => observer.disconnect();
        }
    }, [isOpen]);

    const lastScrollTargetRef = useRef<number | null>(null);

    // Scroll to focused index when opened or focused index changes
    useEffect(() => {
        if (isOpen && focusedIndex !== undefined && virtualListRef.current) {
            // Use a small timeout to ensure the list has rendered first
                const isInitialOpen = lastScrollTargetRef.current === null;
                const delay = isInitialOpen ? 50 : 350; // Debounce subsequent scroll updates
                
                const timer = setTimeout(() => {
                    const list = virtualListRef.current;
                    if (!list) return;
    
                    // If opening panel for the first time
                    if (isInitialOpen) {
                        // Start from nearby (e.g. 8 items above) to create a short smooth scroll effect
                        const jumpIndex = Math.max(0, focusedIndex - 8);
                        list.scrollToRow({ index: jumpIndex, align: 'start', behavior: 'auto' });
                        
                        setTimeout(() => {
                            list.scrollToRow({ index: focusedIndex, align: 'center', behavior: 'smooth' });
                        }, 50);
                    } else {
                        // If already open, just smoothly scroll to the target directly
                        list.scrollToRow({ index: focusedIndex, align: 'center', behavior: 'smooth' });
                    }
                    
                    lastScrollTargetRef.current = focusedIndex;
                }, delay);
                return () => clearTimeout(timer);
            } else if (!isOpen) {
                lastScrollTargetRef.current = null;
            }
    }, [isOpen, focusedIndex, revealTimes]);

    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    initial={{ opacity: 0, x: 60, scale: 0.95 }}
                    animate={{ opacity: 1, x: 0, scale: 1 }}
                    exit={{ opacity: 0, x: 60, scale: 0.95 }}
                    transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                    data-testid="side-panel-list"
                    className="absolute w-80 rounded-3xl z-[80] flex flex-col p-6 shadow-2xl border backdrop-blur-2xl pointer-events-auto theme-glass-panel"
                    style={{
                        top: 'calc(var(--folia-safe-top, 0px) + 96px)',
                        right: 'calc(var(--folia-safe-right, 0px) + 24px)',
                        maxWidth: 'calc(100vw - 3rem - var(--folia-safe-left, 0px) - var(--folia-safe-right, 0px))',
                        bottom: panelBottom,
                        boxShadow: '0 8px 32px 0 rgba(0, 0, 0, 0.2)',
                        color: 'var(--text-primary)'
                    }}
                >
                    {/* Header */}
                    <div className="flex items-center justify-between gap-2 mb-4 shrink-0">
                        <div className="min-w-0 flex-1">
                            {headerLeadingActions}
                            {!hideTitle && (
                                <h3 className="font-bold text-lg tracking-tight truncate pr-2">
                                    {title}
                                </h3>
                            )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                            {headerActions}
                            <IconButton
                                aria-label={t('ui.close')}
                                data-side-panel-close="true"
                                onClick={onClose}
                                className="inline-flex items-center justify-center p-1.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 transition-colors touch-manipulation [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
                            >
                                <X size={18} aria-hidden="true" />
                            </IconButton>
                        </div>
                    </div>

                    {/* List Area */}
                    <div ref={listContainerRef} className="flex-1 overflow-hidden relative rounded-xl">
                        {items.length === 0 ? (
                            <div className="absolute inset-0 flex items-center justify-center opacity-50 text-sm">
                                {t('home.loadingLibrary') || 'No items'}
                            </div>
                        ) : (
                            <VirtualList
                                listRef={virtualListRef}
                                style={{ height: listHeight, width: '100%' }}
                                rowCount={items.length}
                                rowHeight={itemHeight}
                                rowProps={rowProps}
                                rowComponent={RowComponent}
                                className="overflow-x-hidden custom-scrollbar"
                            />
                        )}
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
}

// Reusable list item for tracks
export const TrackListItem = React.memo<{
    track: SongResult;
    index: number;
    style: React.CSSProperties;
    onPlay: () => void;
    onAddToQueue?: () => void;
    /** 收进速记簿（不动队列）；不给就没有这颗按钮。 */
    onCollect?: () => void;
    isUnavailable?: boolean;
    isActive?: boolean;
    albumTrackLabel?: string | null;
    /** 这一首来自哪里（混合来源的歌单里才给），跟在歌手后面。 */
    sourceLabel?: string;
    /** 播不了的原因（音源已停用之类），跟在最后。 */
    unavailableLabel?: string;
}>(({ track, index, style, onPlay, onAddToQueue, onCollect, isUnavailable, isActive, albumTrackLabel, sourceLabel, unavailableLabel }) => {
    const { t } = useTranslation();
    const coverUrl = getSongCoverUrl(track) || '';
    const artistName = getSongArtistLabel(track).split(',')[0]?.trim() || 'Unknown Artist';
    
    return (
        <div 
            style={style} 
            className="px-2 py-1"
        >
            <InteractiveSurface
                onClick={isUnavailable ? undefined : onPlay}
                disabled={isUnavailable}
                aria-label={`${track.name} - ${artistName}`}
                aria-current={isActive ? 'true' : undefined}
                overlayClassName="rounded-lg"
                className={`flex items-center gap-3 p-2 rounded-lg transition-colors w-full h-full [@media(pointer:coarse)]:gap-2 [@media(pointer:coarse)]:py-1 ${
                    isUnavailable
                        ? 'opacity-40 cursor-not-allowed'
                        : isActive
                            ? 'bg-black/10 dark:bg-white/10 cursor-pointer group'
                            : 'hover:bg-black/5 dark:hover:bg-white/5 focus-within:bg-black/5 dark:focus-within:bg-white/5 cursor-pointer group'
                }`}
            >
                <div className="relative w-10 h-10 shrink-0 rounded overflow-hidden bg-zinc-200 dark:bg-zinc-800">
                    {coverUrl && (
                        <img
                            src={getSizedCoverUrl(coverUrl, 50)}
                            alt=""
                            className="w-full h-full object-cover"
                            loading="lazy"
                        />
                    )}
                    {!isUnavailable && (
                        <div aria-hidden="true" className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                            <Play size={16} className="text-white fill-white ml-0.5" />
                        </div>
                    )}
                </div>
                <div className="flex flex-col min-w-0 flex-1 justify-center">
                    <div className="flex min-w-0 items-baseline gap-1.5 leading-tight">
                        <span className="text-sm font-semibold truncate">{track.name}</span>
                        {albumTrackLabel && (
                            <span className="shrink-0 text-[10px] font-medium tabular-nums opacity-45">
                                {albumTrackLabel}
                            </span>
                        )}
                    </div>
                    <div className="text-[10px] opacity-60 truncate leading-tight mt-0.5">
                        {[artistName, sourceLabel, isUnavailable ? unavailableLabel : ''].filter(Boolean).join(' · ')}
                    </div>
                </div>
                {!isUnavailable && onCollect && (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onCollect();
                        }}
                        className="relative z-10 inline-flex items-center justify-center p-2 ml-1 rounded-full hover:bg-black/10 dark:hover:bg-white/10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 touch-manipulation transition-all shrink-0"
                        title={t('scratchpad.collect')}
                        aria-label={t('scratchpad.collect')}
                        data-track-action="collect"
                        style={{ color: 'var(--text-secondary)' }}
                    >
                        <NotebookPen size={15} aria-hidden="true" />
                    </button>
                )}
                {!isUnavailable && onAddToQueue && (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onAddToQueue();
                        }}
                        className="relative z-10 inline-flex items-center justify-center p-2 ml-1 rounded-full hover:bg-black/10 dark:hover:bg-white/10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 touch-manipulation transition-all shrink-0"
                        title={t('navidrome.addToQueue')}
                        aria-label={t('navidrome.addToQueue')}
                        data-track-action="add-to-queue"
                        style={{ color: 'var(--text-secondary)' }}
                    >
                        <Plus size={16} aria-hidden="true" />
                    </button>
                )}
            </InteractiveSurface>
        </div>
    );
});

export interface CollectionListItemData {
    name?: React.ReactNode;
    coverUrl?: string | null;
    description?: React.ReactNode;
}

// Reusable list item for collections
export const CollectionListItem = React.memo<{
    item: CollectionListItemData;
    index: number;
    style: React.CSSProperties;
    onClick: () => void;
    isActive?: boolean;
}>(({ item, index, style, onClick, isActive }) => {
    return (
        <div 
            style={style} 
            className="px-2 py-1"
        >
            <button
                type="button"
                aria-current={isActive ? 'true' : undefined}
                onClick={onClick}
                className={`flex items-center gap-3 p-2 rounded-lg transition-colors w-full h-full border-0 bg-transparent text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current/60 ${
                    isActive
                        ? 'bg-black/10 dark:bg-white/10 cursor-pointer group'
                        : 'hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer group'
                }`}
            >
                <div className="w-10 h-10 shrink-0 rounded overflow-hidden bg-zinc-200 dark:bg-zinc-800 relative">
                    {item.coverUrl && (
                        <img
                            src={getSizedCoverUrl(item.coverUrl, 512)}
                            alt=""
                            className="w-full h-full object-cover"
                            loading="lazy"
                        />
                    )}
                </div>
                <div className="flex flex-col min-w-0 flex-1 justify-center">
                    <div className="text-sm font-semibold truncate leading-tight">{item.name}</div>
                    {item.description && (
                        <div className="text-[10px] opacity-60 truncate leading-tight mt-0.5">{item.description}</div>
                    )}
                </div>
            </button>
        </div>
    );
});
