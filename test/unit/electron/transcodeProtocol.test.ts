import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';

// Verifies opaque protocol addressing and byte-range parsing without starting Electron.

const require = createRequire(import.meta.url);
const { createProtocolResponse, parseRangeHeader, parseTranscodeUrl } = require('../../../electron/transcode/protocol.cjs') as {
    createProtocolResponse: (
        request: Request,
        resolveEntry: (cacheKey: string, format: 'flac' | 'wav') => Promise<{ audioPath: string; mimeType: string } | null>,
    ) => Promise<Response>;
    parseRangeHeader: (value: string | null, size: number) => { start: number; end: number } | { unsatisfiable: true } | null;
    parseTranscodeUrl: (value: string) => { cacheKey: string; format: 'flac' | 'wav' } | null;
};

const KEY = 'a'.repeat(64);

describe('transcode protocol', () => {
    it('accepts only an opaque cache key and supported output name', () => {
        expect(parseTranscodeUrl(`folia-transcode://media/${KEY}/audio.flac`)).toEqual({ cacheKey: KEY, format: 'flac' });
        expect(parseTranscodeUrl(`folia-transcode://media/${KEY}/audio.wav`)).toEqual({ cacheKey: KEY, format: 'wav' });
        expect(parseTranscodeUrl('folia-transcode://media/../../secret/audio.flac')).toBeNull();
        expect(parseTranscodeUrl(`folia-transcode://other/${KEY}/audio.flac`)).toBeNull();
    });

    it('parses open, closed, suffix and case-insensitive byte ranges', () => {
        expect(parseRangeHeader('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
        expect(parseRangeHeader('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
        expect(parseRangeHeader('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
        expect(parseRangeHeader('BYTES = 10 - 19', 100)).toEqual({ start: 10, end: 19 });
    });

    it('ignores invalid syntax/units/multi-range and rejects unsatisfiable ranges per RFC 9110', () => {
        expect(parseRangeHeader('items=0-1', 100)).toBeNull();
        expect(parseRangeHeader('bytes=0-1,5-6', 100)).toBeNull();
        expect(parseRangeHeader('bytes=-', 100)).toBeNull();
        expect(parseRangeHeader('bytes=9-3', 100)).toBeNull();
        expect(parseRangeHeader(null, 100)).toBeNull();
        expect(parseRangeHeader('bytes=100-101', 100)).toEqual({ unsatisfiable: true });
        expect(parseRangeHeader('bytes=-0', 100)).toEqual({ unsatisfiable: true });
    });

    it('serves RFC 9110 200/206/416 responses including fallback on ignored Range headers', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcode-proto-'));
        const audioPath = path.join(dir, 'audio.flac');
        fs.writeFileSync(audioPath, Buffer.from('0123456789'));
        const resolveEntry = async () => ({ audioPath, mimeType: 'audio/flac' });
        const url = `folia-transcode://media/${KEY}/audio.flac`;
        try {
            for (const ignored of ['items=0-1', 'bytes=0-1,5-6', 'bytes=-', 'bytes=8-2']) {
                const res = await createProtocolResponse(new Request(url, { headers: { Range: ignored } }), resolveEntry);
                expect(res.status, ignored).toBe(200);
                expect(res.headers.get('content-length')).toBe('10');
                expect(await res.text()).toBe('0123456789');
            }

            const suffix = await createProtocolResponse(new Request(url, { headers: { Range: 'BYTES=-3' } }), resolveEntry);
            expect(suffix.status).toBe(206);
            expect(suffix.headers.get('content-range')).toBe('bytes 7-9/10');
            expect(await suffix.text()).toBe('789');

            const zeroSuffix = await createProtocolResponse(new Request(url, { headers: { Range: 'bytes=-0' } }), resolveEntry);
            expect(zeroSuffix.status).toBe(416);
            expect(zeroSuffix.headers.get('content-range')).toBe('bytes */10');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
