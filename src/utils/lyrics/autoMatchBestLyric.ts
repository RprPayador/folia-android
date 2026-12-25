import { LyricData, LyricProviderSource, SongResult } from '../../types';
import { getOnlineMusicProvider } from '../../services/onlineMusic/providerRegistry';
import type { ProviderLyricSearchAlias, ProviderLyricsResult } from '../../types/onlineMusic';
import { fetchAmllDbLyrics, getAmllDbMusicIds } from './providers/amllDbProvider';
import { applyChorusRangesByTime } from './chorusEffects';
import type { ChorusRange } from './chorusEffects';
import { normalizeLyricMatchDurationMs } from './duration';
import { calculateMatchScoreDetails } from './matchScore';
import { buildLyricSearchQuery } from './searchQuery';
import { buildLyricSourceOrder } from './sourcePriority';
import { resolveProviderLyricsChorus } from './chorusResolver';
import { hasRenderableLyrics } from './validity';
import { getAmllDbPlatformChorusRanges, getLyricSourceAccess, isLyricMatchSourceOffered } from './lyricMatchSources';
import { participants } from '../../services/onlineMusic/crossSource';
import { getLyricSource } from './lyricSources';
import type { PlatformLyricSource } from './lyricSources';
import type { LocalSongMetadataLyricCandidate } from './localSongMatchContext';
import { asksBeforeOwnWordTiming, keepsOwnWordTiming } from './ownWordTiming';

// src/utils/lyrics/autoMatchBestLyric.ts
// Utility module for preferring word-by-word lyrics while retaining a usable line-by-line fallback.

const PROVIDER_SEARCH_TIMEOUT_MS = 3500;
const PROVIDER_LYRIC_TIMEOUT_MS = 5000;
const AUTO_MATCH_SEARCH_LIMIT = 10;
const AUTO_MATCH_MIN_SCORE = 75;
const SOURCE_PROBE_CONCURRENCY = 4;
const SPECULATIVE_HEDGE_DELAY_MS = 10;
const SHOULD_LOG_MATCH_DETAILS = import.meta.env.DEV;

const hasChorusMarkers = (lyrics: LyricData | null): boolean => (
    Boolean(lyrics?.lines.some(line => line.isChorus))
);

export interface AutoMatchProviderCandidate {
    /** The lyric source the song's own platform is (getPlatformLyricSource). */
    providerId: PlatformLyricSource;
    song: SongResult;
    lyricsResult: ProviderLyricsResult;
}

export interface AutoMatchBestLyricOptions {
    album?: string;
    preferredSource?: LyricProviderSource;
    metadataCandidate?: LocalSongMetadataLyricCandidate;
    exactMatchOnly?: boolean;
    providerCandidate?: AutoMatchProviderCandidate;
    /**
     * The listener's setting to keep a platform's own word timing (`prefersOwnWordByWord`) over
     * every source but the preferred one; on when left out. Off, those lyrics are matched like
     * any other source's.
     */
    keepOwnWordTiming?: boolean;
    /** Another name the artist may be listed under; asked for only when the given one finds nothing. */
    alternateArtist?: () => Promise<string | null>;
    /**
     * Another title and artist the song's own provider lists the same song under (its original
     * name, say); asked for only when the given ones find no word-level lyric.
     */
    searchAlias?: () => Promise<ProviderLyricSearchAlias | null>;
    /** Optional cancellation signal propagated across multi-source probes, AMLL requests, and retry rounds. */
    signal?: AbortSignal;
    /** @deprecated Use providerCandidate so the baseline follows the song's provider. */
    neteaseCandidate?: {
        id: number | string;
        lyrics: LyricData | null;
        isPureMusic?: boolean;
        chorusRanges?: ChorusRange[];
    };
}

export type AutoMatchBestLyricMatch = {
    lyrics: LyricData;
    source: LyricProviderSource;
    id: number | string;
    qqMid?: string;
    kgHash?: string;
    song: SongResult;
    matchedLyricsProviderPlatform?: 'ncm' | 'qq';
    isPureMusic?: false;
};

export type AutoMatchBestLyricPureMusic = {
    isPureMusic: true;
    source?: LyricProviderSource;
    id?: number | string;
};

