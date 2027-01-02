import { extractEmbeddedMetadata, hashCoverBytes } from '../utils/metadataParserCore';

// src/workers/metadataParser.worker.ts
// Web Worker shell dispatching local audio metadata parsing and cover hashing requests.

export interface MetadataParserWorkerRequest {
    type: string;
    file?: File;
    cover?: Blob;
    includeCover?: boolean;
    requestId: string;
}

export const handleMetadataParserMessage = async (
    e: MessageEvent<MetadataParserWorkerRequest>,
    postMessage: (message: unknown) => void = message => self.postMessage(message),
): Promise<void> => {
    const { type, file, cover, includeCover, requestId } = e.data;

    if (type !== 'parse-metadata' && type !== 'hash-cover') {
        postMessage({ type: 'error', message: 'Unknown message type', requestId });
        return;
    }

    try {
        if (type === 'hash-cover') {
            if (!(cover instanceof Blob) || cover.size === 0 || !cover.type.startsWith('image/')) {
                throw new Error('Invalid local cover payload');
            }
            const coverAssetId = await hashCoverBytes(await cover.arrayBuffer());
            if (!coverAssetId) throw new Error('Web Crypto SHA-256 is unavailable');
            postMessage({ type: 'result', data: { cover, coverAssetId }, requestId });
            return;
        }

        if (!(file instanceof File)) throw new Error('Missing metadata file');
        const data = await extractEmbeddedMetadata(file, Boolean(includeCover));
        postMessage({ type: 'result', data, requestId });
    } catch (err) {
        postMessage({ type: 'error', message: String(err), requestId });
    }
};

if (typeof self !== 'undefined') {
    self.onmessage = (e: MessageEvent<MetadataParserWorkerRequest>) => {
        void handleMetadataParserMessage(e);
    };
}
