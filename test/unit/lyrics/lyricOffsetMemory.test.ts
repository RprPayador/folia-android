// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/lyrics/lyricOffsetMemory.test.ts
// Verifies per-song lyric offset persistence, key normalization, 0/non-finite cleanup,
// 1000-entry LRU eviction, corrupt/throwing localStorage degradation, and SSR safety.

const STORAGE_KEY = 'lyric_timeline_offsets';

const loadModule = async () => import('@/utils/lyrics/lyricOffsetMemory');

describe('lyricOffsetMemory', () => {
    beforeEach(() => {
        vi.resetModules();
        localStorage.clear();
    });

    afterEach(() => {
        localStorage.clear();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('returns 0 for unknown or empty keys and normalizes numeric and string keys identically', async () => {
        const { readLyricOffset, writeLyricOffset } = await loadModule();

        expect(readLyricOffset('missing')).toBe(0);
        expect(readLyricOffset(null)).toBe(0);
        expect(readLyricOffset(undefined)).toBe(0);
        expect(readLyricOffset('')).toBe(0);

        writeLyricOffset(12345, 250);
        expect(readLyricOffset('12345')).toBe(250);
        expect(readLyricOffset(12345)).toBe(250);

        // Empty keys are silently ignored on write.
        writeLyricOffset(null, 100);
        writeLyricOffset(undefined, 100);
        writeLyricOffset('', 100);
        expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({ '12345': 250 });
    });

    it('deletes the key and syncs storage when writing 0, NaN, or Infinity', async () => {
        const { readLyricOffset, writeLyricOffset } = await loadModule();

        writeLyricOffset('s1', 300);
        writeLyricOffset('s2', -450);
        writeLyricOffset('s3', 120);
        writeLyricOffset('s4', 80);

        writeLyricOffset('s1', 0);
        writeLyricOffset('s2', Number.NaN);
        writeLyricOffset('s3', Number.POSITIVE_INFINITY);
        writeLyricOffset('s4', Number.NEGATIVE_INFINITY);

        expect(readLyricOffset('s1')).toBe(0);
        expect(readLyricOffset('s2')).toBe(0);
        expect(readLyricOffset('s3')).toBe(0);
        expect(readLyricOffset('s4')).toBe(0);
        expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({});
    });

    it('evicts the least-recently-written entry past 1000 entries and refreshes recency on overwrite', async () => {
        const { readLyricOffset, writeLyricOffset } = await loadModule();

        for (let i = 0; i < 1000; i += 1) {
            writeLyricOffset(`song-${i}`, i + 1);
        }
        expect(readLyricOffset('song-0')).toBe(1);
        expect(readLyricOffset('song-1')).toBe(2);

        // Refresh song-0 so song-1 becomes the oldest entry.
        writeLyricOffset('song-0', 9999);
        // Writing the 1001st distinct entry evicts song-1, not song-0.
        writeLyricOffset('song-1000', 1001);

        expect(readLyricOffset('song-0')).toBe(9999);
        expect(readLyricOffset('song-1')).toBe(0);
        expect(readLyricOffset('song-2')).toBe(3);
        expect(readLyricOffset('song-1000')).toBe(1001);

        const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, number>;
        expect(Object.keys(stored)).toHaveLength(1000);
        expect(stored['song-1']).toBeUndefined();
        expect(stored['song-0']).toBe(9999);
    });

    it('filters invalid values during cold-start hydrate() and degrades silently on corrupt JSON or storage errors', async () => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            validPos: 150,
            validNeg: -200,
            zeroVal: 0,
            strVal: '123',
            nullVal: null,
            boolVal: true,
        }));

        const mod1 = await loadModule();
        expect(mod1.readLyricOffset('validPos')).toBe(150);
        expect(mod1.readLyricOffset('validNeg')).toBe(-200);
        expect(mod1.readLyricOffset('zeroVal')).toBe(0);
        expect(mod1.readLyricOffset('strVal')).toBe(0);
        expect(mod1.readLyricOffset('nullVal')).toBe(0);
        expect(mod1.readLyricOffset('boolVal')).toBe(0);

        // Corrupt JSON degrades silently without throwing.
        vi.resetModules();
        localStorage.setItem(STORAGE_KEY, '{not-valid-json');
        const mod2 = await loadModule();
        expect(() => mod2.readLyricOffset('validPos')).not.toThrow();
        expect(mod2.readLyricOffset('validPos')).toBe(0);

        // Throwing localStorage.getItem and setItem degrade silently while keeping in-memory value.
        vi.resetModules();
        vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
            throw new Error('storage blocked');
        });
        vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
            throw new Error('quota exceeded');
        });
        const mod3 = await loadModule();
        expect(mod3.readLyricOffset('any')).toBe(0);
        expect(() => mod3.writeLyricOffset('any', 420)).not.toThrow();
        expect(mod3.readLyricOffset('any')).toBe(420);
    });

    it('returns safe defaults and never throws in SSR (window === undefined)', async () => {
        vi.stubGlobal('window', undefined);
        const { readLyricOffset, writeLyricOffset } = await loadModule();

        expect(readLyricOffset('ssr-song')).toBe(0);
        expect(() => writeLyricOffset('ssr-song', 320)).not.toThrow();
        expect(readLyricOffset('ssr-song')).toBe(320);
    });
});
