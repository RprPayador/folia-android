import { getAndroidNativePlugin } from '../androidRuntime';
import { createSafeObjectUrl } from '../blobGuards';
import { sanitizeDownloadFileName } from '../downloadFileName';

// src/utils/system/fileExport.ts
// Shared frontend file export helper: routes UTF-8 text and binary Blob exports through Android's
// Storage Access Framework (`FoliaAndroid.exportFile`) on Capacitor Android with explicit saved /
// cancelled / failed outcomes, while preserving standard `blob:` anchor downloads on desktop/web.

export type FileExportOutcome = 'saved' | 'cancelled' | 'failed';

export interface FileExportResult {
    status: FileExportOutcome;
    uri?: string;
    bytesWritten?: number;
    reason?: string;
    message?: string;
}

/** Matches `AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES` (24 MiB) to avoid bridge OOM. */
export const ANDROID_FILE_EXPORT_MAX_BYTES = 24 * 1024 * 1024;

const BASE64_CHUNK_BYTES = 0x8000;

const sanitizeExportFileNameWithExtension = (fileName: string): string => {
    const trimmed = fileName.trim();
    const dotIndex = trimmed.lastIndexOf('.');
    if (dotIndex > 0 && dotIndex < trimmed.length - 1) {
        const stem = sanitizeDownloadFileName(trimmed.slice(0, dotIndex), 'export');
        const ext = trimmed.slice(dotIndex + 1).replace(/[^A-Za-z0-9._-]/g, '');
        return ext ? `${stem}.${ext}` : stem;
    }
    return sanitizeDownloadFileName(trimmed, 'export');
};

const encodeBytesToBase64 = (bytes: Uint8Array): string => {
    if (bytes.byteLength === 0) return '';
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_BYTES) {
        const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_BYTES, bytes.byteLength));
        let binary = '';
        for (let i = 0; i < slice.length; i += 1) {
            binary += String.fromCharCode(slice[i]);
        }
        chunks.push(binary);
    }
    return btoa(chunks.join(''));
};

const readBlobBytes = async (blob: Blob): Promise<Uint8Array> => {
    if (typeof blob.arrayBuffer === 'function') {
        return new Uint8Array(await blob.arrayBuffer());
    }
    return new Promise<Uint8Array>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            if (reader.result instanceof ArrayBuffer) {
                resolve(new Uint8Array(reader.result));
                return;
            }
            reject(new Error('Failed to read export Blob'));
        };
        reader.onerror = () => reject(reader.error ?? new Error('Failed to read export Blob'));
        reader.readAsArrayBuffer(blob);
    });
};

const triggerBrowserBlobAnchor = (blob: Blob, fileName: string): FileExportResult => {
    const url = createSafeObjectUrl(blob);
    if (!url) {
        throw new TypeError('File export must produce a Blob');
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    return { status: 'saved', bytesWritten: blob.size };
};

const normalizeNativeResult = (raw: { status?: string; uri?: string; bytesWritten?: number; reason?: string; message?: string } | null | undefined): FileExportResult => {
    if (raw?.status === 'saved') {
        return {
            status: 'saved',
            ...(raw.uri ? { uri: raw.uri } : {}),
            ...(typeof raw.bytesWritten === 'number' ? { bytesWritten: raw.bytesWritten } : {}),
        };
    }
    if (raw?.status === 'cancelled') {
        return { status: 'cancelled' };
    }
    return {
        status: 'failed',
        reason: raw?.reason ?? 'native-export-failed',
        message: raw?.message ?? 'Native Android file export failed',
    };
};

/** Exports UTF-8 text content via native Android SAF on Capacitor Android or `blob:` anchor download on web/desktop. */
export const exportTextFile = async (
    content: string,
    fileName: string,
    mimeType: string,
): Promise<FileExportResult> => {
    const safeFileName = sanitizeExportFileNameWithExtension(fileName);
    const plugin = getAndroidNativePlugin();
    if (plugin?.exportFile) {
        const byteLength = new TextEncoder().encode(content).byteLength;
        if (byteLength > ANDROID_FILE_EXPORT_MAX_BYTES) {
            return {
                status: 'failed',
                reason: 'payload-too-large',
                message: `Export file (${byteLength} bytes) exceeds the ${ANDROID_FILE_EXPORT_MAX_BYTES / (1024 * 1024)} MiB Android limit`,
            };
        }
        try {
            const nativeResult = await plugin.exportFile({
                fileName: safeFileName,
                mimeType,
                encoding: 'utf8',
                data: content,
            });
            return normalizeNativeResult(nativeResult);
        } catch (error) {
            console.warn('[FileExport] Native Android text export failed', error);
            return {
                status: 'failed',
                reason: 'bridge-error',
                message: error instanceof Error ? error.message : 'Native Android file export failed',
            };
        }
    }

    return triggerBrowserBlobAnchor(new Blob([content], { type: mimeType }), safeFileName);
};

/** Exports a binary or text Blob via native Android SAF on Capacitor Android or `blob:` anchor download on web/desktop. */
export const exportBlobFile = async (
    blob: Blob,
    fileName: string,
    mimeType?: string,
): Promise<FileExportResult> => {
    const safeFileName = sanitizeExportFileNameWithExtension(fileName);
    const resolvedMimeType = mimeType || blob.type || 'application/octet-stream';
    const plugin = getAndroidNativePlugin();
    if (plugin?.exportFile) {
        if (blob.size > ANDROID_FILE_EXPORT_MAX_BYTES) {
            return {
                status: 'failed',
                reason: 'payload-too-large',
                message: `Export file (${blob.size} bytes) exceeds the ${ANDROID_FILE_EXPORT_MAX_BYTES / (1024 * 1024)} MiB Android limit`,
            };
        }
        try {
            const bytes = await readBlobBytes(blob);
            if (bytes.byteLength > ANDROID_FILE_EXPORT_MAX_BYTES) {
                return {
                    status: 'failed',
                    reason: 'payload-too-large',
                    message: `Export file (${bytes.byteLength} bytes) exceeds the ${ANDROID_FILE_EXPORT_MAX_BYTES / (1024 * 1024)} MiB Android limit`,
                };
            }
            const base64 = encodeBytesToBase64(bytes);
            const nativeResult = await plugin.exportFile({
                fileName: safeFileName,
                mimeType: resolvedMimeType,
                encoding: 'base64',
                data: base64,
            });
            return normalizeNativeResult(nativeResult);
        } catch (error) {
            console.warn('[FileExport] Native Android binary export failed', error);
            return {
                status: 'failed',
                reason: 'bridge-error',
                message: error instanceof Error ? error.message : 'Native Android file export failed',
            };
        }
    }

    return triggerBrowserBlobAnchor(blob, safeFileName);
};
