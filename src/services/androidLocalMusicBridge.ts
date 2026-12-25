// src/services/androidLocalMusicBridge.ts
// Android Storage Access Framework (SAF) + same-origin media proxy bridge for the local music library.

import i18n from '../i18n/config';
import type {
    LocalLibrarySnapshot,
    LocalLibrarySnapshotFile,
    LocalLibrarySnapshotNode,
    LocalSong,
} from '../types';
import {
    ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
    buildAndroidLocalMediaUrl,
    getAndroidNativePlugin,
    hasAndroidLocalLibraryBridge,
    type AndroidLocalScanProgressEvent,
    type AndroidScannedCoverRecord,
    type AndroidScannedFileRecord,
    type AndroidScannedLyricRecord,
} from '../utils/androidRuntime';
import { buildImportedMetadataSnapshot } from '../utils/localSongMetadata';
import { resolveExplicitFileTimedLyricFormat, type ExplicitFileTimedLyricFormat } from '../utils/lyrics/formatDetection';
import { getLocalLyricFilePriority, type LocalLyricFileFormat } from '../utils/lyrics/localLyricFormatOrder';
import { useLyricSettingsStore } from '../stores/useLyricSettingsStore';
import { setStatusMessage } from '../stores/useStatusMessageStore';
import {
    deleteLocalLibrarySnapshot,
    deleteLocalSongs as dbDeleteLocalSongs,
    getFromCache,
    getLocalLibrarySnapshot,
    getLocalSongs,
    saveLocalLibrarySnapshot,
    saveLocalSong,
    saveLocalSongs,
    saveToCache,
} from './db';
import { removeDeletedLocalSongsFromFoliaPlaylists } from './foliaPlaylist/foliaPlaylistService';
import { prepareLocalCoverBlob, type PreparedLocalCoverBlob } from './localCoverAssetService';

const ANDROID_LOCAL_ROOTS_CACHE_KEY = 'android_local_roots';
const SNAPSHOT_HASH_SEED = 2166136261;
const KNOWN_AUDIO_EXTENSIONS = /\.(mp3|flac|m4a|wav|ogg|opus|aac|alac|ape|wv|tta|wma|aif|aiff|caf|dsf|dff)$/i;
const PREFERRED_FOLDER_COVER_FILES = ['cover.png', 'cover.jpg', 'cover.jpeg'];

export interface AndroidLocalRootRecord {
    treeUri: string;
    displayName: string;
    addedAt: number;
}

export type AndroidLocalRootsMap = Partial<Record<string, AndroidLocalRootRecord>>;

export interface AndroidLocalImportHooks {
    embeddedMetadataVersion: number;
    extractMetadataFromFilename: (fileName: string) => { title?: string; artist?: string };
    notifyUpdated: () => void;
    notifyScanProgress: (detail: AndroidLocalScanProgressEvent) => void;
    createUnavailableError: (rootFolderName: string, reason: 'unreadable' | 'empty', cause?: unknown) => Error;
    createAccessLostError: (rootFolderName: string) => Error;
}

export type AndroidLocalRootAccess = 'ok' | 'dead' | 'missing';
export type AndroidLocalReauthorizeResult = 'restored' | 'cancelled' | 'mismatch' | 'retry' | 'failed';

const embeddedCoverMissingCache = new Map<string, string>();

const generateAndroidSongId = (): string => (
    `local_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`
);

const getRootFolderNameFromSong = (song: LocalSong): string | null => {
    const pathLike = song.filePath || song.folderName;
    if (!pathLike) return null;
    const [rootFolderName] = pathLike.split('/');
    return rootFolderName || null;
};

const buildFileSignature = (relativePath: string, size: number, lastModified: number): string => (
    `${relativePath}::${size}::${lastModified}`
);

const getAudioBasePath = (relativePath: string): string => (
    relativePath.replace(KNOWN_AUDIO_EXTENSIONS, '')
);

const getSidecarLyricBasePath = (relativePath: string, kind: 'lyric' | 'translationLyric'): string => {
    const withoutLyricSuffix = kind === 'translationLyric'
        ? relativePath.replace(/\.t\.(lrc|vtt)$/i, '')
        : relativePath.replace(/\.(lrc|vtt|ttml|qrc|yrc|krc|fia)$/i, '');
    return getAudioBasePath(withoutLyricSuffix);
};

