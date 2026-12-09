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
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { type AndroidSectionThemeTokens } from './AndroidStreamingSectionList';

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

type ThemeTokens = AndroidSectionThemeTokens;

const CARD_COVER_PX = 256;

interface AndroidFoliaPlaylistsViewProps {
    playlists: readonly FoliaPlaylistSummary[];
    localSongs: readonly LocalSong[];
    columns: number;
    selectedCollection: ProviderCollection | null;
    theme: ThemeTokens;
    onSelectCollection: (collection: ProviderCollection) => void;
    onRefreshPlaylists: () => Promise<void> | void;
}

export const AndroidFoliaPlaylistsView: React.FC<AndroidFoliaPlaylistsViewProps> = ({
    playlists,
    localSongs,
    columns,
    selectedCollection,
    theme,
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
            className="android-scroll flex-1 overflow-y-auto px-4 pb-36 pt-1 sm:px-7"
        >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className={`text-xs sm:text-sm ${theme.subtleText}`}>
                    {t('android.folia.hint')}
                </p>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        data-testid="android-folia-create-btn"
                        onClick={() => setCreating(prev => !prev)}
                        className={`android-touch-target inline-flex items-center gap-1.5 rounded-full px-4 text-xs font-semibold sm:text-sm ${theme.primaryBtnTheme}`}
                    >
                        <Plus size={16} />
                        <span>{t('android.folia.newPlaylist')}</span>
                    </button>
                </div>
            </div>

            {creating && (
                <form
                    onSubmit={event => { void handleCreate(event); }}
                    className={`mb-5 flex flex-wrap items-center gap-2.5 rounded-2xl border p-3.5 ${theme.cardTheme}`}
                >
                    <input
                        type="text"
                        value={newName}
                        onChange={event => setNewName(event.target.value)}
                        placeholder={t('android.folia.newPlaylistPlaceholder')}
                        className={`min-h-[44px] min-w-[200px] flex-1 rounded-xl border px-3.5 text-sm outline-none ${
                            theme.isDaylight
                                ? 'border-black/15 bg-white text-zinc-900'
                                : 'border-white/15 bg-black/40 text-white'
                        }`}
                    />
                    <button
                        type="submit"
                        disabled={!newName.trim() || submitting}
                        className={`android-touch-target rounded-xl px-4 text-xs font-semibold disabled:opacity-40 sm:text-sm ${theme.primaryBtnTheme}`}
                    >
                        {t('android.folia.createConfirm')}
                    </button>
                </form>
            )}

            {playlists.length === 0 ? (
                <div className={`flex flex-col items-center justify-center gap-3 py-16 text-center text-sm ${theme.subtleText}`}>
                    <Library size={30} className="opacity-40" />
                    <span>{t('android.folia.empty')}</span>
                </div>
            ) : (
                <div
                    className="grid gap-4 sm:gap-5"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                    {playlists.map(playlist => {
                        const col = toCollection(playlist);
                        const coverSrc = col.coverUrl ? getSizedCoverUrl(col.coverUrl, CARD_COVER_PX) : '';
                        const isSelected = selectedCollection?.id === col.id && selectedCollection?.type === 'folia_playlist';
                        return (
                            <button
                                key={playlist.id}
                                type="button"
                                data-testid="android-folia-playlist-card"
                                onClick={() => onSelectCollection(col)}
                                className={`android-card-item group flex flex-col overflow-hidden rounded-2xl border p-2.5 text-left transition-transform duration-120 active:scale-[0.97] ${
                                    isSelected ? theme.activeCardTheme : theme.cardTheme
                                }`}
                            >
                                <div className="relative aspect-square w-full shrink-0 overflow-hidden rounded-xl bg-white/5">
                                    {coverSrc ? (
                                        <img
                                            src={coverSrc}
                                            alt={col.name}
                                            loading="lazy"
                                            decoding="async"
                                            className="h-full w-full object-cover"
                                        />
                                    ) : (
                                        <div className="flex h-full w-full items-center justify-center opacity-40">
                                            {playlist.isFavorite ? <Heart size={36} /> : <Library size={34} />}
                                        </div>
                                    )}
                                    <span className="absolute left-2 top-2 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                                        {playlist.isFavorite ? t('android.folia.favoritesBadge') : t('android.folia.crossSourceBadge')}
                                    </span>
                                    <span className="absolute bottom-2 right-2 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                                        {t('android.meta.tracksCount', { count: playlist.entryCount })}
                                    </span>
                                </div>
                                <div className="mt-2.5 line-clamp-2 text-sm font-semibold leading-snug sm:text-[15px]">
                                    {col.name}
                                </div>
                                {col.description && (
                                    <div className={`mt-1 truncate text-xs ${theme.subtleText}`}>
                                        {col.description}
                                    </div>
                                )}
                            </button>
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
    theme: ThemeTokens;
    isBusy: boolean;
    onSelectCollection: (collection: ProviderCollection) => void;
    onImportFolder: () => void;
    onRescanFolders: () => void;
}

export const AndroidLocalLibraryView: React.FC<AndroidLocalLibraryViewProps> = ({
    localSongs,
    columns,
    selectedCollection,
    theme,
    isBusy,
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
            className="android-scroll flex-1 overflow-y-auto px-4 pb-36 pt-1 sm:px-7"
        >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className={`text-xs sm:text-sm ${theme.subtleText}`}>
                    {t('android.local.summary', { count: localSongs.length })}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        data-testid="android-local-import-btn"
                        disabled={isBusy}
                        onClick={onImportFolder}
                        className={`android-touch-target inline-flex items-center gap-1.5 rounded-full px-4 text-xs font-semibold disabled:opacity-50 sm:text-sm ${theme.primaryBtnTheme}`}
                    >
                        <FolderOpen size={15} />
                        <span>{t('android.local.importFolder')}</span>
                    </button>
                    <button
                        type="button"
                        data-testid="android-local-rescan-btn"
                        disabled={isBusy}
                        onClick={onRescanFolders}
                        className={`android-touch-target inline-flex items-center gap-1.5 rounded-full border px-4 text-xs font-semibold disabled:opacity-50 sm:text-sm ${theme.cardTheme}`}
                    >
                        <RefreshCw size={15} className={isBusy ? 'animate-spin' : ''} />
                        <span>{t('android.local.rescan')}</span>
                    </button>
                </div>
            </div>

            {localCards.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
                    <div className={`flex h-16 w-16 items-center justify-center rounded-3xl ${theme.isDaylight ? 'bg-zinc-900/8 text-zinc-900' : 'bg-white/10 text-white'}`}>
                        <Music2 size={28} />
                    </div>
                    <h2 className="mt-4 text-lg font-bold tracking-tight sm:text-xl">
                        {t('android.local.emptyTitle')}
                    </h2>
                    <p className={`mt-1.5 max-w-md text-xs leading-relaxed sm:text-sm ${theme.subtleText}`}>
                        {t('android.local.emptyHint')}
                    </p>
                </div>
            ) : (
                <div
                    className="grid gap-4 sm:gap-5"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                    {localCards.map(col => {
                        const coverSrc = col.coverUrl ? getSizedCoverUrl(col.coverUrl, CARD_COVER_PX) : '';
                        const isSelected = selectedCollection?.id === col.id && selectedCollection?.type === col.type;
                        const subtitle = col.artists?.map(a => a.name).filter(Boolean).join(', ') || col.description || '';
                        return (
                            <button
                                key={col.id}
                                type="button"
                                data-testid="android-local-card"
                                onClick={() => onSelectCollection(col)}
                                className={`android-card-item group flex flex-col overflow-hidden rounded-2xl border p-2.5 text-left transition-transform duration-120 active:scale-[0.97] ${
                                    isSelected ? theme.activeCardTheme : theme.cardTheme
                                }`}
                            >
                                <div className="relative aspect-square w-full shrink-0 overflow-hidden rounded-xl bg-white/5">
                                    {coverSrc ? (
                                        <img
                                            src={coverSrc}
                                            alt={col.name}
                                            loading="lazy"
                                            decoding="async"
                                            className="h-full w-full object-cover"
                                        />
                                    ) : (
                                        <div className="flex h-full w-full items-center justify-center opacity-35">
                                            {col.type === 'local_all' ? <Music2 size={34} /> : <Disc3 size={34} />}
                                        </div>
                                    )}
                                    <span className="absolute left-2 top-2 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                                        {col.type === 'local_all' ? t('android.nav.local') : t('android.badges.album')}
                                    </span>
                                    {col.trackCount !== undefined && (
                                        <span className="absolute bottom-2 right-2 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                                            {t('android.meta.tracksCount', { count: col.trackCount })}
                                        </span>
                                    )}
                                </div>
                                <div className="mt-2.5 line-clamp-2 text-sm font-semibold leading-snug sm:text-[15px]">
                                    {col.name}
                                </div>
                                {subtitle && (
                                    <div className={`mt-1 truncate text-xs ${theme.subtleText}`}>
                                        {subtitle}
                                    </div>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};
