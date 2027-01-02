import type { LocalLibrarySnapshot, LocalLibrarySnapshotFile, LocalLibrarySnapshotNode, LocalSong } from '../../types';
import i18n from '../../i18n/config';
import { resolveExplicitFileTimedLyricFormat, type ExplicitFileTimedLyricFormat } from '../../utils/lyrics/formatDetection';
import { createFoliaIgnoreMatcher, isIgnoredByFoliaMatchers, type FoliaIgnoreMatcher } from '../../utils/foliaIgnore';
import { getLocalLyricFilePriority, isSameLocalLyricFormatOrder, normalizeLocalLyricFormatOrder, type LocalLyricFileFormat } from '../../utils/lyrics/localLyricFormatOrder';
import { hasElectronMethod } from '../../platform/runtime';

// Local library constants, errors, events, path/filename parsing, snapshot tree traversal, and incremental diff planning.

export const EMBEDDED_METADATA_VERSION = 7;
export const LOCAL_MUSIC_UPDATED_EVENT = 'folia-local-music-updated';
export const LOCAL_MUSIC_SCAN_PROGRESS_EVENT = 'folia-local-music-scan-progress';

export const IMPORT_CONCURRENCY = 6;
export const HYDRATION_BATCH_SIZE = 25;
export const HYDRATION_REFRESH_EVERY = 100;

const BROWSER_AUDIO_EXTENSIONS = /\.(mp3|flac|m4a|wav|ogg|opus|aac)$/i;
const ELECTRON_FALLBACK_AUDIO_EXTENSIONS = /\.(alac|ape|wv|tta|wma|aif|aiff|caf|dsf|dff)$/i;
const KNOWN_AUDIO_EXTENSIONS = /\.(mp3|flac|m4a|wav|ogg|opus|aac|alac|ape|wv|tta|wma|aif|aiff|caf|dsf|dff)$/i;
const LYRIC_EXTENSIONS = /\.(lrc|vtt|ttml|qrc|yrc|krc|fia)$/i;
const TRANSLATION_LYRIC_EXTENSIONS = /\.t\.(lrc|vtt)$/i;
const SNAPSHOT_HASH_SEED = 2166136261;
const PREFERRED_FOLDER_COVER_FILES = ['cover.png', 'cover.jpg', 'cover.jpeg'];

export interface FileEntryForImport {
    handle: FileSystemFileHandle;
    file: File;
    folderName: string;
    relativePath: string;
    // A sidecar lyric file of this track was added or modified on disk since the last scan.
    sidecarLyricFilesChanged?: boolean;
}

export interface LocalLyricFileCandidate {
    file: File;
    format?: ExplicitFileTimedLyricFormat;
}

export interface SnapshotTraversalFile {
    handle: FileSystemFileHandle;
    file: File;
}

export interface SnapshotTraversalResult {
    tree: LocalLibrarySnapshotNode;
    relevantFileCount: number;
    filesByPath: Map<string, SnapshotTraversalFile>;
}

/** 一次遍历里顺带记下的事，整棵树共用一份。 */
export interface SnapshotTraversalNotes {
    /** 列不出内容的子目录、读不出来的单个文件（盘上暂时读不到）：它们已有的歌保留不动，不算被删。 */
    unreadablePaths: Set<string>;
    /** 读到的 .foliaignore 规则条数：有规则时「一个文件都没读到」可能是用户自己忽略的。 */
    ignoreRuleCount: number;
}

export interface ImportDiffPlan {
    changedEntries: FileEntryForImport[];
    reusedSongs: LocalSong[];
    removedSongs: LocalSong[];
    /** 这次遍历读到的 .foliaignore 规则条数。 */
    ignoreRuleCount: number;
    totalAudioFiles: number;
    relevantFileCount: number;
    lrcMap: Map<string, LocalLyricFileCandidate>;
    tlrcMap: Map<string, File>;
    coverMap: Map<string, File>;
    snapshot: LocalLibrarySnapshot;
}

