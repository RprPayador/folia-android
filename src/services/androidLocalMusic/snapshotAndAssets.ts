import type {
    LocalLibrarySnapshot,
    LocalLibrarySnapshotFile,
    LocalLibrarySnapshotNode,
} from '../../types';
import {
    buildAndroidLocalMediaUrl,
    type AndroidLocalScanResult,
    type AndroidScannedCoverRecord,
    type AndroidScannedLyricRecord,
} from '../../platform/runtime';
import { resolveExplicitFileTimedLyricFormat } from '../../utils/lyrics/formatDetection';
import { decodeLyricFileBytes } from '../../utils/lyrics/lyricFileDecoding';
import { getLocalLyricFilePriority, type LocalLyricFileFormat } from '../../utils/lyrics/localLyricFormatOrder';
import { prepareLocalCoverBlob, type PreparedLocalCoverBlob } from '../localCoverAssetService';
import {
    buildFileSignature,
    getFolderCoverPriority,
    getSidecarLyricBasePath,
    hashSnapshotNode,
} from '../localMusic/pathAndSnapshot';
import {
    MAX_ANDROID_LYRIC_FILE_BYTES,
    type EmbeddedCoverProbeResult,
    type IndexedFolderCover,
    type IndexedSidecarLyric,
    type IndexedSidecarTranslation,
    type PreviousSnapshotSignatures,
} from './types';

// Snapshot tree construction, sidecar lyric and folder cover indexing, concurrency limiting, and local proxy asset fetching.

/** Builds a deterministic snapshot tree with FNV-1a hashes from a native Android scan result. */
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

export const indexSidecarLyrics = (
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

export const indexFolderCovers = (
    covers: readonly AndroidScannedCoverRecord[],
): Map<string, IndexedFolderCover> => {
    const coverMap = new Map<string, IndexedFolderCover>();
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

export const indexPreviousSnapshotSignatures = (
    previousSnapshot: LocalLibrarySnapshot | null,
    fallbackLyricFormatOrder: readonly LocalLyricFileFormat[],
): PreviousSnapshotSignatures => {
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

export const createConcurrencyLimiter = (maxConcurrent: number) => {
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

/** Fetches a sidecar lyric file via the Android local proxy, caps its size at 1 MiB, and decodes it with shared lyric decoding. */
export const fetchAndroidSidecarLyric = async (
    treeUri: string,
    documentUri: string,
): Promise<string | undefined> => {
    try {
        const url = buildAndroidLocalMediaUrl(treeUri, documentUri, 'lyric');
        const response = await fetch(url);
        if (!response.ok) return undefined;
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength === 0) return undefined;
        const capped = buffer.byteLength > MAX_ANDROID_LYRIC_FILE_BYTES
            ? new Uint8Array(buffer, 0, MAX_ANDROID_LYRIC_FILE_BYTES)
            : new Uint8Array(buffer);
        const decoded = await decodeLyricFileBytes(capped);
        return decoded.length > 0 ? decoded : undefined;
    } catch (error) {
        console.warn('[AndroidLocalMusic] Failed to fetch sidecar lyric via local proxy:', error);
        return undefined;
    }
};

export const fetchAndPrepareAndroidCover = async (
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

export const fetchAndPrepareAndroidEmbeddedCover = async (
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
