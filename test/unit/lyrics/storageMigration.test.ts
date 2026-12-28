import { describe, expect, it } from 'vitest';
import type { LocalSong, LyricData } from '@/types';
import { buildLineRenderHints } from '@/utils/lyrics/renderHints';
import {
    migrateLocalSongsRenderHints,
    migrateMatchedLyricsCarrierRenderHints,
} from '@/utils/lyrics/storageMigration';

// Unit tests for storageMigration renderHints migration, reference short-circuiting, and changedSongs collection.

const makeUpToDateLyrics = (): LyricData => {
    const line = {
        startTime: 1,
        endTime: 4,
        fullText: 'Up to date',
        words: [{ text: 'Up to date', startTime: 1, endTime: 4 }],
    };
    return {
        lines: [{
            ...line,
            renderHints: buildLineRenderHints(line),
        }],
    };
};

const makeLegacyLyrics = (): LyricData => ({
    lines: [{
        startTime: 1,
        endTime: 4,
        fullText: 'Needs hints',
        words: [{ text: 'Needs hints', startTime: 1, endTime: 4 }],
    }],
});

const makeLocalSong = (id: string, matchedLyrics?: LyricData): LocalSong => ({
    id,
    fileName: `${id}.mp3`,
    filePath: `Music/${id}.mp3`,
    duration: 180000,
    fileSize: 1024,
    mimeType: 'audio/mpeg',
    addedAt: 1000,
    title: `Song ${id}`,
    titleOrigin: 'import',
    importedMetadata: {
        title: `Song ${id}`,
        titleSource: 'filename',
        artistNames: [],
    },
    folderName: 'Music',
    matchedLyrics,
});

describe('storageMigration', () => {
    describe('migrateMatchedLyricsCarrierRenderHints', () => {
        it('returns unchanged result for null, undefined, or carrier without matchedLyrics', () => {
            expect(migrateMatchedLyricsCarrierRenderHints(null)).toEqual({ value: null, changed: false });
            expect(migrateMatchedLyricsCarrierRenderHints(undefined)).toEqual({ value: null, changed: false });

            const carrier = { id: 's1', matchedLyrics: undefined };
            const result = migrateMatchedLyricsCarrierRenderHints(carrier);
            expect(result.changed).toBe(false);
            expect(result.value).toBe(carrier);
        });

        it('short-circuits with exact original reference when renderHints are already up to date', () => {
            const carrier = { id: 's1', matchedLyrics: makeUpToDateLyrics() };
            const result = migrateMatchedLyricsCarrierRenderHints(carrier);

            expect(result.changed).toBe(false);
            expect(result.value).toBe(carrier);
            expect(result.value.matchedLyrics).toBe(carrier.matchedLyrics);
        });

        it('populates missing renderHints and returns a new object when migration is needed', () => {
            const carrier = { id: 's2', matchedLyrics: makeLegacyLyrics() };
            const result = migrateMatchedLyricsCarrierRenderHints(carrier);

            expect(result.changed).toBe(true);
            expect(result.value).not.toBe(carrier);
            expect(result.value.matchedLyrics?.lines[0].renderHints).toEqual(
                buildLineRenderHints(carrier.matchedLyrics.lines[0]),
            );
        });
    });

    describe('migrateLocalSongsRenderHints', () => {
        it('returns the exact original array reference and empty changedSongs when no song needs migration', () => {
            const songs = [
                makeLocalSong('no-lyrics'),
                makeLocalSong('current', makeUpToDateLyrics()),
            ];

            const result = migrateLocalSongsRenderHints(songs);

            expect(result.changed).toBe(false);
            expect(result.value).toBe(songs);
            expect(result.changedSongs).toEqual([]);
        });

        it('collects only migrated songs in changedSongs while keeping unchanged song references intact', () => {
            const untouchedNoLyrics = makeLocalSong('no-lyrics');
            const untouchedCurrent = makeLocalSong('current', makeUpToDateLyrics());
            const legacySong = makeLocalSong('legacy', makeLegacyLyrics());
            const songs = [untouchedNoLyrics, legacySong, untouchedCurrent];

            const result = migrateLocalSongsRenderHints(songs);

            expect(result.changed).toBe(true);
            expect(result.value).not.toBe(songs);
            expect(result.value).toHaveLength(3);
            expect(result.value[0]).toBe(untouchedNoLyrics);
            expect(result.value[2]).toBe(untouchedCurrent);
            expect(result.value[1]).not.toBe(legacySong);
            expect(result.value[1].matchedLyrics?.lines[0].renderHints).toBeDefined();
            expect(result.changedSongs).toEqual([result.value[1]]);
        });
    });
});