const getFolderCoverPriority = (fileName: string): number => (
    PREFERRED_FOLDER_COVER_FILES.indexOf(fileName.toLowerCase())
);

const hashString = (input: string): string => {
    let hash = SNAPSHOT_HASH_SEED;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
};

const hashSnapshotNode = (
    relativePath: string,
    files: LocalLibrarySnapshotFile[],
    children: LocalLibrarySnapshotNode[],
): string => {
    const normalizedFiles = files
        .map(file => `${file.kind}:${file.relativePath}:${file.size}:${file.lastModified}`)
        .sort()
        .join('|');
    const normalizedChildren = children
        .map(child => `${child.relativePath}:${child.hash}`)
        .sort()
        .join('|');
    return hashString(`${relativePath}__${normalizedFiles}__${normalizedChildren}`);
};

const isUnderAnyPath = (path: string, parents: ReadonlySet<string>): boolean => {
    for (const parent of parents) {
        if (path === parent || path.startsWith(`${parent}/`)) return true;
    }
    return false;
};

const buildSnapshotTreeFromFiles = (
    rootFolderName: string,
    files: readonly AndroidScannedFileRecord[],
    ignoredFolderPaths: readonly string[],
): LocalLibrarySnapshotNode => {
    const nodeMap = new Map<string, LocalLibrarySnapshotNode>();
    const rootNode: LocalLibrarySnapshotNode = {
        name: rootFolderName,
        relativePath: rootFolderName,
        hash: '',
        files: [],
        children: [],
    };
    nodeMap.set(rootFolderName, rootNode);

    const ensureFolderNode = (folderPath: string): LocalLibrarySnapshotNode => {
        const existing = nodeMap.get(folderPath);
        if (existing) return existing;
        const segments = folderPath.split('/').filter(Boolean);
        let currentPath = rootFolderName;
        let currentNode = rootNode;
        for (let i = 1; i < segments.length; i += 1) {
            const segment = segments[i];
            currentPath = `${currentPath}/${segment}`;
            let child = nodeMap.get(currentPath);
            if (!child) {
                child = {
                    name: segment,
                    relativePath: currentPath,
                    hash: '',
                    files: [],
                    children: [],
                };
                nodeMap.set(currentPath, child);
                currentNode.children.push(child);
            }
            currentNode = child;
        }
        return currentNode;
    };

    for (const ignoredPath of ignoredFolderPaths) {
        if (!ignoredPath.startsWith(`${rootFolderName}/`)) continue;
        const ignoredNode = ensureFolderNode(ignoredPath);
        ignoredNode.ignored = true;
    }

    for (const record of files) {
        const lastSlash = record.relativePath.lastIndexOf('/');
        const parentPath = lastSlash > 0 ? record.relativePath.slice(0, lastSlash) : rootFolderName;
        const parentNode = ensureFolderNode(parentPath);
        parentNode.files.push({
            name: record.name,
            relativePath: record.relativePath,
            kind: record.kind,
            size: record.size,
            lastModified: record.lastModified,
            signature: buildFileSignature(record.relativePath, record.size, record.lastModified),
        });
    }

    const finalizeNode = (node: LocalLibrarySnapshotNode): LocalLibrarySnapshotNode => {
        node.files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
        node.children.sort((a, b) => a.name.localeCompare(b.name));
        node.children = node.children.map(finalizeNode);
        node.hash = node.ignored ? '' : hashSnapshotNode(node.relativePath, node.files, node.children);
        return node;
    };

    return finalizeNode(rootNode);
};

const graftUnreadableBranches = (
    tree: LocalLibrarySnapshotNode,
    previousTree: LocalLibrarySnapshotNode | undefined,
    unreadablePaths: ReadonlySet<string>,
): LocalLibrarySnapshotNode => {
    if (unreadablePaths.size === 0 || !previousTree) return tree;
    const previousByPath = new Map<string, LocalLibrarySnapshotNode>();
    const indexPrevious = (node: LocalLibrarySnapshotNode) => {
        previousByPath.set(node.relativePath, node);
        node.children.forEach(indexPrevious);
    };
    indexPrevious(previousTree);
    const graft = (current: LocalLibrarySnapshotNode): LocalLibrarySnapshotNode => {
        if (unreadablePaths.has(current.relativePath)) {
            return previousByPath.get(current.relativePath) ?? current;
        }
        const children = current.children.map(graft);
        if (children.every((child, index) => child === current.children[index])) return current;
        return { ...current, children, hash: hashSnapshotNode(current.relativePath, current.files, children) };
    };
    return graft(tree);
};

