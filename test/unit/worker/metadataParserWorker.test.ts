import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IAudioMetadata } from 'music-metadata';

// test/unit/worker/metadataParserWorker.test.ts
// Verifies metadataParser.worker.ts Node import safety, self.onmessage routing, parse-metadata/hash-cover protocol, and error encapsulation.

const parseBlobMock = vi.hoisted(() => vi.fn());

vi.mock('music-metadata', () => ({
    parseBlob: (...args: unknown[]) => parseBlobMock(...args),
}));

const makeMinimalParsedMetadata = (title: string): IAudioMetadata => ({
    common: {
        title,
        track: { no: null, of: null },
        disk: { no: null, of: null },
        movementIndex: { no: null, of: null },
    },
    format: {
        tagTypes: [],
        trackInfo: [],
        duration: 120,
    },
    native: {},
    quality: { warnings: [] },
});

describe('metadataParser.worker', () => {
    beforeEach(() => {
        parseBlobMock.mockReset();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('imports safely in Node when self is undefined and binds self.onmessage when self is defined', async () => {
        vi.resetModules();
        expect(typeof globalThis.self).toBe('undefined');
        const modWithoutSelf = await import('@/workers/metadataParser.worker');
        expect(typeof modWithoutSelf.handleMetadataParserMessage).toBe('function');

        const postMessage = vi.fn();
        const mockSelf: {
            onmessage: ((event: MessageEvent) => void) | null;
            postMessage: typeof postMessage;
        } = {
            onmessage: null,
            postMessage,
        };
        vi.stubGlobal('self', mockSelf);
        vi.resetModules();

        await import('@/workers/metadataParser.worker');
        expect(typeof mockSelf.onmessage).toBe('function');

        mockSelf.onmessage?.({
            data: { type: 'unknown-action', requestId: 'req-self' },
        } as MessageEvent);
        await Promise.resolve();

        expect(postMessage).toHaveBeenCalledWith({
            type: 'error',
            message: 'Unknown message type',
            requestId: 'req-self',
        });
    });

    it('handles parse-metadata requests and forwards includeCover flag', async () => {
        const { handleMetadataParserMessage } = await import('@/workers/metadataParser.worker');
        const postMessage = vi.fn();
        parseBlobMock.mockResolvedValueOnce(makeMinimalParsedMetadata('Worker Parsed Title'));

        const file = new File([new Uint8Array([1, 2, 3])], 'song.mp3', { type: 'audio/mpeg' });
        await handleMetadataParserMessage(
            {
                data: {
                    type: 'parse-metadata',
                    file,
                    includeCover: false,
                    requestId: 'req-parse-1',
                },
            } as MessageEvent,
            postMessage,
        );

        expect(parseBlobMock).toHaveBeenCalledWith(expect.any(Blob), { skipCovers: true });
        expect(postMessage).toHaveBeenCalledWith({
            type: 'result',
            data: expect.objectContaining({
                title: 'Worker Parsed Title',
                duration: 120_000,
            }),
            requestId: 'req-parse-1',
        });
    });

    it('handles hash-cover requests and returns sha256 coverAssetId with the original Blob', async () => {
        const { handleMetadataParserMessage } = await import('@/workers/metadataParser.worker');
        const postMessage = vi.fn();
        const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
        const expectedHash = createHash('sha256').update(pngBytes).digest('hex');
        const cover = new Blob([pngBytes], { type: 'image/png' });

        await handleMetadataParserMessage(
            {
                data: {
                    type: 'hash-cover',
                    cover,
                    requestId: 'req-hash-1',
                },
            } as MessageEvent,
            postMessage,
        );

        expect(postMessage).toHaveBeenCalledWith({
            type: 'result',
            data: {
                cover,
                coverAssetId: `sha256:${expectedHash}`,
            },
            requestId: 'req-hash-1',
        });
    });

    it('returns Unknown message type error for unrecognized message types', async () => {
        const { handleMetadataParserMessage } = await import('@/workers/metadataParser.worker');
        const postMessage = vi.fn();

        await handleMetadataParserMessage(
            {
                data: {
                    type: 'unsupported-type',
                    requestId: 'req-unknown',
                },
            } as MessageEvent,
            postMessage,
        );

        expect(postMessage).toHaveBeenCalledWith({
            type: 'error',
            message: 'Unknown message type',
            requestId: 'req-unknown',
        });
    });

    it('encapsulates validation and runtime errors as { type: error, message, requestId }', async () => {
        const { handleMetadataParserMessage } = await import('@/workers/metadataParser.worker');
        const postMessage = vi.fn();

        // 1. parse-metadata missing File.
        await handleMetadataParserMessage(
            {
                data: {
                    type: 'parse-metadata',
                    requestId: 'req-no-file',
                },
            } as MessageEvent,
            postMessage,
        );
        expect(postMessage).toHaveBeenLastCalledWith({
            type: 'error',
            message: 'Error: Missing metadata file',
            requestId: 'req-no-file',
        });

        // 2. hash-cover with empty Blob.
        await handleMetadataParserMessage(
            {
                data: {
                    type: 'hash-cover',
                    cover: new Blob([], { type: 'image/png' }),
                    requestId: 'req-empty-cover',
                },
            } as MessageEvent,
            postMessage,
        );
        expect(postMessage).toHaveBeenLastCalledWith({
            type: 'error',
            message: 'Error: Invalid local cover payload',
            requestId: 'req-empty-cover',
        });

        // 3. hash-cover with non-image/* Blob.
        await handleMetadataParserMessage(
            {
                data: {
                    type: 'hash-cover',
                    cover: new Blob(['not an image'], { type: 'text/plain' }),
                    requestId: 'req-non-image-cover',
                },
            } as MessageEvent,
            postMessage,
        );
        expect(postMessage).toHaveBeenLastCalledWith({
            type: 'error',
            message: 'Error: Invalid local cover payload',
            requestId: 'req-non-image-cover',
        });

        // 4. hash-cover when crypto.subtle is unavailable.
        vi.stubGlobal('crypto', {});
        await handleMetadataParserMessage(
            {
                data: {
                    type: 'hash-cover',
                    cover: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
                    requestId: 'req-no-crypto',
                },
            } as MessageEvent,
            postMessage,
        );
        expect(postMessage).toHaveBeenLastCalledWith({
            type: 'error',
            message: 'Error: Web Crypto SHA-256 is unavailable',
            requestId: 'req-no-crypto',
        });
        vi.unstubAllGlobals();

        // 5. Underlying parseBlob throws.
        parseBlobMock.mockRejectedValueOnce(new Error('Corrupt audio header'));
        await handleMetadataParserMessage(
            {
                data: {
                    type: 'parse-metadata',
                    file: new File([new Uint8Array([0])], 'broken.flac', { type: 'audio/flac' }),
                    requestId: 'req-parse-error',
                },
            } as MessageEvent,
            postMessage,
        );
        expect(postMessage).toHaveBeenLastCalledWith({
            type: 'error',
            message: 'Error: Corrupt audio header',
            requestId: 'req-parse-error',
        });
    });
});