export interface LocalMusicScanProgressDetail {
    active: boolean;
    folderName: string;
    totalSongs: number;
    completedSongs: number;
}

export interface ResolveRootFolderNameOptions {
    preferFolderName?: boolean;
    trim?: boolean;
}

/**
 * 导入的文件夹这次扫不了，整次扫描已经放弃：曲库里的歌、存下的快照都没有动。
 * - unreadable：根目录列不出内容（移动硬盘没插、NAS 离线）。
 * - empty：根目录读得到，但一个文件都没读到，而曲库里这个文件夹原本有歌——多半是挂载点还在、盘不在。
 *   真要清空一个文件夹，用「移除文件夹」。
 */
export class LocalFolderUnavailableError extends Error {
    constructor(
        public readonly rootFolderName: string,
        public readonly reason: 'unreadable' | 'empty',
        options?: { cause?: unknown },
    ) {
        // message 用界面语言写：有的调用方（Bravais 的状态行、设置里的文件夹监视）会把它原样显示出来。
        super(i18n.t(reason === 'empty' ? 'localMusic.folderScanEmpty' : 'localMusic.folderUnreadable', { folder: rootFolderName }), options);
        this.name = 'LocalFolderUnavailableError';
    }
}

/**
 * The root's saved handle is gone or no longer answers (see DEAD_HANDLE_TIMEOUT_MS): the folder may be fine,
 * but it can only be reached again by picking it (reauthorizeLocalRoot). A kind of unreadable folder, so the
 * callers that report unreadable folders report this one too.
 */
export class LocalFolderAccessLostError extends LocalFolderUnavailableError {
    constructor(rootFolderName: string) {
        super(rootFolderName, 'unreadable');
        this.name = 'LocalFolderAccessLostError';
    }
}

/** The picked folder is not the lost root's: rescanning it would take most of the root's songs for deleted. */
export class PickedFolderMismatchError extends Error {
    constructor(rootFolderName: string, removed: number, total: number) {
        super(`Picked folder would remove ${removed} of ${total} songs of "${rootFolderName}"`);
        this.name = 'PickedFolderMismatchError';
    }
}

export function formatImportDuration(ms: number): string {
    if (ms < 1000) {
        return `${ms.toFixed(1)}ms`;
    }

    return `${(ms / 1000).toFixed(2)}s`;
}

export function notifyLocalMusicUpdated(): void {
    window.dispatchEvent(new CustomEvent(LOCAL_MUSIC_UPDATED_EVENT));
}

export function notifyLocalMusicScanProgress(detail: LocalMusicScanProgressDetail): void {
    window.dispatchEvent(new CustomEvent(LOCAL_MUSIC_SCAN_PROGRESS_EVENT, { detail }));
}

