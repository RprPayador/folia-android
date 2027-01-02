import { vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '@/types';
import type {
    AndroidLocalDirectoryPermissionResult,
    AndroidLocalDirectoryPickResult,
    AndroidLocalScanProgressEvent,
    AndroidLocalScanRequest,
    AndroidLocalScanResult,
} from '@/utils/androidRuntime';
import type { AndroidLocalImportHooks } from '@/services/androidLocalMusicBridge';

// Shared fixtures, plugin shims, and deferred helpers for Android local music unit test suites.

export interface MockAndroidSafPlugin {
    pickLocalDirectory?: () => Promise<AndroidLocalDirectoryPickResult>;
    checkLocalDirectoryPermission?: (options: { treeUri: string }) => Promise<AndroidLocalDirectoryPermissionResult>;
    releaseLocalDirectory?: (options: { treeUri: string }) => Promise<{ released: boolean }>;
    scanLocalDirectory?: (options: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>;
}

export const TREE_URI_A = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
export const TREE_URI_B = 'content://com.android.externalstorage.documents/tree/primary%3AAlbums';
export const DOC_URI_1 = `${TREE_URI_A}/document/primary%3AMusic%2FAlbum%2F01.flac`;
export const DOC_URI_2 = `${TREE_URI_A}/document/primary%3AMusic%2FAlbum%2F02.mp3`;

export const installAndroidPlugin = (plugin: MockAndroidSafPlugin | null): void => {
    (window as Window & { Capacitor?: unknown }).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: plugin ? { FoliaAndroid: plugin } : {},
    };
};

export const clearAndroidPlugin = (): void => {
    delete (window as Window & { Capacitor?: unknown }).Capacitor;
};

export const createHooks = () => {
    const progressEvents: AndroidLocalScanProgressEvent[] = [];
    const notifyUpdated = vi.fn();
    const notifyScanProgress = vi.fn((detail: AndroidLocalScanProgressEvent) => {
        progressEvents.push(detail);
    });
    const createUnavailableError = vi.fn(
        (rootFolderName: string, reason: 'unreadable' | 'empty') => new Error(`UNAVAILABLE:${rootFolderName}:${reason}`),
    );
    const createAccessLostError = vi.fn(
        (rootFolderName: string) => new Error(`ACCESS_LOST:${rootFolderName}`),
    );

    const hooks: AndroidLocalImportHooks = {
        embeddedMetadataVersion: 2,
        extractMetadataFromFilename: (fileName: string) => {
            const stem = fileName.replace(/\.[^.]+$/, '');
            const parts = stem.split(' - ');
            if (parts.length >= 2) {
                return { artist: parts[0], title: parts.slice(1).join(' - ') };
            }
            return { title: stem };
        },
        notifyUpdated,
        notifyScanProgress,
        createUnavailableError,
        createAccessLostError,
    };

    return {
        hooks,
        progressEvents,
        notifyUpdated,
        notifyScanProgress,
        createUnavailableError,
        createAccessLostError,
    };
};

export const makeSong = (overrides: Partial<LocalSong> = {}): LocalSong => {
    const title = overrides.title ?? 'Existing Track';
    return {
        id: overrides.id ?? 'song_1',
        fileName: overrides.fileName ?? '01.flac',
        filePath: overrides.filePath ?? 'Music/Album/01.flac',
        folderName: overrides.folderName ?? 'Music/Album',
        title,
        titleOrigin: overrides.titleOrigin ?? 'import',
        importedMetadata: overrides.importedMetadata ?? {
            title,
            titleSource: 'embedded',
            artistNames: [],
        },
        duration: overrides.duration ?? 180000,
        fileSize: overrides.fileSize ?? 1024,
        fileLastModified: overrides.fileLastModified ?? 1700000000000,
        fileSignature: overrides.fileSignature ?? 'Music/Album/01.flac::1024::1700000000000',
        mimeType: overrides.mimeType ?? 'audio/flac',
        bitrate: overrides.bitrate ?? 850000,
        addedAt: overrides.addedAt ?? 1600000000000,
        embeddedMetadataVersion: overrides.embeddedMetadataVersion ?? 2,
        ...overrides,
    };
};

export const makeResponse = (body: Uint8Array | string, ok = true, status = ok ? 200 : 404): Response => {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    const arrayBuffer = new Uint8Array(bytes).buffer;
    return {
        ok,
        status,
        arrayBuffer: () => Promise.resolve(arrayBuffer),
        blob: () => Promise.resolve(new Blob([arrayBuffer])),
    } as unknown as Response;
};

export const createDeferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

export interface MockDbState {
    songs: Map<string, LocalSong>;
    snapshots: Map<string, LocalLibrarySnapshot>;
    cache: Map<string, unknown>;
    getFromCacheError: Error | null;
}

export const resetMockDbState = (dbState: MockDbState): void => {
    dbState.songs.clear();
    dbState.snapshots.clear();
    dbState.cache.clear();
    dbState.getFromCacheError = null;
};
