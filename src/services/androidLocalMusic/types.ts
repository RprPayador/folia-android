import type { LocalLibrarySnapshot, LocalSong } from '../../types';
import type {
    AndroidLocalScanProgressEvent,
    AndroidLocalScanResult,
    AndroidScannedCoverRecord,
    AndroidScannedLyricRecord,
} from '../../platform/runtime';
import type { buildImportedMetadataSnapshot } from '../../utils/localSongMetadata';
import type { ExplicitFileTimedLyricFormat } from '../../utils/lyrics/formatDetection';
import type { LocalLyricFileFormat } from '../../utils/lyrics/localLyricFormatOrder';
import type { PreparedLocalCoverBlob } from '../localCoverAssetService';

// Shared public and internal types plus constants for the Android SAF local music library submodules.

export const ANDROID_LOCAL_ROOTS_CACHE_KEY = 'android_local_roots';
export const MAX_ANDROID_LYRIC_FILE_BYTES = 1024 * 1024;
export const MAX_PROXY_FETCH_CONCURRENCY = 4;
export const SAVE_SONGS_BATCH_SIZE = 200;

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

export interface ScanAndPersistResult {
    songs: LocalSong[];
    mismatch?: boolean;
}

export interface IndexedSidecarLyric {
    record: AndroidScannedLyricRecord;
    signature: string;
    format?: ExplicitFileTimedLyricFormat;
    priority: number;
}

export interface IndexedSidecarTranslation {
    record: AndroidScannedLyricRecord;
    signature: string;
    priority: number;
}

export interface IndexedFolderCover {
    cover: AndroidScannedCoverRecord;
    signature: string;
    priority: number;
}

export interface PreviousSnapshotSignatures {
    lyricSignatures: Map<string, string>;
    translationSignatures: Map<string, string>;
    coverSignatures: Map<string, string>;
}

export interface EmbeddedCoverProbeResult {
    prepared?: PreparedLocalCoverBlob;
    definitivelyMissing: boolean;
}

export interface PreparedReusedTrack {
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

export interface PreparedUpdatedTrack {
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

export type PreparedAndroidTrack = PreparedReusedTrack | PreparedUpdatedTrack;

export interface PersistScanOutcomeInput {
    treeUri: string;
    rootFolderName: string;
    displayName: string;
    ignoredFolderPaths: string[];
    lyricFormatOrder: LocalLyricFileFormat[];
    scanResult: AndroidLocalScanResult;
    previousSnapshot: LocalLibrarySnapshot | null;
    unreadablePaths: ReadonlySet<string>;
    keptUnreadableSongs: readonly LocalSong[];
    removedSongs: readonly LocalSong[];
    preparedTracks: readonly (PreparedAndroidTrack | null)[];
    hooks: AndroidLocalImportHooks;
}
