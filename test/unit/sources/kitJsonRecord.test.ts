import { describe, expect, it } from 'vitest';
import {
    asRecord,
    asRecords,
    readBoolean,
    readNumber,
    readPath,
    readString,
    readText,
    toError,
} from '@folia/folium-source-kit';

// test/unit/sources/kitJsonRecord.test.ts
// folium-source-kit JSON 记录窄化与异常规范化纯函数单元测试。

describe('jsonRecord narrowing helpers', () => {
    it('narrows plain objects with asRecord and rejects null, arrays, and primitives', () => {
        const obj = { id: 1, name: 'song' };
        expect(asRecord(obj)).toBe(obj);
        expect(asRecord(null)).toBeNull();
        expect(asRecord(undefined)).toBeNull();
        expect(asRecord([])).toBeNull();
        expect(asRecord([1, 2])).toBeNull();
        expect(asRecord('text')).toBeNull();
        expect(asRecord(42)).toBeNull();
        expect(asRecord(true)).toBeNull();
    });

    it('filters non-record items with asRecords', () => {
        expect(asRecords([{ a: 1 }, null, 'x', [1], { b: 2 }])).toEqual([{ a: 1 }, { b: 2 }]);
        expect(asRecords(null)).toEqual([]);
        expect(asRecords({ a: 1 })).toEqual([]);
    });

    it('reads strings strictly with readString and scalars with readText', () => {
        expect(readString('abc')).toBe('abc');
        expect(readString('')).toBe('');
        expect(readString(123)).toBe('');
        expect(readString(null)).toBe('');
        expect(readString({})).toBe('');

        expect(readText('abc')).toBe('abc');
        expect(readText(0)).toBe('0');
        expect(readText(42)).toBe('42');
        expect(readText(true)).toBe('true');
        expect(readText(false)).toBe('false');
        expect(readText(Number.NaN)).toBe('');
        expect(readText(Number.POSITIVE_INFINITY)).toBe('');
        expect(readText(null)).toBe('');
        expect(readText(undefined)).toBe('');
        expect(readText({ a: 1 })).toBe('');
    });

    it('parses finite numbers and numeric strings with readNumber', () => {
        expect(readNumber(0)).toBe(0);
        expect(readNumber(123.5)).toBe(123.5);
        expect(readNumber('42')).toBe(42);
        expect(readNumber('  -3.5 ')).toBe(-3.5);
        expect(readNumber('')).toBeUndefined();
        expect(readNumber('   ')).toBeUndefined();
        expect(readNumber('abc')).toBeUndefined();
        expect(readNumber(Number.NaN)).toBeUndefined();
        expect(readNumber(Number.POSITIVE_INFINITY)).toBeUndefined();
        expect(readNumber(Number.NEGATIVE_INFINITY)).toBeUndefined();
        expect(readNumber('Infinity')).toBeUndefined();
        expect(readNumber(null)).toBeUndefined();
        expect(readNumber(true)).toBeUndefined();
    });

    it('reads booleans strictly with readBoolean', () => {
        expect(readBoolean(true)).toBe(true);
        expect(readBoolean(false)).toBe(false);
        expect(readBoolean('true')).toBeUndefined();
        expect(readBoolean(1)).toBeUndefined();
        expect(readBoolean(null)).toBeUndefined();
    });

    it('traverses nested records safely with readPath', () => {
        const payload = { response: { singer: { code: 400, list: [1, 2] } } };
        expect(readPath(payload, [])).toBe(payload);
        expect(readPath(payload, ['response', 'singer', 'code'])).toBe(400);
        expect(readPath(payload, ['response', 'singer', 'list'])).toEqual([1, 2]);
        expect(readPath(payload, ['response', 'singer', 'list', '0'])).toBeUndefined();
        expect(readPath(payload, ['response', 'missing', 'code'])).toBeUndefined();
        expect(readPath(null, ['response'])).toBeUndefined();
        expect(readPath('string', ['response'])).toBeUndefined();
    });

    it('normalizes thrown values into Error instances with toError', () => {
        const original = new TypeError('boom');
        expect(toError(original)).toBe(original);

        const fromString = toError('request failed');
        expect(fromString).toBeInstanceOf(Error);
        expect(fromString.message).toBe('request failed');
        expect(fromString.cause).toBe('request failed');

        const rawObj = { message: 'upstream error', code: 500 };
        const fromMessageObj = toError(rawObj);
        expect(fromMessageObj).toBeInstanceOf(Error);
        expect(fromMessageObj.message).toBe('upstream error');
        expect(fromMessageObj.cause).toBe(rawObj);

        const rawUnknown = { code: 503 };
        const fromUnknown = toError(rawUnknown, 'Custom fallback');
        expect(fromUnknown).toBeInstanceOf(Error);
        expect(fromUnknown.message).toBe('Custom fallback');
        expect(fromUnknown.cause).toBe(rawUnknown);

        const fromEmpty = toError('');
        expect(fromEmpty).toBeInstanceOf(Error);
        expect(fromEmpty.message).toBe('Unknown error');
    });
});
