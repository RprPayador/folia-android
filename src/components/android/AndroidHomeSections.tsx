import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { List, type RowComponentProps } from 'react-window';
import {
    Disc3,
    FolderOpen,
    Heart,
    Library,
    Music2,
    Plus,
    RefreshCw,
} from 'lucide-react';
import type { LocalSong } from '../../types';
import type { FoliaPlaylistSummary } from '../../types/foliaPlaylist';
import type { ProviderCollection } from '../../types/onlineMusic';
import { createFoliaPlaylist } from '../../services/foliaPlaylist/foliaPlaylistService';
import { AndroidGalleryCard } from './AndroidGalleryCard';
import { computeStreamingBottomPadding } from './AndroidStreamingSectionList';
import {
    chunkItemsIntoRows,
    computeGalleryGridGutter,
    computeStreamingBottomPaddingPx,
    useElementContentWidth,
    useMeasuredGalleryRowStride,
    useSafeAreaBottomPx,
} from './androidVirtualLayout';

const HEART_FALLBACK_ICON = <Heart size={36} />;
const LIBRARY_FALLBACK_ICON = <Library size={34} />;
const MUSIC_FALLBACK_ICON = <Music2 size={34} />;
const DISC_FALLBACK_ICON = <Disc3 size={34} />;

const GUTTER_STYLE: React.CSSProperties = {
    paddingLeft: 'var(--android-gutter)',
    paddingRight: 'var(--android-gutter)',
};

const DEFAULT_INTRO_ROW_HEIGHT = 96;

export {
    AndroidStreamingSectionList,
    computeStreamingBottomPadding,
    formatProviderAccordionHeading,
    formatStreamingSectionHeading,
    formatStreamingSubSectionTitle,
    groupStreamingSectionsByProvider,
    resolveAccordionExpandedId,
    resolveExpandedCarouselSection,
    resolveSectionDisplayCount,
    resolveStreamingProviderAvatarSrc,
    toggleAccordionSectionId,
    type StreamingProviderAccordionGroup,
} from './AndroidStreamingSectionList';

// Modular content views for the redesigned Android home shell: Folia cross-source playlists and Local library (Streaming sections live in AndroidStreamingSectionList.tsx).
// 两个视图都用画廊卡片（AndroidGalleryCard）：方正封面 + 封面下的眉题 / 标题 / 副信息，没有圆角盒子，颜色全部取自 .android-touch-home 的主题变量。

interface FoliaPlaylistCardProps {
    collection: ProviderCollection;
    isFavorite: boolean;
    eyebrowLabel: string;
    countLabel: string;
    isSelected: boolean;
    onSelectCollection: (collection: ProviderCollection) => void;
}

const FoliaPlaylistCard = React.memo(function FoliaPlaylistCard({
    collection,
    isFavorite,
    eyebrowLabel,
    countLabel,
    isSelected,
    onSelectCollection,
}: FoliaPlaylistCardProps) {
    const handleSelect = useCallback(() => {
        onSelectCollection(collection);
    }, [collection, onSelectCollection]);

    return (
        <AndroidGalleryCard
            testId="android-folia-playlist-card"
            title={collection.name}
            {...(collection.coverUrl ? { coverUrl: collection.coverUrl } : {})}
            eyebrowLabel={eyebrowLabel}
            countLabel={countLabel}
            {...(collection.description ? { subtitle: collection.description } : {})}
            isSelected={isSelected}
            fallbackIcon={isFavorite ? HEART_FALLBACK_ICON : LIBRARY_FALLBACK_ICON}
            onSelect={handleSelect}
        />
    );
});

interface AndroidFoliaPlaylistsViewProps {
    playlists: readonly FoliaPlaylistSummary[];
    localSongs: readonly LocalSong[];
    columns: number;
    selectedCollection: ProviderCollection | null;
    hasMiniPlayer: boolean;
    useLeftRail: boolean;
    onSelectCollection: (collection: ProviderCollection) => void;
    onRefreshPlaylists: () => Promise<void> | void;
}

