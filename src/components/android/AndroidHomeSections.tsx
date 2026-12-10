import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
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

    const toCollection = (playlist: FoliaPlaylistSummary): ProviderCollection => {
        const localFallbackCover = playlist.coverLocalSongIds
            ?.map(id => localCoverMap.get(id))
            .find(Boolean);
        const coverUrl = playlist.coverUrl || localFallbackCover;
        return {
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
    };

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
            <div className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <p className="android-body-text max-w-xl">
                    {t('android.folia.hint')}
                </p>
                <button
                    type="button"
                    data-testid="android-folia-create-btn"
                    onClick={() => setCreating(prev => !prev)}
                    className="android-chrome-button is-primary"
                >
                    <Plus size={16} />
                    <span>{t('android.folia.newPlaylist')}</span>
                </button>
            </div>

            {creating && (
                <form
                    onSubmit={event => { void handleCreate(event); }}
                    className="mb-6 flex flex-wrap items-center gap-3"
                >
                    <input
                        type="text"
                        value={newName}
                        onChange={event => setNewName(event.target.value)}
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
                <div className="android-body-text flex flex-col items-center justify-center gap-3 py-20 text-center">
                    <Library size={30} className="opacity-40" />
                    <span>{t('android.folia.empty')}</span>
                </div>
            ) : (
                <div
                    className="android-gallery-grid"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                    {playlists.map(playlist => {
                        const col = toCollection(playlist);
                        const isSelected = selectedCollection?.id === col.id && selectedCollection?.type === 'folia_playlist';
                        return (
                            <AndroidGalleryCard
                                key={playlist.id}
                                testId="android-folia-playlist-card"
                                title={col.name}
                                {...(col.coverUrl ? { coverUrl: col.coverUrl } : {})}
                                eyebrowLabel={playlist.isFavorite
                                    ? t('android.folia.favoritesBadge')
                                    : t('android.folia.crossSourceBadge')}
                                countLabel={t('android.meta.tracksCount', { count: playlist.entryCount })}
                                {...(col.description ? { subtitle: col.description } : {})}
                                isSelected={isSelected}
                                fallbackIcon={playlist.isFavorite ? <Heart size={36} /> : <Library size={34} />}
                                onSelect={() => onSelectCollection(col)}
                            />
                        );
                    })}
                </div>
            )}
        </div>
    );
};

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

    return (
        <div
            data-testid="android-local-view"
            className="android-scroll flex-1 overflow-y-auto pt-1"
            style={{
                paddingLeft: 'var(--android-gutter)',
                paddingRight: 'var(--android-gutter)',
                paddingBottom: computeStreamingBottomPadding({ hasMiniPlayer, useLeftRail }),
            }}
        >
            <div className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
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

            {localCards.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-4 py-20 text-center">
                    <Music2 size={30} className="opacity-40" />
                    <h2 className="mt-4 text-lg font-bold tracking-tight sm:text-xl">
                        {t('android.local.emptyTitle')}
                    </h2>
                    <p className="android-body-text mt-1.5 max-w-md">
                        {t('android.local.emptyHint')}
                    </p>
                </div>
            ) : (
                <div
                    className="android-gallery-grid"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                    {localCards.map(col => {
                        const isSelected = selectedCollection?.id === col.id && selectedCollection?.type === col.type;
                        const subtitle = col.artists?.map(a => a.name).filter(Boolean).join(', ') || col.description || '';
                        return (
                            <AndroidGalleryCard
                                key={col.id}
                                testId="android-local-card"
                                title={col.name}
                                {...(col.coverUrl ? { coverUrl: col.coverUrl } : {})}
                                eyebrowLabel={col.type === 'local_all' ? t('android.nav.local') : t('android.badges.album')}
                                {...(col.trackCount !== undefined
                                    ? { countLabel: t('android.meta.tracksCount', { count: col.trackCount }) }
                                    : {})}
                                {...(subtitle ? { subtitle } : {})}
                                isSelected={isSelected}
                                fallbackIcon={col.type === 'local_all' ? <Music2 size={34} /> : <Disc3 size={34} />}
                                onSelect={() => onSelectCollection(col)}
                            />
                        );
                    })}
                </div>
            )}
        </div>
    );
};
