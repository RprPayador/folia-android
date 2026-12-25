import { type FoliaAndroidNativePlugin, getAndroidNativePlugin } from '../androidRuntime';
import { createSafeObjectUrl } from '../blobGuards';
import { sanitizeDownloadFileName } from '../downloadFileName';

// src/utils/system/fileExport.ts
// Shared frontend file export helper: routes binary Blobs and large UTF-8 text through Android's
// loopback streaming staged SAF pipeline (`beginStagedExport` -> HTTP PUT -> `commitStagedExport`)
// and small UTF-8 text through `FoliaAndroid.exportFile`, with explicit saved / cancelled / failed
// outcomes, while preserving standard `blob:` anchor downloads on desktop/web.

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

/** Text payloads larger than 256 KiB stream over the loopback staging channel instead of JSON bridge. */
export const ANDROID_TEXT_STAGED_THRESHOLD_BYTES = 256 * 1024;

const BASE64_CHUNK_BYTES = 0x8000;

/** Computes exact UTF-8 encoded byte length (matching TextEncoder) without allocating a byte array. */
export const measureUtf8ByteLength = (content: string): number => {
    let bytes = 0;
    for (let i = 0; i < content.length; i += 1) {
        const code = content.charCodeAt(i);
        if (code <= 0x7f) {
            bytes += 1;
        } else if (code <= 0x7ff) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            if (i + 1 < content.length) {
                const next = content.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    bytes += 4;
                    i += 1;
                    continue;
                }
            }
            // Lone high surrogate encodes as U+FFFD (3 bytes) in UTF-8.
            bytes += 3;
        } else {
            bytes += 3;
        }
    }
    return bytes;
};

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

const hasStagedExportSupport = (
    plugin: FoliaAndroidNativePlugin | null,
): plugin is FoliaAndroidNativePlugin & {
    beginStagedExport: NonNullable<FoliaAndroidNativePlugin['beginStagedExport']>;
    commitStagedExport: NonNullable<FoliaAndroidNativePlugin['commitStagedExport']>;
} => Boolean(plugin?.beginStagedExport && plugin.commitStagedExport);

const parseUploadErrorResponse = async (response: Response): Promise<{ reason: string; message: string }> => {
    const fallbackReason = response.status === 413 ? 'payload-too-large' : 'write-failed';
    const fallbackMessage = `Staged export upload failed (HTTP ${response.status})`;
    try {
        const parsed = await response.json() as { error?: unknown; reason?: unknown; message?: unknown };
        const reason = typeof parsed.reason === 'string' && parsed.reason
            ? parsed.reason
            : typeof parsed.error === 'string' && parsed.error
                ? parsed.error
                : fallbackReason;
        const message = typeof parsed.message === 'string' && parsed.message ? parsed.message : fallbackMessage;
        return { reason, message };
    } catch {
        return { reason: fallbackReason, message: fallbackMessage };
    }
};

const exportBlobViaStagedLoopback = async (
    plugin: FoliaAndroidNativePlugin & {
        beginStagedExport: NonNullable<FoliaAndroidNativePlugin['beginStagedExport']>;
        commitStagedExport: NonNullable<FoliaAndroidNativePlugin['commitStagedExport']>;
    },
    blob: Blob,
    safeFileName: string,
    mimeType: string,
): Promise<FileExportResult> => {
    let sessionId: string | undefined;
    try {
        const session = await plugin.beginStagedExport({
            fileName: safeFileName,
            mimeType,
            expectedBytes: blob.size,
        });
        if (session.status === 'failed' || !session.sessionId || !session.uploadUrl || !session.token) {
            return normalizeNativeResult(session);
        }
        sessionId = session.sessionId;

        const uploadResponse = await fetch(session.uploadUrl, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/octet-stream',
                'X-Folia-Export-Token': session.token,
            },
            body: blob,
        });
        if (!uploadResponse.ok) {
            const { reason, message } = await parseUploadErrorResponse(uploadResponse);
            await plugin.abortStagedExport?.({ sessionId }).catch(() => undefined);
            return { status: 'failed', reason, message };
        }

        const nativeResult = await plugin.commitStagedExport({
            sessionId,
            fileName: safeFileName,
            mimeType,
        });
        return normalizeNativeResult(nativeResult);
    } catch (error) {
        if (sessionId) {
            await plugin.abortStagedExport?.({ sessionId }).catch(() => undefined);
        }
        console.warn('[FileExport] Native Android staged export failed', error);
        return {
            status: 'failed',
            reason: 'bridge-error',
            message: error instanceof Error ? error.message : 'Native Android file export failed',
        };
    }
};

/** Exports UTF-8 text content via native Android SAF on Capacitor Android or `blob:` anchor download on web/desktop. */
export const exportTextFile = async (
    content: string,
    fileName: string,
    mimeType: string,
): Promise<FileExportResult> => {
    const safeFileName = sanitizeExportFileNameWithExtension(fileName);
    const plugin = getAndroidNativePlugin();
    if (plugin?.exportFile || hasStagedExportSupport(plugin)) {
        const byteLength = measureUtf8ByteLength(content);
        if (byteLength > ANDROID_FILE_EXPORT_MAX_BYTES) {
            return {
                status: 'failed',
                reason: 'payload-too-large',
                message: `Export file (${byteLength} bytes) exceeds the ${ANDROID_FILE_EXPORT_MAX_BYTES / (1024 * 1024)} MiB Android limit`,
            };
        }
        if (
            hasStagedExportSupport(plugin)
            && (byteLength > ANDROID_TEXT_STAGED_THRESHOLD_BYTES || !plugin.exportFile)
        ) {
            return exportBlobViaStagedLoopback(
                plugin,
                new Blob([content], { type: mimeType }),
                safeFileName,
                mimeType,
            );
        }
        if (plugin?.exportFile) {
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
    if (hasStagedExportSupport(plugin) || plugin?.exportFile) {
        if (blob.size > ANDROID_FILE_EXPORT_MAX_BYTES) {
            return {
                status: 'failed',
                reason: 'payload-too-large',
                message: `Export file (${blob.size} bytes) exceeds the ${ANDROID_FILE_EXPORT_MAX_BYTES / (1024 * 1024)} MiB Android limit`,
            };
        }
        if (hasStagedExportSupport(plugin)) {
            return exportBlobViaStagedLoopback(plugin, blob, safeFileName, resolvedMimeType);
        }
        if (plugin?.exportFile) {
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
    }

    return triggerBrowserBlobAnchor(blob, safeFileName);
};
