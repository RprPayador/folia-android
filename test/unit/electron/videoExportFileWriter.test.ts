import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// test/unit/electron/videoExportFileWriter.test.ts

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

type VideoExportPathAuthorizer = {
    issue: (input: { filePath: string; extension?: string; senderId: number }) => { filePath: string; exportToken: string };
    consume: (input: { exportToken: unknown; senderId: number }) => string;
    clearForSender: (senderId: number) => void;
    clearAll: () => void;
    size: () => number;
};

const {
    PART_FILE_SUFFIX,
    normalizeVideoExportPath,
    createVideoExportPathAuthorizer,
    createVideoExportFileWriter,
} = require('../../../electron/videoExportFileWriter.cjs') as {
    PART_FILE_SUFFIX: string;
    normalizeVideoExportPath: (filePath: string, extension?: string) => string;
    createVideoExportPathAuthorizer: (options?: {
        ttlMs?: number;
        maxPending?: number;
        now?: () => number;
    }) => VideoExportPathAuthorizer;
    createVideoExportFileWriter: (options?: {
        finalizeFile?: (handle: fs.promises.FileHandle) => Promise<boolean>;
        logger?: { warn: (...args: unknown[]) => void };
        pathAuthorizer?: VideoExportPathAuthorizer | null;
    }) => {
        open: (filePath: string) => Promise<string>;
        openAuthorized: (exportToken: unknown, senderId: number) => Promise<string>;
        append: (id: string, data: unknown) => Promise<number>;
        finish: (id: string) => Promise<{ filePath: string; bytesWritten: number; finalized: boolean }>;
        abort: (id: string) => Promise<boolean>;
        disposeSync: () => void;
    };
};

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

describe('videoExportFileWriter', () => {
    let dir: string;
    let target: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-video-export-'));
        target = path.join(dir, 'song.webm');
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('appends chunks in call order and renames the part file on finish', async () => {
        const writer = createVideoExportFileWriter();
        const id = await writer.open(target);

        // Not awaited one by one: concurrent IPC calls must still land in order.
        await Promise.all([
            writer.append(id, bytes(1, 2)),
            writer.append(id, bytes(3)),
            writer.append(id, new Uint8Array([4, 5, 6]).subarray(1)),
        ]);
        expect(fs.existsSync(target)).toBe(false);

        const result = await writer.finish(id);
        expect(result).toEqual({ filePath: target, bytesWritten: 5, finalized: false });
        expect([...fs.readFileSync(target)]).toEqual([1, 2, 3, 5, 6]);
        expect(fs.existsSync(`${target}${PART_FILE_SUFFIX}`)).toBe(false);
    });

    it('replaces an existing file only once the export finished', async () => {
        fs.writeFileSync(target, 'previous');
        const writer = createVideoExportFileWriter();
        const id = await writer.open(target);
        await writer.append(id, bytes(9));
        expect(fs.readFileSync(target, 'utf8')).toBe('previous');

        await writer.finish(id);
        expect([...fs.readFileSync(target)]).toEqual([9]);
    });

    it('abort deletes the partial file and leaves the target untouched', async () => {
        fs.writeFileSync(target, 'previous');
        const writer = createVideoExportFileWriter();
        const id = await writer.open(target);
        await writer.append(id, bytes(1));

        expect(await writer.abort(id)).toBe(true);
        expect(fs.existsSync(`${target}${PART_FILE_SUFFIX}`)).toBe(false);
        expect(fs.readFileSync(target, 'utf8')).toBe('previous');
        await expect(writer.append(id, bytes(2))).rejects.toThrow(/not open/);
        expect(await writer.abort(id)).toBe(false);
    });

    it('opening a new session discards the stale one', async () => {
        const writer = createVideoExportFileWriter();
        const stale = await writer.open(path.join(dir, 'stale.webm'));
        await writer.append(stale, bytes(1));

        const fresh = await writer.open(target);
        expect(fs.existsSync(path.join(dir, `stale.webm${PART_FILE_SUFFIX}`))).toBe(false);
        await expect(writer.finish(stale)).rejects.toThrow(/not open/);

        await writer.append(fresh, bytes(7));
        await writer.finish(fresh);
        expect([...fs.readFileSync(target)]).toEqual([7]);
    });

    it('rejects non-binary chunks', async () => {
        const writer = createVideoExportFileWriter();
        const id = await writer.open(target);
        await expect(writer.append(id, 'text')).rejects.toThrow(/binary/);
        await writer.abort(id);
    });

    it('disposeSync removes the partial file on quit', async () => {
        const writer = createVideoExportFileWriter();
        const id = await writer.open(target);
        await writer.append(id, bytes(1));

        writer.disposeSync();
        expect(fs.existsSync(`${target}${PART_FILE_SUFFIX}`)).toBe(false);
        expect(await writer.abort(id)).toBe(false);
    });

    it('runs finalizeFile on a read/write handle before renaming', async () => {
        const writer = createVideoExportFileWriter({
            finalizeFile: async handle => {
                // Reads back what was streamed, then rewrites the first byte in place.
                const head = Buffer.alloc(2);
                await handle.read(head, 0, 2, 0);
                expect([...head]).toEqual([1, 2]);
                expect(fs.existsSync(target)).toBe(false);
                await handle.write(Buffer.from([9]), 0, 1, 0);
                return true;
            },
        });
        const id = await writer.open(target);
        await writer.append(id, bytes(1, 2, 3));

        expect(await writer.finish(id)).toEqual({ filePath: target, bytesWritten: 3, finalized: true });
        expect([...fs.readFileSync(target)]).toEqual([9, 2, 3]);
    });

    it('keeps the recording when finalizeFile fails', async () => {
        const warnings: unknown[][] = [];
        const writer = createVideoExportFileWriter({
            finalizeFile: async () => {
                throw new Error('Invalid recorded MP4: test');
            },
            logger: { warn: (...args) => warnings.push(args) },
        });
        const id = await writer.open(target);
        await writer.append(id, bytes(4, 5));

        expect(await writer.finish(id)).toEqual({ filePath: target, bytesWritten: 2, finalized: false });
        expect([...fs.readFileSync(target)]).toEqual([4, 5]);
        expect(warnings).toHaveLength(1);
    });
});

