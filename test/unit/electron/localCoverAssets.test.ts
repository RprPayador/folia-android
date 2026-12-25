import { mkdtempSync, rmSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'module';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

// test/unit/electron/localCoverAssets.test.ts
// Locks local-library cover binaries to Electron userData instead of the configurable media cache directory.

const require = createRequire(import.meta.url);
const {
    createLocalCoverAssetStore,
    getLocalCoverAssetDirectory,
    parseThumbnailSize,
} = require('../../../electron/localCoverAssets.cjs') as {
    createLocalCoverAssetStore: (options: {
        getDirectory: () => string;
        createThumbnail?: (source: Buffer, size: number) => Promise<{ data: Buffer; mimeType?: string } | null>;
    }) => {
        has: (assetId: string) => Promise<boolean>;
        write: (assetId: string, data: Uint8Array, mimeType: string) => Promise<{ mimeType: string; size: number }>;
        remove: (assetId: string) => Promise<boolean>;
        removeMany: (assetIds: unknown) => Promise<number>;
        clear: () => Promise<boolean>;
    };
    getLocalCoverAssetDirectory: (userDataDirectory: string) => string;
    parseThumbnailSize: (url: URL) => number | null;
};

describe('localCoverAssets', () => {
    const tempDirs: string[] = [];

    afterEach(() => {
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            if (dir) rmSync(dir, { recursive: true, force: true });
        }
    });

    it('places local-library covers directly under userData', () => {
        const userDataDirectory = path.join('C:', 'Users', 'tester', 'Folia');

        expect(getLocalCoverAssetDirectory(userDataDirectory)).toBe(
            path.join(userDataDirectory, 'local-cover-assets'),
        );
    });

    it('accepts only the supported clear thumbnail sizes', () => {
        expect(parseThumbnailSize(new URL('folia-cover://asset/id?size=512'))).toBe(512);
        expect(parseThumbnailSize(new URL('folia-cover://asset/id?size=1024'))).toBe(1024);
        expect(parseThumbnailSize(new URL('folia-cover://asset/id?size=256'))).toBeNull();
    });

    it('batch-removes validated assets and their thumbnails while leaving other files intact', async () => {
        const directory = mkdtempSync(path.join(tmpdir(), 'folia-local-cover-'));
        tempDirs.push(directory);
        let directoryLookups = 0;
        const store = createLocalCoverAssetStore({
            getDirectory: () => {
                directoryLookups += 1;
                return directory;
            },
        });

        const assetIds = Array.from({ length: 12 }, (_, index) => (
            `sha256:${index.toString(16).padStart(64, '0')}`
        ));
        const keptAssetId = `sha256:${'f'.repeat(64)}`;
        for (const assetId of [...assetIds, keptAssetId]) {
            await store.write(assetId, new Uint8Array([1, 2, 3, 4]), 'image/png');
            const digest = assetId.slice('sha256:'.length);
            await fsp.writeFile(path.join(directory, `${digest}.bin.512.jpg`), new Uint8Array([5, 6]));
            await fsp.writeFile(path.join(directory, `${digest}.bin.1024.jpg`), new Uint8Array([7, 8]));
        }

        directoryLookups = 0;
        const removed = await store.removeMany([
            ...assetIds,
            assetIds[0],
            'invalid-id',
            '../escape',
        ]);

        expect(removed).toBe(assetIds.length);
        expect(directoryLookups).toBe(1);
        for (const assetId of assetIds) {
            const digest = assetId.slice('sha256:'.length);
            expect(await store.has(assetId)).toBe(false);
            await expect(fsp.stat(path.join(directory, `${digest}.bin.512.jpg`))).rejects.toThrow();
            await expect(fsp.stat(path.join(directory, `${digest}.bin.1024.jpg`))).rejects.toThrow();
        }
        expect(await store.has(keptAssetId)).toBe(true);
        expect(await store.removeMany([])).toBe(0);
        expect(await store.removeMany('not-an-array')).toBe(0);
    });
});
