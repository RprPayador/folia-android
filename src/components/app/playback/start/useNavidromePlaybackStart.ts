import { useCallback } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { clearExternalMediaConflictBlock } from '../../../../services/androidAudioInterruption';
import { getFromCacheWithMigration, saveToCache } from '../../../../services/db';
import { beginHifiTrack, hifiRouteFor } from '../../../../services/hifi/hifiPlayback';
import { notifyPlaybackFailed } from '../../../../services/hostExtensionHooks';
import { getNavidromeConfig, navidromeApi } from '../../../../services/navidromeService';
import { omni } from '../../../../services/onlineMusic/omni';
import { getProviderSongMetadata } from '../../../../services/onlineMusic/songMetadata';
import { buildNavidromeQueue, buildUnifiedNavidromeSong } from '../../../../services/playbackAdapters';
import { retireBlobUrl } from '../../../../services/playbackBlobUrls';
import { captureTransportIntentMark, wasExplicitlyPausedSince } from '../../../../services/playbackFade';
import { prefetchNearbySongs } from '../../../../services/prefetchService';
import type { ThemeCacheSongKey } from '../../../../services/themeCache';
import { currentTime } from '../../../../stores/motionSignals';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import { useLyricSettingsStore } from '../../../../stores/useLyricSettingsStore';
import {
    setAudioSrc,
    setCurrentLineIndex,
    setPlayQueue,
} from '../../../../stores/usePlaybackStore';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
import type { LyricData, SongResult } from '../../../../types';
import type { PlaybackNavigationOptions, PlaybackSnapshot } from '../../../../types/appPlayback';
import { getNavidromeMatchCacheKey, type NavidromeMatchData, type NavidromeSong } from '../../../../types/navidrome';
import type { MediaId } from '../../../../types/onlineMusic';
import { hydrateNavidromeLyricPayload, resolvePreferredNavidromeLyrics } from '../../../../utils/appNavidromeLyrics';
import { replacePlaybackSongInQueue } from '../../../../utils/appPlaybackGuards';
import { hasRenderableLyrics } from '../../../../utils/appPlaybackHelpers';
import { autoMatchBestLyric } from '../../../../utils/lyrics/autoMatchBestLyric';
import { migrateMatchedLyricsCarrierRenderHints } from '../../../../utils/lyrics/storageMigration';
import { supplyLyricsAfterEmptyLoad } from '../createLyricsSetter';
import { askForSong, providerDropsSoFar, showSong, startPlay } from '../currentSong';
import { loadNavidromeSongAudio } from '../source/songAudioSource';
import {
    landingQueue,
    playStartOf,
    queueRewrittenFor,
    settlePlayerStateForStart,
} from './libraryPlaybackStartHelpers';
import { findNavidromeLyricFallback } from './navidromeLyricFallback';
import { isExplicitPlaybackStart } from './singleTrackPlaybackHelpers';
import type { AutoPlaySource } from '../usePlaybackRuntimeRefs';

// src/components/app/playback/start/useNavidromePlaybackStart.ts

type SetState<T> = Dispatch<SetStateAction<T>>;

export type UseNavidromePlaybackStartParams = {
    userId?: MediaId;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
    lyricsLoadingWritesRef: RefObject<number>;
    navigateToPlaybackView: () => void;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    restoreCachedThemeForSong: (songOrId: ThemeCacheSongKey | SongResult, options?: {
        allowLastUsedFallback?: boolean;
        preserveCurrentOnMiss?: boolean;
    }) => Promise<unknown>;
    interruptStagePlaybackForMainTransition: () => PlaybackSnapshot | null;
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    autoPlaySourceRef?: RefObject<AutoPlaySource>;
    clearSuppressedAutoplay?: () => void;
    pendingResumeTimeRef: RefObject<number | null>;
    lastAudioRecoverySourceRef: RefObject<string | null>;
    setManagedCachedCoverUrl: (nextUrl: string | null) => void;
};