export const AndroidFoliaPlaylistsView: React.FC<AndroidFoliaPlaylistsViewProps> = ({
    playlists,
    localSongs,
    columns,
    selectedCollection,
    hasMiniPlayer,
    useLeftRail,
    onSelectCollection,
    onRefreshPlaylists,
}) => {
    const { t } = useTranslation();
    const createFormId = useId();
    const [creating, setCreating] = useState(false);
    const [newName, setNewName] = useState('');
    const [submitting, setSubmitting] = useState(false);

    const localCoverMap = useMemo(() => {
        const map = new Map<string, string>();
        for (const song of localSongs) {
            const cover = song.onlineMetadata?.coverUrl;
            if (cover) map.set(song.id, cover);
        }
        return map;
    }, [localSongs]);

    const handleCreate = async (event: React.FormEvent) => {
        event.preventDefault();
        const trimmed = newName.trim();
        if (!trimmed || submitting) return;
        setSubmitting(true);
        try {
            await createFoliaPlaylist(trimmed);
            setNewName('');
            setCreating(false);
            await onRefreshPlaylists();
        } catch (error) {
            console.warn('[AndroidFolia] Failed to create Folia playlist', error);
        } finally {
            setSubmitting(false);
        }
    };

    const playlistCards = useMemo(() => playlists.map(playlist => {
        const localFallbackCover = playlist.coverLocalSongIds
            ?.map(id => localCoverMap.get(id))
            .find(Boolean);
        const coverUrl = playlist.coverUrl || localFallbackCover;
        const collection: ProviderCollection = {
            id: playlist.id,
            providerId: 'folia',
            type: 'folia_playlist',
            name: playlist.isFavorite ? t('android.folia.favoritesTitle') : playlist.name,
            ...(coverUrl ? { coverUrl } : {}),
            trackCount: playlist.entryCount,
            description: playlist.origin?.name
                ? t('android.folia.originLabel', { name: playlist.origin.name })
                : t('android.folia.crossSourceDesc'),
        };
        return {
            playlist,
            collection,
            eyebrowLabel: playlist.isFavorite
                ? t('android.folia.favoritesBadge')
                : t('android.folia.crossSourceBadge'),
            countLabel: t('android.meta.tracksCount', { count: playlist.entryCount }),
        };
    }), [localCoverMap, playlists, t]);

    return (
        <div
            data-testid="android-folia-view"
            className="android-scroll flex-1 overflow-y-auto pt-1"
            style={{
                paddingLeft: 'var(--android-gutter)',
                paddingRight: 'var(--android-gutter)',
                paddingBottom: computeStreamingBottomPadding({ hasMiniPlayer, useLeftRail }),
            }}
        >
            <div className="android-library-intro">
                <p className="android-body-text max-w-xl">
                    {t('android.folia.hint')}
                </p>
                <button
                    type="button"
                    data-testid="android-folia-create-btn"
                    aria-expanded={creating}
                    aria-controls={createFormId}
                    onClick={() => setCreating(prev => !prev)}
                    className="android-chrome-button is-primary"
                >
                    <Plus size={16} />
                    <span>{t('android.folia.newPlaylist')}</span>
                </button>
            </div>

            {creating && (
                <form
                    id={createFormId}
                    onSubmit={event => { void handleCreate(event); }}
                    className="mb-6 flex flex-wrap items-center gap-3"
                >
                    <input
                        type="text"
                        value={newName}
                        onChange={event => setNewName(event.target.value)}
                        aria-label={t('android.folia.newPlaylistPlaceholder')}
                        placeholder={t('android.folia.newPlaylistPlaceholder')}
                        className="android-underline-input"
                    />
                    <button
                        type="submit"
                        disabled={!newName.trim() || submitting}
                        className="android-chrome-button is-primary"
                    >
                        {t('android.folia.createConfirm')}
                    </button>
                </form>
            )}

            {playlists.length === 0 ? (
                <div className="android-library-empty android-body-text flex flex-col items-center justify-center gap-3 text-center">
                    <Library size={30} className="opacity-40" />
                    <span>{t('android.folia.empty')}</span>
                </div>
            ) : (
                <div
                    className="android-gallery-grid"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                    {playlistCards.map(({ playlist, collection, eyebrowLabel, countLabel }) => {
                        const isSelected = selectedCollection !== null
                            && selectedCollection.id === collection.id
                            && selectedCollection.type === 'folia_playlist';
                        return (
                            <FoliaPlaylistCard
                                key={playlist.id}
                                collection={collection}
                                isFavorite={Boolean(playlist.isFavorite)}
                                eyebrowLabel={eyebrowLabel}
                                countLabel={countLabel}
                                isSelected={isSelected}
                                onSelectCollection={onSelectCollection}
                            />
                        );
                    })}
                </div>
            )}
        </div>
    );
};