export const getAndroidLocalRoots = async (): Promise<AndroidLocalRootsMap> => {
    try {
        const cached = await getFromCache<AndroidLocalRootsMap>(ANDROID_LOCAL_ROOTS_CACHE_KEY);
        return cached && typeof cached === 'object' ? { ...cached } : {};
    } catch (error) {
        console.warn('[AndroidLocalMusic] Failed to read persisted Android SAF roots:', error);
        return {};
    }
};

const saveAndroidLocalRoots = async (roots: AndroidLocalRootsMap): Promise<void> => {
    await saveToCache(ANDROID_LOCAL_ROOTS_CACHE_KEY, roots);
};

export const resolveAndroidRootTreeUri = async (
    rootFolderName: string,
    existingSongs?: readonly LocalSong[],
    snapshot?: LocalLibrarySnapshot | null,
): Promise<string | null> => {
    const roots = await getAndroidLocalRoots();
    const record: AndroidLocalRootRecord | undefined = roots[rootFolderName];
    if (record?.treeUri) return record.treeUri;
    if (snapshot?.androidTreeUri) return snapshot.androidTreeUri;
    const songWithTree = existingSongs?.find(song => getRootFolderNameFromSong(song) === rootFolderName && song.androidTreeUri);
    return songWithTree?.androidTreeUri ?? null;
};

const indexSidecarLyrics = (
    lyrics: readonly AndroidScannedLyricRecord[],
    lyricFormatOrder: readonly LocalLyricFileFormat[],
) => {
    const lyricMap = new Map<string, { content: string; format?: ExplicitFileTimedLyricFormat; priority: number }>();
    const translationMap = new Map<string, { content: string; priority: number }>();

    for (const record of lyrics) {
        const basePath = getSidecarLyricBasePath(record.relativePath, record.kind);
        const priority = getLocalLyricFilePriority(record.name, lyricFormatOrder);
        if (record.kind === 'translationLyric') {
            const existing = translationMap.get(basePath);
            if (!existing || priority < existing.priority) {
                translationMap.set(basePath, { content: record.content, priority });
            }
        } else {
            const existing = lyricMap.get(basePath);
            if (!existing || priority < existing.priority) {
                lyricMap.set(basePath, {
                    content: record.content,
                    format: resolveExplicitFileTimedLyricFormat(record.name),
                    priority,
                });
            }
        }
    }

    return { lyricMap, translationMap };
};

const indexFolderCovers = (covers: readonly AndroidScannedCoverRecord[]) => {
    const coverMap = new Map<string, { cover: AndroidScannedCoverRecord; priority: number }>();
    for (const cover of covers) {
        const priority = getFolderCoverPriority(cover.name);
        if (priority < 0) continue;
        const existing = coverMap.get(cover.folderName);
        if (!existing || priority < existing.priority) {
            coverMap.set(cover.folderName, { cover, priority });
        }
    }
    return coverMap;
};

const dropDeletedSongsFromPlaylists = async (songIds: string[]): Promise<void> => {
    try {
        await removeDeletedLocalSongsFromFoliaPlaylists(songIds);
    } catch (error) {
        console.warn('[AndroidLocalMusic] Could not remove deleted songs from playlists:', error);
    }
};

const fetchAndPrepareAndroidCover = async (
    treeUri: string,
    documentUri: string,
    kind: 'cover' | 'embeddedCover',
): Promise<PreparedLocalCoverBlob | undefined> => {
    try {
        const url = buildAndroidLocalMediaUrl(treeUri, documentUri, kind);
        const response = await fetch(url);
        if (!response.ok) return undefined;
        const blob = await response.blob();
        if (blob.size === 0) return undefined;
        return (await prepareLocalCoverBlob(blob)) || undefined;
    } catch (error) {
        console.warn(`[AndroidLocalMusic] Failed to fetch ${kind} artwork:`, error);
        return undefined;
    }
};

interface ScanAndPersistResult {
    songs: LocalSong[];
    mismatch?: boolean;
}

