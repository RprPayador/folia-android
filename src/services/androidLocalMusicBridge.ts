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
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
    buildAndroidLocalMediaUrl,
    getAndroidNativePlugin,
    hasAndroidLocalLibraryBridge,
    type AndroidLocalScanProgressEvent,
    type AndroidLocalScanResult,
    type AndroidScannedCoverRecord,
    type AndroidScannedLyricRecord,
} from '../platform/runtime';
import { buildImportedMetadataSnapshot } from '../utils/localSongMetadata';
import { resolveExplicitFileTimedLyricFormat, type ExplicitFileTimedLyricFormat } from '../utils/lyrics/formatDetection';
import { getLocalLyricFilePriority, type LocalLyricFileFormat } from '../utils/lyrics/localLyricFormatOrder';
import { useLyricSettingsStore } from '../stores/useLyricSettingsStore';
import { setStatusMessage } from '../stores/useStatusMessageStore';
import { updateExternalAudioSong } from './externalAudioRegistry';
import {
    deleteLocalLibrarySnapshot,
    deleteLocalLibrarySnapshots,
    deleteLocalSongs as dbDeleteLocalSongs,
    getFromCache,
    getLocalLibrarySnapshot,
    getLocalSong,
    getLocalSongs,
    getLocalSongsByIds,
    saveLocalLibrarySnapshot,
    saveLocalSong,
    saveLocalSongs,
    saveToCache,
} from './db';
import { removeDeletedLocalSongsFromFoliaPlaylists } from './foliaPlaylist/foliaPlaylistService';
import {
    deleteUnreferencedLocalCoverAssets,
    prepareLocalCoverBlob,
    type PreparedLocalCoverBlob,
} from './localCoverAssetService';
import { runLocalFolderMutation } from './localLibraryFolderIgnore';

const ANDROID_LOCAL_ROOTS_CACHE_KEY = 'android_local_roots';
const SNAPSHOT_HASH_SEED = 2166136261;
const KNOWN_AUDIO_EXTENSIONS = /\.(mp3|flac|m4a|wav|ogg|opus|aac|alac|ape|wv|tta|wma|aif|aiff|caf|dsf|dff)$/i;
const PREFERRED_FOLDER_COVER_FILES = ['cover.png', 'cover.jpg', 'cover.jpeg'];
const MAX_ANDROID_LYRIC_FILE_BYTES = 1024 * 1024;
const MAX_PROXY_FETCH_CONCURRENCY = 4;
const SAVE_SONGS_BATCH_SIZE = 200;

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
const inFlightEmbeddedCoverRequests = new Map<string, Promise<LocalSong>>();

interface InFlightRootScan {
    treeUri: string;
    reauthorizing: boolean;
    promise: Promise<ScanAndPersistResult>;
}

const inFlightRootScans = new Map<string, InFlightRootScan>();
const pendingRootScans = new Map<string, Promise<unknown>>();
let pendingAndroidLocalRootsMutation: Promise<unknown> = Promise.resolve();
let activeAndroidScanCount = 0;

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

