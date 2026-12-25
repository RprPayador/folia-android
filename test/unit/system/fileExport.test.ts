// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_FILE_EXPORT_MAX_BYTES,
    ANDROID_TEXT_STAGED_THRESHOLD_BYTES,
    exportBlobFile,
    exportTextFile,
    measureUtf8ByteLength,
} from '../../../src/utils/system/fileExport';

// test/unit/system/fileExport.test.ts
// Verifies unified file export routing between native Android SAF (`FoliaAndroid.exportFile`) and
// web/desktop `blob:` anchor downloads, including cancellation, binary base64 round-trip, filename
// sanitization, and payload ceiling guards.

const capacitorWindow = window as Window & { Capacitor?: unknown };

const setAndroidPlugin = (plugin: Record<string, unknown> | null): void => {
    if (!plugin) {
        delete capacitorWindow.Capacitor;
        return;
    }
    capacitorWindow.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: { FoliaAndroid: plugin },
    };
};

afterEach(() => {
    setAndroidPlugin(null);
    vi.restoreAllMocks();
});

describe('fileExport', () => {
    it('routes UTF-8 text exports to FoliaAndroid.exportFile on Capacitor Android and maps saved outcome', async () => {
        const exportFile = vi.fn(async () => ({ status: 'saved', uri: 'content://downloads/1', bytesWritten: 18 }));
        setAndroidPlugin({ exportFile });

        const result = await exportTextFile('{"notes":["hi"]}', 'my:notes/backup?.json', 'application/json;charset=utf-8');

        expect(result).toEqual({ status: 'saved', uri: 'content://downloads/1', bytesWritten: 18 });
        expect(exportFile).toHaveBeenCalledWith({
            fileName: 'my_notes_backup_.json',
            mimeType: 'application/json;charset=utf-8',
            encoding: 'utf8',
            data: '{"notes":["hi"]}',
        });
    });

    it('maps Android SAF picker cancellation to cancelled without throwing', async () => {
        const exportFile = vi.fn(async () => ({ status: 'cancelled' }));
        setAndroidPlugin({ exportFile });

        const result = await exportTextFile('#EXTM3U\n', 'playlist.m3u8', 'application/vnd.apple.mpegurl;charset=utf-8');

        expect(result).toEqual({ status: 'cancelled' });
    });

    it('encodes binary ZIP blobs as standard base64 for FoliaAndroid.exportFile', async () => {
        const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x10, 0x20]);
        const exportFile = vi.fn(async (_req: { encoding: string; data: string; fileName: string; mimeType: string }) => ({
            status: 'saved' as const,
            bytesWritten: zipBytes.byteLength,
        }));
        setAndroidPlugin({ exportFile });

        const result = await exportBlobFile(new Blob([zipBytes], { type: 'application/zip' }), 'tempera-backup.zip', 'application/zip');

        expect(result.status).toBe('saved');
        expect(exportFile).toHaveBeenCalledTimes(1);
        const callArg = exportFile.mock.calls[0]?.[0];
        expect(callArg?.encoding).toBe('base64');
        expect(callArg?.fileName).toBe('tempera-backup.zip');
        expect(callArg?.mimeType).toBe('application/zip');
        const decoded = Uint8Array.from(atob(callArg?.data ?? ''), ch => ch.charCodeAt(0));
        expect(Array.from(decoded)).toEqual(Array.from(zipBytes));
    });

    it('fails fast with payload-too-large when a binary export exceeds the Android bridge ceiling', async () => {
        const exportFile = vi.fn(async () => ({ status: 'saved' }));
        setAndroidPlugin({ exportFile });
        const oversizedBlob = { size: ANDROID_FILE_EXPORT_MAX_BYTES + 1, type: 'application/zip' } as Blob;

        const result = await exportBlobFile(oversizedBlob, 'huge.zip', 'application/zip');

        expect(result.status).toBe('failed');
        expect(result.reason).toBe('payload-too-large');
        expect(exportFile).not.toHaveBeenCalled();
    });

    it('maps native bridge rejections to failed outcome', async () => {
        const exportFile = vi.fn(async () => {
            throw new Error('bridge disconnected');
        });
        setAndroidPlugin({ exportFile });

        const result = await exportTextFile('hello', 'lyrics.lrc', 'text/plain;charset=utf-8');

        expect(result.status).toBe('failed');
        expect(result.reason).toBe('bridge-error');
    });

    it('preserves blob anchor downloads on desktop and web when native plugin is absent', async () => {
        const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://localhost/test-export');
        const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

        const result = await exportTextFile('hello world', 'notes.json', 'application/json;charset=utf-8');

        expect(result.status).toBe('saved');
        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect(document.querySelector('a')).toBeNull();
        expect(revokeSpy).not.toThrow;
    });

    it('measureUtf8ByteLength matches TextEncoder across ASCII, CJK, emoji, and lone surrogates', () => {
        const samples = [
            '',
            'hello world',
            '凝彩参数-画布图片备份.zip',
            '🎵🎶😀🚀',
            `prefix-\uD83D-middle-\uDC00-suffix`,
        ];
        const encoder = new TextEncoder();
        for (const sample of samples) {
            expect(measureUtf8ByteLength(sample)).toBe(encoder.encode(sample).byteLength);
        }
    });

    it('streams binary Blobs via loopback staged upload without calling exportFile when supported', async () => {
        const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x11, 0x22, 0x33, 0x44]);
        const exportFile = vi.fn(async () => ({ status: 'saved' as const }));
        const beginStagedExport = vi.fn(async () => ({
            status: 'ready' as const,
            sessionId: 'session-abc12345',
            uploadUrl: 'http://127.0.0.1:41234/upload/session-abc12345',
            token: 'secret-token-xyz',
            maxBytes: ANDROID_FILE_EXPORT_MAX_BYTES,
        }));
        const commitStagedExport = vi.fn(async () => ({
            status: 'saved' as const,
            uri: 'content://downloads/tempera.zip',
            bytesWritten: zipBytes.byteLength,
        }));
        const abortStagedExport = vi.fn(async () => ({ aborted: true }));
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ ok: true, bytesWritten: zipBytes.byteLength }), { status: 200 }),
        );

        setAndroidPlugin({ exportFile, beginStagedExport, commitStagedExport, abortStagedExport });
        const blob = new Blob([zipBytes], { type: 'application/zip' });
        const result = await exportBlobFile(blob, 'tempera-backup.zip', 'application/zip');

        expect(result).toEqual({
            status: 'saved',
            uri: 'content://downloads/tempera.zip',
            bytesWritten: zipBytes.byteLength,
        });
        expect(exportFile).not.toHaveBeenCalled();
        expect(beginStagedExport).toHaveBeenCalledWith({
            fileName: 'tempera-backup.zip',
            mimeType: 'application/zip',
            expectedBytes: zipBytes.byteLength,
        });
        expect(fetchSpy).toHaveBeenCalledWith(
            'http://127.0.0.1:41234/upload/session-abc12345',
            expect.objectContaining({
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'X-Folia-Export-Token': 'secret-token-xyz',
                },
                body: blob,
            }),
        );
        expect(commitStagedExport).toHaveBeenCalledWith({
            sessionId: 'session-abc12345',
            fileName: 'tempera-backup.zip',
            mimeType: 'application/zip',
        });
        expect(abortStagedExport).not.toHaveBeenCalled();
    });

    it('routes large UTF-8 text (> 256 KiB) to staged loopback upload while keeping small text on exportFile', async () => {
        const exportFile = vi.fn(async () => ({ status: 'saved' as const, bytesWritten: 5 }));
        const beginStagedExport = vi.fn(async () => ({
            status: 'ready' as const,
            sessionId: 'session-large-txt',
            uploadUrl: 'http://127.0.0.1:41235/upload/session-large-txt',
            token: 'token-large',
        }));
        const commitStagedExport = vi.fn(async () => ({ status: 'saved' as const, bytesWritten: ANDROID_TEXT_STAGED_THRESHOLD_BYTES + 10 }));
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ ok: true }), { status: 200 }),
        );
        setAndroidPlugin({ exportFile, beginStagedExport, commitStagedExport });

        await exportTextFile('small', 'small.lrc', 'text/plain;charset=utf-8');
        expect(exportFile).toHaveBeenCalledTimes(1);
        expect(beginStagedExport).not.toHaveBeenCalled();

        const largeText = 'a'.repeat(ANDROID_TEXT_STAGED_THRESHOLD_BYTES + 10);
        const largeResult = await exportTextFile(largeText, 'large.lrc', 'text/plain;charset=utf-8');
        expect(largeResult.status).toBe('saved');
        expect(beginStagedExport).toHaveBeenCalledTimes(1);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(commitStagedExport).toHaveBeenCalledTimes(1);
    });

    it('propagates export-in-progress failure from beginStagedExport without starting upload', async () => {
        const beginStagedExport = vi.fn(async () => ({
            status: 'failed' as const,
            reason: 'export-in-progress',
            message: 'Another file export is already in progress',
        }));
        const commitStagedExport = vi.fn(async () => ({ status: 'saved' as const }));
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        setAndroidPlugin({ beginStagedExport, commitStagedExport });

        const result = await exportBlobFile(new Blob(['abc']), 'dup.zip', 'application/zip');

        expect(result).toEqual({
            status: 'failed',
            reason: 'export-in-progress',
            message: 'Another file export is already in progress',
        });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(commitStagedExport).not.toHaveBeenCalled();
    });

    it('aborts staged session and returns payload-too-large when loopback upload responds 413', async () => {
        const beginStagedExport = vi.fn(async () => ({
            status: 'ready' as const,
            sessionId: 'session-413-test',
            uploadUrl: 'http://127.0.0.1:41236/upload/session-413-test',
            token: 'token-413',
        }));
        const commitStagedExport = vi.fn(async () => ({ status: 'saved' as const }));
        const abortStagedExport = vi.fn(async () => ({ aborted: true }));
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({ error: 'payload-too-large', message: 'Export file exceeds the 24 MiB Android limit' }),
                { status: 413, headers: { 'Content-Type': 'application/json' } },
            ),
        );
        setAndroidPlugin({ beginStagedExport, commitStagedExport, abortStagedExport });

        const result = await exportBlobFile(new Blob(['abc']), 'over.zip', 'application/zip');

        expect(result).toEqual({
            status: 'failed',
            reason: 'payload-too-large',
            message: 'Export file exceeds the 24 MiB Android limit',
        });
        expect(abortStagedExport).toHaveBeenCalledWith({ sessionId: 'session-413-test' });
        expect(commitStagedExport).not.toHaveBeenCalled();
    });
});