const scanAndPersistAndroidRoot = async (
    treeUri: string,
    rootFolderName: string,
    displayName: string,
    hooks: AndroidLocalImportHooks,
    options: { reauthorizing?: boolean } = {},
): Promise<ScanAndPersistResult> => {
    const plugin = getAndroidNativePlugin();
    if (!plugin?.scanLocalDirectory) {
        throw new Error('Android SAF scanLocalDirectory bridge is unavailable');
    }

    const [allSongs, previousSnapshot] = await Promise.all([
        getLocalSongs(),
        getLocalLibrarySnapshot(rootFolderName),
    ]);
    const existingRootSongs = allSongs.filter(song => (
        song.folderName === rootFolderName || Boolean(song.folderName?.startsWith(`${rootFolderName}/`))
    ));
    const existingSongsByPath = new Map(existingRootSongs.map(song => [song.filePath, song]));
    const ignoredFolderPaths = previousSnapshot?.ignoredFolderPaths || [];
    const lyricFormatOrder = useLyricSettingsStore.getState().localLyricFormatOrder;

    const knownSignatures: Record<string, string> = {};
    for (const song of existingRootSongs) {
        if (
            song.filePath
            && song.fileSignature
            && song.embeddedMetadataVersion === hooks.embeddedMetadataVersion
        ) {
            knownSignatures[song.filePath] = song.fileSignature;
        }
    }

    const forwardScanProgress = (event: Event) => {
        const detail = (event as CustomEvent<AndroidLocalScanProgressEvent | undefined>).detail;
        if (detail) hooks.notifyScanProgress(detail);
    };
    window.addEventListener(ANDROID_LOCAL_SCAN_PROGRESS_EVENT, forwardScanProgress);
    hooks.notifyScanProgress({
        active: true,
        folderName: rootFolderName,
        totalSongs: 0,
        completedSongs: 0,
    });

    let scanResult;
    try {
        scanResult = await plugin.scanLocalDirectory({
            treeUri,
            rootFolderName,
            ignoredFolderPaths,
            knownSignatures,
        });
    } finally {
        window.removeEventListener(ANDROID_LOCAL_SCAN_PROGRESS_EVENT, forwardScanProgress);
        hooks.notifyScanProgress({
            active: false,
            folderName: rootFolderName,
            totalSongs: 0,
            completedSongs: 0,
        });
    }

    if (
        existingRootSongs.length > 0
        && scanResult.relevantFileCount === 0
        && scanResult.ignoreRuleCount === 0
    ) {
        throw hooks.createUnavailableError(rootFolderName, 'empty');
    }

    if (existingRootSongs.length === 0 && scanResult.audioTracks.length === 0) {
        setStatusMessage({
            type: 'info',
            text: i18n.t('localMusic.androidEmptyFolder', { folder: rootFolderName }),
        });
        return { songs: [] };
    }

    const unreadablePaths = new Set(scanResult.unreadablePaths);
    const currentAudioPaths = new Set(scanResult.audioTracks.map(track => track.relativePath));
    const keptUnreadableSongs = unreadablePaths.size > 0
        ? existingRootSongs.filter(song => isUnderAnyPath(song.filePath, unreadablePaths))
        : [];
    const keptUnreadableSongIds = new Set(keptUnreadableSongs.map(song => song.id));
    const removedSongs = existingRootSongs.filter(song => (
        !currentAudioPaths.has(song.filePath) && !keptUnreadableSongIds.has(song.id)
    ));

    if (options.reauthorizing && existingRootSongs.length > 0 && removedSongs.length * 2 > existingRootSongs.length) {
        return { songs: [], mismatch: true };
    }

    const { lyricMap, translationMap } = indexSidecarLyrics(scanResult.lyrics, lyricFormatOrder);
    const coverMap = indexFolderCovers(scanResult.covers);
    const coverPromiseCache = new Map<string, Promise<PreparedLocalCoverBlob | undefined>>();

    const resolveFolderCover = (folderName: string): Promise<PreparedLocalCoverBlob | undefined> => {
        const entry = coverMap.get(folderName);
        if (!entry) return Promise.resolve(undefined);
        let pending = coverPromiseCache.get(folderName);
        if (!pending) {
            pending = fetchAndPrepareAndroidCover(treeUri, entry.cover.documentUri, 'cover');
            coverPromiseCache.set(folderName, pending);
        }
        return pending;
    };

    const songsToPersist: LocalSong[] = [];
    const finalSongs: LocalSong[] = [...keptUnreadableSongs];

    for (const track of scanResult.audioTracks) {
        const existingSong = existingSongsByPath.get(track.relativePath);
        if (existingSong && keptUnreadableSongIds.has(existingSong.id)) continue;

        const signature = buildFileSignature(track.relativePath, track.size, track.lastModified);
        const basePath = getAudioBasePath(track.relativePath);
        const sidecarLyric = lyricMap.get(basePath);
        const sidecarTranslation = translationMap.get(basePath);
        const folderCover = await resolveFolderCover(track.folderName);

        if (track.reused && existingSong) {
            const keepUploadedLyrics = existingSong.localLyricsOrigin === 'upload';
            const keepUploadedTranslation = existingSong.localTranslationLyricsOrigin === 'upload';
            const nextLocalLyrics = keepUploadedLyrics ? existingSong.localLyricsContent : sidecarLyric?.content;
            const nextLocalLyricsFormat = keepUploadedLyrics ? existingSong.localLyricsFormat : sidecarLyric?.format;
            const nextTranslationLyrics = keepUploadedTranslation ? existingSong.localTranslationLyricsContent : sidecarTranslation?.content;
            const updatedSong: LocalSong = {
                ...existingSong,
                androidTreeUri: treeUri,
                androidDocumentUri: track.documentUri,
                androidHasEmbeddedCover: existingSong.androidHasEmbeddedCover ?? track.hasEmbeddedCover,
                fileSize: track.size,
                fileLastModified: track.lastModified,
                fileSignature: signature,
                localCoverAssetId: folderCover?.assetId ?? existingSong.localCoverAssetId,
                localCoverSource: folderCover ? 'folder' : existingSong.localCoverSource,
                hasLocalLyrics: Boolean(nextLocalLyrics),
                localLyricsContent: nextLocalLyrics,
                localLyricsFormat: nextLocalLyrics ? nextLocalLyricsFormat : undefined,
                localLyricsOrigin: nextLocalLyrics ? (keepUploadedLyrics ? 'upload' : 'sidecar') : undefined,
                hasLocalTranslationLyrics: Boolean(nextTranslationLyrics),
                localTranslationLyricsContent: nextTranslationLyrics,
                localTranslationLyricsOrigin: nextTranslationLyrics ? (keepUploadedTranslation ? 'upload' : 'sidecar') : undefined,
            };
            songsToPersist.push(updatedSong);
            finalSongs.push(updatedSong);
            continue;
        }

        const filenameFallback = hooks.extractMetadataFromFilename(track.fileName);
        const importedMetadata = buildImportedMetadataSnapshot({
            fileName: track.fileName,
            embeddedTitle: track.title,
            fallbackTitle: filenameFallback.title,
            embeddedArtist: track.artist || track.albumArtist,
            fallbackArtist: filenameFallback.artist,
            embeddedAlbum: track.album,
        });
        const keepUploadedLyrics = existingSong?.localLyricsOrigin === 'upload';
        const keepUploadedTranslation = existingSong?.localTranslationLyricsOrigin === 'upload';
        const localLyricsContent = keepUploadedLyrics ? existingSong.localLyricsContent : sidecarLyric?.content;
        const localLyricsFormat = keepUploadedLyrics ? existingSong.localLyricsFormat : sidecarLyric?.format;
        const localTranslationLyricsContent = keepUploadedTranslation
            ? existingSong.localTranslationLyricsContent
            : sidecarTranslation?.content;
        const titleOrigin = existingSong?.titleOrigin || 'import';

        const localSong: LocalSong = {
            ...existingSong,
            id: existingSong?.id || generateAndroidSongId(),
            fileName: track.fileName,
            filePath: track.relativePath,
            androidTreeUri: treeUri,
            androidDocumentUri: track.documentUri,
            androidHasEmbeddedCover: track.hasEmbeddedCover,
            duration: track.durationMs || existingSong?.duration || 0,
            fileSize: track.size,
            fileLastModified: track.lastModified,
            fileSignature: signature,
            mimeType: track.mimeType || 'audio/*',
            bitrate: track.bitrate || existingSong?.bitrate || 0,
            addedAt: existingSong?.addedAt || Date.now(),
            title: titleOrigin === 'import' ? importedMetadata.title : existingSong?.title || importedMetadata.title,
            titleOrigin,
            importedMetadata,
            onlineMetadata: existingSong?.onlineMetadata,
            trackNumber: track.trackNumber,
            discNumber: track.discNumber,
            embeddedMetadataVersion: hooks.embeddedMetadataVersion,
            localCoverAssetId: folderCover?.assetId ?? (existingSong?.localCoverSource === 'embedded' ? existingSong.localCoverAssetId : undefined),
            localCoverSource: folderCover ? 'folder' : (existingSong?.localCoverSource === 'embedded' ? 'embedded' : undefined),
            localCoverNeedsAssetMigration: undefined,
            hasManualLyricSelection: existingSong?.hasManualLyricSelection ?? false,
            folderName: track.folderName,
            hasLocalLyrics: Boolean(localLyricsContent),
            localLyricsContent,
            localLyricsFormat: localLyricsContent ? localLyricsFormat : undefined,
            localLyricsOrigin: localLyricsContent ? (keepUploadedLyrics ? 'upload' : 'sidecar') : undefined,
            hasLocalTranslationLyrics: Boolean(localTranslationLyricsContent),
            localTranslationLyricsContent,
            localTranslationLyricsOrigin: localTranslationLyricsContent ? (keepUploadedTranslation ? 'upload' : 'sidecar') : undefined,
            matchedLyrics: existingSong?.matchedLyrics,
            matchedIsPureMusic: existingSong?.matchedIsPureMusic,
            markedPureMusic: existingSong?.markedPureMusic,
            matchedLyricsSongId: existingSong?.matchedLyricsSongId,
            matchedLyricsSource: existingSong?.matchedLyricsSource,
            matchedLyricsProviderPlatform: existingSong?.matchedLyricsProviderPlatform,
            noAutoMatch: existingSong?.noAutoMatch,
            lyricsSource: existingSong?.lyricsSource,
            useOnlineCover: existingSong?.useOnlineCover,
        };
        songsToPersist.push(localSong);
        finalSongs.push(localSong);
    }

    if (removedSongs.length > 0) {
        const removedIds = removedSongs.map(song => song.id);
        await dbDeleteLocalSongs(removedIds);
        await dropDeletedSongsFromPlaylists(removedIds);
    }

    const rawTree = buildSnapshotTreeFromFiles(rootFolderName, scanResult.files, ignoredFolderPaths);
    const snapshot: LocalLibrarySnapshot = {
        rootFolderName,
        androidTreeUri: treeUri,
        scannedAt: Date.now(),
        ignoredFolderPaths,
        lyricFormatOrder,
        tree: graftUnreadableBranches(rawTree, previousSnapshot?.tree, unreadablePaths),
    };

    const roots = await getAndroidLocalRoots();
    const existingRoot: AndroidLocalRootRecord | undefined = roots[rootFolderName];
    roots[rootFolderName] = {
        treeUri,
        displayName: displayName || rootFolderName,
        addedAt: existingRoot?.addedAt || Date.now(),
    };
    await saveAndroidLocalRoots(roots);
    await saveLocalSongs(songsToPersist);
    await saveLocalLibrarySnapshot(snapshot);

    hooks.notifyUpdated();
    return { songs: finalSongs };
};

