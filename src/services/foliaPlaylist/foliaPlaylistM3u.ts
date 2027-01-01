import type { LocalSong } from '../../types';
import type { FoliaPlaylist, FoliaPlaylistSummary } from '../../types/foliaPlaylist';
import { sanitizeDownloadFileName } from '../../utils/downloadFileName';
import { exportTextFile, type FileExportOutcome } from '../../utils/system/fileExport';
import { getFoliaEntryLocalSongId } from '../../utils/foliaPlaylistEntries';
import { createFoliaPlaylistFromLocalSongs } from './foliaPlaylistService';

// src/services/foliaPlaylist/foliaPlaylistM3u.ts
// Parses, matches, imports, and exports portable M3U playlists for the indexed local library.
// M3U 只装得下本地文件：导入建出来的歌单全是本地歌；导出只写歌单里本地歌的条目，别的来源的跳过并报出跳过了几首。

export interface ParsedM3uPlaylist {
    name?: string;
    paths: string[];
}

export interface LocalPlaylistImportResult {
    playlist: FoliaPlaylistSummary | null;
    matchedSongIds: string[];
    unmatchedPaths: string[];
    ambiguousPaths: string[];
}

const M3U_COMMENT_PREFIX = '#';
const M3U_PLAYLIST_NAME_PREFIX = '#PLAYLIST:';

const sanitizeM3uText = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim();

const stripWrappingQuotes = (value: string): string => {
    const trimmed = value.trim();
    if (trimmed.length >= 2 && (
        (trimmed.startsWith('"') && trimmed.endsWith('"'))
        || (trimmed.startsWith("'") && trimmed.endsWith("'"))
    )) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
};

const decodePath = (value: string): string => {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
};

