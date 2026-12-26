import { strFromU8, strToU8, unzip, unzipSync, zipSync, type Unzipped } from 'fflate';
import { parseSyncLibraryExportBundle } from './syncSchema';
import type { SyncLibraryExportBundle } from './syncTypes';
import { SYNC_SCHEMA_VERSION } from './syncTypes';

// src/services/sync/syncArchive.ts
// Builds and reads multi-file zip backups for the local-first sync library export.

const ARCHIVE_KIND = 'folia-sync-zip';
const ALLOWED_ARCHIVE_FILES = new Set([
    'meta.json',
    'themes/themes.json',
    'settings/current.json',
]);
const ALLOWED_ARCHIVE_DIRS = new Set([
    'themes/',
    'settings/',
]);

export const SYNC_ARCHIVE_MAX_COMPRESSED_BYTES = 24 * 1024 * 1024; // 24 MiB
export const SYNC_ARCHIVE_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MiB
export const SYNC_ARCHIVE_MAX_ENTRIES = 8;

export interface ReadSyncLibraryZipLimits {
    maxCompressedBytes?: number;
    maxUncompressedBytes?: number;
    maxEntries?: number;
}

/** Thrown when a sync zip archive exceeds safety limits or contains unexpected entries. */
export class SyncArchiveLimitError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SyncArchiveLimitError';
    }
}

const encodeJson = (value: unknown) => strToU8(JSON.stringify(value, null, 2));

const parseZipJson = (files: Partial<Record<string, Uint8Array>>, path: string): unknown => {
    const file = files[path];
    if (!file) {
        return null;
    }

    return JSON.parse(strFromU8(file));
};

/**
 * Inspects only the ZIP central directory without inflating any entry: fflate skips
 * decompression whenever `filter` returns false, letting us reject oversized or
 * unexpected archives before allocating uncompressed buffers.
 */
const probeSyncArchive = (
    bytes: Uint8Array,
    limits: { maxEntries: number; maxUncompressedBytes: number },
): void => {
    let entryCount = 0;
    let totalUncompressedBytes = 0;
    unzipSync(bytes, {
        filter: (entry) => {
            entryCount += 1;
            if (entryCount > limits.maxEntries) {
                throw new SyncArchiveLimitError(
                    `Folia sync zip export exceeds maximum entry count (${limits.maxEntries})`,
                );
            }

            const isAllowedFile = ALLOWED_ARCHIVE_FILES.has(entry.name);
            const isAllowedDir = ALLOWED_ARCHIVE_DIRS.has(entry.name) && entry.originalSize === 0;
            if (!isAllowedFile && !isAllowedDir) {
                throw new SyncArchiveLimitError(
                    `Folia sync zip export contains unsupported entry: ${entry.name}`,
                );
            }

            totalUncompressedBytes += entry.originalSize;
            if (totalUncompressedBytes > limits.maxUncompressedBytes) {
                throw new SyncArchiveLimitError('Folia sync zip export is too large to import');
            }
            return false;
        },
    });
};

const runAsyncUnzip = (bytes: Uint8Array): Promise<Unzipped> => new Promise((resolve, reject) => {
    unzip(
        bytes,
        { filter: entry => ALLOWED_ARCHIVE_FILES.has(entry.name) },
        (error, files) => (error ? reject(error) : resolve(files)),
    );
});

export const createSyncLibraryZipBlob = (bundle: SyncLibraryExportBundle): Blob => {
    const files: Record<string, Uint8Array> = {
        'meta.json': encodeJson({
            kind: ARCHIVE_KIND,
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: bundle.exportedAt,
        }),
        'themes/themes.json': encodeJson(bundle.themes),
    };

    if (bundle.settings) {
        files['settings/current.json'] = encodeJson(bundle.settings);
    }

    const zipped = zipSync(files, { level: 6 });
    return new Blob([zipped], { type: 'application/zip' });
};

export const readSyncLibraryZipFile = async (
    file: File,
    limits: ReadSyncLibraryZipLimits = {},
): Promise<SyncLibraryExportBundle> => {
    const maxCompressedBytes = limits.maxCompressedBytes ?? SYNC_ARCHIVE_MAX_COMPRESSED_BYTES;
    const maxUncompressedBytes = limits.maxUncompressedBytes ?? SYNC_ARCHIVE_MAX_UNCOMPRESSED_BYTES;
    const maxEntries = limits.maxEntries ?? SYNC_ARCHIVE_MAX_ENTRIES;

    if (file.size > maxCompressedBytes) {
        throw new SyncArchiveLimitError('Folia sync zip export exceeds maximum compressed size');
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength > maxCompressedBytes) {
        throw new SyncArchiveLimitError('Folia sync zip export exceeds maximum compressed size');
    }

    probeSyncArchive(bytes, { maxEntries, maxUncompressedBytes });

    const unzipped: Partial<Record<string, Uint8Array>> = await runAsyncUnzip(bytes);
    let actualUncompressedBytes = 0;
    for (const entryBytes of Object.values(unzipped)) {
        if (entryBytes) {
            actualUncompressedBytes += entryBytes.byteLength;
            if (actualUncompressedBytes > maxUncompressedBytes) {
                throw new SyncArchiveLimitError('Folia sync zip export is too large to import');
            }
        }
    }

    const meta = parseZipJson(unzipped, 'meta.json') as { kind?: unknown; schemaVersion?: unknown; exportedAt?: unknown } | null;
    if (!meta || meta.kind !== ARCHIVE_KIND || meta.schemaVersion !== SYNC_SCHEMA_VERSION || typeof meta.exportedAt !== 'string') {
        throw new Error('Invalid Folia sync zip export');
    }

    const bundle = parseSyncLibraryExportBundle({
        kind: 'folia-sync-export',
        schemaVersion: SYNC_SCHEMA_VERSION,
        exportedAt: meta.exportedAt,
        settings: unzipped['settings/current.json'] ? parseZipJson(unzipped, 'settings/current.json') : null,
        themes: parseZipJson(unzipped, 'themes/themes.json'),
    });
    if (!bundle) {
        throw new Error('Invalid Folia sync zip export');
    }
    return bundle;
};