/** Imports a new SAF folder or rescans an existing Android SAF root folder. */
export const importAndroidLocalFolder = async (
    expectedRootName: string | undefined,
    hooks: AndroidLocalImportHooks,
): Promise<LocalSong[]> => {
    const plugin = getAndroidNativePlugin();
    if (!hasAndroidLocalLibraryBridge() || !plugin) {
        throw new Error('Android SAF local library bridge is unavailable');
    }

    if (expectedRootName) {
        const [allSongs, snapshot] = await Promise.all([
            getLocalSongs(),
            getLocalLibrarySnapshot(expectedRootName),
        ]);
        const treeUri = await resolveAndroidRootTreeUri(expectedRootName, allSongs, snapshot);
        if (!treeUri) {
            throw hooks.createAccessLostError(expectedRootName);
        }
        if (typeof plugin.checkLocalDirectoryPermission === 'function') {
            const permission = await plugin.checkLocalDirectoryPermission({ treeUri });
            if (!permission.granted || !permission.readable) {
                throw hooks.createAccessLostError(expectedRootName);
            }
        }
        const roots = await getAndroidLocalRoots();
        const existingRoot: AndroidLocalRootRecord | undefined = roots[expectedRootName];
        const displayName = existingRoot?.displayName || expectedRootName;
        const result = await scanAndPersistAndroidRoot(treeUri, expectedRootName, displayName, hooks);
        return result.songs;
    }

    if (typeof plugin.pickLocalDirectory !== 'function') {
        throw new Error('Android SAF pickLocalDirectory bridge is unavailable');
    }
    const picked = await plugin.pickLocalDirectory();
    if (picked.status === 'cancelled') {
        return [];
    }
    if (picked.status !== 'selected' || !picked.treeUri) {
        throw new Error(picked.message || 'Android folder picker failed');
    }

    const [roots, allSongs] = await Promise.all([
        getAndroidLocalRoots(),
        getLocalSongs(),
    ]);
    const existingByTree = Object.entries(roots).find(([, record]) => record?.treeUri === picked.treeUri);
    let rootFolderName = existingByTree?.[0] || picked.displayName?.trim() || 'Music';

    if (!existingByTree) {
        const existingRootNames = new Set<string>([
            ...Object.keys(roots),
            ...allSongs
                .map(getRootFolderNameFromSong)
                .filter((name): name is string => Boolean(name)),
        ]);
        const baseName = rootFolderName;
        let counter = 1;
        while (existingRootNames.has(rootFolderName)) {
            counter += 1;
            rootFolderName = `${baseName} (${counter})`;
        }
    }

    const result = await scanAndPersistAndroidRoot(
        picked.treeUri,
        rootFolderName,
        picked.displayName?.trim() || rootFolderName,
        hooks,
    );
    return result.songs;
};