// Converts file URLs, Windows paths, and relative paths into one slash-separated comparison form.
export const normalizeM3uPath = (rawPath: string): string | null => {
    let path = stripWrappingQuotes(rawPath).replace(/^\uFEFF/, '');
    if (!path) return null;

    if (/^file:\/\//i.test(path)) {
        try {
            path = new URL(path).pathname;
        } catch {
            path = path.replace(/^file:\/\/+?/i, '');
        }
    } else if (/^[a-z][a-z\d+.-]*:\/\//i.test(path)) {
        return null;
    }

    path = decodePath(path).replace(/\\/g, '/').replace(/^\/[a-z]:\//i, '').replace(/^[a-z]:\//i, '');
    const segments: string[] = [];
    path.split('/').forEach(segment => {
        const trimmed = segment.trim();
        if (!trimmed || trimmed === '.') return;
        if (trimmed === '..') {
            segments.pop();
            return;
        }
        segments.push(trimmed);
    });

    return segments.length > 0 ? segments.join('/') : null;
};

export const parseM3uPlaylist = (text: string): ParsedM3uPlaylist => {
    let name: string | undefined;
    const paths: string[] = [];

    text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach(rawLine => {
        const line = rawLine.trim();
        if (!line) return;
        if (line.toUpperCase().startsWith(M3U_PLAYLIST_NAME_PREFIX)) {
            const candidate = line.slice(M3U_PLAYLIST_NAME_PREFIX.length).trim();
            if (candidate) name = candidate;
            return;
        }
        if (!line.startsWith(M3U_COMMENT_PREFIX)) {
            paths.push(line);
        }
    });

    return { name, paths };
};

const getPathWithoutImportedRoot = (path: string): string => {
    const separatorIndex = path.indexOf('/');
    return separatorIndex >= 0 ? path.slice(separatorIndex + 1) : path;
};

const getFoldedFileName = (foldedPath: string): string => {
    const separatorIndex = foldedPath.lastIndexOf('/');
    return separatorIndex >= 0 ? foldedPath.slice(separatorIndex + 1) : foldedPath;
};

interface CandidateBucket {
    songs: LocalSong[];
    songIds: Set<string> | null;
}

interface FoldedSongEntry {
    songId: string;
    foldedFullPath: string;
    prefixedFullPath: string;
    prefixedRelativePath: string;
}

const addCandidate = (map: Map<string, CandidateBucket>, foldedKey: string, song: LocalSong): void => {
    const current = map.get(foldedKey);
    if (!current) {
        map.set(foldedKey, { songs: [song], songIds: null });
        return;
    }
    if (current.songIds === null) {
        if (current.songs[0].id === song.id) return;
        current.songIds = new Set([current.songs[0].id, song.id]);
        current.songs.push(song);
        return;
    }
    if (!current.songIds.has(song.id)) {
        current.songIds.add(song.id);
        current.songs.push(song);
    }
};

export const matchM3uPathsToLocalSongs = (
    paths: string[],
    localSongs: readonly LocalSong[],
): Omit<LocalPlaylistImportResult, 'playlist'> => {
    const exactCandidates = new Map<string, CandidateBucket>();
    const byFileName = new Map<string, FoldedSongEntry[]>();

    for (const song of localSongs) {
        const fullPath = normalizeM3uPath(song.filePath);
        if (!fullPath) continue;
        const foldedFullPath = fullPath.toLocaleLowerCase();
        const foldedRelativePath = getPathWithoutImportedRoot(foldedFullPath);
        const foldedFileName = getFoldedFileName(foldedFullPath);

        addCandidate(exactCandidates, foldedFullPath, song);
        addCandidate(exactCandidates, foldedRelativePath, song);
        addCandidate(exactCandidates, foldedFileName, song);

        const entry: FoldedSongEntry = {
            songId: song.id,
            foldedFullPath,
            prefixedFullPath: `/${foldedFullPath}`,
            prefixedRelativePath: `/${foldedRelativePath}`,
        };
        const fileNameBucket = byFileName.get(foldedFileName);
        if (fileNameBucket) {
            fileNameBucket.push(entry);
        } else {
            byFileName.set(foldedFileName, [entry]);
        }
    }

    const matchedSongIds: string[] = [];
    const matchedSongIdSet = new Set<string>();
    const unmatchedPaths: string[] = [];
    const ambiguousPaths: string[] = [];

    for (const rawPath of paths) {
        const path = normalizeM3uPath(rawPath);
        if (!path) {
            unmatchedPaths.push(rawPath);
            continue;
        }

        const foldedPath = path.toLocaleLowerCase();
        const exactBucket = exactCandidates.get(foldedPath);
        if (exactBucket) {
            if (exactBucket.songs.length > 1) {
                ambiguousPaths.push(rawPath);
                continue;
            }
            const songId = exactBucket.songs[0].id;
            if (!matchedSongIdSet.has(songId)) {
                matchedSongIdSet.add(songId);
                matchedSongIds.push(songId);
            }
            continue;
        }

        if (!foldedPath.includes('/')) {
            unmatchedPaths.push(rawPath);
            continue;
        }

        const fileNameBucket = byFileName.get(getFoldedFileName(foldedPath));
        if (!fileNameBucket) {
            unmatchedPaths.push(rawPath);
            continue;
        }

        const prefixedQueryPath = `/${foldedPath}`;
        let matchedSongId: string | null = null;
        let isAmbiguous = false;
        for (const entry of fileNameBucket) {
            const matches = entry.foldedFullPath.endsWith(prefixedQueryPath)
                || foldedPath.endsWith(entry.prefixedFullPath)
                || foldedPath.endsWith(entry.prefixedRelativePath);
            if (!matches) continue;
            if (matchedSongId === null) {
                matchedSongId = entry.songId;
            } else if (matchedSongId !== entry.songId) {
                isAmbiguous = true;
                break;
            }
        }

        if (isAmbiguous) {
            ambiguousPaths.push(rawPath);
            continue;
        }
        if (matchedSongId === null) {
            unmatchedPaths.push(rawPath);
            continue;
        }
        if (!matchedSongIdSet.has(matchedSongId)) {
            matchedSongIdSet.add(matchedSongId);
            matchedSongIds.push(matchedSongId);
        }
    }

    return { matchedSongIds, unmatchedPaths, ambiguousPaths };
};

const getPlaylistNameFromFile = (fileName: string): string => (
    fileName.replace(/\.m3u8?$/i, '').trim() || 'Imported Playlist'
);

export const importLocalPlaylistFile = async (
    file: File,
    localSongs: LocalSong[],
): Promise<LocalPlaylistImportResult> => {
    const parsed = parseM3uPlaylist(await file.text());
    const matched = matchM3uPathsToLocalSongs(parsed.paths, localSongs);
    const songsById = new Map(localSongs.map(song => [song.id, song]));
    const matchedSongs = matched.matchedSongIds
        .map(songId => songsById.get(songId))
        .filter((song): song is LocalSong => Boolean(song));
    const playlist = matchedSongs.length > 0
        ? await createFoliaPlaylistFromLocalSongs(parsed.name?.trim() || getPlaylistNameFromFile(file.name), matchedSongs)
        : null;

    return { playlist, ...matched };
};

const getExportPath = (song: LocalSong, sharedRoot: string | null): string => {
    const path = normalizeM3uPath(song.filePath) || song.filePath.replace(/\\/g, '/');
    return sharedRoot && path.startsWith(`${sharedRoot}/`)
        ? path.slice(sharedRoot.length + 1)
        : path;
};

export interface FoliaPlaylistM3uExport {
    content: string;
    exportedCount: number;
    /** 没写进去的条目：别的来源的歌，和曲库里找不到的本地歌。 */
    skippedCount: number;
}

export const serializeFoliaPlaylistToM3u8 = (
    playlist: FoliaPlaylist,
    localSongs: LocalSong[],
): FoliaPlaylistM3uExport => {
    const songsById = new Map(localSongs.map(song => [song.id, song]));
    const songs = playlist.entries
        .map(entry => {
            const songId = getFoliaEntryLocalSongId(entry);
            return songId === null ? undefined : songsById.get(songId);
        })
        .filter((song): song is LocalSong => Boolean(song));
    const roots = new Set(songs.map(song => normalizeM3uPath(song.filePath)?.split('/')[0]).filter(Boolean));
    const sharedRoot = roots.size === 1 ? Array.from(roots)[0] || null : null;
    const lines = ['#EXTM3U', `#PLAYLIST:${sanitizeM3uText(playlist.name)}`];

    songs.forEach(song => {
        const onlineArtists = song.onlineMetadata?.artists.map(artist => artist.name).filter(Boolean) || [];
        const artists = onlineArtists.length > 0 ? onlineArtists : song.importedMetadata.artistNames;
        const displayName = sanitizeM3uText([artists.join(', '), song.title].filter(Boolean).join(' - '));
        lines.push(`#EXTINF:${Math.max(0, Math.round(song.duration / 1000))},${displayName}`);
        lines.push(getExportPath(song, sharedRoot));
    });

    return {
        content: `${lines.join('\r\n')}\r\n`,
        exportedCount: songs.length,
        skippedCount: playlist.entries.length - songs.length,
    };
};

/** 下载歌单的 .m3u8；返回写进去几首、跳过了几首与导出结果。 */
export const downloadFoliaPlaylistM3u8 = async (
    playlist: FoliaPlaylist,
    localSongs: LocalSong[],
): Promise<FoliaPlaylistM3uExport & { status: FileExportOutcome }> => {
    const exported = serializeFoliaPlaylistToM3u8(playlist, localSongs);
    const result = await exportTextFile(
        exported.content,
        `${sanitizeDownloadFileName(playlist.name, 'playlist')}.m3u8`,
        'application/vnd.apple.mpegurl;charset=utf-8',
    );
    return { ...exported, status: result.status };
};
