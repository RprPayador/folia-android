import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    Disc3,
    FolderOpen,
    Globe,
    Heart,
    KeyRound,
    Library,
    Loader2,
    LogIn,
    Music2,
    Plus,
    QrCode,
    RefreshCw,
} from 'lucide-react';
import type { LocalSong } from '../../types';
import type { FoliaPlaylistSummary } from '../../types/foliaPlaylist';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { createFoliaPlaylist } from '../../services/foliaPlaylist/foliaPlaylistService';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import type { StreamingCardItem, StreamingSectionBlock } from './useAndroidStreamingFeeds';

// Modular content views for the redesigned Android home shell: Folia cross-source playlists, Local library, and per-source Streaming sections.

interface ThemeTokens {
    isDaylight: boolean;
    cardTheme: string;
    activeCardTheme: string;
    primaryBtnTheme: string;
    subtleText: string;
}

const CARD_COVER_PX = 256;

const resolveTypeBadgeLabel = (
    groupTag: StreamingCardItem['groupTag'],
    t: (key: string) => string,
): string | null => {
    if (groupTag === 'collection') return t('android.badges.purchased');
    if (groupTag === 'wishlist') return t('android.badges.wishlist');
    if (groupTag === 'likes') return t('android.badges.likes');
    if (groupTag === 'track') return t('android.badges.single');
    if (groupTag === 'playlist') return t('android.badges.playlist');
    if (groupTag === 'daily') return t('android.badges.daily');
    if (groupTag === 'album') return t('android.badges.album');
    return null;
};

/** Prevents duplicated source prefixes such as "Bandcamp · Bandcamp Discover". */
export const formatStreamingSectionHeading = (providerLabel: string, title: string): string => {
    const cleanLabel = providerLabel.trim();
    const cleanTitle = title.trim();
    if (!cleanTitle) return cleanLabel;
    if (!cleanLabel) return cleanTitle;
    const lowerLabel = cleanLabel.toLowerCase();
    const lowerTitle = cleanTitle.toLowerCase();
    if (lowerTitle === lowerLabel) return cleanLabel;
    if (lowerTitle.startsWith(`${lowerLabel} `)) {
        const rest = cleanTitle.slice(cleanLabel.length).trim();
        if (rest) return `${cleanLabel} · ${rest}`;
    }
    return `${cleanLabel} · ${cleanTitle}`;
};

interface StreamingCardProps {
    item: StreamingCardItem;
    isSelected: boolean;
    showSourceBadge: boolean;
    theme: ThemeTokens;
    onSelect: (collection: ProviderCollection) => void;
}

