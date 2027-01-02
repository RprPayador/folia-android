import { parseBlob } from 'music-metadata';
import { repairFlacMetadata } from './flacMetadataRepair';
import { hasLegacyId3Tags, repairLatin1DecodedGbkText } from './legacyTagTextRepair';
import { formatLrcTimestamp } from './lyrics/lrcTimestamp';
import { withMetadataParserTypeHint } from './metadataParserTypeHint';

// src/utils/metadataParserCore.ts
// Pure embedded audio metadata parsing, lyric candidate selection, ReplayGain fallback, and cover hashing helpers.

export interface ParsedLyricLine {
    text?: string;
    timestamp?: number;
}

export interface ParsedLyricTag {
    id?: string;
    value?: unknown;
    text?: string;
    language?: string;
    descriptor?: string;
    syncText?: ParsedLyricLine[];
    timeStampFormat?: number;
}

export interface LyricCandidate {
    text: string;
    isTranslation: boolean;
    hasTimeline: boolean;
}

export interface EmbeddedMetadataResult {
    title?: string;
    artist?: string;
    artists?: string[];
    album?: string;
    trackNumber?: number;
    discNumber?: number;
    cover?: Blob;
    coverAssetId?: string;
    bitrate?: number;
    lyrics?: string;
    translationLyrics?: string;
    replayGain?: number;
    replayGainTrackGain?: number;
    replayGainTrackPeak?: number;
    replayGainAlbumGain?: number;
    replayGainAlbumPeak?: number;
    duration?: number;
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');

export async function hashCoverBytes(bytes: BufferSource): Promise<string | undefined> {
    const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
    if (!subtle) return undefined;
    const digest = await subtle.digest('SHA-256', bytes);
    return `sha256:${toHex(new Uint8Array(digest))}`;
}

export function syncTextToLrc(syncText: ParsedLyricLine[] | undefined, timeStampFormat?: number): string | undefined {
    if (!syncText || syncText.length === 0) {
        return undefined;
    }

    if (timeStampFormat && timeStampFormat !== 2) {
        return undefined;
    }

    const lines = syncText
        .filter((line): line is { timestamp: number; text: string } => (
            typeof line.timestamp === 'number' && typeof line.text === 'string' && line.text.trim().length > 0
        ))
        .map(line => `${formatLrcTimestamp(line.timestamp)}${line.text.trim()}`);

    return lines.length > 0 ? `${lines.join('\n')}\n` : undefined;
}

export function hasTimelineMarkers(text: string): boolean {
    return /\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/.test(text);
}

export function normalizeLyricCandidateText(text: string): string {
    return text
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .trim();
}

export function hasEnhancedWordTimeline(text: string): boolean {
    return /<\d{2}:\d{2}[.:]\d{2,3}>/.test(text)
        || /(?:^|\n)\s*\[\d{2}:\d{2}[.:]\d{2,3}\][^[\]\n]+(?:\[\d{2}:\d{2}[.:]\d{2,3}\][^[\]\n]*)+/m.test(text);
}

export function chooseBestLyricCandidate(candidates: LyricCandidate[]): LyricCandidate | undefined {
    if (candidates.length === 0) {
        return undefined;
    }

    return candidates.find(candidate => hasEnhancedWordTimeline(candidate.text)) || candidates[0];
}

export function isTranslationLyricTag(tag: ParsedLyricTag): boolean {
    const language = tag.language?.toLowerCase();
    const descriptor = tag.descriptor?.toLowerCase() || '';
    const id = tag.id?.toLowerCase() || '';

    return language === 'chi' ||
        language === 'zho' ||
        descriptor.includes('translation') ||
        descriptor.includes('trans') ||
        descriptor.includes('译') ||
        id.includes('translation') ||
        id.includes('trans');
}

export function extractLyricText(tag: ParsedLyricTag): { text?: string; hasTimeline: boolean } {
    const directSyncText = syncTextToLrc(tag.syncText, tag.timeStampFormat);
    if (directSyncText) {
        return { text: directSyncText, hasTimeline: true };
    }

    const value = tag.value as ParsedLyricTag | string | undefined;
    if (typeof value === 'string' && value.trim()) {
        return { text: value, hasTimeline: hasTimelineMarkers(value) };
    }

    if (value && typeof value === 'object') {
        const nestedSyncText = syncTextToLrc(value.syncText, value.timeStampFormat);
        if (nestedSyncText) {
            return { text: nestedSyncText, hasTimeline: true };
        }

        if (typeof value.text === 'string' && value.text.trim()) {
            return { text: value.text, hasTimeline: hasTimelineMarkers(value.text) };
        }
    }

    if (typeof tag.text === 'string' && tag.text.trim()) {
        return { text: tag.text, hasTimeline: hasTimelineMarkers(tag.text) };
    }

    return { text: undefined, hasTimeline: false };
}

export function getDurationFromParsedMetadata(durationSeconds?: number): number {
    if (typeof durationSeconds !== 'number' || !isFinite(durationSeconds) || durationSeconds <= 0) {
        return 0;
    }

    return Math.round(durationSeconds * 1000);
}

// Parses embedded tags, lyrics, ReplayGain, and optional cover artwork from a local audio File.
export async function extractEmbeddedMetadata(file: File, includeCover = false): Promise<EmbeddedMetadataResult> {
    const parsingInput = withMetadataParserTypeHint(await repairFlacMetadata(file, includeCover), file.name);
    const parsed = await parseBlob(parsingInput, includeCover ? undefined : { skipCovers: true });

    let originalLyric: string | undefined;
    let translationLyric: string | undefined;

    const collectLyricCandidates = (tags: ParsedLyricTag[]): LyricCandidate[] => {
        const lyricCandidates: LyricCandidate[] = [];

        const addLyricCandidate = (tag: ParsedLyricTag) => {
            const { text, hasTimeline } = extractLyricText(tag);
            if (typeof text === 'string' && text.trim()) {
                const normalizedText = normalizeLyricCandidateText(text);
                if (lyricCandidates.some(c => c.text === normalizedText)) return;
                lyricCandidates.push({
                    text: normalizedText,
                    isTranslation: isTranslationLyricTag(tag),
                    hasTimeline,
                });
            }
        };

        tags.forEach(tag => addLyricCandidate(tag));
        return lyricCandidates;
    };

    const commonCandidates = collectLyricCandidates(parsed.common.lyrics || []);

    let lyricCandidates = commonCandidates;
    if (lyricCandidates.length === 0) {
        const nativeLyricTags: ParsedLyricTag[] = [];
        for (const tags of Object.values(parsed.native)) {
            (tags as ParsedLyricTag[]).forEach(tag => {
                const id = tag.id?.toLowerCase() || '';
                if (id.includes('lyric') || id.includes('uslt') || id.includes('sylt')) {
                    nativeLyricTags.push(tag);
                }
            });
        }
        lyricCandidates = collectLyricCandidates(nativeLyricTags);
    }

    if (lyricCandidates.length > 0) {
        const withTimeline = lyricCandidates.filter(c => c.hasTimeline);
        const source = withTimeline.length > 0 ? withTimeline : lyricCandidates;
        const translationCandidates = source.filter(c => c.isTranslation);
        const originalCandidates = source.filter(c => !c.isTranslation);

        const bestOriginal = chooseBestLyricCandidate(originalCandidates) || chooseBestLyricCandidate(source);
        const bestTranslation = chooseBestLyricCandidate(
            translationCandidates.filter(candidate => candidate.text !== bestOriginal?.text)
        );

        originalLyric = bestOriginal?.text;
        translationLyric = bestTranslation?.text;
    }

    const replayGainTrackTag = parsed.common.replaygain_track_gain;
    const replayGainTrackPeakTag = parsed.common.replaygain_track_peak;
    const replayGainAlbumTag = parsed.common.replaygain_album_gain;
    const replayGainAlbumPeakTag = parsed.common.replaygain_album_peak;

    const replayGainTrackDb = typeof replayGainTrackTag?.dB === 'number'
        ? replayGainTrackTag.dB
        : parsed.format.trackGain;
    const replayGainTrackPeak = typeof replayGainTrackPeakTag?.ratio === 'number'
        ? replayGainTrackPeakTag.ratio
        : parsed.format.trackPeakLevel;
    const replayGainAlbumDb = typeof replayGainAlbumTag?.dB === 'number'
        ? replayGainAlbumTag.dB
        : parsed.format.albumGain;
    const replayGainAlbumPeak = typeof replayGainAlbumPeakTag?.ratio === 'number'
        ? replayGainAlbumPeakTag.ratio
        : undefined;

    const picture = includeCover ? parsed.common.picture?.[0] : undefined;
    const pictureBytes = picture ? Uint8Array.from(picture.data) : undefined;
    const cover = picture && pictureBytes
        ? new Blob([pictureBytes], { type: picture.format })
        : undefined;
    const coverAssetId = pictureBytes ? await hashCoverBytes(pictureBytes) : undefined;

    const repairTagText = hasLegacyId3Tags(parsed.format.tagTypes)
        ? (text: string | undefined) => (text ? repairLatin1DecodedGbkText(text) : text)
        : (text: string | undefined) => text;

    return {
        title: repairTagText(parsed.common.title),
        artist: repairTagText(parsed.common.artist),
        artists: parsed.common.artists?.map(artist => repairTagText(artist) ?? artist),
        album: repairTagText(parsed.common.album),
        trackNumber: parsed.common.track.no ?? undefined,
        discNumber: parsed.common.disk.no ?? undefined,
        cover,
        coverAssetId,
        bitrate: parsed.format.bitrate,
        lyrics: originalLyric,
        translationLyrics: translationLyric,
        replayGain: replayGainTrackDb,
        replayGainTrackGain: replayGainTrackDb,
        replayGainTrackPeak,
        replayGainAlbumGain: replayGainAlbumDb,
        replayGainAlbumPeak,
        duration: getDurationFromParsedMetadata(parsed.format.duration),
    };
}