// Handles Navidrome song playback start (Web & HiFi engines), lyric hydration/fallback, and queue landing.
export function useNavidromePlaybackStart({
    userId,
    setLyrics,
    setIsLyricsLoading,
    lyricsLoadingWritesRef,
    navigateToPlaybackView,
    persistLastPlaybackCache,
    restoreCachedThemeForSong,
    interruptStagePlaybackForMainTransition,
    blobUrlRef,
    shouldAutoPlayRef,
    autoPlaySourceRef,
    clearSuppressedAutoplay,
    pendingResumeTimeRef,
    lastAudioRecoverySourceRef,
    setManagedCachedCoverUrl,
}: UseNavidromePlaybackStartParams) {
    const { t } = useTranslation();
    const audioQuality = useAudioSettingsStore(state => state.audioQuality);

    const onPlayNavidromeSong = useCallback(async (
        navidromeSong: NavidromeSong,
        queue: NavidromeSong[] = [],
        options: PlaybackNavigationOptions = {},
    ) => {
        const stillWanted = startPlay();
        const transportIntentAtStart = captureTransportIntentMark();
        const providerDropsAtStart = providerDropsSoFar();
        const queueRewritten = queueRewrittenFor(options);
        const start = playStartOf(options);
        const isExplicitStart = isExplicitPlaybackStart(options);
        if (!options.isAutomixAdvance) {
            clearSuppressedAutoplay?.();
        }
        if (isExplicitStart && start.autoplay) {
            clearExternalMediaConflictBlock();
        }
        interruptStagePlaybackForMainTransition();

        const shouldNavigateToPlayer = options.shouldNavigateToPlayer ?? true;
        const config = getNavidromeConfig();
        if (!config) {
            setStatusMsg({ type: 'error', text: 'Navidrome not configured' });
            notifyPlaybackFailed({ song: navidromeSong, reason: null, phase: 'play', willAutoSkip: false });
            stillWanted.abandon();
            return;
        }

        setIsLyricsLoading(true);
        const ownMark = lyricsLoadingWritesRef.current;
        // Until the song is shown, a play that stops here gave up (see `abandon` in currentSong.ts).
        let shown = false;
        // A newer play started, or the plays in flight were dropped, while this one waited: nothing
        // of this song is written. The loading mark set above does not stay behind, but it is
        // cleared only while it is still this play's: once anyone wrote the mark since (a newer
        // play for itself, a route that empties the player), it is theirs.
        const givesUp = () => {
            if (stillWanted()) return false;
            if (lyricsLoadingWritesRef.current === ownMark) setIsLyricsLoading(false);
            if (!shown) stillWanted.abandon();
            return true;
        };

        try {
            const navidromeId = navidromeSong.navidromeData.id;
            const onHifi = hifiRouteFor('navidrome', `navidrome:${navidromeId}`) === 'hifi';
            const audio = loadNavidromeSongAudio(config, navidromeSong);
            const matchData = await getFromCacheWithMigration<NavidromeMatchData>(
                getNavidromeMatchCacheKey(navidromeSong),
                migrateMatchedLyricsCarrierRenderHints,
            );

            let nextLyrics: LyricData | null = null;
            let coverUrl: string | undefined;
            if (matchData) {
                if (matchData.lyricsSource === 'online' && matchData.matchedLyrics) {
                    nextLyrics = matchData.matchedLyrics;
                }
                if (matchData.useOnlineCover && matchData.matchedCoverUrl) {
                    coverUrl = matchData.matchedCoverUrl;
                }
            }

            if (!nextLyrics) {
                await hydrateNavidromeLyricPayload(config, navidromeSong);
                nextLyrics = await resolvePreferredNavidromeLyrics(navidromeSong);
            }
            // Before the search for lyrics elsewhere: it asks other services and tells the listener.
            if (givesUp()) return;

            let isAutoMatched = false;
            let autoMatchedLyrics: LyricData | null = null;
            let matchedLyricsSource: SongResult['matchedLyricsSource'] | undefined;
            let matchedLyricsProviderPlatform: SongResult['matchedLyricsProviderPlatform'] | undefined;

            if (!nextLyrics && !matchData?.noAutoMatch && !matchData?.matchedIsPureMusic) {
                try {
                    if (!start.quiet) {
                        setStatusMsg({ type: 'info', activity: 'loading', text: t('status.loadingSong') || '' });
                    }
                    const navidromeMetadata = getProviderSongMetadata(navidromeSong);
                    const artistName = navidromeMetadata.artists.map(artist => artist.name).filter(Boolean).join(', ');
                    const albumName = navidromeMetadata.album.name || '';
                    const settingsLyricSettings = useLyricSettingsStore.getState();

                    if (settingsLyricSettings.autoUseBestLyric) {
                        const bestMatch = await autoMatchBestLyric(navidromeSong.name, artistName, navidromeMetadata.durationMs, {
                            album: albumName,
                            preferredSource: settingsLyricSettings.preferredAlternativeLyricSource,
                        });
                        if (bestMatch?.isPureMusic) {
                            isAutoMatched = true;
                            autoMatchedLyrics = null;
                            (navidromeSong as NavidromeSong & { matchedIsPureMusic?: boolean; }).matchedIsPureMusic = true;
                        } else if (bestMatch && 'lyrics' in bestMatch) {
                            nextLyrics = bestMatch.lyrics;
                            autoMatchedLyrics = bestMatch.lyrics;
                            isAutoMatched = true;
                            matchedLyricsSource = bestMatch.source;
                            matchedLyricsProviderPlatform = bestMatch.matchedLyricsProviderPlatform;

                            const newMatchData: NavidromeMatchData = {
                                matchedLyrics: bestMatch.lyrics,
                                matchedLyricsSource: bestMatch.source,
                                matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
                                lyricsSource: 'online',
                                useOnlineLyrics: true,
                            };

                            if (bestMatch.source === 'netease' || (bestMatch.source === 'amll' && bestMatch.matchedLyricsProviderPlatform === 'ncm')) {
                                newMatchData.matchedSongId = bestMatch.id;
                                try {
                                    const nSong = await omni.getSongDetail('netease', bestMatch.id);
                                    if (nSong) {
                                        const metadata = getProviderSongMetadata(nSong, 'netease');
                                        newMatchData.matchedArtists = metadata.artists.map(artist => artist.name).join(', ');
                                        newMatchData.matchedAlbumName = metadata.album.name;
                                        const matchedCover = metadata.coverUrl;
                                        if (matchedCover) {
                                            newMatchData.matchedCoverUrl = matchedCover.replace('http:', 'https:');
                                            newMatchData.useOnlineCover = true;
                                        }
                                    }
                                } catch (err) {
                                    console.error('[NaviPlay] Failed to fetch NetEase song detail for metadata:', err);
                                }
                            }

                            await saveToCache(getNavidromeMatchCacheKey(navidromeSong), newMatchData);
                        }
                    }

                    // Plan §7.1: the first source ready to match, not one named here (navidromeLyricFallback.ts).
                    const fallback = isAutoMatched ? null : await findNavidromeLyricFallback(`${navidromeSong.name} ${artistName}`.trim());
                    if (fallback) {
                        const { source: fallbackSource, song: matchedSong, lyrics: lyricResult } = fallback;
                        nextLyrics = lyricResult.lyrics || null;
                        (navidromeSong as NavidromeSong & { matchedIsPureMusic?: boolean; }).matchedIsPureMusic = lyricResult.isPureMusic || false;
                        if (nextLyrics || lyricResult.isPureMusic) {
                            autoMatchedLyrics = nextLyrics;
                            isAutoMatched = true;
                            matchedLyricsSource = fallbackSource;

                            const newMatchData: NavidromeMatchData = {
                                matchedSongId: matchedSong.id,
                                matchedLyrics: nextLyrics || undefined,
                                matchedIsPureMusic: lyricResult.isPureMusic || false,
                                matchedLyricsSource: fallbackSource,
                                lyricsSource: 'online',
                                useOnlineLyrics: true,
                            };
                            await saveToCache(getNavidromeMatchCacheKey(navidromeSong), newMatchData);
                        }
                    }
                } catch (error) {
                    console.warn('[NaviPlay] Failed to fetch online lyrics for Navidrome song:', error);
                }
            }

            const mutableSong = navidromeSong as NavidromeSong & {
                matchedLyrics?: LyricData;
                matchedIsPureMusic?: boolean;
                useOnlineLyrics?: boolean;
                lyricsSource?: string;
                matchedLyricsSource?: SongResult['matchedLyricsSource'];
                matchedLyricsProviderPlatform?: SongResult['matchedLyricsProviderPlatform'];
            };
            if (isAutoMatched) {
                mutableSong.matchedLyrics = autoMatchedLyrics ?? undefined;
                mutableSong.useOnlineLyrics = true;
                mutableSong.lyricsSource = 'online';
                mutableSong.matchedLyricsSource = matchedLyricsSource;
                mutableSong.matchedLyricsProviderPlatform = matchedLyricsProviderPlatform;
            } else {
                mutableSong.matchedLyrics = matchData?.matchedLyrics;
                mutableSong.matchedIsPureMusic = matchData?.matchedIsPureMusic;
                mutableSong.useOnlineLyrics = matchData?.useOnlineLyrics;
                mutableSong.lyricsSource = matchData?.lyricsSource === 'online'
                    ? 'online'
                    : (hasRenderableLyrics(nextLyrics) ? 'navi' : matchData?.lyricsSource);
                mutableSong.matchedLyricsSource = matchData?.matchedLyricsSource;
                mutableSong.matchedLyricsProviderPlatform = matchData?.matchedLyricsProviderPlatform;
            }

            if (!coverUrl) {
                coverUrl = getProviderSongMetadata(navidromeSong).coverUrl || navidromeApi.getCoverArtUrl(config, navidromeId, 600);
            }

            // The HiFi route also takes the file's format from the server's record: its signal path shows it.
            await (onHifi ? audio.takeServerGainAndFormat() : audio.takeServerGain());
            if (givesUp()) return;

            const unifiedSong = buildUnifiedNavidromeSong(navidromeSong, {
                coverUrl,
                useOnlineMetadata: matchData?.useOnlineMetadata,
                matchedArtists: matchData?.matchedArtists,
                matchedAlbumName: matchData?.matchedAlbumName,
                matchedLyricsSource: mutableSong.matchedLyricsSource || matchData?.matchedLyricsSource,
                matchedLyricsProviderPlatform: mutableSong.matchedLyricsProviderPlatform || matchData?.matchedLyricsProviderPlatform,
            });
            // The HiFi route looks for no copy the browser can play: mpv decodes every format itself.
            const recoveredRepresentation = onHifi ? null : audio.recoveredCopy(unifiedSong);

            const shouldAutoPlay = start.autoplay && !wasExplicitlyPausedSince(transportIntentAtStart);
            shouldAutoPlayRef.current = shouldAutoPlay;
            if (autoPlaySourceRef) {
                autoPlaySourceRef.current = shouldAutoPlay && isExplicitStart ? 'explicit' : 'auto';
            }
            askForSong(unifiedSong);
            // A new song starts at its beginning: a time to resume at was left for another song. A play
            // asked to start further in leaves its own for the deck's loadedmetadata; mpv loads there itself.
            pendingResumeTimeRef.current = start.startAtSec > 0 && !onHifi ? start.startAtSec : null;
            lastAudioRecoverySourceRef.current = null;
            setLyrics(nextLyrics);
            setCurrentLineIndex(-1);
            currentTime.set(start.startAtSec);
            showSong(unifiedSong);
            shown = true;
            setManagedCachedCoverUrl(coverUrl || null);
            if (onHifi) {
                // No blob URL plays on this route: the one a local song before left is handed over now.
                retireBlobUrl(blobUrlRef.current);
                blobUrlRef.current = null;
                // Loaded paused from its beginning; the HiFi bridge starts it, as the web route's autoplay starts <audio>.
                void beginHifiTrack({
                    song: unifiedSong,
                    source: { kind: 'navidrome', carrier: navidromeSong, streamUrl: audio.rawStreamUrl() },
                    startSec: start.startAtSec,
                    stillWanted: stillWanted.onceShown,
                });
            } else {
                setAudioSrc(recoveredRepresentation?.url ?? audio.streamUrl);
            }
            setIsLyricsLoading(false);
            // The lyrics came with the match data; a song without any may get some from a mod.
            supplyLyricsAfterEmptyLoad();

            const landed = landingQueue(queueRewritten(), options.unifiedQueue
                ? replacePlaybackSongInQueue(options.unifiedQueue, unifiedSong)
                : queue.length > 0
                    ? buildNavidromeQueue(queue, unifiedSong)
                    : [unifiedSong], unifiedSong, providerDropsAtStart);
            const finalQueue = landed.queue;
            if (landed.write) setPlayQueue(landed.write);
            void persistLastPlaybackCache(unifiedSong, finalQueue);
            // As in onPlayLocalSong.
            if (finalQueue.length > 0) {
                void prefetchNearbySongs(unifiedSong, finalQueue, audioQuality, userId);
            }

            if (shouldNavigateToPlayer) {
                navigateToPlaybackView();
            }
            settlePlayerStateForStart(shouldAutoPlay);
            if (!start.quiet) setStatusMsg({ type: 'success', text: t('status.navidromeSongLoaded') });
            void restoreCachedThemeForSong(unifiedSong).catch((error: unknown) => {
                console.warn('[NaviPlay] Theme load error:', error);
            });
        } catch (error) {
            console.error('[NaviPlay] Failed to play Navidrome song:', error);
            // No longer wanted: the failure is not said over the song that plays now, nor told.
            if (givesUp()) return;
            if (!shown) stillWanted.abandon();
            setStatusMsg({ type: 'error', text: t('status.playbackFailed') });
            setIsLyricsLoading(false);
            // The Navidrome carrier itself is told (it is the SongResult playSong knows): a unified song
            // built here from the same broken record could throw again.
            notifyPlaybackFailed({ song: navidromeSong, reason: null, phase: 'play', willAutoSkip: false });
        }
    }, [
        audioQuality,
        autoPlaySourceRef,
        blobUrlRef,
        clearSuppressedAutoplay,
        interruptStagePlaybackForMainTransition,
        lastAudioRecoverySourceRef,
        lyricsLoadingWritesRef,
        navigateToPlaybackView,
        pendingResumeTimeRef,
        persistLastPlaybackCache,
        restoreCachedThemeForSong,
        setIsLyricsLoading,
        setLyrics,
        setManagedCachedCoverUrl,
        shouldAutoPlayRef,
        t,
        userId,
    ]);

    return {
        onPlayNavidromeSong,
    };
}