// Generate UUID for local songs
export function generateId(): string {
    return `local_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

/**
 * Resolves the root folder name of a local song, preserving caller-specific fallback priority
 * (`filePath || folderName` vs `folderName || filePath`) and optional `trim()` semantics.
 */
export function resolveLocalSongRootFolderName(
    song: Pick<LocalSong, 'filePath' | 'folderName'>,
    options: ResolveRootFolderNameOptions = {},
): string | null {
    const pathLike = options.preferFolderName
        ? (song.folderName || song.filePath)
        : (song.filePath || song.folderName);
    if (!pathLike) return null;

    const rawRootFolderName = pathLike.split('/')[0] ?? '';
    const rootFolderName = options.trim ? rawRootFolderName.trim() : rawRootFolderName;
    return rootFolderName || null;
}

export function relativePathInRoot(song: Pick<LocalSong, 'filePath'>, rootFolderName: string): string {
    return song.filePath.startsWith(`${rootFolderName}/`)
        ? song.filePath.slice(rootFolderName.length + 1)
        : song.filePath;
}

// Extract basic metadata from filename.
// Expected format: "Artist - Title.mp3", "Artist-Title.mp3", or "Title.mp3".
export function extractMetadataFromFilename(fileName: string): { title?: string; artist?: string; } {
    // 去掉扩展名
    let nameWithoutExt = fileName.replace(KNOWN_AUDIO_EXTENSIONS, '');

    // 去掉开头的cue切分产生的序号 "01. ", "01 - ", or "1-01 "
    nameWithoutExt = nameWithoutExt.replace(/^\d{1,3}(?:[-.]\d{1,3})?(?:\s*[-.]\s*|\s+)/, '');

    // 分割艺术家和标题 - 尝试 " - " (带空格)
    const parts = nameWithoutExt.split(' - ');
    if (parts.length === 2) {
        return {
            artist: parts[0].trim(),
            title: parts[1].trim(),
        };
    }

    // 尝试 "-" (不带空格) - 但要确保不是单词中间的连字符
    // 我们检查最后一个"-"是否可能是分隔符
    const lastDashIndex = nameWithoutExt.lastIndexOf('-');
    if (lastDashIndex > 0 && lastDashIndex < nameWithoutExt.length - 1) {
        const potentialTitle = nameWithoutExt.substring(0, lastDashIndex).trim();
        const potentialArtist = nameWithoutExt.substring(lastDashIndex + 1).trim();

        // 如果分割后的两部分都有内容，使用这个分割
        if (potentialTitle && potentialArtist) {
            return {
                artist: potentialArtist,
                title: potentialTitle,
            };
        }
    }

    return {
        title: nameWithoutExt.trim(),
    };
}

function canImportElectronFallbackAudio(): boolean {
    return hasElectronMethod('requestTranscodeFallback');
}

export function isAudioFile(file: File): boolean {
    return BROWSER_AUDIO_EXTENSIONS.test(file.name)
        || (canImportElectronFallbackAudio() && ELECTRON_FALLBACK_AUDIO_EXTENSIONS.test(file.name));
}

export function isAudioFileName(fileName: string): boolean {
    return BROWSER_AUDIO_EXTENSIONS.test(fileName)
        || (canImportElectronFallbackAudio() && ELECTRON_FALLBACK_AUDIO_EXTENSIONS.test(fileName));
}

export function getFolderCoverPriority(fileName: string): number {
    return PREFERRED_FOLDER_COVER_FILES.indexOf(fileName.toLowerCase());
}

export function getParentRelativePath(relativePath: string): string {
    const lastSlashIndex = relativePath.lastIndexOf('/');
    return lastSlashIndex === -1 ? '' : relativePath.slice(0, lastSlashIndex);
}

export function getAudioBasePath(relativePath: string): string {
    return relativePath.replace(KNOWN_AUDIO_EXTENSIONS, '');
}

export function getSidecarLyricBasePath(relativePath: string, kind: 'lyric' | 'translationLyric'): string {
    const withoutLyricSuffix = kind === 'translationLyric'
        ? relativePath.replace(/\.t\.(lrc|vtt)$/i, '')
        : relativePath.replace(/\.(lrc|vtt|ttml|qrc|yrc|krc|fia)$/i, '');

    // Support both "track.lrc" and "track.mp3.lrc" style sidecar lyrics.
    return getAudioBasePath(withoutLyricSuffix);
}

// Sidecar lyric base paths whose winning file differs between two format orders. Only these
// tracks need their lyrics re-read after the user reorders formats.
function collectLyricBasePathsAffectedByFormatOrder(
    files: LocalLibrarySnapshotFile[],
    previousOrder: readonly LocalLyricFileFormat[],
    nextOrder: readonly LocalLyricFileFormat[],
): Set<string> {
    const pickWinners = (order: readonly LocalLyricFileFormat[]) => {
        const winners = new Map<string, { relativePath: string; priority: number; }>();
        files.forEach((file) => {
            if (file.kind !== 'lyric' && file.kind !== 'translationLyric') {
                return;
            }
            const key = `${file.kind}:${getSidecarLyricBasePath(file.relativePath, file.kind)}`;
            const priority = getLocalLyricFilePriority(file.name, order);
            const existing = winners.get(key);
            if (!existing || priority < existing.priority) {
                winners.set(key, { relativePath: file.relativePath, priority });
            }
        });
        return winners;
    };

    const previousWinners = pickWinners(previousOrder);
    const affected = new Set<string>();
    pickWinners(nextOrder).forEach((winner, key) => {
        if (previousWinners.get(key)?.relativePath !== winner.relativePath) {
            affected.add(key.slice(key.indexOf(':') + 1));
        }
    });
    return affected;
}

export function getSnapshotFileKind(fileName: string): LocalLibrarySnapshotFile['kind'] {
    const lowerName = fileName.toLowerCase();
    if (TRANSLATION_LYRIC_EXTENSIONS.test(lowerName)) {
        return 'translationLyric';
    }
    if (LYRIC_EXTENSIONS.test(lowerName)) {
        return 'lyric';
    }
    if (getFolderCoverPriority(lowerName) !== -1) {
        return 'cover';
    }
    if (isAudioFileName(fileName)) {
        return 'audio';
    }
    return 'other';
}

export function buildFileSignature(relativePath: string, size: number, lastModified: number): string {
    return `${relativePath}::${size}::${lastModified}`;
}

export function hashString(input: string): string {
    let hash = SNAPSHOT_HASH_SEED;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }

    return (hash >>> 0).toString(16).padStart(8, '0');
}

export function hashSnapshotNode(
    relativePath: string,
    files: LocalLibrarySnapshotFile[],
    children: LocalLibrarySnapshotNode[],
): string {
    const normalizedFiles = files
        .map(file => `${file.kind}:${file.relativePath}:${file.size}:${file.lastModified}`)
        .sort()
        .join('|');
    const normalizedChildren = children
        .map(child => `${child.relativePath}:${child.hash}`)
        .sort()
        .join('|');

    return hashString(`${relativePath}__${normalizedFiles}__${normalizedChildren}`);
}

export const isUnderAnyPath = (path: string, parents: ReadonlySet<string>): boolean => {
    for (const parent of parents) {
        if (path === parent || path.startsWith(`${parent}/`)) return true;
    }
    return false;
};

// 读不到的子目录在新快照里沿用上一次的那一支：下次读得到时，里面没变的文件不会被当成新文件重新导入。
// 上一次的快照里没有这一支（或者根本没有上一次的快照）就留着空的那一支。
export const graftUnreadableSnapshotBranches = (
    tree: LocalLibrarySnapshotNode,
    previousTree: LocalLibrarySnapshotNode | undefined,
    unreadablePaths: ReadonlySet<string>,
): LocalLibrarySnapshotNode => {
    if (unreadablePaths.size === 0 || !previousTree) return tree;
    const previousByPath = new Map<string, LocalLibrarySnapshotNode>();
    const indexPrevious = (previous: LocalLibrarySnapshotNode) => {
        previousByPath.set(previous.relativePath, previous);
        previous.children.forEach(indexPrevious);
    };
    indexPrevious(previousTree);
    const graft = (current: LocalLibrarySnapshotNode): LocalLibrarySnapshotNode => {
        if (unreadablePaths.has(current.relativePath)) return previousByPath.get(current.relativePath) ?? current;
        const children = current.children.map(graft);
        if (children.every((child, index) => child === current.children[index])) return current;
        return { ...current, children, hash: hashSnapshotNode(current.relativePath, current.files, children) };
    };
    return graft(tree);
};

export async function mapWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) {
        return [];
    }

    const results = new Array<R>(items.length);
    let nextIndex = 0;

    const worker = async () => {
        while (nextIndex < items.length) {
            const currentIndex = nextIndex++;
            results[currentIndex] = await mapper(items[currentIndex], currentIndex);
        }
    };

    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
}

export async function loadFoliaIgnoreMatcher(
    ignoreHandle: FileSystemFileHandle | undefined,
    baseDirectory: string,
    directoryName: string,
): Promise<FoliaIgnoreMatcher> {
    if (!ignoreHandle) {
        return createFoliaIgnoreMatcher('', baseDirectory);
    }

    try {
        const ignoreFile = await ignoreHandle.getFile();
        const matcher = createFoliaIgnoreMatcher(await ignoreFile.text(), baseDirectory);
        console.log(`[LocalMusic][Import] Loaded ${matcher.ruleCount} .foliaignore rules from "${directoryName}".`);
        return matcher;
    } catch (error) {
        console.warn(`[LocalMusic][Import] Failed to read .foliaignore from "${directoryName}":`, error);
        return createFoliaIgnoreMatcher('', baseDirectory);
    }
}

export async function buildSnapshotTree(
    handle: FileSystemDirectoryHandle,
    currentPath: string,
    rootFolderName: string,
    inheritedIgnoreMatchers: readonly FoliaIgnoreMatcher[],
    filesByPath = new Map<string, SnapshotTraversalFile>(),
    ignoredFolderPaths: ReadonlySet<string> = new Set(),
    notes: SnapshotTraversalNotes = { unreadablePaths: new Set(), ignoreRuleCount: 0 },
): Promise<SnapshotTraversalResult> {
    const files: LocalLibrarySnapshotFile[] = [];
    const children: LocalLibrarySnapshotNode[] = [];
    let relevantFileCount = 0;

    const directoryRelativePath = currentPath === rootFolderName
        ? ''
        : currentPath.slice(rootFolderName.length + 1);
    const childEntries: Array<FileSystemHandle> = [];

    try {
        const iterableHandle = handle as FileSystemDirectoryHandle & {
            values(): AsyncIterableIterator<FileSystemHandle>;
        };
        for await (const entry of iterableHandle.values()) {
            childEntries.push(entry);
        }
    } catch (error) {
        // 根目录都列不出来：这不是「里面的文件被删光了」，整次扫描放弃，由调用方决定怎么说。
        if (currentPath === rootFolderName) {
            throw new LocalFolderUnavailableError(rootFolderName, 'unreadable', { cause: error });
        }
        console.warn(`[LocalMusic][Import] Skip unreadable directory "${currentPath}":`, error);
        notes.unreadablePaths.add(currentPath);

        return {
            tree: {
                name: handle.name,
                relativePath: currentPath,
                hash: hashSnapshotNode(currentPath, [], []),
                files: [],
                children: [],
            },
            relevantFileCount: 0,
            filesByPath,
        };
    }

    childEntries.sort((a, b) => a.name.localeCompare(b.name));
    const ignoreHandle = childEntries.find(entry => entry.kind === 'file' && entry.name === '.foliaignore');
    const localIgnoreMatcher = await loadFoliaIgnoreMatcher(
        ignoreHandle as FileSystemFileHandle | undefined,
        directoryRelativePath,
        handle.name,
    );
    const ignoreMatchers = localIgnoreMatcher.ruleCount > 0
        ? [...inheritedIgnoreMatchers, localIgnoreMatcher]
        : inheritedIgnoreMatchers;
    notes.ignoreRuleCount += localIgnoreMatcher.ruleCount;

    for (const entry of childEntries) {
        if (entry.name === '.foliaignore') {
            continue;
        }

        const entryPath = `${currentPath}/${entry.name}`;
        if (entry.kind === 'directory' && ignoredFolderPaths.has(entryPath)) {
            children.push({ name: entry.name, relativePath: entryPath, ignored: true, hash: '', files: [], children: [] });
            continue;
        }
        const importRelativePath = entryPath.startsWith(`${rootFolderName}/`)
            ? entryPath.slice(rootFolderName.length + 1)
            : entryPath;
        if (isIgnoredByFoliaMatchers(ignoreMatchers, importRelativePath, entry.kind === 'directory')) {
            continue;
        }

        if (entry.kind === 'directory') {
            const childPath = entryPath;

            try {
                const childResult = await buildSnapshotTree(
                    entry as FileSystemDirectoryHandle,
                    childPath,
                    rootFolderName,
                    ignoreMatchers,
                    filesByPath,
                    ignoredFolderPaths,
                    notes,
                );
                children.push(childResult.tree);
                relevantFileCount += childResult.relevantFileCount;
            } catch (error) {
                console.warn(`[LocalMusic][Import] Skip failed child directory "${childPath}":`, error);
                // 和列不出内容的目录一样对待：留一支空的占位，它下面已有的歌保留。
                notes.unreadablePaths.add(childPath);
                children.push({ name: entry.name, relativePath: childPath, hash: hashSnapshotNode(childPath, [], []), files: [], children: [] });
            }

            continue;
        }

        const kind = getSnapshotFileKind(entry.name);
        if (kind === 'other') {
            continue;
        }

        const fileHandle = entry as FileSystemFileHandle;

        try {
            const file = await fileHandle.getFile();
            const relativePath = `${currentPath}/${file.name}`;
            const signature = buildFileSignature(relativePath, file.size, file.lastModified);

            files.push({
                name: file.name,
                relativePath,
                kind,
                size: file.size,
                lastModified: file.lastModified,
                signature,
            });
            filesByPath.set(relativePath, { handle: fileHandle, file });
            relevantFileCount += 1;
        } catch (error) {
            console.warn(`[LocalMusic][Import] Skip unreadable file "${currentPath}/${entry.name}":`, error);
            // 目录列得出来、文件却读不到（扫到一半盘掉线了）：这首歌同样保留，不算被删。
            notes.unreadablePaths.add(`${currentPath}/${entry.name}`);
        }
    }

    const tree: LocalLibrarySnapshotNode = {
        name: handle.name,
        relativePath: currentPath,
        hash: hashSnapshotNode(currentPath, files, children),
        files,
        children,
    };

    return { tree, relevantFileCount, filesByPath };
}

export function flattenSnapshotFiles(
    node: LocalLibrarySnapshotNode,
    target = new Map<string, LocalLibrarySnapshotFile>(),
): Map<string, LocalLibrarySnapshotFile> {
    node.files.forEach(file => {
        target.set(file.relativePath, file);
    });
    node.children.forEach(child => flattenSnapshotFiles(child, target));
    return target;
}

export async function collectImportDiffPlan(
    rootFolderName: string,
    dirHandle: FileSystemDirectoryHandle,
    existingSongs: LocalSong[],
    previousSnapshot: LocalLibrarySnapshot | null,
    lyricFormatOrder: LocalLyricFileFormat[],
    onReuseSongHandle?: (songId: string, handle: FileSystemFileHandle) => void,
): Promise<ImportDiffPlan> {
    const ignoredFolderPaths = previousSnapshot?.ignoredFolderPaths || [];
    const notes: SnapshotTraversalNotes = { unreadablePaths: new Set(), ignoreRuleCount: 0 };
    const traversalResult = await buildSnapshotTree(dirHandle, rootFolderName, rootFolderName, [], new Map(), new Set(ignoredFolderPaths), notes);
    const { unreadablePaths } = notes;
    const snapshot: LocalLibrarySnapshot = {
        rootFolderName,
        scannedAt: Date.now(),
        ignoredFolderPaths,
        lyricFormatOrder,
        tree: graftUnreadableSnapshotBranches(traversalResult.tree, previousSnapshot?.tree, unreadablePaths),
    };

    const currentFiles = flattenSnapshotFiles(snapshot.tree);
    const previousFiles = previousSnapshot ? flattenSnapshotFiles(previousSnapshot.tree) : new Map<string, LocalLibrarySnapshotFile>();
    const existingSongsByPath = new Map(existingSongs.map(song => [song.filePath, song]));
    const currentAudioPaths = new Set<string>();
    const changedAudioPaths = new Set<string>();
    const changedLyricBasePaths = new Set<string>();
    // Subset of changedLyricBasePaths whose files changed on disk, as opposed to only being
    // re-ranked by a format order change. Only these may replace lyrics the user uploaded.
    const lyricFileChangedBasePaths = new Set<string>();
    const changedCoverFolders = new Set<string>();
    // Built in the same pass over the current files, so mapping a changed sidecar or folder cover
    // back to its tracks is a lookup instead of a scan of the whole library per path.
    const audioPathsByBasePath = new Map<string, string[]>();
    const audioPathsByFolder = new Map<string, string[]>();
    const appendToGroup = (groups: Map<string, string[]>, key: string, value: string) => {
        const group = groups.get(key);
        if (group) {
            group.push(value);
        } else {
            groups.set(key, [value]);
        }
    };
    const lyricCandidates = new Map<string, { file: File; priority: number; format?: ExplicitFileTimedLyricFormat; }>();
    const translationLyricCandidates = new Map<string, { file: File; priority: number; }>();
    const coverCandidates = new Map<string, { file: File; priority: number; }>();

    currentFiles.forEach((file) => {
        const previousFile = previousFiles.get(file.relativePath);
        const hasChanged = !previousFile || previousFile.signature !== file.signature || previousFile.kind !== file.kind;

        if (file.kind === 'audio') {
            currentAudioPaths.add(file.relativePath);
            appendToGroup(audioPathsByBasePath, getAudioBasePath(file.relativePath), file.relativePath);
            appendToGroup(audioPathsByFolder, getParentRelativePath(file.relativePath), file.relativePath);
            if (hasChanged || !existingSongsByPath.has(file.relativePath)) {
                changedAudioPaths.add(file.relativePath);
            }
            return;
        }

        if (hasChanged && (file.kind === 'lyric' || file.kind === 'translationLyric')) {
            const basePath = getSidecarLyricBasePath(file.relativePath, file.kind);
            changedLyricBasePaths.add(basePath);
            lyricFileChangedBasePaths.add(basePath);
        }

        if (file.kind === 'cover' && hasChanged) {
            changedCoverFolders.add(getParentRelativePath(file.relativePath));
        }
    });

    // Snapshots written before the order became configurable were scanned with the default order.
    const previousLyricFormatOrder = normalizeLocalLyricFormatOrder(previousSnapshot?.lyricFormatOrder);
    if (previousSnapshot && !isSameLocalLyricFormatOrder(previousLyricFormatOrder, lyricFormatOrder)) {
        collectLyricBasePathsAffectedByFormatOrder(Array.from(currentFiles.values()), previousLyricFormatOrder, lyricFormatOrder)
            .forEach(basePath => changedLyricBasePaths.add(basePath));
    }

    const previousAudioPaths = Array.from(previousFiles.values())
        .filter(file => file.kind === 'audio')
        .map(file => file.relativePath);

    previousAudioPaths.forEach((relativePath) => {
        if (!currentAudioPaths.has(relativePath)) {
            const removedSong = existingSongsByPath.get(relativePath);
            if (removedSong) {
                existingSongsByPath.delete(relativePath);
            }
        }
    });

    // "Track.mp3" and "Track.flac" share one sidecar, so every track with that base path is rebuilt.
    changedLyricBasePaths.forEach(basePath => {
        audioPathsByBasePath.get(basePath)?.forEach(audioPath => changedAudioPaths.add(audioPath));
    });

    previousFiles.forEach((file) => {
        if (file.kind === 'cover' && !currentFiles.has(file.relativePath)) {
            changedCoverFolders.add(getParentRelativePath(file.relativePath));
        }
    });

    changedCoverFolders.forEach(folderPath => {
        audioPathsByFolder.get(folderPath)?.forEach(audioPath => changedAudioPaths.add(audioPath));
    });

    const changedEntries: FileEntryForImport[] = [];
    // 读不到的子目录下已有的歌：原样留着（不删、不重读），等目录读得到的那次扫描再对账。
    const keptUnreadableSongs = unreadablePaths.size > 0
        ? existingSongs.filter(song => isUnderAnyPath(song.filePath, unreadablePaths))
        : [];
    const keptUnreadableSongIds = new Set(keptUnreadableSongs.map(song => song.id));
    const reusedSongs: LocalSong[] = [...keptUnreadableSongs];
    const removedSongs = existingSongs.filter(song => !currentAudioPaths.has(song.filePath) && !keptUnreadableSongIds.has(song.id));
    const allRelevantFiles = Array.from(currentFiles.values()).sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    for (const snapshotFile of allRelevantFiles) {
        const traversedFile = traversalResult.filesByPath.get(snapshotFile.relativePath);
        if (!traversedFile) {
            // 沿用上一次快照的那一支（目录这次读不到）本来就没有句柄，不用报。
            if (!isUnderAnyPath(snapshotFile.relativePath, unreadablePaths)) {
                console.warn(`[LocalMusic][Import] Missing traversed file handle for "${snapshotFile.relativePath}".`);
            }
            continue;
        }

        const pathSegments = snapshotFile.relativePath.split('/');
        const folderName = pathSegments.slice(0, -1).join('/');

        if (snapshotFile.kind === 'lyric' || snapshotFile.kind === 'translationLyric') {
            const baseName = getSidecarLyricBasePath(snapshotFile.relativePath, snapshotFile.kind);
            const priority = getLocalLyricFilePriority(snapshotFile.name, lyricFormatOrder);
            const format = resolveExplicitFileTimedLyricFormat(snapshotFile.name);

            if (snapshotFile.kind === 'translationLyric') {
                const existingTranslationLyric = translationLyricCandidates.get(baseName);
                if (!existingTranslationLyric || priority < existingTranslationLyric.priority) {
                    translationLyricCandidates.set(baseName, { file: traversedFile.file, priority });
                }
            } else {
                const existingLyric = lyricCandidates.get(baseName);
                if (!existingLyric || priority < existingLyric.priority) {
                    lyricCandidates.set(baseName, { file: traversedFile.file, priority, format });
                }
            }
            continue;
        }

        if (snapshotFile.kind === 'cover') {
            const folderKey = getParentRelativePath(snapshotFile.relativePath);
            const priority = getFolderCoverPriority(snapshotFile.name);
            const existingCover = coverCandidates.get(folderKey);

            if (!existingCover || priority < existingCover.priority) {
                coverCandidates.set(folderKey, { file: traversedFile.file, priority });
            }
            continue;
        }

        if (snapshotFile.kind !== 'audio') {
            continue;
        }

        const existingSong = existingSongsByPath.get(snapshotFile.relativePath);
        // 已经整支保留的歌不再对账（子目录读到一半才出错时，它的一部分文件可能已经有句柄了）。
        if (existingSong && keptUnreadableSongIds.has(existingSong.id)) continue;

        if (
            changedAudioPaths.has(snapshotFile.relativePath)
            || !existingSong
            || existingSong.embeddedMetadataVersion !== EMBEDDED_METADATA_VERSION
            || existingSong.localCoverNeedsAssetMigration
        ) {
            changedEntries.push({
                handle: traversedFile.handle,
                file: traversedFile.file,
                folderName,
                relativePath: snapshotFile.relativePath,
                sidecarLyricFilesChanged: lyricFileChangedBasePaths.has(getAudioBasePath(snapshotFile.relativePath)),
            });
            continue;
        }

        onReuseSongHandle?.(existingSong.id, traversedFile.handle);
        existingSong.fileHandle = traversedFile.handle;
        existingSong.fileSize = snapshotFile.size;
        existingSong.fileLastModified = snapshotFile.lastModified;
        existingSong.fileSignature = snapshotFile.signature;
        reusedSongs.push(existingSong);
    }

    return {
        changedEntries,
        reusedSongs,
        removedSongs,
        ignoreRuleCount: notes.ignoreRuleCount,
        totalAudioFiles: currentAudioPaths.size,
        relevantFileCount: traversalResult.relevantFileCount,
        lrcMap: new Map(Array.from(lyricCandidates.entries()).map(([baseName, value]) => [baseName, { file: value.file, format: value.format }])),
        tlrcMap: new Map(Array.from(translationLyricCandidates.entries()).map(([baseName, value]) => [baseName, value.file])),
        coverMap: new Map(Array.from(coverCandidates.entries()).map(([folderKey, value]) => [folderKey, value.file])),
        snapshot,
    };
}
