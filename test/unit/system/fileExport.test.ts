// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_FILE_EXPORT_MAX_BYTES,
    exportBlobFile,
    exportTextFile,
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
});