export const buildSnapshotTreeFromScanResult = (
    rootFolderName: string,
    scanResult: Pick<AndroidLocalScanResult, 'audioTracks' | 'lyrics' | 'covers'>,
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

    const pushSnapshotFile = (
        name: string,
        relativePath: string,
        kind: LocalLibrarySnapshotFile['kind'],
        size: number,
        lastModified: number,
    ) => {
        const lastSlash = relativePath.lastIndexOf('/');
        const parentPath = lastSlash > 0 ? relativePath.slice(0, lastSlash) : rootFolderName;
        const parentNode = ensureFolderNode(parentPath);
        parentNode.files.push({
            name,
            relativePath,
            kind,
            size,
            lastModified,
            signature: buildFileSignature(relativePath, size, lastModified),
        });
    };

    for (const track of scanResult.audioTracks) {
        pushSnapshotFile(track.fileName, track.relativePath, 'audio', track.size, track.lastModified);
    }
    for (const lyric of scanResult.lyrics) {
        pushSnapshotFile(lyric.name, lyric.relativePath, lyric.kind, lyric.size, lyric.lastModified);
    }
    for (const cover of scanResult.covers) {
        pushSnapshotFile(cover.name, cover.relativePath, 'cover', cover.size, cover.lastModified);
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

// Serialize read-modify-write mutations to the single android_local_roots cache entry.
const updateAndroidLocalRoots = <T>(
    updater: (roots: AndroidLocalRootsMap) => { roots: AndroidLocalRootsMap; changed: boolean; result: T },
): Promise<T> => {
    const run = async (): Promise<T> => {
        const currentRoots = await getAndroidLocalRoots();
        const { roots: nextRoots, changed, result } = updater(currentRoots);
        if (changed) {
            await saveAndroidLocalRoots(nextRoots);
        }
        return result;
    };
    const next = pendingAndroidLocalRootsMutation.then(run, run);
    pendingAndroidLocalRootsMutation = next.catch(() => undefined);
    return next;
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

interface IndexedSidecarLyric {
    record: AndroidScannedLyricRecord;
    signature: string;
    format?: ExplicitFileTimedLyricFormat;
    priority: number;
}

interface IndexedSidecarTranslation {
    record: AndroidScannedLyricRecord;
    signature: string;
    priority: number;
}

const indexSidecarLyrics = (
    lyrics: readonly AndroidScannedLyricRecord[],
    lyricFormatOrder: readonly LocalLyricFileFormat[],
) => {
    const lyricMap = new Map<string, IndexedSidecarLyric>();
    const translationMap = new Map<string, IndexedSidecarTranslation>();

    for (const record of lyrics) {
        const basePath = getSidecarLyricBasePath(record.relativePath, record.kind);
        const priority = getLocalLyricFilePriority(record.name, lyricFormatOrder);
        const signature = buildFileSignature(record.relativePath, record.size, record.lastModified);
        if (record.kind === 'translationLyric') {
            const existing = translationMap.get(basePath);
            if (!existing || priority < existing.priority) {
                translationMap.set(basePath, { record, signature, priority });
            }
        } else {
            const existing = lyricMap.get(basePath);
            if (!existing || priority < existing.priority) {
                lyricMap.set(basePath, {
                    record,
                    signature,
                    format: resolveExplicitFileTimedLyricFormat(record.name),
                    priority,
                });
            }
        }
    }

    return { lyricMap, translationMap };
};

const indexFolderCovers = (covers: readonly AndroidScannedCoverRecord[]) => {
    const coverMap = new Map<string, { cover: AndroidScannedCoverRecord; signature: string; priority: number }>();
    for (const cover of covers) {
        const priority = getFolderCoverPriority(cover.name);
        if (priority < 0) continue;
        const existing = coverMap.get(cover.folderName);
        if (!existing || priority < existing.priority) {
            coverMap.set(cover.folderName, {
                cover,
                signature: buildFileSignature(cover.relativePath, cover.size, cover.lastModified),
                priority,
            });
        }
    }
    return coverMap;
};

const indexPreviousSnapshotSignatures = (
    previousSnapshot: LocalLibrarySnapshot | null,
    fallbackLyricFormatOrder: readonly LocalLyricFileFormat[],
) => {
    const lyricSignatures = new Map<string, { signature: string; priority: number }>();
    const translationSignatures = new Map<string, { signature: string; priority: number }>();
    const coverSignatures = new Map<string, { signature: string; priority: number }>();
    if (!previousSnapshot?.tree) {
        return {
            lyricSignatures: new Map<string, string>(),
            translationSignatures: new Map<string, string>(),
            coverSignatures: new Map<string, string>(),
        };
    }

    const previousFormatOrder = previousSnapshot.lyricFormatOrder ?? fallbackLyricFormatOrder;
    const visit = (node: LocalLibrarySnapshotNode) => {
        for (const file of node.files) {
            const signature = file.signature || buildFileSignature(file.relativePath, file.size, file.lastModified);
            if (file.kind === 'lyric') {
                const basePath = getSidecarLyricBasePath(file.relativePath, 'lyric');
                const priority = getLocalLyricFilePriority(file.name, previousFormatOrder);
                const existing = lyricSignatures.get(basePath);
                if (!existing || priority < existing.priority) {
                    lyricSignatures.set(basePath, { signature, priority });
                }
            } else if (file.kind === 'translationLyric') {
                const basePath = getSidecarLyricBasePath(file.relativePath, 'translationLyric');
                const priority = getLocalLyricFilePriority(file.name, previousFormatOrder);
                const existing = translationSignatures.get(basePath);
                if (!existing || priority < existing.priority) {
                    translationSignatures.set(basePath, { signature, priority });
                }
            } else if (file.kind === 'cover') {
                const priority = getFolderCoverPriority(file.name);
                if (priority >= 0) {
                    const existing = coverSignatures.get(node.relativePath);
                    if (!existing || priority < existing.priority) {
                        coverSignatures.set(node.relativePath, { signature, priority });
                    }
                }
            }
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    visit(previousSnapshot.tree);

    return {
        lyricSignatures: new Map(Array.from(lyricSignatures, ([key, entry]) => [key, entry.signature])),
        translationSignatures: new Map(Array.from(translationSignatures, ([key, entry]) => [key, entry.signature])),
        coverSignatures: new Map(Array.from(coverSignatures, ([key, entry]) => [key, entry.signature])),
    };
};

const createConcurrencyLimiter = (maxConcurrent: number) => {
    let activeCount = 0;
    const queue: Array<() => void> = [];

    const runNext = () => {
        if (activeCount >= maxConcurrent) return;
        const next = queue.shift();
        if (!next) return;
        activeCount += 1;
        next();
    };

    return <T>(task: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
        const execute = () => {
            task().then(resolve, reject).finally(() => {
                activeCount -= 1;
                runNext();
            });
        };
        queue.push(execute);
        runNext();
    });
};

const decodeLyricBytes = (buffer: ArrayBuffer): string => {
    const capped = buffer.byteLength > MAX_ANDROID_LYRIC_FILE_BYTES
        ? new Uint8Array(buffer, 0, MAX_ANDROID_LYRIC_FILE_BYTES)
        : new Uint8Array(buffer);
    if (capped.byteLength >= 2) {
        if (capped[0] === 0xFF && capped[1] === 0xFE) {
            return new TextDecoder('utf-16le').decode(capped.subarray(2));
        }
        if (capped[0] === 0xFE && capped[1] === 0xFF) {
            return new TextDecoder('utf-16be').decode(capped.subarray(2));
        }
    }
    if (capped.byteLength >= 3 && capped[0] === 0xEF && capped[1] === 0xBB && capped[2] === 0xBF) {
        return new TextDecoder('utf-8').decode(capped.subarray(3));
    }
    return new TextDecoder('utf-8').decode(capped);
};

const fetchAndroidSidecarLyric = async (
    treeUri: string,
    documentUri: string,
): Promise<string | undefined> => {
    try {
        const url = buildAndroidLocalMediaUrl(treeUri, documentUri, 'lyric');
        const response = await fetch(url);
        if (!response.ok) return undefined;
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength === 0) return undefined;
        const decoded = decodeLyricBytes(buffer);
        return decoded.length > 0 ? decoded : undefined;
    } catch (error) {
        console.warn('[AndroidLocalMusic] Failed to fetch sidecar lyric via local proxy:', error);
        return undefined;
    }
};

const dropDeletedSongsFromPlaylists = async (songIds: string[]): Promise<void> => {
    try {
        await removeDeletedLocalSongsFromFoliaPlaylists(songIds);
    } catch (error) {
        console.warn('[AndroidLocalMusic] Could not remove deleted songs from playlists:', error);
    }
};

interface EmbeddedCoverProbeResult {
    prepared?: PreparedLocalCoverBlob;
    definitivelyMissing: boolean;
}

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

const fetchAndPrepareAndroidEmbeddedCover = async (
    treeUri: string,
    documentUri: string,
): Promise<EmbeddedCoverProbeResult> => {
    try {
        const url = buildAndroidLocalMediaUrl(treeUri, documentUri, 'embeddedCover');
        const response = await fetch(url);
        if (!response.ok) {
            return { definitivelyMissing: response.status === 404 };
        }
        const blob = await response.blob();
        if (blob.size === 0) {
            return { definitivelyMissing: true };
        }
        const prepared = (await prepareLocalCoverBlob(blob)) || undefined;
        return { prepared, definitivelyMissing: false };
    } catch (error) {
        console.warn('[AndroidLocalMusic] Failed to fetch embeddedCover artwork:', error);
        return { definitivelyMissing: false };
    }
};

interface ScanAndPersistResult {
    songs: LocalSong[];
    mismatch?: boolean;
}

interface PreparedReusedTrack {
    kind: 'reused';
    existingSong: LocalSong;
    treeUri: string;
    documentUri: string;
    hasEmbeddedCover?: boolean;
    fileSize: number;
    fileLastModified: number;
    fileSignature: string;
    hasFolderCover: boolean;
    isFolderCoverUnchanged: boolean;
    fetchedFolderCoverAssetId?: string;
    hasSidecarLyric: boolean;
    isLyricUnchanged: boolean;
    sidecarLyricContent?: string;
    sidecarLyricFormat?: ExplicitFileTimedLyricFormat;
    hasSidecarTranslation: boolean;
    isTranslationUnchanged: boolean;
    sidecarTranslationContent?: string;
}

interface PreparedUpdatedTrack {
    kind: 'updated';
    existingSong?: LocalSong;
    track: {
        documentUri: string;
        fileName: string;
        folderName: string;
        relativePath: string;
        size: number;
        lastModified: number;
        mimeType?: string;
        durationMs?: number;
        bitrate?: number;
        trackNumber?: number;
        discNumber?: number;
        hasEmbeddedCover?: boolean;
    };
    treeUri: string;
    fileSignature: string;
    importedMetadata: ReturnType<typeof buildImportedMetadataSnapshot>;
    embeddedMetadataVersion: number;
    nextCoverAssetId?: string;
    nextCoverSource: LocalSong['localCoverSource'];
    sidecarLyricContent?: string;
    sidecarLyricFormat?: ExplicitFileTimedLyricFormat;
    sidecarTranslationContent?: string;
}

type PreparedAndroidTrack = PreparedReusedTrack | PreparedUpdatedTrack;

const hasReusedTrackDiskChanges = (baseSong: LocalSong, nextSong: LocalSong): boolean => (
    baseSong.androidTreeUri !== nextSong.androidTreeUri
    || baseSong.androidDocumentUri !== nextSong.androidDocumentUri
    || baseSong.androidHasEmbeddedCover !== nextSong.androidHasEmbeddedCover
    || baseSong.fileSize !== nextSong.fileSize
    || baseSong.fileLastModified !== nextSong.fileLastModified
    || baseSong.fileSignature !== nextSong.fileSignature
    || baseSong.localCoverAssetId !== nextSong.localCoverAssetId
    || baseSong.localCoverSource !== nextSong.localCoverSource
    || Boolean(baseSong.hasLocalLyrics) !== Boolean(nextSong.hasLocalLyrics)
    || baseSong.localLyricsContent !== nextSong.localLyricsContent
    || baseSong.localLyricsFormat !== nextSong.localLyricsFormat
    || baseSong.localLyricsOrigin !== nextSong.localLyricsOrigin
    || Boolean(baseSong.hasLocalTranslationLyrics) !== Boolean(nextSong.hasLocalTranslationLyrics)
    || baseSong.localTranslationLyricsContent !== nextSong.localTranslationLyricsContent
    || baseSong.localTranslationLyricsOrigin !== nextSong.localTranslationLyricsOrigin
);

const mergeReusedTrackWithLatest = (
    prepared: PreparedReusedTrack,
    baseSong: LocalSong,
): LocalSong => {
    let nextCoverAssetId: string | undefined;
    let nextCoverSource: LocalSong['localCoverSource'];
    if (prepared.hasFolderCover) {
        if (prepared.isFolderCoverUnchanged && baseSong.localCoverSource === 'folder' && baseSong.localCoverAssetId) {
            nextCoverAssetId = baseSong.localCoverAssetId;
            nextCoverSource = 'folder';
        } else if (prepared.fetchedFolderCoverAssetId) {
            nextCoverAssetId = prepared.fetchedFolderCoverAssetId;
            nextCoverSource = 'folder';
        } else if (
            prepared.isFolderCoverUnchanged
            && prepared.existingSong.localCoverSource === 'folder'
            && prepared.existingSong.localCoverAssetId
        ) {
            nextCoverAssetId = prepared.existingSong.localCoverAssetId;
            nextCoverSource = 'folder';
        } else {
            nextCoverAssetId = baseSong.localCoverSource === 'embedded' ? baseSong.localCoverAssetId : undefined;
            nextCoverSource = baseSong.localCoverSource === 'embedded' ? 'embedded' : undefined;
        }
    } else {
        nextCoverAssetId = baseSong.localCoverSource === 'embedded' ? baseSong.localCoverAssetId : undefined;
        nextCoverSource = baseSong.localCoverSource === 'embedded' ? 'embedded' : undefined;
    }

    const keepUploadedLyrics = baseSong.localLyricsOrigin === 'upload';
    const nextLocalLyrics = keepUploadedLyrics
        ? baseSong.localLyricsContent
        : (prepared.hasSidecarLyric
            ? (prepared.isLyricUnchanged
                ? (baseSong.localLyricsContent ?? prepared.sidecarLyricContent)
                : prepared.sidecarLyricContent)
            : undefined);
    const nextLocalLyricsFormat = keepUploadedLyrics
        ? baseSong.localLyricsFormat
        : (nextLocalLyrics
            ? (prepared.sidecarLyricFormat ?? (prepared.isLyricUnchanged ? baseSong.localLyricsFormat : undefined))
            : undefined);
    const nextHasLocalLyrics = keepUploadedLyrics
        ? (baseSong.hasLocalLyrics ?? Boolean(nextLocalLyrics))
        : Boolean(nextLocalLyrics);
    const nextLocalLyricsOrigin: LocalSong['localLyricsOrigin'] = keepUploadedLyrics
        ? baseSong.localLyricsOrigin
        : (nextLocalLyrics ? 'sidecar' : undefined);

    const keepUploadedTranslation = baseSong.localTranslationLyricsOrigin === 'upload';
    const nextTranslationLyrics = keepUploadedTranslation
        ? baseSong.localTranslationLyricsContent
        : (prepared.hasSidecarTranslation
            ? (prepared.isTranslationUnchanged
                ? (baseSong.localTranslationLyricsContent ?? prepared.sidecarTranslationContent)
                : prepared.sidecarTranslationContent)
            : undefined);
    const nextHasLocalTranslationLyrics = keepUploadedTranslation
        ? (baseSong.hasLocalTranslationLyrics ?? Boolean(nextTranslationLyrics))
        : Boolean(nextTranslationLyrics);
    const nextLocalTranslationLyricsOrigin: LocalSong['localTranslationLyricsOrigin'] = keepUploadedTranslation
        ? baseSong.localTranslationLyricsOrigin
        : (nextTranslationLyrics ? 'sidecar' : undefined);

    return {
        ...baseSong,
        androidTreeUri: prepared.treeUri,
        androidDocumentUri: prepared.documentUri,
        androidHasEmbeddedCover: baseSong.androidHasEmbeddedCover ?? prepared.hasEmbeddedCover,
        fileSize: prepared.fileSize,
        fileLastModified: prepared.fileLastModified,
        fileSignature: prepared.fileSignature,
        localCoverAssetId: nextCoverAssetId,
        localCoverSource: nextCoverSource,
        hasLocalLyrics: nextHasLocalLyrics,
        localLyricsContent: nextLocalLyrics,
        localLyricsFormat: nextLocalLyrics ? nextLocalLyricsFormat : undefined,
        localLyricsOrigin: nextLocalLyricsOrigin,
        hasLocalTranslationLyrics: nextHasLocalTranslationLyrics,
        localTranslationLyricsContent: nextTranslationLyrics,
        localTranslationLyricsOrigin: nextLocalTranslationLyricsOrigin,
    };
};

const mergeUpdatedTrackWithLatest = (
    prepared: PreparedUpdatedTrack,
    latestSong: LocalSong | undefined,
): LocalSong => {
    const keepUploadedLyrics = latestSong?.localLyricsOrigin === 'upload';
    const keepUploadedTranslation = latestSong?.localTranslationLyricsOrigin === 'upload';
    const localLyricsContent = keepUploadedLyrics
        ? latestSong.localLyricsContent
        : prepared.sidecarLyricContent;
    const localLyricsFormat = keepUploadedLyrics
        ? latestSong.localLyricsFormat
        : (localLyricsContent ? prepared.sidecarLyricFormat : undefined);
    const localTranslationLyricsContent = keepUploadedTranslation
        ? latestSong.localTranslationLyricsContent
        : prepared.sidecarTranslationContent;
    const titleOrigin = latestSong?.titleOrigin || 'import';

    return {
        ...latestSong,
        id: latestSong?.id || generateAndroidSongId(),
        fileName: prepared.track.fileName,
        filePath: prepared.track.relativePath,
        androidTreeUri: prepared.treeUri,
        androidDocumentUri: prepared.track.documentUri,
        androidHasEmbeddedCover: prepared.track.hasEmbeddedCover,
        duration: prepared.track.durationMs || latestSong?.duration || 0,
        fileSize: prepared.track.size,
        fileLastModified: prepared.track.lastModified,
        fileSignature: prepared.fileSignature,
        mimeType: prepared.track.mimeType || 'audio/*',
        bitrate: prepared.track.bitrate || latestSong?.bitrate || 0,
        addedAt: latestSong?.addedAt || Date.now(),
        title: titleOrigin === 'import' ? prepared.importedMetadata.title : latestSong?.title || prepared.importedMetadata.title,
        titleOrigin,
        importedMetadata: prepared.importedMetadata,
        onlineMetadata: latestSong?.onlineMetadata,
        trackNumber: prepared.track.trackNumber,
        discNumber: prepared.track.discNumber,
        embeddedMetadataVersion: prepared.embeddedMetadataVersion,
        localCoverAssetId: prepared.nextCoverAssetId,
        localCoverSource: prepared.nextCoverSource,
        localCoverNeedsAssetMigration: undefined,
        hasManualLyricSelection: latestSong?.hasManualLyricSelection ?? false,
        folderName: prepared.track.folderName,
        hasLocalLyrics: keepUploadedLyrics
            ? (latestSong.hasLocalLyrics ?? Boolean(localLyricsContent))
            : Boolean(localLyricsContent),
        localLyricsContent,
        localLyricsFormat: localLyricsContent ? localLyricsFormat : undefined,
        localLyricsOrigin: keepUploadedLyrics
            ? latestSong.localLyricsOrigin
            : (localLyricsContent ? 'sidecar' : undefined),
        hasLocalTranslationLyrics: keepUploadedTranslation
            ? (latestSong.hasLocalTranslationLyrics ?? Boolean(localTranslationLyricsContent))
            : Boolean(localTranslationLyricsContent),
        localTranslationLyricsContent,
        localTranslationLyricsOrigin: keepUploadedTranslation
            ? latestSong.localTranslationLyricsOrigin
            : (localTranslationLyricsContent ? 'sidecar' : undefined),
        matchedLyrics: latestSong?.matchedLyrics,
        matchedIsPureMusic: latestSong?.matchedIsPureMusic,
        markedPureMusic: latestSong?.markedPureMusic,
        matchedLyricsSongId: latestSong?.matchedLyricsSongId,
        matchedLyricsSource: latestSong?.matchedLyricsSource,
        matchedLyricsProviderPlatform: latestSong?.matchedLyricsProviderPlatform,
        noAutoMatch: latestSong?.noAutoMatch,
        lyricsSource: latestSong?.lyricsSource,
        useOnlineCover: latestSong?.useOnlineCover,
    };
};

const executeScanAndPersistAndroidRoot = async (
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
        if (!detail || detail.folderName !== rootFolderName) return;
        if (!detail.active && activeAndroidScanCount > 1) return;
        hooks.notifyScanProgress(detail);
    };
    activeAndroidScanCount += 1;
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
        activeAndroidScanCount = Math.max(0, activeAndroidScanCount - 1);
        if (activeAndroidScanCount === 0) {
            hooks.notifyScanProgress({
                active: false,
                folderName: rootFolderName,
                totalSongs: 0,
                completedSongs: 0,
            });
        }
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
    const previousSignatures = indexPreviousSnapshotSignatures(previousSnapshot, lyricFormatOrder);
    const limitProxyFetch = createConcurrencyLimiter(MAX_PROXY_FETCH_CONCURRENCY);
    const coverPromiseCache = new Map<string, Promise<PreparedLocalCoverBlob | undefined>>();
    const lyricPromiseCache = new Map<string, Promise<string | undefined>>();

    const existingFolderCoverAssetByFolder = new Map<string, string>();
    for (const song of existingRootSongs) {
        if (song.folderName && song.localCoverSource === 'folder' && song.localCoverAssetId) {
            if (!existingFolderCoverAssetByFolder.has(song.folderName)) {
                existingFolderCoverAssetByFolder.set(song.folderName, song.localCoverAssetId);
            }
        }
    }

    const resolveFolderCover = (folderName: string): Promise<PreparedLocalCoverBlob | undefined> => {
        const entry = coverMap.get(folderName);
        if (!entry) return Promise.resolve(undefined);
        let pending = coverPromiseCache.get(folderName);
        if (!pending) {
            pending = limitProxyFetch(() => fetchAndPrepareAndroidCover(treeUri, entry.cover.documentUri, 'cover'));
            coverPromiseCache.set(folderName, pending);
        }
        return pending;
    };

    const resolveSidecarLyric = (record: AndroidScannedLyricRecord): Promise<string | undefined> => {
        if (typeof record.content === 'string') {
            return Promise.resolve(record.content.length > 0 ? record.content : undefined);
        }
        const docUri = record.documentUri;
        if (!docUri) return Promise.resolve(undefined);
        let pending = lyricPromiseCache.get(docUri);
        if (!pending) {
            pending = limitProxyFetch(() => fetchAndroidSidecarLyric(treeUri, docUri));
            lyricPromiseCache.set(docUri, pending);
        }
        return pending;
    };

    const preparedTracks = await Promise.all(scanResult.audioTracks.map(async (track): Promise<PreparedAndroidTrack | null> => {
        const existingSong = existingSongsByPath.get(track.relativePath);
        if (existingSong && keptUnreadableSongIds.has(existingSong.id)) return null;

        const signature = buildFileSignature(track.relativePath, track.size, track.lastModified);
        const basePath = getAudioBasePath(track.relativePath);
        const sidecarLyric = lyricMap.get(basePath);
        const sidecarTranslation = translationMap.get(basePath);
        const folderCoverEntry = coverMap.get(track.folderName);
        const isFolderCoverUnchanged = Boolean(
            folderCoverEntry
            && previousSignatures.coverSignatures.get(track.folderName) === folderCoverEntry.signature,
        );

        const keepUploadedLyrics = existingSong?.localLyricsOrigin === 'upload';
        const keepUploadedTranslation = existingSong?.localTranslationLyricsOrigin === 'upload';

        if (track.reused && existingSong) {
            let fetchedFolderCoverAssetId: string | undefined;
            if (
                folderCoverEntry
                && !(isFolderCoverUnchanged && existingSong.localCoverSource === 'folder' && existingSong.localCoverAssetId)
            ) {
                const folderCover = await resolveFolderCover(track.folderName);
                fetchedFolderCoverAssetId = folderCover?.assetId;
            }

            let isLyricUnchanged = false;
            let sidecarLyricContent: string | undefined;
            if (!keepUploadedLyrics && sidecarLyric) {
                isLyricUnchanged = Boolean(
                    existingSong.localLyricsContent
                    && previousSignatures.lyricSignatures.get(basePath) === sidecarLyric.signature,
                );
                sidecarLyricContent = isLyricUnchanged
                    ? existingSong.localLyricsContent
                    : await resolveSidecarLyric(sidecarLyric.record);
            }

            let isTranslationUnchanged = false;
            let sidecarTranslationContent: string | undefined;
            if (!keepUploadedTranslation && sidecarTranslation) {
                isTranslationUnchanged = Boolean(
                    existingSong.localTranslationLyricsContent
                    && previousSignatures.translationSignatures.get(basePath) === sidecarTranslation.signature,
                );
                sidecarTranslationContent = isTranslationUnchanged
                    ? existingSong.localTranslationLyricsContent
                    : await resolveSidecarLyric(sidecarTranslation.record);
            }

            return {
                kind: 'reused',
                existingSong,
                treeUri,
                documentUri: track.documentUri,
                hasEmbeddedCover: track.hasEmbeddedCover,
                fileSize: track.size,
                fileLastModified: track.lastModified,
                fileSignature: signature,
                hasFolderCover: Boolean(folderCoverEntry),
                isFolderCoverUnchanged,
                fetchedFolderCoverAssetId,
                hasSidecarLyric: Boolean(sidecarLyric),
                isLyricUnchanged,
                sidecarLyricContent,
                sidecarLyricFormat: sidecarLyric?.format,
                hasSidecarTranslation: Boolean(sidecarTranslation),
                isTranslationUnchanged,
                sidecarTranslationContent,
            };
        }

        const reusedFolderAssetId = isFolderCoverUnchanged
            ? existingFolderCoverAssetByFolder.get(track.folderName)
            : undefined;
        const folderCover = folderCoverEntry && !reusedFolderAssetId
            ? await resolveFolderCover(track.folderName)
            : undefined;
        const resolvedFolderCoverAssetId = reusedFolderAssetId ?? folderCover?.assetId;

        const filenameFallback = hooks.extractMetadataFromFilename(track.fileName);
        const importedMetadata = buildImportedMetadataSnapshot({
            fileName: track.fileName,
            embeddedTitle: track.title,
            fallbackTitle: filenameFallback.title,
            embeddedArtist: track.artist || track.albumArtist,
            fallbackArtist: filenameFallback.artist,
            embeddedAlbum: track.album,
        });
        const sidecarLyricContent = keepUploadedLyrics
            ? undefined
            : (sidecarLyric ? await resolveSidecarLyric(sidecarLyric.record) : undefined);
        const sidecarTranslationContent = keepUploadedTranslation
            ? undefined
            : (sidecarTranslation ? await resolveSidecarLyric(sidecarTranslation.record) : undefined);
        const nextCoverAssetId = resolvedFolderCoverAssetId;
        const nextCoverSource: LocalSong['localCoverSource'] = resolvedFolderCoverAssetId ? 'folder' : undefined;

        return {
            kind: 'updated',
            existingSong,
            track,
            treeUri,
            fileSignature: signature,
            importedMetadata,
            embeddedMetadataVersion: hooks.embeddedMetadataVersion,
            nextCoverAssetId,
            nextCoverSource,
            sidecarLyricContent,
            sidecarLyricFormat: sidecarLyric?.format,
            sidecarTranslationContent,
        };
    }));

    if (removedSongs.length > 0) {
        const removedIds = removedSongs.map(song => song.id);
        await dbDeleteLocalSongs(removedIds);
        await dropDeletedSongsFromPlaylists(removedIds);
    }

    const rawTree = buildSnapshotTreeFromScanResult(rootFolderName, scanResult, ignoredFolderPaths);
    const snapshot: LocalLibrarySnapshot = {
        rootFolderName,
        androidTreeUri: treeUri,
        scannedAt: Date.now(),
        ignoredFolderPaths,
        lyricFormatOrder,
        tree: graftUnreadableBranches(rawTree, previousSnapshot?.tree, unreadablePaths),
    };

    await updateAndroidLocalRoots((roots) => {
        const existingRoot: AndroidLocalRootRecord | undefined = roots[rootFolderName];
        const nextRoots: AndroidLocalRootsMap = {
            ...roots,
            [rootFolderName]: {
                treeUri,
                displayName: displayName || rootFolderName,
                addedAt: existingRoot?.addedAt || Date.now(),
            },
        };
        return { roots: nextRoots, changed: true, result: undefined };
    });

    // Re-read the latest DB records right before persistence so concurrent user edits
    // made during the native scan or proxy fetches are merged instead of overwritten.
    const candidateSongIds = new Set<string>();
    for (const song of keptUnreadableSongs) {
        candidateSongIds.add(song.id);
    }
    for (const prepared of preparedTracks) {
        if (prepared?.existingSong) {
            candidateSongIds.add(prepared.existingSong.id);
        }
    }
    const latestSongs = candidateSongIds.size > 0
        ? await getLocalSongsByIds(Array.from(candidateSongIds))
        : [];
    const latestSongsById = new Map(latestSongs.map(song => [song.id, song]));
    const staleEmbeddedCoverAssetIds = new Set<string>();
    const songsToPersist: LocalSong[] = [];
    const finalSongs: LocalSong[] = keptUnreadableSongs.map(song => latestSongsById.get(song.id) ?? song);

    for (const prepared of preparedTracks) {
        if (!prepared) continue;
        if (prepared.kind === 'reused') {
            const latestSong = latestSongsById.get(prepared.existingSong.id) ?? prepared.existingSong;
            const mergedSong = mergeReusedTrackWithLatest(prepared, latestSong);
            if (hasReusedTrackDiskChanges(latestSong, mergedSong)) {
                songsToPersist.push(mergedSong);
                finalSongs.push(mergedSong);
            } else {
                finalSongs.push(latestSong);
            }
            continue;
        }

        const latestSong = prepared.existingSong
            ? (latestSongsById.get(prepared.existingSong.id) ?? prepared.existingSong)
            : undefined;
        if (prepared.existingSong) {
            embeddedCoverMissingCache.delete(prepared.existingSong.id);
        }
        for (const previous of [prepared.existingSong, latestSong]) {
            if (
                previous
                && previous.localCoverSource === 'embedded'
                && previous.localCoverAssetId
                && previous.localCoverAssetId !== prepared.nextCoverAssetId
            ) {
                staleEmbeddedCoverAssetIds.add(previous.localCoverAssetId);
            }
        }
        const mergedSong = mergeUpdatedTrackWithLatest(prepared, latestSong);
        songsToPersist.push(mergedSong);
        finalSongs.push(mergedSong);
    }

    for (let i = 0; i < songsToPersist.length; i += SAVE_SONGS_BATCH_SIZE) {
        await saveLocalSongs(songsToPersist.slice(i, i + SAVE_SONGS_BATCH_SIZE));
    }
    if (staleEmbeddedCoverAssetIds.size > 0) {
        await deleteUnreferencedLocalCoverAssets(Array.from(staleEmbeddedCoverAssetIds));
    }
    await saveLocalLibrarySnapshot(snapshot);

    hooks.notifyUpdated();
    return { songs: finalSongs };
};

// Deduplicate identical in-flight root scans and serialize differing scans of the same rootFolderName.
const scanAndPersistAndroidRoot = (
    treeUri: string,
    rootFolderName: string,
    displayName: string,
    hooks: AndroidLocalImportHooks,
    options: { reauthorizing?: boolean } = {},
): Promise<ScanAndPersistResult> => {
    const reauthorizing = Boolean(options.reauthorizing);
    const activeScan = inFlightRootScans.get(rootFolderName);
    if (activeScan && activeScan.treeUri === treeUri && activeScan.reauthorizing === reauthorizing) {
        return activeScan.promise;
    }

    const previousScan = pendingRootScans.get(rootFolderName) ?? Promise.resolve();
    const run = () => executeScanAndPersistAndroidRoot(treeUri, rootFolderName, displayName, hooks, options);
    const scanPromise = previousScan.then(run, run);
    const settledTail = scanPromise.catch(() => undefined);
    const entry: InFlightRootScan = { treeUri, reauthorizing, promise: scanPromise };
    inFlightRootScans.set(rootFolderName, entry);
    pendingRootScans.set(rootFolderName, settledTail);

    void settledTail.finally(() => {
        if (inFlightRootScans.get(rootFolderName) === entry) {
            inFlightRootScans.delete(rootFolderName);
        }
        if (pendingRootScans.get(rootFolderName) === settledTail) {
            pendingRootScans.delete(rootFolderName);
        }
    });

    return scanPromise;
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
    if (picked.status !== 'selected' || !picked.treeUri || picked.persisted === false) {
        throw new Error(picked.message || 'Android folder permission could not be persisted');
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

/** Resolves a same-origin streaming URL for an Android SAF local song or session-authorized external audio URI. */
export const resolveAndroidLocalAudioUrl = async (song: LocalSong): Promise<string | null> => {
    if (!song.androidTreeUri || !song.androidDocumentUri) return null;
    if (song.androidTreeUri === ANDROID_EXTERNAL_AUDIO_TREE_URI) {
        return buildAndroidLocalMediaUrl(song.androidTreeUri, song.androidDocumentUri, 'audio');
    }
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

/** Lazily fetches embedded cover art for an Android SAF or staged external audio song via `/__folia_local_media?kind=embeddedCover`. */
export const ensureAndroidLocalSongCoverAsset = async (song: LocalSong): Promise<LocalSong> => {
    const treeUri = song.androidTreeUri;
    const documentUri = song.androidDocumentUri;
    if (
        !treeUri
        || !documentUri
        || song.androidHasEmbeddedCover === false
    ) {
        return song;
    }
    const isExternalAudio = treeUri === ANDROID_EXTERNAL_AUDIO_TREE_URI;
    const revision = `${song.fileSize}:${song.fileLastModified ?? 0}`;
    if (embeddedCoverMissingCache.get(song.id) === revision) {
        return song;
    }
    const existingRequest = inFlightEmbeddedCoverRequests.get(song.id);
    if (existingRequest) {
        const resolved = await existingRequest;
        if (resolved !== song) {
            if (resolved.localCoverSource === 'embedded' && resolved.localCoverAssetId) {
                Object.assign(song, resolved);
            } else if (resolved.androidHasEmbeddedCover === false && song.androidHasEmbeddedCover === undefined) {
                song.androidHasEmbeddedCover = false;
            }
        }
        return resolved;
    }

    const request = (async (): Promise<LocalSong> => {
        const { prepared, definitivelyMissing } = await fetchAndPrepareAndroidEmbeddedCover(treeUri, documentUri);
        if (!prepared?.assetId) {
            if (!definitivelyMissing) {
                return song;
            }
            embeddedCoverMissingCache.set(song.id, revision);
            if (song.androidHasEmbeddedCover !== undefined) {
                return song;
            }
            if (isExternalAudio) {
                const updatedSong: LocalSong = {
                    ...song,
                    androidHasEmbeddedCover: false,
                };
                Object.assign(song, updatedSong);
                return updatedSong;
            }
            return await runLocalFolderMutation(async () => {
                const latestSong = await getLocalSong(song.id);
                if (!latestSong) {
                    return song;
                }
                const latestRevision = `${latestSong.fileSize}:${latestSong.fileLastModified ?? 0}`;
                if (latestRevision !== revision || latestSong.androidHasEmbeddedCover !== undefined) {
                    return latestSong;
                }
                const updatedSong: LocalSong = {
                    ...latestSong,
                    androidHasEmbeddedCover: false,
                };
                await saveLocalSong(updatedSong);
                Object.assign(song, updatedSong);
                return updatedSong;
            });
        }
        embeddedCoverMissingCache.delete(song.id);

        if (isExternalAudio) {
            const updatedSong: LocalSong = {
                ...song,
                androidHasEmbeddedCover: true,
                localCoverAssetId: prepared.assetId,
                localCoverSource: 'embedded',
            };
            Object.assign(song, updatedSong);
            updateExternalAudioSong(updatedSong);
            return updatedSong;
        }

        return await runLocalFolderMutation(async () => {
            const latestSong = await getLocalSong(song.id);
            if (!latestSong) {
                return song;
            }
            const updatedSong: LocalSong = {
                ...latestSong,
                androidHasEmbeddedCover: true,
                localCoverAssetId: prepared.assetId,
                localCoverSource: 'embedded',
            };
            await saveLocalSong(updatedSong);
            Object.assign(song, updatedSong);
            return updatedSong;
        });
    })();

    inFlightEmbeddedCoverRequests.set(song.id, request);
    try {
        return await request;
    } finally {
        if (inFlightEmbeddedCoverRequests.get(song.id) === request) {
            inFlightEmbeddedCoverRequests.delete(song.id);
        }
    }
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

const releaseTreeUriIfUnreferenced = async (
    treeUri: string,
    roots: AndroidLocalRootsMap,
    contextLabel: string,
): Promise<void> => {
    const stillReferenced = Object.values(roots).some(record => record?.treeUri === treeUri);
    if (stillReferenced) return;
    try {
        await getAndroidNativePlugin()?.releaseLocalDirectory?.({ treeUri });
    } catch (error) {
        console.warn(`[AndroidLocalMusic] Failed to release SAF tree permission for "${contextLabel}":`, error);
    }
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
    if (picked.status !== 'selected' || !picked.treeUri || picked.persisted === false) return 'failed';

    const rootsBefore = await getAndroidLocalRoots();
    const previousTreeUri = rootsBefore[rootFolderName]?.treeUri;

    let result: ScanAndPersistResult;
    try {
        result = await scanAndPersistAndroidRoot(
            picked.treeUri,
            rootFolderName,
            picked.displayName?.trim() || rootFolderName,
            hooks,
            { reauthorizing: true },
        );
    } catch (error) {
        const currentRoots = await getAndroidLocalRoots();
        await releaseTreeUriIfUnreferenced(picked.treeUri, currentRoots, rootFolderName);
        throw error;
    }
    if (result.mismatch) {
        const currentRoots = await getAndroidLocalRoots();
        await releaseTreeUriIfUnreferenced(picked.treeUri, currentRoots, rootFolderName);
        return 'mismatch';
    }
    if (previousTreeUri && previousTreeUri !== picked.treeUri) {
        const rootsAfter = await getAndroidLocalRoots();
        await releaseTreeUriIfUnreferenced(previousTreeUri, rootsAfter, rootFolderName);
    }
    return 'restored';
};

/** Removes a root record from Android SAF persistence and releases the OS grant if unused. */
export const releaseAndroidLocalRoot = async (rootFolderName: string): Promise<void> => {
    const removal = await updateAndroidLocalRoots((roots) => {
        const removed: AndroidLocalRootRecord | undefined = roots[rootFolderName];
        if (!removed) {
            return { roots, changed: false, result: null };
        }
        const remainingRoots: AndroidLocalRootsMap = Object.fromEntries(
            Object.entries(roots).filter(([key]) => key !== rootFolderName),
        );
        return { roots: remainingRoots, changed: true, result: { removed, remainingRoots } };
    });
    if (!removal) return;

    await releaseTreeUriIfUnreferenced(removal.removed.treeUri, removal.remainingRoots, rootFolderName);
};

/** Cleans up unused Android SAF root records and their snapshots in a single library scan after songs are deleted. */
export const cleanupAndroidLocalRootsIfUnused = async (rootFolderNames: Iterable<string>): Promise<void> => {
    const uniqueRoots = Array.from(new Set(rootFolderNames)).filter(Boolean);
    if (uniqueRoots.length === 0) return;

    const snapshots = await Promise.all(uniqueRoots.map(root => getLocalLibrarySnapshot(root)));
    const candidateRoots = uniqueRoots.filter((_, index) => !snapshots[index]?.ignoredFolderPaths?.length);
    if (candidateRoots.length === 0) return;

    let allSongs: LocalSong[];
    try {
        allSongs = await getLocalSongs();
    } catch (error) {
        console.warn(`[AndroidLocalMusic] Skipping SAF root cleanup for "${candidateRoots.join(', ')}" because local songs could not be read:`, error);
        return;
    }

    const usedRoots = new Set<string>();
    for (const song of allSongs) {
        const songRoot = getRootFolderNameFromSong(song);
        if (songRoot) usedRoots.add(songRoot);
    }

    const unusedRoots = candidateRoots.filter(root => !usedRoots.has(root));
    if (unusedRoots.length === 0) return;

    const unusedRootSet = new Set(unusedRoots);
    const releaseRoots = async (): Promise<void> => {
        const removal = await updateAndroidLocalRoots((roots) => {
            const removedEntries: Array<{ rootFolderName: string; treeUri: string }> = [];
            for (const rootFolderName of unusedRoots) {
                const record: AndroidLocalRootRecord | undefined = roots[rootFolderName];
                if (record) {
                    removedEntries.push({ rootFolderName, treeUri: record.treeUri });
                }
            }
            if (removedEntries.length === 0) {
                return { roots, changed: false, result: null };
            }
            const remainingRoots: AndroidLocalRootsMap = Object.fromEntries(
                Object.entries(roots).filter(([key]) => !unusedRootSet.has(key)),
            );
            return { roots: remainingRoots, changed: true, result: { removedEntries, remainingRoots } };
        });
        if (!removal) return;

        const seenTreeUris = new Set<string>();
        for (const entry of removal.removedEntries) {
            if (seenTreeUris.has(entry.treeUri)) continue;
            seenTreeUris.add(entry.treeUri);
            await releaseTreeUriIfUnreferenced(entry.treeUri, removal.remainingRoots, entry.rootFolderName);
        }
    };

    const removeSnapshots = unusedRoots.length === 1
        ? deleteLocalLibrarySnapshot(unusedRoots[0])
        : deleteLocalLibrarySnapshots(unusedRoots);

    await Promise.all([
        releaseRoots(),
        removeSnapshots,
    ]);
};

/** Cleans up an unused Android SAF root record and its snapshot after songs are deleted. */
export const cleanupAndroidLocalRootIfUnused = async (rootFolderName: string): Promise<void> => {
    await cleanupAndroidLocalRootsIfUnused([rootFolderName]);
};