interface LocalLibraryCardProps {
    collection: ProviderCollection;
    eyebrowLabel: string;
    countLabel?: string;
    subtitle?: string;
    isSelected: boolean;
    onSelectCollection: (collection: ProviderCollection) => void;
}

const LocalLibraryCard = React.memo(function LocalLibraryCard({
    collection,
    eyebrowLabel,
    countLabel,
    subtitle,
    isSelected,
    onSelectCollection,
}: LocalLibraryCardProps) {
    const handleSelect = useCallback(() => {
        onSelectCollection(collection);
    }, [collection, onSelectCollection]);

    return (
        <AndroidGalleryCard
            testId="android-local-card"
            title={collection.name}
            {...(collection.coverUrl ? { coverUrl: collection.coverUrl } : {})}
            eyebrowLabel={eyebrowLabel}
            {...(countLabel ? { countLabel } : {})}
            {...(subtitle ? { subtitle } : {})}
            isSelected={isSelected}
            fallbackIcon={collection.type === 'local_all' ? MUSIC_FALLBACK_ICON : DISC_FALLBACK_ICON}
            onSelect={handleSelect}
        />
    );
});

interface LocalLibraryRowProps {
    cardRows: readonly (readonly ProviderCollection[])[];
    columns: number;
    selectedCollectionId: ProviderCollection['id'] | null;
    selectedCollectionType: ProviderCollection['type'] | null;
    localSongCount: number;
    isBusy: boolean;
    localNavLabel: string;
    albumBadgeLabel: string;
    onSelectCollection: (collection: ProviderCollection) => void;
    onImportFolder: () => void;
    onRescanFolders: () => void;
    onIntroHeightChange: (height: number) => void;
}

const LocalLibraryIntroRow: React.FC<{
    localSongCount: number;
    isBusy: boolean;
    onImportFolder: () => void;
    onRescanFolders: () => void;
    onHeightChange: (height: number) => void;
}> = ({ localSongCount, isBusy, onImportFolder, onRescanFolders, onHeightChange }) => {
    const { t } = useTranslation();
    const introRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        const node = introRef.current;
        if (!node) return;
        const measure = () => {
            const rect = node.getBoundingClientRect();
            // Include the vertical margin-block (14px top + 20px bottom = 34px) around .android-library-intro.
            const total = Math.ceil(rect.height + 34);
            if (total > 34) onHeightChange(total);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [onHeightChange]);

    return (
        <div ref={introRef} className="android-library-intro">
            <p className="android-body-text">
                {t('android.local.summary', { count: localSongCount })}
            </p>
            <div className="flex flex-wrap items-center gap-1">
                <button
                    type="button"
                    data-testid="android-local-import-btn"
                    disabled={isBusy}
                    onClick={onImportFolder}
                    className="android-chrome-button is-primary"
                >
                    <FolderOpen size={15} />
                    <span>{t('android.local.importFolder')}</span>
                </button>
                <button
                    type="button"
                    data-testid="android-local-rescan-btn"
                    disabled={isBusy}
                    onClick={onRescanFolders}
                    className="android-chrome-button"
                >
                    <RefreshCw size={15} className={isBusy ? 'animate-spin' : ''} />
                    <span>{t('android.local.rescan')}</span>
                </button>
            </div>
        </div>
    );
};

