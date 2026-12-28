import { strToU8, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import {
    createSyncLibraryZipBlob,
    readSyncLibraryZipFile,
    SyncArchiveLimitError,
} from '@/services/sync/syncArchive';
import { SYNC_SCHEMA_VERSION, type SyncLibraryExportBundle } from '@/services/sync/syncTypes';

// test/unit/sync/syncArchive.test.ts
// Ensures full-library backups are stored as multi-file zip archives and safely extracted with preflight limits.

const sampleBundle = (exportedAt = '2026-07-08T00:00:00.000Z'): SyncLibraryExportBundle => ({
    kind: 'folia-sync-export',
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt,
    settings: null,
    themes: [{
        fingerprint: 'netease:id:123',
        theme: {
            light: { name: 'Light', backgroundColor: '#fff', primaryColor: '#111', secondaryColor: '#333', accentColor: '#555', fontStyle: 'sans', animationIntensity: 'normal' },
            dark: { name: 'Dark', backgroundColor: '#111', primaryColor: '#fff', secondaryColor: '#ddd', accentColor: '#aaa', fontStyle: 'sans', animationIntensity: 'normal' },
        },
        updatedAt: exportedAt,
        source: 'manual',
    }],
});

describe('sync archive', () => {
    it('round-trips a multi-file sync zip export', async () => {
        const exportedAt = '2026-07-08T00:00:00.000Z';
        const bundle = sampleBundle(exportedAt);

        const blob = createSyncLibraryZipBlob(bundle);
        const file = new File([blob], 'folia-sync.zip', { type: 'application/zip' });
        const parsed = await readSyncLibraryZipFile(file);

        expect(parsed.kind).toBe('folia-sync-export');
        expect(parsed.exportedAt).toBe(exportedAt);
        expect(parsed.themes).toHaveLength(1);
        expect(parsed.themes[0].fingerprint).toBe('netease:id:123');
    });

    it('round-trips smartBeat visual settings through a sync zip export', async () => {
        const exportedAt = '2026-07-08T00:00:00.000Z';
        const bundle: SyncLibraryExportBundle = {
            ...sampleBundle(exportedAt),
            settings: {
                schemaVersion: SYNC_SCHEMA_VERSION,
                updatedAt: exportedAt,
                data: {
                    visualizerMode: 'classic',
                    smartBeat: {
                        mode: 'on',
                        enabled: true,
                        effects: {
                            'sonnet.lensTear': { on: true, strength: 1.5, parts: { flash: 0.9 } },
                        },
                    },
                },
            },
        };

        const blob = createSyncLibraryZipBlob(bundle);
        const file = new File([blob], 'folia-sync-smart-beat.zip', { type: 'application/zip' });
        const parsed = await readSyncLibraryZipFile(file);

        expect(parsed.settings?.data.smartBeat).toEqual({
            mode: 'on',
            enabled: true,
            effects: {
                'sonnet.lensTear': { on: true, strength: 1.5, parts: { flash: 0.9 } },
            },
        });
    });

    it('accepts optional empty directory entries alongside expected archive files', async () => {
        const exportedAt = '2026-07-08T00:00:00.000Z';
        const zipped = zipSync({
            'meta.json': strToU8(JSON.stringify({
                kind: 'folia-sync-zip',
                schemaVersion: SYNC_SCHEMA_VERSION,
                exportedAt,
            })),
            'themes/': new Uint8Array(0),
            'themes/themes.json': strToU8('[]'),
            'settings/': new Uint8Array(0),
        });

        const file = new File([zipped], 'folia-sync-with-dirs.zip', { type: 'application/zip' });
        const parsed = await readSyncLibraryZipFile(file);

        expect(parsed.exportedAt).toBe(exportedAt);
        expect(parsed.themes).toEqual([]);
        expect(parsed.settings).toBeNull();
    });

    it('rejects zip files exceeding the compressed byte limit before reading bytes', async () => {
        const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
        const oversizedFile = {
            size: 25 * 1024 * 1024,
            arrayBuffer,
        } as unknown as File;

        await expect(readSyncLibraryZipFile(oversizedFile)).rejects.toBeInstanceOf(SyncArchiveLimitError);
        expect(arrayBuffer).not.toHaveBeenCalled();
    });

    it('rejects high-compression-ratio zip bombs exceeding the uncompressed byte limit during preflight', async () => {
        // 1 MiB of zeroes compresses down to ~1 KiB, simulating a high-ratio zip bomb.
        const bombPayload = new Uint8Array(1024 * 1024);
        const zipped = zipSync({
            'meta.json': strToU8(JSON.stringify({
                kind: 'folia-sync-zip',
                schemaVersion: SYNC_SCHEMA_VERSION,
                exportedAt: '2026-07-08T00:00:00.000Z',
            })),
            'themes/themes.json': bombPayload,
        }, { level: 9 });

        expect(zipped.byteLength).toBeLessThan(16 * 1024);
        const file = new File([zipped], 'bomb.zip', { type: 'application/zip' });

        await expect(
            readSyncLibraryZipFile(file, { maxUncompressedBytes: 64 * 1024 }),
        ).rejects.toBeInstanceOf(SyncArchiveLimitError);
    });

    it('rejects archives containing unsupported or traversal entry paths', async () => {
        const zipped = zipSync({
            'meta.json': strToU8(JSON.stringify({
                kind: 'folia-sync-zip',
                schemaVersion: SYNC_SCHEMA_VERSION,
                exportedAt: '2026-07-08T00:00:00.000Z',
            })),
            'themes/themes.json': strToU8('[]'),
            '../evil.json': strToU8('{}'),
        });

        const file = new File([zipped], 'unexpected.zip', { type: 'application/zip' });
        await expect(readSyncLibraryZipFile(file)).rejects.toThrow(/unsupported entry/i);
    });

    it('rejects archives exceeding the maximum entry count', async () => {
        const zipped = zipSync({
            'meta.json': strToU8(JSON.stringify({
                kind: 'folia-sync-zip',
                schemaVersion: SYNC_SCHEMA_VERSION,
                exportedAt: '2026-07-08T00:00:00.000Z',
            })),
            'themes/themes.json': strToU8('[]'),
            'settings/current.json': strToU8('null'),
        });

        const file = new File([zipped], 'too-many.zip', { type: 'application/zip' });
        await expect(
            readSyncLibraryZipFile(file, { maxEntries: 2 }),
        ).rejects.toThrow(/maximum entry count/i);
    });
});