export type AutoMatchBestLyricResult = AutoMatchBestLyricMatch | AutoMatchBestLyricPureMusic | null;

// Whether `song` is the song picked for `source` in the metadata dialog.
const isSelectedMetadataCandidate = (
    source: LyricProviderSource,
    song: SongResult,
    candidate?: AutoMatchBestLyricOptions['metadataCandidate'],
): boolean => {
    if (!candidate || candidate.source !== source) return false;
    const { songKey } = getLyricSourceAccess(source);
    return songKey(song) === songKey({ id: candidate.songId });
};

function selectBestCandidate(
    source: LyricProviderSource,
    songs: SongResult[],
    target: { title: string; artist: string; durationMs: number; album?: string }
): SongResult | null {
    const isReliableCandidate = (details: ReturnType<typeof calculateMatchScoreDetails>) =>
        details.titleMatched && (details.artistMatched || details.albumMatched === true);

    const scored = songs
        .slice(0, AUTO_MATCH_SEARCH_LIMIT)
        .map(song => ({
            song,
            details: calculateMatchScoreDetails(target, song)
        }))
        .sort((a, b) => b.details.score - a.details.score);

    if (SHOULD_LOG_MATCH_DETAILS) {
        for (const item of scored) {
            console.log(
                `[autoMatchBestLyric] ${source} candidate "${item.song.name}" score=${item.details.score} ` +
                `(title=${item.details.titleMatched ? 'hit' : 'miss'}, artist=${item.details.artistMatched ? 'hit' : 'miss'}, ` +
                `album=${item.details.albumMatched === null ? 'n/a' : (item.details.albumMatched ? 'hit' : 'miss')}, ` +
                `duration=${item.details.durationMatched === null ? 'n/a' : (item.details.durationMatched ? 'hit' : 'miss')})`
            );
        }
    }

    const best = scored.find(item => isReliableCandidate(item.details)) ?? scored[0];
    if (!best) {
        return null;
    }

    console.log(`[autoMatchBestLyric] Best ${source} candidate: "${best.song.name}" score=${best.details.score}`);
    if (!isReliableCandidate(best.details)) {
        console.log(`[autoMatchBestLyric] Skipping ${source} candidate because title and identity fields did not match`);
        return null;
    }
    if (best.details.score < AUTO_MATCH_MIN_SCORE) {
        console.log(`[autoMatchBestLyric] Skipping ${source} candidate because score ${best.details.score} is below ${AUTO_MATCH_MIN_SCORE}`);
        return null;
    }

    return best.song;
}