function LocalLibraryListRow({
    index,
    style,
    cardRows,
    columns,
    selectedCollectionId,
    selectedCollectionType,
    localSongCount,
    isBusy,
    localNavLabel,
    albumBadgeLabel,
    onSelectCollection,
    onImportFolder,
    onRescanFolders,
    onIntroHeightChange,
}: RowComponentProps<LocalLibraryRowProps>) {
    const { t } = useTranslation();

    if (index === 0) {
        return (
            <div style={{ ...style, ...GUTTER_STYLE, boxSizing: 'border-box' }}>
                <LocalLibraryIntroRow
                    localSongCount={localSongCount}
                    isBusy={isBusy}
                    onImportFolder={onImportFolder}
                    onRescanFolders={onRescanFolders}
                    onHeightChange={onIntroHeightChange}
                />
            </div>
        );
    }

    const rowIdx = index - 1;
    if (rowIdx >= cardRows.length) {
        return <div style={style} aria-hidden="true" />;
    }

    const rowItems = cardRows[rowIdx];
    return (
        <div style={{ ...style, ...GUTTER_STYLE, boxSizing: 'border-box' }}>
            <div
                className="android-gallery-grid"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
            >
                {rowItems.map(col => {
                    const isSelected = selectedCollectionId === col.id && selectedCollectionType === col.type;
                    const subtitle = col.artists?.map(a => a.name).filter(Boolean).join(', ') || col.description || '';
                    return (
                        <LocalLibraryCard
                            key={col.id}
                            collection={col}
                            eyebrowLabel={col.type === 'local_all' ? localNavLabel : albumBadgeLabel}
                            {...(col.trackCount !== undefined
                                ? { countLabel: t('android.meta.tracksCount', { count: col.trackCount }) }
                                : {})}
                            {...(subtitle ? { subtitle } : {})}
                            isSelected={isSelected}
                            onSelectCollection={onSelectCollection}
                        />
                    );
                })}
            </div>
        </div>
    );
}

interface AndroidLocalLibraryViewProps {
    localSongs: readonly LocalSong[];
    columns: number;
    selectedCollection: ProviderCollection | null;
    isBusy: boolean;
    hasMiniPlayer: boolean;
    useLeftRail: boolean;
    onSelectCollection: (collection: ProviderCollection) => void;
    onImportFolder: () => void;
    onRescanFolders: () => void;
}