/** Resolves a same-origin streaming URL for an Android SAF local song. */
export const resolveAndroidLocalAudioUrl = async (song: LocalSong): Promise<string | null> => {
    if (!song.androidTreeUri || !song.androidDocumentUri) return null;
    const plugin = getAndroidNativePlugin();
    if (plugin && typeof plugin.checkLocalDirectoryPermission === 'function') {
        try {
            const permission = await plugin.checkLocalDirectoryPermission({ treeUri: song.androidTreeUri });
            if (!permission.granted || !permission.readable) {
                const folder = getRootFolderNameFromSong(song) || song.folderName || '';
                setStatusMessage({
                    type: 'error',
                    text: i18n.t('localMusic.androidPermissionRevoked', { folder }),
                });
                return null;
            }
        } catch (error) {
            console.warn('[AndroidLocalMusic] Failed to check SAF permission before playback:', error);
            return null;
        }
    }
    return buildAndroidLocalMediaUrl(song.androidTreeUri, song.androidDocumentUri, 'audio');
};

/** Fetches the raw audio Blob for an Android SAF song via the same-origin streaming proxy. */
export const fetchAndroidLocalSongBlob = async (song: LocalSong): Promise<Blob | null> => {
    const url = await resolveAndroidLocalAudioUrl(song);
    if (!url) return null;
    try {
        const response = await fetch(url);
        if (!response.ok) return null;
        return await response.blob();
    } catch (error) {
        console.warn(`[AndroidLocalMusic] Failed to fetch audio blob for ${song.id}:`, error);
        return null;
    }
};