// Bounds slow remote providers so one source cannot block the whole automatic match,
// propagating timeout and external cancellation via a child AbortController.
async function withTimeout<T>(
    task: Promise<T> | ((signal: AbortSignal) => Promise<T>),
    timeoutMs: number,
    label: string,
    fallback: T,
    parentSignal?: AbortSignal,
): Promise<T> {
    if (parentSignal?.aborted) {
        return fallback;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let onParentAbort: (() => void) | null = null;

    try {
        const promise = typeof task === 'function' ? task(controller.signal) : task;
        return await Promise.race([
            promise,
            new Promise<T>((resolve) => {
                onParentAbort = () => {
                    controller.abort(parentSignal?.reason);
                    resolve(fallback);
                };
                if (parentSignal) {
                    if (parentSignal.aborted) {
                        onParentAbort();
                        return;
                    }
                    parentSignal.addEventListener('abort', onParentAbort, { once: true });
                }
                timer = setTimeout(() => {
                    console.warn(`[autoMatchBestLyric] ${label} timed out after ${timeoutMs}ms`);
                    controller.abort(new DOMException(`${label} timed out`, 'TimeoutError'));
                    resolve(fallback);
                }, timeoutMs);
            }),
        ]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
        if (parentSignal && onParentAbort) {
            parentSignal.removeEventListener('abort', onParentAbort);
        }
    }
}

type SlotOutcome =
    | { kind: 'terminal'; result: AutoMatchBestLyricMatch | AutoMatchBestLyricPureMusic }
    | { kind: 'fallback'; match: AutoMatchBestLyricMatch }
    | { kind: 'none' };

/**
 * Searches and matches the best lyric across the lyric sources of lyricSources.ts.
 * Source priority follows the configured preference, while word-by-word lyrics outrank line-by-line lyrics.
 * A match is considered perfect if duration difference is <= 3s and title is matched.
 * Returns the parsed lyrics and matching details, or null if no reliable match is found.
 */
async function matchUnderArtist(
    title: string,
    artist: string,
    durationMs: number,
    options: AutoMatchBestLyricOptions
): Promise<AutoMatchBestLyricResult> {
    const outerSignal = options.signal;
    if (outerSignal?.aborted) {
        return null;
    }

    const searchQuery = buildLyricSearchQuery(title, artist, options.album);
    const normalizedDurationMs = normalizeLyricMatchDurationMs(durationMs);
    console.log(`[autoMatchBestLyric] Initiating best lyric auto-match for "${searchQuery}" (Duration: ${normalizedDurationMs}ms)`);
    const targetSong = { title, artist, album: options.album, durationMs: normalizedDurationMs };
    const providerCandidate = options.providerCandidate ?? (options.neteaseCandidate ? {
        providerId: 'netease' as const,
        song: {
            id: options.neteaseCandidate.id,
            name: title,
            artists: artist ? [{ id: 0, name: artist }] : [],
            album: { id: 0, name: options.album || '' },
            durationMs: normalizedDurationMs,
            sourceRef: { kind: 'online' as const, providerId: 'netease', mediaId: String(options.neteaseCandidate.id) },
        },
        lyricsResult: {
            lyrics: options.neteaseCandidate.lyrics,
            isPureMusic: options.neteaseCandidate.isPureMusic ?? false,
            chorusRanges: options.neteaseCandidate.chorusRanges ?? [],
        },
    } : undefined);
    const activeProviderChorusRanges: ChorusRange[] = providerCandidate?.lyricsResult.chorusRanges ?? [];
    // The chorus ranges a source that shares them (NetEase) gave in this run.
    let sharedChorusRanges: ChorusRange[] = [];
    // In-flight deduplication across concurrent platform and AMLL probes within this round.
    const bestCandidates = new Map<LyricProviderSource, Promise<SongResult | null>>();

    const roundController = new AbortController();
    const onOuterAbort = () => {
        roundController.abort(outerSignal?.reason);
    };
    if (outerSignal) {
        outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }

    try {
        // A preferred source that is not on offer (Spotify with no account signed in) counts as none
        // chosen; the song's own platform is always on offer, its lyrics being in hand.
        const preferredSource = options.preferredSource
            && (options.preferredSource === providerCandidate?.providerId || isLyricMatchSourceOffered(options.preferredSource))
            ? options.preferredSource
            : undefined;
        const searchOrder = options.exactMatchOnly && options.metadataCandidate
            ? [options.metadataCandidate.source]
            : buildLyricSourceOrder(preferredSource);

        // A platform source's song for the title and artist: the active song when it is that
        // platform's own, the song picked in the metadata dialog when there is one, else the best of
        // one search, made only while the source is on offer. Deduplicated across concurrent probes.
        const getBestCandidate = (source: LyricProviderSource): Promise<SongResult | null> => {
            const existing = bestCandidates.get(source);
            if (existing) return existing;
            const pending = findBestCandidate(source);
            // Prevent unhandled rejection if a waiting slot aborts before the shared lookup settles.
            void pending.catch(() => {});
            bestCandidates.set(source, pending);
            return pending;
        };

        const findBestCandidate = async (source: LyricProviderSource): Promise<SongResult | null> => {
            if (roundController.signal.aborted) return null;
            if (providerCandidate?.providerId === source) return providerCandidate.song;
            if (!isLyricMatchSourceOffered(source)) return null;
            const access = getLyricSourceAccess(source);
            const picked = options.metadataCandidate?.source === source ? options.metadataCandidate : undefined;
            if (picked && access.knownById) {
                const songId = access.knownById(picked.songId);
                return songId === null ? null : {
                    id: songId,
                    name: title,
                    artists: artist ? [{ id: 0, name: artist }] : [],
                    album: { id: 0, name: options.album || '' },
                    durationMs: normalizedDurationMs,
                    sourceRef: { kind: 'online', providerId: source, mediaId: String(songId) },
                };
            }

            const songs = (await withTimeout(
                access.search(searchQuery, AUTO_MATCH_SEARCH_LIMIT, targetSong),
                PROVIDER_SEARCH_TIMEOUT_MS,
                `${source} search`,
                [],
                roundController.signal,
            )) ?? [];
            if (roundController.signal.aborted) return null;
            if (picked) {
                const exactCandidate = songs.find(song => isSelectedMetadataCandidate(source, song, picked));
                if (exactCandidate || options.exactMatchOnly) {
                    return exactCandidate ?? null;
                }
            }
            return selectBestCandidate(source, songs, targetSong);
        };

        // The source's lyrics for `song`: those already in hand when it is the active song, else fetched.
        const getProcessed = async (
            source: LyricProviderSource,
            song: SongResult,
            slotSignal: AbortSignal,
        ): Promise<ProviderLyricsResult | null> => {
            if (slotSignal.aborted) return null;
            const access = getLyricSourceAccess(source);
            if (providerCandidate?.providerId === source && access.songKey(providerCandidate.song) === access.songKey(song)) {
                return providerCandidate.lyricsResult;
            }

            return await withTimeout(
                access.fetch(song, {
                    chorusRanges: activeProviderChorusRanges.length > 0
                        ? activeProviderChorusRanges
                        : sharedChorusRanges,
                }),
                PROVIDER_LYRIC_TIMEOUT_MS,
                `${source} lyric fetch for ${song.id}`,
                null,
                slotSignal,
            );
        };

        // Applies chorus behavior from the active provider result to whichever lyric source wins.
        const resolveMatchedLyrics = async (
            lyrics: LyricData,
            sourceResult: ProviderLyricsResult | null,
            source: LyricProviderSource,
            sourceSong: SongResult,
        ): Promise<LyricData> => {
            // A song whose platform has lines only (Spotify) has no chorus data to lend: the winner's
            // own text marks its chorus lines.
            const lender = providerCandidate && !getLyricSource(providerCandidate.providerId)?.linesOnly
                ? providerCandidate
                : undefined;
            const providerResult = lender
                ? { ...lender.lyricsResult, lyrics, isPureMusic: false }
                : { ...(sourceResult ?? { isPureMusic: false }), lyrics, isPureMusic: false };
            const resolved = await resolveProviderLyricsChorus(providerResult, {
                providerId: lender?.providerId ?? source,
                songId: lender?.song.id ?? sourceSong.id,
            });
            return resolved.result.lyrics ?? lyrics;
        };

        // Post-commit chorus decoration once all higher-priority sources (including NetEase when earlier) have settled.
        const finalizeWinningResult = async (result: AutoMatchBestLyricResult): Promise<AutoMatchBestLyricResult> => {
            if (!result || result.isPureMusic || outerSignal?.aborted) {
                return outerSignal?.aborted ? null : result;
            }
            if (hasChorusMarkers(result.lyrics)) {
                return result;
            }
            if (result.source === 'amll') {
                const chorusRanges = activeProviderChorusRanges.length > 0
                    ? activeProviderChorusRanges
                    : result.matchedLyricsProviderPlatform === 'ncm'
                        ? (sharedChorusRanges.length > 0
                            ? sharedChorusRanges
                            : await getAmllDbPlatformChorusRanges('ncm', result.id))
                        : [];
                if (chorusRanges.length > 0) {
                    return {
                        ...result,
                        lyrics: applyChorusRangesByTime(result.lyrics, chorusRanges),
                    };
                }
                return result;
            }
            if (
                getLyricSourceAccess(result.source).marksChorusOnFetch
                && activeProviderChorusRanges.length === 0
                && sharedChorusRanges.length > 0
            ) {
                return {
                    ...result,
                    lyrics: applyChorusRangesByTime(result.lyrics, sharedChorusRanges),
                };
            }
            return result;
        };

        const tryAmllDbCandidate = async (
            platform: 'ncm' | 'qq',
            song: any,
            slotSignal: AbortSignal,
        ): Promise<AutoMatchBestLyricMatch | null> => {
            if (slotSignal.aborted) return null;
            console.log(`[autoMatchBestLyric] Probing AMLLDB ${platform}/${song.id} for "${song.name || title}"`);
            const musicIds = getAmllDbMusicIds(platform, song);
            const lyrics = await withTimeout(
                timeoutSignal => (outerSignal
                    ? fetchAmllDbLyrics(platform, musicIds, { signal: timeoutSignal })
                    : fetchAmllDbLyrics(platform, musicIds)),
                PROVIDER_LYRIC_TIMEOUT_MS,
                `AMLLDB lyric fetch for ${platform}/${song.id}`,
                null,
                slotSignal,
            );
            if (slotSignal.aborted || !hasRenderableLyrics(lyrics)) {
                if (!slotSignal.aborted) {
                    console.log(`[autoMatchBestLyric] AMLLDB ${platform}/${song.id} returned no TTML lyrics. Continuing with the next source.`);
                }
                return null;
            }

            console.log(`[autoMatchBestLyric] Found AMLLDB ${lyrics.isWordByWord ? 'word-by-word' : 'line-by-line'} lyric match from ${platform}!`);
            return {
                lyrics,
                source: 'amll',
                id: song.id,
                song,
                matchedLyricsProviderPlatform: platform,
                ...(platform === 'qq' ? { qqMid: song.qqMid } : {}),
            };
        };

        // Asks one platform source for its candidate's lyrics. Answers what ends the pick (a
        // word-by-word match, the lines of the song picked in the metadata dialog when only that song
        // is wanted, or a pure-music verdict); any other lines are returned as a fallback candidate.
        const tryPlatformSource = async (
            source: LyricProviderSource,
            slotSignal: AbortSignal,
        ): Promise<SlotOutcome> => {
            if (slotSignal.aborted) return { kind: 'none' };
            const linesOnly = getLyricSource(source)?.linesOnly;

            const song = await getBestCandidate(source);
            if (!song || slotSignal.aborted) return { kind: 'none' };
            console.log(`[autoMatchBestLyric] Checking ${source} candidate: "${song.name}" by "${song.artists?.map(artist => artist.name).join(', ')}"`);
            const processed = await getProcessed(source, song, slotSignal);
            if (!processed || slotSignal.aborted) return { kind: 'none' };

            const access = getLyricSourceAccess(source);
            if (!linesOnly) {
                if (processed.isPureMusic) {
                    console.log(`[autoMatchBestLyric] ${source} candidate "${song.name}" is pure music. Skipping alternative lyric sources.`);
                    return { kind: 'terminal', result: { isPureMusic: true, source, id: song.id } };
                }
                if (access.sharesChorusRanges && processed.chorusRanges && processed.chorusRanges.length > 0) {
                    sharedChorusRanges = processed.chorusRanges;
                }
            }
            if (!hasRenderableLyrics(processed.lyrics)) return { kind: 'none' };

            const match: AutoMatchBestLyricMatch = {
                lyrics: access.marksChorusOnFetch
                    ? processed.lyrics
                    : await resolveMatchedLyrics(processed.lyrics, processed, source, song),
                source,
                id: song.id,
                qqMid: song.qqMid,
                kgHash: song.kgHash,
                song,
            };
            if (slotSignal.aborted) return { kind: 'none' };

            const acceptsExactNonWordByWord = options.exactMatchOnly
                && isSelectedMetadataCandidate(source, song, options.metadataCandidate);
            if (!linesOnly && (processed.lyrics.isWordByWord || acceptsExactNonWordByWord)) {
                console.log(`[autoMatchBestLyric] Found accepted ${source} lyric match!`);
                return { kind: 'terminal', result: match };
            }
            console.log(`[autoMatchBestLyric] Keeping ${source} line-by-line lyrics as fallback while checking for word-by-word lyrics.`);
            return { kind: 'fallback', match };
        };

        // AMLL DB uses NetEase and QQ song IDs: try the metadata-selected candidate first.
        // The NetEase candidate follows when available.
        const tryAmllDb = async (slotSignal: AbortSignal): Promise<SlotOutcome> => {
            if (slotSignal.aborted) return { kind: 'none' };
            let localFallback: AutoMatchBestLyricMatch | null = null;

            if (options.metadataCandidate?.source === 'qq') {
                const qqCandidate = await getBestCandidate('qq');
                if (slotSignal.aborted) return { kind: 'none' };
                if (qqCandidate && isSelectedMetadataCandidate('qq', qqCandidate, options.metadataCandidate)) {
                    const result = await tryAmllDbCandidate('qq', qqCandidate, slotSignal);
                    if (slotSignal.aborted) return { kind: 'none' };
                    if (result) {
                        if (result.lyrics.isWordByWord) {
                            return { kind: 'terminal', result };
                        }
                        localFallback ??= result;
                    }
                }
            }

            const neteaseCandidate = await getBestCandidate('netease');
            if (slotSignal.aborted) return { kind: 'none' };
            if (!neteaseCandidate) {
                console.log('[autoMatchBestLyric] Skipping AMLLDB auto probe because no reliable NetEase candidate id was found.');
                return localFallback ? { kind: 'fallback', match: localFallback } : { kind: 'none' };
            }

            const result = await tryAmllDbCandidate('ncm', neteaseCandidate, slotSignal);
            if (slotSignal.aborted) return { kind: 'none' };
            if (result) {
                if (result.lyrics.isWordByWord) {
                    return { kind: 'terminal', result };
                }
                localFallback ??= result;
            }
            console.log('[autoMatchBestLyric] AMLLDB auto probe finished after NCM miss; QQ AMLLDB probing is reserved for manual matching.');
            return localFallback ? { kind: 'fallback', match: localFallback } : { kind: 'none' };
        };

        // AMLL DB is the one source that is not a platform: it has no songs of its own to search,
        // and a step of its own here. Another source that is not a platform has none yet and is
        // passed over.
        const trySource = async (
            source: LyricProviderSource,
            slotSignal: AbortSignal,
        ): Promise<SlotOutcome> => {
            if (slotSignal.aborted) return { kind: 'none' };
            try {
                return getLyricSource(source)?.platform
                    ? await tryPlatformSource(source, slotSignal)
                    : source === 'amll' ? await tryAmllDb(slotSignal) : { kind: 'none' };
            } catch (error) {
                if (!slotSignal.aborted) {
                    // One source failing (an upstream refusal, a network error) is passed over: the pick goes on with the others.
                    console.warn(`[autoMatchBestLyric] ${source} search/fetch failed:`, error);
                }
                return { kind: 'none' };
            }
        };

        // A provider whose own word timing is kept (Apple) ends the pick on that timing: another
        // source may have words too, but not this song's own timing. Only the preferred source is
        // asked first, and its word-level match wins: the listener chose it, for its translations,
        // say (issue #1127). The rule lives here so every caller - playback, prefetch, a match
        // window - obeys it without repeating it.
        const ownLyrics = providerCandidate?.lyricsResult.lyrics;
        if (providerCandidate && ownLyrics && keepsOwnWordTiming({
            ownSource: providerCandidate.providerId,
            prefersOwn: getOnlineMusicProvider(providerCandidate.providerId)?.lyrics?.prefersOwnWordByWord === true,
            lyrics: ownLyrics,
            keepOwn: options.keepOwnWordTiming !== false,
        })) {
            // The first source in the order that is on offer (one that is missing is passed over).
            const first = searchOrder.find(source => source === providerCandidate.providerId || isLyricMatchSourceOffered(source));
            if (first && first !== providerCandidate.providerId && !getLyricSource(first)?.linesOnly) {
                const preferredOutcome = await trySource(first, roundController.signal);
                if (outerSignal?.aborted) return null;
                const preferred = preferredOutcome.kind === 'terminal' ? preferredOutcome.result : null;
                // Its lines, or a pure-music verdict, do not outweigh the words the song has.
                if (preferred && !preferred.isPureMusic && preferred.lyrics.isWordByWord) {
                    console.log(`[autoMatchBestLyric] Preferred source ${first} has word-level lyrics; taking them over ${providerCandidate.providerId}'s own timing`);
                    return await finalizeWinningResult(preferred);
                }
            }
            if (outerSignal?.aborted) return null;
            console.log(`[autoMatchBestLyric] ${providerCandidate.providerId} keeps its own word timing`);
            return {
                lyrics: ownLyrics,
                source: providerCandidate.providerId,
                id: providerCandidate.song.id,
                song: providerCandidate.song,
                ...(providerCandidate.song.qqMid ? { qqMid: providerCandidate.song.qqMid } : {}),
                ...(providerCandidate.song.kgHash ? { kgHash: providerCandidate.song.kgHash } : {}),
            };
        }

        if (searchOrder.length === 0) {
            console.log(`[autoMatchBestLyric] No reliable lyric match found across any source.`);
            return null;
        }

        // Bounded concurrent priority-aware probe pool across searchOrder.
        // The frontier slot (highest-priority unsettled source) starts immediately; speculative
        // lower-priority slots launch after a brief hedge delay so instant/in-memory hits never
        // fire unnecessary downstream network requests, while slow sources trigger parallel probing.
        const winner = await new Promise<AutoMatchBestLyricResult>((resolve) => {
            const total = searchOrder.length;
            const outcomes = new Array<SlotOutcome | undefined>(total);
            const slotControllers = searchOrder.map(() => new AbortController());
            let nextIndex = 0;
            let commitIndex = 0;
            let inFlight = 0;
            let settledCount = 0;
            let resolved = false;
            let hedgeTimer: ReturnType<typeof setTimeout> | null = null;

            const clearHedgeTimer = () => {
                if (hedgeTimer !== null) {
                    clearTimeout(hedgeTimer);
                    hedgeTimer = null;
                }
            };

            const abortSlotsFrom = (startIndex: number) => {
                for (let j = startIndex; j < total; j += 1) {
                    slotControllers[j].abort();
                }
            };

            const finish = (result: AutoMatchBestLyricResult, cancelFromIndex = 0) => {
                if (resolved) return;
                resolved = true;
                clearHedgeTimer();
                abortSlotsFrom(cancelFromIndex);
                roundController.abort();
                resolve(result);
            };

            const onRoundAbort = () => {
                if (!resolved && outerSignal?.aborted) {
                    finish(null, 0);
                }
            };
            roundController.signal.addEventListener('abort', onRoundAbort, { once: true });

            const hasHigherPriorityFallback = (index: number): boolean => {
                for (let k = 0; k < index; k += 1) {
                    const outcome = outcomes[k];
                    if (outcome && (outcome.kind === 'fallback' || outcome.kind === 'terminal')) {
                        return true;
                    }
                }
                return false;
            };

            const tryCommit = (): boolean => {
                if (resolved) return true;
                while (commitIndex < total) {
                    const outcome = outcomes[commitIndex];
                    if (!outcome) {
                        return false;
                    }
                    if (outcome.kind === 'terminal') {
                        finish(outcome.result, commitIndex + 1);
                        return true;
                    }
                    commitIndex += 1;
                }
                if (settledCount === total) {
                    for (let k = 0; k < total; k += 1) {
                        const outcome = outcomes[k];
                        if (outcome?.kind === 'fallback') {
                            console.log(`[autoMatchBestLyric] No word-by-word lyric match found; using ${outcome.match.source} line-by-line fallback.`);
                            finish(outcome.match, total);
                            return true;
                        }
                    }
                    console.log(`[autoMatchBestLyric] No reliable lyric match found across any source.`);
                    finish(null, total);
                    return true;
                }
                return false;
            };

            const launchNext = (): boolean => {
                while (!resolved && nextIndex < total) {
                    const index = nextIndex;
                    nextIndex += 1;
                    const source = searchOrder[index];

                    // Skip lines-only sources once any higher-priority source already produced a fallback.
                    if (getLyricSource(source)?.linesOnly && hasHigherPriorityFallback(index)) {
                        outcomes[index] = { kind: 'none' };
                        settledCount += 1;
                        if (tryCommit()) return false;
                        continue;
                    }

                    inFlight += 1;
                    void trySource(source, slotControllers[index].signal).then(outcome => {
                        inFlight -= 1;
                        outcomes[index] = outcome;
                        settledCount += 1;
                        if (!tryCommit()) {
                            pump();
                        }
                    });
                    return true;
                }
                return false;
            };

            const scheduleSpeculative = () => {
                if (resolved || hedgeTimer !== null) return;
                if (inFlight >= SOURCE_PROBE_CONCURRENCY || nextIndex >= total) return;
                hedgeTimer = setTimeout(() => {
                    hedgeTimer = null;
                    while (!resolved && inFlight < SOURCE_PROBE_CONCURRENCY && nextIndex < total) {
                        if (!launchNext()) break;
                    }
                }, SPECULATIVE_HEDGE_DELAY_MS);
            };

            const pump = () => {
                if (resolved) return;
                // Always ensure the frontier slot (commitIndex) is started immediately.
                while (!resolved && nextIndex <= commitIndex && nextIndex < total && inFlight < SOURCE_PROBE_CONCURRENCY) {
                    if (!launchNext()) return;
                }
                // If capacity remains for speculative lower-priority slots, launch them after the brief hedge window.
                scheduleSpeculative();
            };

            pump();
        });

        return await finalizeWinningResult(winner);
    } finally {
        if (outerSignal) {
            outerSignal.removeEventListener('abort', onOuterAbort);
        }
        roundController.abort();
    }
}

const INSTRUMENTAL_MARKER = /instrumental|\binst\b|off\s*vocal|karaoke|伴奏|カラオケ|インスト/iu;

// A song's provider may name the artist differently from the lyric sources, which then find
// nothing; `options.alternateArtist` gives the search one more go under the other name.
export async function autoMatchBestLyric(
    title: string,
    artist: string,
    durationMs: number,
    options: AutoMatchBestLyricOptions = {}
): Promise<AutoMatchBestLyricResult> {
    if (options.signal?.aborted) return null;
    // The sources left out of this run, and why, said once (crossSource.ts); the steps below pass them over.
    participants('lyrics', { report: true });
    const match = await matchUnderArtist(title, artist, durationMs, options);
    if (options.signal?.aborted) return null;
    // The song's own word timing is not final while the source asked first may still list the
    // song under its original name (a title in Latin letters, say).
    const ownWordsAfterAsking = match !== null && !match.isPureMusic
        && match.source === options.providerCandidate?.providerId
        && getOnlineMusicProvider(match.source)?.lyrics?.prefersOwnWordByWord === true
        && asksBeforeOwnWordTiming(match.source, options.preferredSource);
    if (match && (match.isPureMusic || match.lyrics.isWordByWord) && !ownWordsAfterAsking) return match;
    // The alias comes from the song's own provider, not the active Omni one: the caller asks it,
    // since a platform that is not a lyric source has no providerCandidate here.
    if (options.searchAlias) {
        const alias = await withTimeout(
            options.searchAlias().catch(() => null),
            10000,
            'Song alias',
            null,
            options.signal,
        );
        if (options.signal?.aborted) return null;
        // An original name leaves the bracketed part out, and that may be what said the song is the
        // backing track: the match score keeps such markers apart, the alias would lose them.
        const dropsInstrumental = alias !== null && INSTRUMENTAL_MARKER.test(title) && !INSTRUMENTAL_MARKER.test(alias.title);
        if (alias && alias.title !== title && !dropsInstrumental) {
            console.log(`[autoMatchBestLyric] Searching again as "${alias.title}" by "${alias.artist}"`);
            const result = await matchUnderArtist(alias.title, alias.artist, durationMs, { ...options, album: alias.album || options.album });
            if (options.signal?.aborted) return null;
            if (result && (!match || (!result.isPureMusic && result.lyrics.isWordByWord))) return result;
        }
    }
    if (options.signal?.aborted) return null;
    if (match || !options.alternateArtist) return match;
    const alternate = await withTimeout(
        options.alternateArtist().catch(() => null),
        PROVIDER_SEARCH_TIMEOUT_MS,
        'Alternate artist name',
        null,
        options.signal,
    );
    if (options.signal?.aborted) return null;
    if (!alternate || alternate === artist) return null;
    console.log(`[autoMatchBestLyric] Searching again with the artist as "${alternate}"`);
    return matchUnderArtist(title, alternate, durationMs, options);
}