export const AndroidLocalLibraryView: React.FC<AndroidLocalLibraryViewProps> = ({
    localSongs,
    columns,
    selectedCollection,
    isBusy,
    hasMiniPlayer,
    useLeftRail,
    onSelectCollection,
    onImportFolder,
    onRescanFolders,
}) => {
    const { t } = useTranslation();

    const localCards = useMemo<ProviderCollection[]>(() => {
        if (localSongs.length === 0) return [];
        const allCover = localSongs.map(song => song.onlineMetadata?.coverUrl).find(Boolean);
        const allSongsCard: ProviderCollection = {
            id: 'local_all_songs',
            providerId: 'local',
            type: 'local_all',
            name: t('android.local.allSongs'),
            ...(allCover ? { coverUrl: allCover } : {}),
            trackCount: localSongs.length,
            description: t('android.local.allSongsDesc'),
        };

        const albumMap = new Map<string, { artist: string; coverUrl?: string; count: number }>();
        for (const song of localSongs) {
            const rawAlbum = (song.onlineMetadata?.album?.name || song.importedMetadata.albumName || '').trim();
            const albumName = rawAlbum || t('android.local.unknownAlbum');
            const songCover = song.onlineMetadata?.coverUrl;
            const songArtist = song.onlineMetadata?.artists.map(a => a.name).filter(Boolean).join(', ')
                || song.importedMetadata.artistNames.filter(Boolean).join(', ')
                || t('player.unknownArtist');
            const existing = albumMap.get(albumName);
            if (existing) {
                existing.count += 1;
                if (!existing.coverUrl && songCover) existing.coverUrl = songCover;
            } else {
                albumMap.set(albumName, {
                    artist: songArtist,
                    coverUrl: songCover,
                    count: 1,
                });
            }
        }

        const albumCards: ProviderCollection[] = Array.from(albumMap.entries()).map(([albumName, info]) => ({
            id: `local_album:${albumName}`,
            providerId: 'local',
            type: 'local_album',
            name: albumName,
            ...(info.coverUrl ? { coverUrl: info.coverUrl } : {}),
            trackCount: info.count,
            artists: [{ id: '', name: info.artist }],
            providerData: {
                localAlbumName: albumName === t('android.local.unknownAlbum') ? '' : albumName,
            },
        }));

        return [allSongsCard, ...albumCards];
    }, [localSongs, t]);

    const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
    const contentWidth = useElementContentWidth(containerEl);
    const [introHeight, setIntroHeight] = useState(DEFAULT_INTRO_ROW_HEIGHT);
    const [renderedRangeKey, setRenderedRangeKey] = useState('0:0');

    const cardRows = useMemo(
        () => chunkItemsIntoRows(localCards, columns),
        [columns, localCards],
    );

    const gridInnerWidth = useMemo(() => {
        const gutter = computeGalleryGridGutter();
        return Math.max(120, Math.round(contentWidth - gutter * 2));
    }, [contentWidth]);

    const { rowStride: cardRowHeight } = useMeasuredGalleryRowStride(
        containerEl,
        gridInnerWidth,
        columns,
        `${localCards.length}:${renderedRangeKey}`,
    );

    const handleRowsRendered = useCallback((visibleRows: { startIndex: number; stopIndex: number }) => {
        const nextKey = `${visibleRows.startIndex}:${visibleRows.stopIndex}`;
        setRenderedRangeKey(prev => (prev === nextKey ? prev : nextKey));
    }, []);

    const safeBottomPx = useSafeAreaBottomPx();
    const bottomSpacerHeight = computeStreamingBottomPaddingPx({ hasMiniPlayer, useLeftRail, safeBottomPx });

    const handleIntroHeightChange = useCallback((height: number) => {
        setIntroHeight(prev => (Math.abs(prev - height) <= 1 ? prev : height));
    }, []);

    const getRowHeight = useCallback((index: number) => {
        if (index === 0) return introHeight;
        if (index > cardRows.length) return bottomSpacerHeight;
        return cardRowHeight;
    }, [bottomSpacerHeight, cardRowHeight, cardRows.length, introHeight]);

    const localNavLabel = t('android.nav.local');
    const albumBadgeLabel = t('android.badges.album');

    const rowProps = useMemo<LocalLibraryRowProps>(() => ({
        cardRows,
        columns,
        selectedCollectionId: selectedCollection?.id ?? null,
        selectedCollectionType: selectedCollection?.type ?? null,
        localSongCount: localSongs.length,
        isBusy,
        localNavLabel,
        albumBadgeLabel,
        onSelectCollection,
        onImportFolder,
        onRescanFolders,
        onIntroHeightChange: handleIntroHeightChange,
    }), [
        albumBadgeLabel,
        cardRows,
        columns,
        handleIntroHeightChange,
        isBusy,
        localNavLabel,
        localSongs.length,
        onImportFolder,
        onRescanFolders,
        onSelectCollection,
        selectedCollection?.id,
        selectedCollection?.type,
    ]);

    if (localCards.length === 0) {
        return (
            <div
                ref={setContainerEl}
                data-testid="android-local-view"
                className="android-scroll flex-1 overflow-y-auto pt-1"
                style={{
                    ...GUTTER_STYLE,
                    paddingBottom: computeStreamingBottomPadding({ hasMiniPlayer, useLeftRail }),
                }}
            >
                <div className="android-library-intro">
                    <p className="android-body-text">
                        {t('android.local.summary', { count: localSongs.length })}
                    </p>
                    <div className="flex flex-wrap items-center gap-1">
                        <button
                            type="button"
                            data-testid="android-local-import-btn"
                            disabled={isBusy}
                            onClick={onImportFolder}
                            className="android-chrome-button is-primary"
                        >
                            <FolderOpen size={15} />
                            <span>{t('android.local.importFolder')}</span>
                        </button>
                        <button
                            type="button"
                            data-testid="android-local-rescan-btn"
                            disabled={isBusy}
                            onClick={onRescanFolders}
                            className="android-chrome-button"
                        >
                            <RefreshCw size={15} className={isBusy ? 'animate-spin' : ''} />
                            <span>{t('android.local.rescan')}</span>
                        </button>
                    </div>
                </div>
                <div className="android-library-empty flex flex-col items-center justify-center px-4 text-center">
                    <Music2 size={30} className="opacity-40" />
                    <h2 className="mt-4 text-lg font-bold tracking-tight sm:text-xl">
                        {t('android.local.emptyTitle')}
                    </h2>
                    <p className="android-body-text mt-1.5 max-w-md">
                        {t('android.local.emptyHint')}
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div
            ref={setContainerEl}
            data-testid="android-local-view"
            className="android-scroll relative min-h-0 flex-1 !overflow-hidden pt-1"
        >
            <List
                className="android-scroll"
                rowCount={cardRows.length + 2}
                rowHeight={getRowHeight}
                rowComponent={LocalLibraryListRow}
                rowProps={rowProps}
                overscanCount={4}
                defaultHeight={680}
                onRowsRendered={handleRowsRendered}
                style={{ height: '100%', width: '100%' }}
            />
        </div>
    );
};
