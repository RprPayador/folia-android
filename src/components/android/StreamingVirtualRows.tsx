import React, { useCallback, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { RowComponentProps } from 'react-window';
import {
    Globe,
    KeyRound,
    Loader2,
    QrCode,
    RefreshCw,
} from 'lucide-react';
import type { SongResult } from '../../types';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { retryMusicFeed } from './useBandcampMusicFeed';
import type { StreamingCardItem, StreamingSectionBlock, StreamingSongItem } from './useAndroidStreamingFeeds';
import { chunkItemsIntoRows, computeGalleryGridRowHeight } from './androidVirtualLayout';
import {
    isBandcampMusicFeedSection,
    isMusicSubsection,
    resolveSectionDisplayCount,
    TRACK_ROW_HEIGHT_PX,
} from './streamingSectionModels';
import { AndroidStreamingCard, FeedTrackRow } from './StreamingSectionCards';

// Virtual list row models, flattening builder, dynamic height observer, and row renderer for AndroidStreamingSectionList.

/** 左右留白跟着触控曲库视图的 gutter 走（手机 16px、平板 28px）。 */
export const GUTTER_STYLE: React.CSSProperties = {
    paddingLeft: 'var(--android-gutter)',
    paddingRight: 'var(--android-gutter)',
};

export const VirtualTrackRow = React.memo(function VirtualTrackRow({
    sectionId,
    item,
    trackIndex,
    isActive,
    onPlaySectionSong,
}: {
    sectionId: string;
    item: StreamingSongItem;
    trackIndex: number;
    isActive: boolean;
    onPlaySectionSong: (sectionId: string, song: SongResult) => void;
}) {
    const handlePlay = useCallback((song: SongResult) => {
        onPlaySectionSong(sectionId, song);
    }, [onPlaySectionSong, sectionId]);

    return (
        <FeedTrackRow
            item={item}
            index={trackIndex}
            isActive={isActive}
            onPlay={handlePlay}
        />
    );
});

export type StreamingVirtualRow =
    | { kind: 'section-head'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'notice-signin'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'notice-loading'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'notice-error'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'notice-empty'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'status-refresh'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'status-end'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'track-row'; section: StreamingSectionBlock; item: StreamingSongItem; trackIndex: number; height: number }
    | { kind: 'card-grid-row'; section: StreamingSectionBlock; items: readonly StreamingCardItem[]; startIndex: number; gridColumns: number; showSourceBadge: boolean; height: number }
    | { kind: 'pagination-footer'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'spacer'; height: number };

/** Flattens a streaming section into virtualized notice, track, card-grid, and pagination rows. */
export const buildSectionContentVirtualRows = (
    section: StreamingSectionBlock,
    columns: number,
    gridInnerWidth: number,
    showSourceBadge: boolean,
    measuredCardRowHeight?: number,
): StreamingVirtualRow[] => {
    const rows: StreamingVirtualRow[] = [];
    if (section.needsSignIn) {
        rows.push({ kind: 'notice-signin', section, height: 184, measureKey: `${section.id}:notice-signin` });
        return rows;
    }
    if (section.isLoading && section.items.length === 0) {
        rows.push({ kind: 'notice-loading', section, height: 80, measureKey: `${section.id}:notice-loading` });
        return rows;
    }
    const hasFailure = section.error;
    if (hasFailure && section.items.length === 0) {
        rows.push({ kind: 'notice-error', section, height: 104, measureKey: `${section.id}:notice-error:empty` });
        return rows;
    }
    const songs = section.songs ?? [];
    const hasSongs = songs.length > 0;
    if (section.items.length === 0 && !hasSongs) {
        rows.push({ kind: 'notice-empty', section, height: 80, measureKey: `${section.id}:notice-empty` });
        return rows;
    }
    if (hasFailure) {
        rows.push({ kind: 'notice-error', section, height: 104, measureKey: `${section.id}:notice-error:inline` });
    }
    if (section.refreshNotice && !hasFailure) {
        rows.push({
            kind: 'status-refresh',
            section,
            height: 34,
            measureKey: `${section.id}:status-refresh:${section.refreshNotice}`,
        });
    }
    if (hasSongs) {
        for (let i = 0; i < songs.length; i += 1) {
            rows.push({
                kind: 'track-row',
                section,
                item: songs[i],
                trackIndex: i,
                height: TRACK_ROW_HEIGHT_PX,
            });
        }
        if (section.hasMore || section.moreCursor || section.moreError) {
            rows.push({
                kind: 'pagination-footer',
                section,
                height: section.moreError ? 104 : 56,
                measureKey: `${section.id}:pagination-footer:${section.moreError ? 'error' : 'more'}`,
            });
        } else if (section.reachedEnd && !hasFailure) {
            rows.push({ kind: 'status-end', section, height: 34, measureKey: `${section.id}:status-end` });
        }
    }
    if (section.items.length > 0) {
        const gridColumns = isBandcampMusicFeedSection(section) ? Math.min(columns, 5) : columns;
        const cardRowHeight = measuredCardRowHeight ?? computeGalleryGridRowHeight(gridInnerWidth, gridColumns);
        const chunks = chunkItemsIntoRows(section.items, gridColumns);
        for (let rowIdx = 0; rowIdx < chunks.length; rowIdx += 1) {
            rows.push({
                kind: 'card-grid-row',
                section,
                items: chunks[rowIdx],
                startIndex: rowIdx * gridColumns,
                gridColumns,
                showSourceBadge,
                height: cardRowHeight,
            });
        }
        if (!hasSongs) {
            if (section.hasMore || section.moreCursor || section.moreError) {
                rows.push({
                    kind: 'pagination-footer',
                    section,
                    height: section.moreError ? 104 : 56,
                    measureKey: `${section.id}:pagination-footer:${section.moreError ? 'error' : 'more'}`,
                });
            } else if (section.reachedEnd && !hasFailure) {
                rows.push({ kind: 'status-end', section, height: 34, measureKey: `${section.id}:status-end` });
            }
        }
    }
    return rows;
};

/** Observes the natural rendered height of a single variable-height virtual status/footer row. */
export const MeasuredVariableRow: React.FC<{
    measureKey: string;
    onMeasureRowHeight: (key: string, height: number) => void;
    className?: string;
    children: React.ReactNode;
}> = ({ measureKey, onMeasureRowHeight, className, children }) => {
    const contentRef = useRef<HTMLDivElement | null>(null);

    useLayoutEffect(() => {
        const node = contentRef.current;
        if (!node) return undefined;
        const measure = () => {
            const height = Math.ceil(node.getBoundingClientRect().height);
            if (height > 0) {
                onMeasureRowHeight(measureKey, height);
            }
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [measureKey, onMeasureRowHeight]);

    return (
        <div ref={contentRef} className={className}>
            {children}
        </div>
    );
};

export interface VirtualStreamingRowProps {
    rows: readonly StreamingVirtualRow[];
    currentTrackKey: string | null;
    selectedCollection: ProviderCollection | null;
    onPlaySectionSong: (sectionId: string, song: SongResult) => void;
    onSelectCollection: (collection: ProviderCollection) => void;
    onLoadMoreSection: (section: StreamingSectionBlock) => void;
    onMeasureRowHeight: (key: string, height: number) => void;
    renderSectionHead: (section: StreamingSectionBlock, options?: { viewAll?: boolean }) => React.ReactNode;
    onTriggerWebLogin: (providerId: OnlineProviderId) => void;
    onTriggerQrLogin: (providerId: OnlineProviderId, anchor?: HTMLElement | null) => void;
    onTriggerCookieLogin: (providerId: OnlineProviderId) => void;
    onRefresh: () => void;
    onRefreshProvider?: (providerId: OnlineProviderId) => void;
}

/** Dispatches each flattened StreamingVirtualRow entry to its corresponding DOM row. */
export function StreamingVirtualListRow({
    index,
    style,
    rows,
    currentTrackKey,
    selectedCollection,
    onPlaySectionSong,
    onSelectCollection,
    onLoadMoreSection,
    onMeasureRowHeight,
    renderSectionHead,
    onTriggerWebLogin,
    onTriggerQrLogin,
    onTriggerCookieLogin,
    onRefresh,
    onRefreshProvider,
}: RowComponentProps<VirtualStreamingRowProps>) {
    const { t } = useTranslation();
    if (index < 0 || index >= rows.length) return <div style={style} />;
    const row = rows[index];

    const rowStyle: React.CSSProperties = {
        ...style,
        ...GUTTER_STYLE,
        boxSizing: 'border-box',
    };

    switch (row.kind) {
        case 'spacer':
            return <div style={style} aria-hidden="true" />;

        case 'section-head':
            return (
                <div
                    style={rowStyle}
                    data-testid={`android-source-section-${row.section.providerId}`}
                    data-section-id={row.section.id}
                >
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="pb-3.5"
                    >
                        {renderSectionHead(row.section)}
                    </MeasuredVariableRow>
                </div>
            );

        case 'notice-signin': {
            const usesWebLogin = (() => {
                try {
                    return omni.confirmsLoginInBrowser(row.section.providerId);
                } catch {
                    return false;
                }
            })();
            const hasCookieForm = Boolean(omni.getLoginForm(row.section.providerId));
            return (
                <div style={rowStyle}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div className="android-notice">
                            <div className="android-notice-title">
                                {t('android.streaming.sectionSignInTitle', { provider: row.section.providerLabel })}
                            </div>
                            <p className="android-body-text mt-1">
                                {t('android.streaming.sectionSignInHint', { provider: row.section.providerLabel })}
                            </p>
                            <div className="android-notice-actions">
                                {usesWebLogin ? (
                                    <button
                                        type="button"
                                        data-testid={`android-signin-web-${row.section.providerId}`}
                                        onClick={() => onTriggerWebLogin(row.section.providerId)}
                                        className="android-chrome-button is-primary"
                                    >
                                        <Globe size={16} />
                                        <span>{t('android.actions.webLogin')}</span>
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        data-testid="android-qr-login-btn"
                                        onClick={event => onTriggerQrLogin(row.section.providerId, event.currentTarget)}
                                        className="android-chrome-button is-primary"
                                    >
                                        <QrCode size={16} />
                                        <span>{t('android.actions.qrLogin')}</span>
                                    </button>
                                )}
                                {(hasCookieForm || !usesWebLogin) && (
                                    <button
                                        type="button"
                                        data-testid={`android-signin-cookie-${row.section.providerId}`}
                                        onClick={() => onTriggerCookieLogin(row.section.providerId)}
                                        className="android-chrome-button"
                                    >
                                        <KeyRound size={16} />
                                        <span>{t('android.actions.cookieLogin')}</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    </MeasuredVariableRow>
                </div>
            );
        }

        case 'notice-loading':
            return (
                <div style={rowStyle}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div className="android-notice android-body-text flex items-center gap-2.5">
                            <Loader2 size={18} className="animate-spin" />
                            <span>{t('android.meta.loadingTracks')}</span>
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'notice-error':
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div role="alert" className="android-notice android-body-text flex items-center justify-between gap-3">
                            <span>{t('android.meta.loadFailed')}</span>
                            <button
                                type="button"
                                onClick={() => {
                                    if (isBandcampMusicFeedSection(row.section)) void retryMusicFeed();
                                    else if (onRefreshProvider && isMusicSubsection(row.section)) onRefreshProvider(row.section.providerId);
                                    else onRefresh();
                                }}
                                className="android-chrome-button"
                            >
                                <RefreshCw size={14} />
                                <span>{t('android.actions.retry')}</span>
                            </button>
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'notice-empty':
            return (
                <div style={rowStyle}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div className="android-notice android-body-text">
                            {t('android.streaming.sectionEmpty', { provider: row.section.providerLabel })}
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'status-refresh':
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="flex items-center py-1"
                    >
                        <div role="status" data-testid="android-feed-refresh-notice" className="android-body-text">
                            {t(`android.streaming.refresh${row.section.refreshNotice === 'new' ? 'New' : 'Unchanged'}`)}
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'status-end': {
            const endMessageKey = isBandcampMusicFeedSection(row.section)
                ? 'android.streaming.batch.end'
                : 'android.streaming.exploreEnd';
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="flex items-center py-1"
                    >
                        <div role="status" className="android-body-text">{t(endMessageKey)}</div>
                    </MeasuredVariableRow>
                </div>
            );
        }

        case 'track-row': {
            const isActive = currentTrackKey !== null && getPlaybackSongKey(row.item.song) === currentTrackKey;
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <VirtualTrackRow
                        sectionId={row.section.id}
                        item={row.item}
                        trackIndex={row.trackIndex}
                        isActive={isActive}
                        onPlaySectionSong={onPlaySectionSong}
                    />
                </div>
            );
        }

        case 'card-grid-row':
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <div
                        className="android-gallery-grid"
                        style={{ gridTemplateColumns: `repeat(${row.gridColumns}, minmax(0, 1fr))` }}
                    >
                        {row.items.map((item, colIdx) => {
                            const isSelected = selectedCollection !== null
                                && selectedCollection.id === item.collection.id
                                && selectedCollection.type === item.collection.type
                                && selectedCollection.providerId === item.providerId;
                            return (
                                <AndroidStreamingCard
                                    key={`${item.providerId}:${item.collection.type}:${item.collection.id}:${row.startIndex + colIdx}`}
                                    item={item}
                                    isSelected={isSelected}
                                    showSourceBadge={row.showSourceBadge}
                                    onSelect={onSelectCollection}
                                />
                            );
                        })}
                    </div>
                </div>
            );

        case 'pagination-footer': {
            const hasMore = Boolean(row.section.hasMore || row.section.moreCursor) && !row.section.moreError;
            if (!hasMore) {
                return row.section.moreError ? (
                    <div style={rowStyle} data-section-id={row.section.id}>
                        <MeasuredVariableRow
                            measureKey={row.measureKey}
                            onMeasureRowHeight={onMeasureRowHeight}
                            className="py-1.5"
                        >
                            <div role="alert" className="android-notice android-body-text flex items-center justify-between gap-3">
                                <span>{t('android.meta.loadFailed')}</span>
                                <button
                                    type="button"
                                    data-testid="android-feed-more-retry-btn"
                                    onClick={() => {
                                        if (isBandcampMusicFeedSection(row.section)) {
                                            void retryMusicFeed();
                                        } else {
                                            onLoadMoreSection(row.section);
                                        }
                                    }}
                                    className="android-chrome-button"
                                >
                                    <RefreshCw size={14} />
                                    <span>{t('android.actions.retry')}</span>
                                </button>
                            </div>
                        </MeasuredVariableRow>
                    </div>
                ) : <div style={style} />;
            }
            const displayTotal = resolveSectionDisplayCount(row.section);
            const loadedCount = row.section.items.length;
            const buttonLabel = displayTotal > loadedCount
                ? t('android.streaming.loadMoreProgress', { loaded: loadedCount, total: displayTotal })
                : t('android.streaming.loadMore');
            return (
                /* 主人已定稿 2A，禁止改版：通栏细线文字收口行 */
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="w-full py-1.5"
                    >
                        <button
                            type="button"
                            data-testid="android-load-more-btn"
                            data-section-id={row.section.id}
                            disabled={row.section.isLoadingMore}
                            onClick={() => onLoadMoreSection(row.section)}
                            className="android-load-more-rule tabular-nums"
                        >
                            <span className="android-load-more-rule-label">
                                {row.section.isLoadingMore && <Loader2 size={14} className="animate-spin" />}
                                <span>{buttonLabel}</span>
                            </span>
                        </button>
                    </MeasuredVariableRow>
                </div>
            );
        }
    }
}