/** Lazily fetches embedded cover art for an Android SAF song via `/__folia_local_media?kind=embeddedCover`. */
export const ensureAndroidLocalSongCoverAsset = async (song: LocalSong): Promise<LocalSong> => {
    if (!song.androidTreeUri || !song.androidDocumentUri || !song.androidHasEmbeddedCover) {
        return song;
    }
    const revision = `${song.fileSize}:${song.fileLastModified ?? 0}`;
    if (embeddedCoverMissingCache.get(song.id) === revision) {
        return song;
    }
    const prepared = await fetchAndPrepareAndroidCover(song.androidTreeUri, song.androidDocumentUri, 'embeddedCover');
    if (!prepared?.assetId) {
        embeddedCoverMissingCache.set(song.id, revision);
        return song;
    }
    embeddedCoverMissingCache.delete(song.id);
    const updatedSong: LocalSong = {
        ...song,
        localCoverAssetId: prepared.assetId,
        localCoverSource: 'embedded',
    };
    Object.assign(song, updatedSong);
    await saveLocalSong(updatedSong);
    return updatedSong;
};

/** Probes SAF permission health for each imported Android local root. */
export const probeAndroidLocalRootAccess = async (
    songs: readonly LocalSong[],
): Promise<Array<{ rootFolderName: string; songCount: number; access: AndroidLocalRootAccess }>> => {
    const plugin = getAndroidNativePlugin();
    const roots = await getAndroidLocalRoots();
    const songCounts = new Map<string, number>();
    const treeUriByRoot = new Map<string, string>();
    for (const song of songs) {
        const root = getRootFolderNameFromSong(song);
        if (!root) continue;
        songCounts.set(root, (songCounts.get(root) ?? 0) + 1);
        if (song.androidTreeUri && !treeUriByRoot.has(root)) {
            treeUriByRoot.set(root, song.androidTreeUri);
        }
    }

    return await Promise.all(Array.from(songCounts, async ([rootFolderName, songCount]) => {
        const rootRecord: AndroidLocalRootRecord | undefined = roots[rootFolderName];
        const treeUri = rootRecord?.treeUri || treeUriByRoot.get(rootFolderName);
        if (!treeUri) {
            return { rootFolderName, songCount, access: 'missing' as const };
        }
        if (!plugin || typeof plugin.checkLocalDirectoryPermission !== 'function') {
            return { rootFolderName, songCount, access: 'dead' as const };
        }
        try {
            const permission = await plugin.checkLocalDirectoryPermission({ treeUri });
            return {
                rootFolderName,
                songCount,
                access: permission.granted && permission.readable ? 'ok' as const : 'dead' as const,
            };
        } catch (error) {
            console.warn(`[AndroidLocalMusic] Failed to probe SAF access for "${rootFolderName}":`, error);
            return { rootFolderName, songCount, access: 'dead' as const };
        }
    }));
};