describe('videoExportPathAuthorizer & IPC authorization', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-video-export-auth-'));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('rejects arbitrary paths and forged tokens without creating any file', async () => {
        const authorizer = createVideoExportPathAuthorizer();
        const writer = createVideoExportFileWriter({ pathAuthorizer: authorizer });
        const unauthorizedPath = path.join(dir, 'canary-outside-dialog.txt');

        await expect(writer.openAuthorized(unauthorizedPath, 1)).rejects.toThrow(/unauthorized/i);
        await expect(writer.openAuthorized('', 1)).rejects.toThrow(/unauthorized/i);
        await expect(writer.openAuthorized('0'.repeat(32), 1)).rejects.toThrow(/unauthorized/i);
        expect(fs.existsSync(unauthorizedPath)).toBe(false);
        expect(fs.existsSync(`${unauthorizedPath}${PART_FILE_SUFFIX}`)).toBe(false);
    });

    it('enforces one-time token consumption and rejects second use', async () => {
        const authorizer = createVideoExportPathAuthorizer();
        const writer = createVideoExportFileWriter({ pathAuthorizer: authorizer });
        const chosenPath = path.join(dir, 'recording.webm');
        const { filePath, exportToken } = authorizer.issue({
            filePath: chosenPath,
            extension: 'webm',
            senderId: 42,
        });

        expect(filePath).toBe(chosenPath);
        const sessionId = await writer.openAuthorized(exportToken, 42);
        await writer.append(sessionId, bytes(10, 20, 30));
        const finished = await writer.finish(sessionId);
        expect(finished).toEqual({ filePath: chosenPath, bytesWritten: 3, finalized: false });
        expect([...fs.readFileSync(chosenPath)]).toEqual([10, 20, 30]);

        await expect(writer.openAuthorized(exportToken, 42)).rejects.toThrow(/unauthorized/i);
    });

    it('normalizes dialog paths to the chosen video extension (.webm / .mp4)', async () => {
        const authorizer = createVideoExportPathAuthorizer();
        const writer = createVideoExportFileWriter({ pathAuthorizer: authorizer });

        const webmPath = normalizeVideoExportPath(path.join(dir, 'escape.txt'), 'webm');
        expect(webmPath).toBe(path.join(dir, 'escape.txt.webm'));

        const mp4Grant = authorizer.issue({
            filePath: path.join(dir, 'clip'),
            extension: 'mp4',
            senderId: 7,
        });
        expect(mp4Grant.filePath).toBe(path.join(dir, 'clip.mp4'));

        const sessionId = await writer.openAuthorized(mp4Grant.exportToken, 7);
        await writer.append(sessionId, bytes(1, 2));
        const result = await writer.finish(sessionId);
        expect(result.filePath).toBe(path.join(dir, 'clip.mp4'));
        expect(fs.existsSync(path.join(dir, 'clip.mp4'))).toBe(true);
    });

    it('rejects tokens from another sender, expired tokens, and superseded or cleared tokens', () => {
        let nowMs = 1_000;
        const authorizer = createVideoExportPathAuthorizer({
            ttlMs: 500,
            maxPending: 2,
            now: () => nowMs,
        });

        const first = authorizer.issue({
            filePath: path.join(dir, 'first.webm'),
            extension: 'webm',
            senderId: 1,
        });
        // Opening the save dialog again in the same window supersedes the unconsumed token.
        const second = authorizer.issue({
            filePath: path.join(dir, 'second.webm'),
            extension: 'webm',
            senderId: 1,
        });
        expect(authorizer.size()).toBe(1);
        expect(() => authorizer.consume({ exportToken: first.exportToken, senderId: 1 })).toThrow(/unauthorized/i);

        // Wrong sender is rejected without consuming the token for the real owner.
        expect(() => authorizer.consume({ exportToken: second.exportToken, senderId: 2 })).toThrow(/does not belong/i);

        // Clearing on reload/close revokes pending tokens for that sender.
        authorizer.clearForSender(1);
        expect(authorizer.size()).toBe(0);
        expect(() => authorizer.consume({ exportToken: second.exportToken, senderId: 1 })).toThrow(/unauthorized/i);

        // Expiration revokes tokens past ttlMs.
        const expiring = authorizer.issue({
            filePath: path.join(dir, 'expiring.webm'),
            extension: 'webm',
            senderId: 1,
        });
        nowMs += 600;
        expect(() => authorizer.consume({ exportToken: expiring.exportToken, senderId: 1 })).toThrow(/unauthorized/i);
    });

    it('wires main.cjs, preload.cjs, and useElectronVideoExportController through exportToken', () => {
        const mainCjs = fs.readFileSync(path.join(rootDir, 'electron/main.cjs'), 'utf8');
        const preloadCjs = fs.readFileSync(path.join(rootDir, 'electron/preload.cjs'), 'utf8');
        const controllerTs = fs.readFileSync(path.join(rootDir, 'src/hooks/useElectronVideoExportController.ts'), 'utf8');

        expect(mainCjs).toContain('createVideoExportPathAuthorizer()');
        expect(mainCjs).toContain('videoExportPathAuthorizer.issue(');
        expect(mainCjs).toContain('videoExportFileWriter.openAuthorized(exportToken, event.sender.id)');
        expect(mainCjs).not.toContain('return videoExportFileWriter.open(filePath);');
        expect(mainCjs).toContain('videoExportPathAuthorizer.clearForSender(');
        expect(mainCjs).toContain('videoExportPathAuthorizer.clearAll();');

        expect(preloadCjs).toContain("openVideoExportFile: (exportToken) => ipcRenderer.invoke('video-export-open-file', exportToken)");
        expect(controllerTs).toContain('electron.openVideoExportFile(saveResult.exportToken)');
    });
});