const AndroidStreamingCard = React.memo(function AndroidStreamingCard({
    item,
    isSelected,
    showSourceBadge,
    theme,
    onSelect,
}: StreamingCardProps) {
    const { t } = useTranslation();
    const { collection, providerLabel, providerMark, subtitle, groupTag } = item;
    const coverSrc = collection.coverUrl ? getSizedCoverUrl(collection.coverUrl, CARD_COVER_PX) : '';
    const tracksCountLabel = collection.trackCount !== undefined && collection.trackCount > 0
        ? t('android.meta.tracksCount', { count: collection.trackCount })
        : null;
    const typeLabel = resolveTypeBadgeLabel(groupTag, t);
    const artistLine = collection.artists?.map(artist => artist.name).filter(Boolean).join(', ') || '';
    const secondaryLine = subtitle && subtitle !== artistLine ? subtitle : artistLine;

    return (
        <button
            type="button"
            onClick={() => onSelect(collection)}
            data-testid="android-collection-card"
            data-source-id={item.providerId}
            data-collection-group={groupTag ?? 'album'}
            className={`android-card-item group flex flex-col overflow-hidden rounded-2xl border p-2.5 text-left transition-transform duration-120 active:scale-[0.97] ${
                isSelected ? theme.activeCardTheme : theme.cardTheme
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

                {showSourceBadge && (
                    <span
                        data-testid="android-card-source-badge"
                        className="absolute left-2 top-2 inline-flex max-w-[82%] items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white"
                    >
                        <span
                            className="inline-block h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: providerMark.color }}
                            aria-hidden="true"
                        />
                        <span className="truncate">{providerLabel}</span>
                    </span>
                )}

                <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-1.5">
                    {typeLabel ? (
                        <span className="rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                            {typeLabel}
                        </span>
                    ) : <span />}
                    {tracksCountLabel && (
                        <span className="rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                            {tracksCountLabel}
                        </span>
                    )}
                </div>
            </div>

            <div className="mt-2.5 line-clamp-2 text-sm font-semibold leading-snug sm:text-[15px]">
                {collection.name}
            </div>
            {artistLine && secondaryLine !== artistLine && (
                <div className={`mt-0.5 truncate text-xs font-medium ${theme.subtleText}`}>
                    {artistLine}
                </div>
            )}
            {secondaryLine && (
                <div className={`mt-1 line-clamp-2 text-xs leading-snug ${theme.subtleText}`}>
                    {secondaryLine}
                </div>
            )}
        </button>
    );
});

interface AndroidStreamingSectionListProps {
    sections: readonly StreamingSectionBlock[];
    columns: number;
    showSourceBadges: boolean;
    selectedCollection: ProviderCollection | null;
    theme: ThemeTokens;
    onSelectCollection: (collection: ProviderCollection) => void;
    onTriggerWebLogin: (providerId: OnlineProviderId) => void;
    onTriggerQrLogin: (providerId: OnlineProviderId, anchor?: HTMLElement | null) => void;
    onTriggerCookieLogin: (providerId: OnlineProviderId) => void;
    onRefresh: () => void;
    onLoadMore?: (providerId: OnlineProviderId, sectionId: string, cursor: string) => void;
}

export const AndroidStreamingSectionList: React.FC<AndroidStreamingSectionListProps> = ({
    sections,
    columns,
    showSourceBadges,
    selectedCollection,
    theme,
    onSelectCollection,
    onTriggerWebLogin,
    onTriggerQrLogin,
    onTriggerCookieLogin,
    onRefresh,
    onLoadMore,
}) => {
    const { t } = useTranslation();

    if (sections.length === 0) {
        return (
            <div className={`flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center text-sm ${theme.subtleText}`}>
                <span>{t('android.streaming.noSourceSelected')}</span>
            </div>
        );
    }

    return (
        <div
            data-testid="android-streaming-sections"
            className="android-scroll flex-1 overflow-y-auto px-4 pb-36 pt-1 sm:px-7"
        >
            <div className="space-y-7">
                {sections.map(section => {
                    const usesWebLogin = (() => {
                        try {
                            return omni.confirmsLoginInBrowser(section.providerId);
                        } catch {
                            return false;
                        }
                    })();
                    const hasCookieForm = Boolean(omni.getLoginForm(section.providerId));

                    return (
                        <section
                            key={section.id}
                            data-testid={`android-source-section-${section.providerId}`}
                            data-section-id={section.id}
                            className="space-y-3"
                        >
                            {/* Section header */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <span
                                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
                                        style={{ backgroundColor: section.providerMark.color }}
                                        aria-hidden="true"
                                    >
                                        {section.providerMark.letter}
                                    </span>
                                    <div className="min-w-0">
                                        <h2 className="truncate text-base font-bold tracking-tight sm:text-lg">
                                            {formatStreamingSectionHeading(section.providerLabel, section.title)}
                                        </h2>
                                    </div>
                                    {!section.needsSignIn && section.items.length > 0 && (
                                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${theme.isDaylight ? 'bg-black/6 text-zinc-600' : 'bg-white/8 text-zinc-300'}`}>
                                            {section.items.length}
                                        </span>
                                    )}
                                </div>

                                {!section.signedIn && !section.needsSignIn && (
                                    <div className="flex items-center gap-2">
                                        {usesWebLogin ? (
                                            <button
                                                type="button"
                                                data-testid={`android-section-weblogin-${section.providerId}`}
                                                onClick={() => onTriggerWebLogin(section.providerId)}
                                                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold transition-transform active:scale-95 ${theme.cardTheme}`}
                                            >
                                                <Globe size={14} />
                                                <span>{t('android.streaming.signInForFeed')}</span>
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={event => onTriggerQrLogin(section.providerId, event.currentTarget)}
                                                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold transition-transform active:scale-95 ${theme.cardTheme}`}
                                            >
                                                <LogIn size={14} />
                                                <span>{t('android.actions.signInRequired')}</span>
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* Section body */}
                            {section.needsSignIn ? (
                                <div className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-5 py-5 ${theme.cardTheme}`}>
                                    <div className="min-w-0 flex-1">
                                        <div className="text-sm font-semibold sm:text-[15px]">
                                            {t('android.streaming.sectionSignInTitle', { provider: section.providerLabel })}
                                        </div>
                                        <p className={`mt-1 text-xs leading-relaxed sm:text-sm ${theme.subtleText}`}>
                                            {t('android.streaming.sectionSignInHint', { provider: section.providerLabel })}
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {usesWebLogin ? (
                                            <button
                                                type="button"
                                                data-testid={`android-signin-web-${section.providerId}`}
                                                onClick={() => onTriggerWebLogin(section.providerId)}
                                                className={`android-touch-target inline-flex items-center gap-2 rounded-2xl px-4 text-xs font-semibold sm:text-sm ${theme.primaryBtnTheme}`}
                                            >
                                                <Globe size={16} />
                                                <span>{t('android.actions.webLogin')}</span>
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                data-testid="android-qr-login-btn"
                                                onClick={event => onTriggerQrLogin(section.providerId, event.currentTarget)}
                                                className={`android-touch-target inline-flex items-center gap-2 rounded-2xl px-4 text-xs font-semibold sm:text-sm ${theme.primaryBtnTheme}`}
                                            >
                                                <QrCode size={16} />
                                                <span>{t('android.actions.qrLogin')}</span>
                                            </button>
                                        )}
                                        {(hasCookieForm || !usesWebLogin) && (
                                            <button
                                                type="button"
                                                data-testid={`android-signin-cookie-${section.providerId}`}
                                                onClick={() => onTriggerCookieLogin(section.providerId)}
                                                className={`android-touch-target inline-flex items-center gap-2 rounded-2xl border px-4 text-xs font-semibold sm:text-sm ${theme.cardTheme}`}
                                            >
                                                <KeyRound size={16} />
                                                <span>{t('android.actions.cookieLogin')}</span>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ) : section.isLoading && section.items.length === 0 ? (
                                <div className={`flex items-center gap-2.5 rounded-2xl border px-5 py-8 text-sm ${theme.cardTheme} ${theme.subtleText}`}>
                                    <Loader2 size={18} className="animate-spin" />
                                    <span>{t('android.meta.loadingTracks')}</span>
                                </div>
                            ) : section.error && section.items.length === 0 ? (
                                <div className={`flex items-center justify-between gap-3 rounded-2xl border px-5 py-5 text-sm ${theme.cardTheme} ${theme.subtleText}`}>
                                    <span>{t('android.meta.loadFailed')}</span>
                                    <button
                                        type="button"
                                        onClick={onRefresh}
                                        className={`android-touch-target inline-flex items-center gap-1.5 rounded-full border px-4 text-xs font-medium ${theme.cardTheme}`}
                                    >
                                        <RefreshCw size={14} />
                                        <span>{t('android.actions.retry')}</span>
                                    </button>
                                </div>
                            ) : section.items.length === 0 ? (
                                <div className={`rounded-2xl border px-5 py-6 text-sm ${theme.cardTheme} ${theme.subtleText}`}>
                                    {t('android.streaming.sectionEmpty', { provider: section.providerLabel })}
                                </div>
                            ) : (
                                <>
                                    <div
                                        className="grid gap-4 sm:gap-5"
                                        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                                    >
                                        {section.items.map((item, idx) => {
                                            const isSelected = selectedCollection !== null
                                                && selectedCollection.id === item.collection.id
                                                && selectedCollection.type === item.collection.type
                                                && selectedCollection.providerId === item.providerId;
                                            return (
                                                <AndroidStreamingCard
                                                    key={`${item.providerId}:${item.collection.type}:${item.collection.id}:${idx}`}
                                                    item={item}
                                                    isSelected={isSelected}
                                                    showSourceBadge={showSourceBadges}
                                                    theme={theme}
                                                    onSelect={onSelectCollection}
                                                />
                                            );
                                        })}
                                    </div>
                                    {section.moreCursor && onLoadMore && (
                                        <div className="flex justify-center pt-2">
                                            <button
                                                type="button"
                                                disabled={section.isLoadingMore}
                                                onClick={() => onLoadMore(section.providerId, section.id, section.moreCursor!)}
                                                className={`android-touch-target inline-flex items-center gap-2 rounded-full border px-5 text-xs font-semibold sm:text-sm ${theme.cardTheme}`}
                                            >
                                                {section.isLoadingMore && <Loader2 size={15} className="animate-spin" />}
                                                <span>{t('android.streaming.loadMore')}</span>
                                            </button>
                                        </div>
                                    )}
                                </>
                            )}
                        </section>
                    );
                })}
            </div>
        </div>
    );
};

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