/** Prompts the user to re-pick a revoked Android SAF root and rescans it in place. */
export const reauthorizeAndroidLocalRoot = async (
    rootFolderName: string,
    hooks: AndroidLocalImportHooks,
): Promise<AndroidLocalReauthorizeResult> => {
    const plugin = getAndroidNativePlugin();
    if (!hasAndroidLocalLibraryBridge() || !plugin || typeof plugin.pickLocalDirectory !== 'function') {
        return 'failed';
    }
    const picked = await plugin.pickLocalDirectory();
    if (picked.status === 'cancelled') return 'cancelled';
    if (picked.status !== 'selected' || !picked.treeUri) return 'failed';

    const result = await scanAndPersistAndroidRoot(
        picked.treeUri,
        rootFolderName,
        picked.displayName?.trim() || rootFolderName,
        hooks,
        { reauthorizing: true },
    );
    if (result.mismatch) {
        return 'mismatch';
    }
    return 'restored';
};

/** Removes a root record from Android SAF persistence and releases the OS grant if unused. */
export const releaseAndroidLocalRoot = async (rootFolderName: string): Promise<void> => {
    const roots = await getAndroidLocalRoots();
    const removed: AndroidLocalRootRecord | undefined = roots[rootFolderName];
    if (!removed) return;
    const remainingRoots: AndroidLocalRootsMap = Object.fromEntries(
        Object.entries(roots).filter(([key]) => key !== rootFolderName),
    );
    await saveAndroidLocalRoots(remainingRoots);

    const stillReferenced = Object.values(remainingRoots).some(record => record?.treeUri === removed.treeUri);
    if (!stillReferenced) {
        try {
            await getAndroidNativePlugin()?.releaseLocalDirectory?.({ treeUri: removed.treeUri });
        } catch (error) {
            console.warn(`[AndroidLocalMusic] Failed to release SAF tree permission for "${rootFolderName}":`, error);
        }
    }
};

/** Cleans up an unused Android SAF root record and its snapshot after songs are deleted. */
export const cleanupAndroidLocalRootIfUnused = async (rootFolderName: string): Promise<void> => {
    if ((await getLocalLibrarySnapshot(rootFolderName))?.ignoredFolderPaths?.length) return;
    const allSongs = await getLocalSongs();
    const stillUsed = allSongs.some(song => getRootFolderNameFromSong(song) === rootFolderName);
    if (!stillUsed) {
        await Promise.all([
            releaseAndroidLocalRoot(rootFolderName),
            deleteLocalLibrarySnapshot(rootFolderName),
        ]);
    }
};
