import { describe, expect, it } from 'vitest';
import {
    buildByteRangeHeaders,
    buildUnsatisfiableRangeHeaders,
    parseByteRange,
} from '@folia/folium-source-kit';

// test/unit/sources/kitHttpRange.test.ts
// RFC 9110 §14.1.2 / §14.2 单段 HTTP Range 解析器与响应头辅助函数契约单测。

describe('parseByteRange (RFC 9110)', () => {
    it('returns none for missing or blank headers', () => {
        expect(parseByteRange(undefined, 100)).toEqual({ kind: 'none' });
        expect(parseByteRange(null, 100)).toEqual({ kind: 'none' });
        expect(parseByteRange('', 100)).toEqual({ kind: 'none' });
        expect(parseByteRange('   \t  ', 100)).toEqual({ kind: 'none' });
    });

    it('parses closed, open, suffix and clamped ranges', () => {
        expect(parseByteRange('bytes=0-9', 100)).toEqual({ kind: 'range', start: 0, end: 9 });
        expect(parseByteRange('bytes=0-0', 1)).toEqual({ kind: 'range', start: 0, end: 0 });
        expect(parseByteRange('bytes=90-', 100)).toEqual({ kind: 'range', start: 90, end: 99 });
        expect(parseByteRange('bytes=0-', 100)).toEqual({ kind: 'range', start: 0, end: 99 });
        expect(parseByteRange('bytes=50-500', 100)).toEqual({ kind: 'range', start: 50, end: 99 });
        expect(parseByteRange('bytes=-10', 100)).toEqual({ kind: 'range', start: 90, end: 99 });
        expect(parseByteRange('bytes=-500', 100)).toEqual({ kind: 'range', start: 0, end: 99 });
    });

    it('accepts case-insensitive unit and whitespace around = and -', () => {
        expect(parseByteRange('BYTES=0-9', 100)).toEqual({ kind: 'range', start: 0, end: 9 });
        expect(parseByteRange('Bytes=10-19', 100)).toEqual({ kind: 'range', start: 10, end: 19 });
        expect(parseByteRange('  bytes = 10 - 19  ', 100)).toEqual({ kind: 'range', start: 10, end: 19 });
        expect(parseByteRange('bytes = - 10', 100)).toEqual({ kind: 'range', start: 90, end: 99 });
        expect(parseByteRange('bytes = 90 - ', 100)).toEqual({ kind: 'range', start: 90, end: 99 });
    });

    it('ignores non-bytes units, multi-range lists, empty dash, inverted ranges and malformed syntax', () => {
        expect(parseByteRange('items=0-1', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=0-1,5-6', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=0-1, 5-6', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=-', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes = - ', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=9-3', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=9-3', 0)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=abc', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=0-a', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('bytes=1-2-3', 100)).toEqual({ kind: 'ignore' });
        expect(parseByteRange('0-9', 100)).toEqual({ kind: 'ignore' });
    });

    it('marks out-of-bounds, empty-file, zero-suffix and unsafe-integer ranges as unsatisfiable', () => {
        expect(parseByteRange('bytes=100-', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=100-101', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=-0', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=0-', 0)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=0-0', 0)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=-10', 0)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=0-1', -1)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=0-1', Number.NaN)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=9007199254740992-', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=0-9007199254740992', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(parseByteRange('bytes=-9007199254740992', 100)).toEqual({ kind: 'unsatisfiable' });
    });
});

describe('byte range response header helpers', () => {
    it('builds 200 full-file headers and 206 partial headers', () => {
        expect(buildByteRangeHeaders(null, 100, {
            contentType: 'audio/flac',
            extraHeaders: { 'Cache-Control': 'no-store' },
        })).toEqual({
            'Cache-Control': 'no-store',
            'Accept-Ranges': 'bytes',
            'Content-Type': 'audio/flac',
            'Content-Length': '100',
        });

        expect(buildByteRangeHeaders({ start: 10, end: 19 }, 100, {
            contentType: 'audio/flac',
            extraHeaders: { 'Access-Control-Allow-Origin': '*' },
        })).toEqual({
            'Access-Control-Allow-Origin': '*',
            'Accept-Ranges': 'bytes',
            'Content-Type': 'audio/flac',
            'Content-Length': '10',
            'Content-Range': 'bytes 10-19/100',
        });
    });

    it('builds 416 unsatisfiable headers with Content-Range', () => {
        expect(buildUnsatisfiableRangeHeaders(100)).toEqual({
            'Content-Range': 'bytes */100',
        });
        expect(buildUnsatisfiableRangeHeaders(0, { 'Access-Control-Allow-Origin': '*' })).toEqual({
            'Access-Control-Allow-Origin': '*',
            'Content-Range': 'bytes */0',
        });
    });
});
