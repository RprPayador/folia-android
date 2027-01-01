import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { clearExternalMediaConflictBlock } from '../../../../services/androidAudioInterruption';
import { loadCachedOrFetchCover } from '../../../../services/coverCache';
import { getLocalSong } from '../../../../services/db';
import { registerExternalAudioSongs } from '../../../../services/externalAudioRegistry';
import { beginHifiTrack, hifiRouteFor } from '../../../../services/hifi/hifiPlayback';
import { notifyPlaybackFailed } from '../../../../services/hostExtensionHooks';
import { getLocalCoverAssetUrl } from '../../../../services/localCoverAssetUrl';
import { getLocalLibraryCatalogSnapshot } from '../../../../services/localLibraryEntityRepository';
import { ensureLocalSongCoverAsset } from '../../../../services/localMusicService';
import {
    applyLocalLibraryEntityDisplay,
    buildLocalQueue,
    buildUnifiedLocalSong,
} from '../../../../services/playbackAdapters';
import { retireBlobUrl } from '../../../../services/playbackBlobUrls';
import { captureTransportIntentMark, wasExplicitlyPausedSince } from '../../../../services/playbackFade';
import { prefetchNearbySongs } from '../../../../services/prefetchService';
import type { ThemeCacheSongKey } from '../../../../services/themeCache';
import { currentTime } from '../../../../stores/motionSignals';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import { useLyricSettingsStore } from '../../../../stores/useLyricSettingsStore';
import {
    setActiveLocalLyricsSource,
    setAudioSrc,
    setCurrentLineIndex,
    setCurrentSong,
    setPlayQueue,
    usePlaybackStore,
} from '../../../../stores/usePlaybackStore';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
import type { LocalSong, LyricData, SongResult } from '../../../../types';
import type { PlaybackNavigationOptions, PlaybackSnapshot } from '../../../../types/appPlayback';
import type { MediaId } from '../../../../types/onlineMusic';
import {
    getPlaybackSongKey,
    isSamePlaybackSong,
    replacePlaybackSongInQueue,
} from '../../../../utils/appPlaybackGuards';
import { hasLocalSongCover } from '../../../../utils/localSongCover';
import { detectLyricFileIssues } from '../../../../utils/lyrics/lyricFileIssues';
import { resolveLocalSongLyrics } from '../../../../utils/lyrics/localSongLyrics';
import {
    shouldRefreshLocalSongLyricsFromMetadata,
    shouldRunLocalSongAutomaticMatch,
} from '../../../../utils/lyrics/localSongMatchContext';
import { applyQueueAddBehavior } from '../../../../utils/queueAddBehavior';
import { supplyLyricsAfterEmptyLoad } from '../createLyricsSetter';
import {
    askedSongKeyRef,
    askForSong,
    playsDroppedSoFar,
    providerDropsSoFar,
    showSong,
    startPlay,
} from '../currentSong';
import { loadLocalSongAudio, loadLocalSongHifiSource } from '../source/songAudioSource';
import {
    landingQueue,
    playStartOf,
    queueRewrittenFor,
    settlePlayerStateForStart,
} from './libraryPlaybackStartHelpers';
import { isExplicitPlaybackStart } from './singleTrackPlaybackHelpers';
import type { AutoPlaySource } from '../usePlaybackRuntimeRefs';

// src/components/app/playback/start/useLocalPlaybackStart.ts

type SetState<T> = Dispatch<SetStateAction<T>>;

// The song told to the extensions (hostExtensionHooks.notifyPlaybackFailed) when a local file cannot be
// played: null where the record is too broken to build one, so the telling cannot throw on the failure path.
const toReportedLocalSong = (localSong: LocalSong): SongResult | null => {
    try {
        return buildUnifiedLocalSong({ localSong, matchedSong: null, coverUrl: null, preferOnlineMetadata: false });
    } catch {
        return null;
    }
};

// A broken sidecar lyric file is reported once per song per session; the Folder tab keeps the details.
const reportedLyricFileIssueSongIds = new Set<string>();

const shouldReportShiftedLyricFile = (localSong: LocalSong, lyricsSource: string | null): boolean => {
    if (lyricsSource !== 'local' || reportedLyricFileIssueSongIds.has(localSong.id)) return false;
    const issues = detectLyricFileIssues(localSong.localLyricsContent, localSong.localLyricsFormat);
    if (!issues.includes('translation-shifted-to-end-time')) return false;
    reportedLyricFileIssueSongIds.add(localSong.id);
    return true;
};

export type UseLocalPlaybackStartParams = {
    userId?: MediaId;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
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
    patchLocalSongsInState: (records: LocalSong[]) => void;
    setManagedCachedCoverUrl: (nextUrl: string | null) => void;
};

// Handles local song playback start (Web & HiFi engines), queue insertion, auto-match, and nearby prewarm.
export function useLocalPlaybackStart({
    userId,
    setLyrics,
    setIsLyricsLoading,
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
    patchLocalSongsInState,
    setManagedCachedCoverUrl,
}: UseLocalPlaybackStartParams) {
    const { t } = useTranslation();
    const audioQuality = useAudioSettingsStore(state => state.audioQuality);
    const queueAddBehavior = useAudioSettingsStore(state => state.queueAddBehavior);
    const prewarmTimeoutIdRef = useRef<number | null>(null);
    const prewarmGenerationRef = useRef(0);

    const cancelPendingPrewarm = useCallback(() => {
        prewarmGenerationRef.current += 1;
        if (prewarmTimeoutIdRef.current !== null) {
            window.clearTimeout(prewarmTimeoutIdRef.current);
            prewarmTimeoutIdRef.current = null;
        }
    }, []);

    useEffect(() => () => {
        cancelPendingPrewarm();
    }, [cancelPendingPrewarm]);

    const handleLocalSongMatch = useCallback(async (localSong: LocalSong): Promise<{ updatedLocalSong: LocalSong; matchedSongResult: SongResult | null; }> => {
        let updatedLocalSong = localSong;
        const matchedSongResult: SongResult | null = null;
        const onlineFirst = useLyricSettingsStore.getState().localLyricsPriority === 'online';
        const needsLyricsMatch = (
            (onlineFirst || (!localSong.hasLocalLyrics && !localSong.hasEmbeddedLyrics))
            && (!localSong.matchedLyrics && !localSong.matchedIsPureMusic
                || shouldRefreshLocalSongLyricsFromMetadata(localSong))
        );
        const needsCoverMatch = !hasLocalSongCover(localSong) && !localSong.onlineMetadata?.coverUrl;

        // 标记为纯音乐的歌 matchLyrics 整个不做（封面也是），这里就别提示「正在匹配歌词和封面」。
        if (!localSong.markedPureMusic && (needsLyricsMatch || needsCoverMatch) && shouldRunLocalSongAutomaticMatch(localSong)) {
            setStatusMsg({ type: 'info', text: t('status.matchingLyricsAndCover') || '' });
            try {
                const { matchLyrics } = await import('../../../../services/localMusicService');
                await matchLyrics(localSong);
            } catch (error) {
                console.warn('[LocalPlayback] Auto-match failed:', error);
            }
            // 只把这一首的最新记录换进 localSongs。以前这里整表 loadLocalSongs，换掉了预热正在写的那批对象，
            // 预热结果因此到不了下一次切歌；整表替换还会让依赖 localSongs 的曲库视图跟着全量重算。
            const found = await getLocalSong(localSong.id);
            if (found) {
                updatedLocalSong = found;
                patchLocalSongsInState([found]);
            }
        }

        return { updatedLocalSong, matchedSongResult };
    }, [patchLocalSongsInState, t]);

    const resolveLocalMetadataUI = useCallback(async (localData: LocalSong, matchedSong: SongResult | null) => {
        const localCoverUrl = getLocalCoverAssetUrl(localData.localCoverAssetId, 1024);
        const preferOnlineCover = localData.useOnlineCover === true;
        const coverUrl = preferOnlineCover
            ? (localData.onlineMetadata?.coverUrl || localCoverUrl || null)
            : localCoverUrl;

        const resolvedLyrics = await resolveLocalSongLyrics(
            localData,
            useLyricSettingsStore.getState().localLyricsPriority,
        );

        const catalog = await getLocalLibraryCatalogSnapshot();
        const unifiedSong = applyLocalLibraryEntityDisplay(buildUnifiedLocalSong({
            localSong: localData,
            matchedSong,
            coverUrl,
            preferOnlineMetadata: false,
        }), catalog);

        return { lyrics: resolvedLyrics.lyrics, lyricsSource: resolvedLyrics.source, coverUrl, unifiedSong, catalog };
    }, []);

    const handleLocalQueueAdd = useCallback(async (localSong: LocalSong) => {
        const preparedLocalSong = await ensureLocalSongCoverAsset(localSong);
        const { unifiedSong } = await resolveLocalMetadataUI(preparedLocalSong, null);
        // The queue and the song as the store holds them after those waits, as the online add reads them
        // (appendOnlineSongsToMainQueue): an edit or a whole-queue write made meanwhile is added to, not undone.
        const live = usePlaybackStore.getState();
        const baseQueue = live.playQueue.length > 0 ? live.playQueue : (live.currentSong ? [live.currentSong] : []);
        const { nextQueue, affectedSongs, changed } = applyQueueAddBehavior({
            queue: baseQueue,
            songs: [unifiedSong],
            currentSong: live.currentSong,
            behavior: queueAddBehavior,
        });

        if (!changed || affectedSongs.length === 0) {
            return;
        }

        setPlayQueue(nextQueue);
        void persistLastPlaybackCache(live.currentSong, nextQueue);
        setStatusMsg({
            type: 'success',
            text: queueAddBehavior === 'next' ? (t('status.insertedToNext') || '') : (t('status.queueUpdated') || ''),
            nonce: Date.now(),
            durationMs: 1200,
        });
    }, [persistLastPlaybackCache, queueAddBehavior, resolveLocalMetadataUI, t]);

    // 预热一首本地歌曲的封面与在线匹配；可能写过库（提取了封面或跑过匹配）时返回 true，供调用方回写到 localSongs。
    const prewarmLocalSongMetadata = useCallback(async (localSong: LocalSong): Promise<boolean> => {
        const preparedLocalSong = await ensureLocalSongCoverAsset(localSong);
        const coverExtracted = preparedLocalSong !== localSong;
        Object.assign(localSong, preparedLocalSong);

        const onlineFirst = useLyricSettingsStore.getState().localLyricsPriority === 'online';
        const needsLyricsMatch = (
            (onlineFirst || (!localSong.hasLocalLyrics && !localSong.hasEmbeddedLyrics))
            && (!localSong.matchedLyrics && !localSong.matchedIsPureMusic
                || shouldRefreshLocalSongLyricsFromMetadata(localSong))
        );
        const needsCoverMatch = !hasLocalSongCover(localSong) && !localSong.onlineMetadata?.coverUrl;
        if (!localSong.markedPureMusic && (needsLyricsMatch || needsCoverMatch) && shouldRunLocalSongAutomaticMatch(localSong)) {
            try {
                const { matchLyrics } = await import('../../../../services/localMusicService');
                await matchLyrics(localSong);
            } catch (error) {
                console.warn('[LocalPrewarm] Failed to prewarm local song metadata:', error);
            }
            return true;
        }
        return coverExtracted;
    }, []);

    const prewarmNearbyLocalSongs = useCallback((currentLocalSong: LocalSong, queue: LocalSong[] = []) => {
        cancelPendingPrewarm();
        if (queue.length === 0) {
            return;
        }

        const currentIndex = queue.findIndex(song => song.id === currentLocalSong.id);
        if (currentIndex === -1) {
            return;
        }

        const nearbySongs = [-1, 1, 2]
            .map(offset => queue[currentIndex + offset])
            .filter((song): song is LocalSong => Boolean(song));

        if (nearbySongs.length === 0) {
            return;
        }

        const generation = prewarmGenerationRef.current;
        prewarmTimeoutIdRef.current = window.setTimeout(() => {
            prewarmTimeoutIdRef.current = null;
            if (prewarmGenerationRef.current !== generation) {
                return;
            }
            void (async () => {
                const touchedSongIds: string[] = [];
                for (const nearbySong of nearbySongs) {
                    if (prewarmGenerationRef.current !== generation) {
                        return;
                    }
                    if (await prewarmLocalSongMetadata(nearbySong)) touchedSongIds.push(nearbySong.id);
                }
                if (prewarmGenerationRef.current !== generation || touchedSongIds.length === 0) {
                    return;
                }
                // 预热结果必须回到 localSongs：队列与预热都从这里取记录，拿到旧快照就会重新提取封面、重新联网匹配。
                // 等三首都做完才回写，此时才从库里读：每首做完就读的话，等后面几首联网匹配的这几秒里，
                // 用户的改动或切到这首后的匹配写回会被这份更早的读覆盖回去。攒齐一次性回写，曲库视图只重算一次。
                const records = await Promise.all(touchedSongIds.map(songId => getLocalSong(songId)));
                if (prewarmGenerationRef.current !== generation) {
                    return;
                }
                patchLocalSongsInState(records.filter((record): record is LocalSong => Boolean(record)));
            })();
        }, 1000);
    }, [cancelPendingPrewarm, patchLocalSongsInState, prewarmLocalSongMetadata]);

    const onPlayLocalSong = useCallback(async (localSong: LocalSong, queue: LocalSong[] = [], options: PlaybackNavigationOptions = {}) => {
        cancelPendingPrewarm();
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

        // Asked before the file is read: on the HiFi route mpv reads the file itself, and no blob URL is made.
        const onHifi = hifiRouteFor('local', `local:${localSong.id}`) === 'hifi';
        const audio = onHifi ? await loadLocalSongHifiSource(localSong) : await loadLocalSongAudio(localSong);
        if (!audio) {
            // Another song was asked for while the file was read: this failure is not the listener's
            // any more, and is neither said nor told.
            if (stillWanted()) {
                setStatusMsg({ type: 'error', text: t('status.localFileAccessError') || '' });
                notifyPlaybackFailed({ song: toReportedLocalSong(localSong), reason: null, phase: 'play', willAutoSkip: false });
            }
            // The song before plays on: its play is no longer overtaken (`onceShown` in currentSong.ts).
            stillWanted.abandon();
            return;
        }

        const { localSong: preparedLocalSong } = audio;
        // null on the HiFi route, which makes none.
        const blobUrl = 'blobUrl' in audio ? audio.blobUrl : null;
        // A newer play started, or the plays in flight were dropped, while this one waited: nothing
        // of this song is written, and the blob URL just made for it is given back.
        const givesUp = () => {
            if (stillWanted()) return false;
            if (blobUrl) URL.revokeObjectURL(blobUrl);
            stillWanted.abandon();
            return true;
        };
        if (givesUp()) return;
        const initialMeta = await resolveLocalMetadataUI(preparedLocalSong, null);
        if (givesUp()) return;
        const initialSongKey = getPlaybackSongKey(initialMeta.unifiedSong);
        // The HiFi route looks for no copy the browser can play: mpv decodes every format itself.
        const recoveredRepresentation = 'blobUrl' in audio ? audio.recoveredCopy(initialSongKey) : null;
        const playbackUrl = recoveredRepresentation?.url ?? blobUrl;

        // Handed over, not revoked here: a blend is still playing the song this replaces on the
        // other deck, and a revoked URL is a deck that can no longer be seeked. See `retireBlobUrl`.
        retireBlobUrl(blobUrlRef.current);
        blobUrlRef.current = recoveredRepresentation ? null : blobUrl;
        if (recoveredRepresentation) {
            retireBlobUrl(blobUrl);
            retireBlobUrl(null);
        }

        const shouldAutoPlay = start.autoplay && !wasExplicitlyPausedSince(transportIntentAtStart);
        shouldAutoPlayRef.current = shouldAutoPlay;
        if (autoPlaySourceRef) {
            autoPlaySourceRef.current = shouldAutoPlay && isExplicitStart ? 'explicit' : 'auto';
        }
        askForSong(initialMeta.unifiedSong);
        // A new song starts at its beginning: a time to resume at was left for another song. A play
        // asked to start further in leaves its own for the deck's loadedmetadata; mpv loads there itself.
        pendingResumeTimeRef.current = start.startAtSec > 0 && !onHifi ? start.startAtSec : null;
        lastAudioRecoverySourceRef.current = null;
        setLyrics(initialMeta.lyrics);
        setActiveLocalLyricsSource(initialMeta.lyricsSource);
        setCurrentLineIndex(-1);
        currentTime.set(start.startAtSec);
        showSong(initialMeta.unifiedSong);
        if ('file' in audio) {
            // Loaded paused from its beginning; the HiFi bridge starts it, as the web route's autoplay starts <audio>.
            void beginHifiTrack({
                song: initialMeta.unifiedSong,
                source: { kind: 'local', localSong: preparedLocalSong, file: audio.file },
                startSec: start.startAtSec,
                stillWanted: stillWanted.onceShown,
            });
        } else {
            setAudioSrc(playbackUrl);
        }

        if (initialMeta.coverUrl) {
            void loadCachedOrFetchCover(`cover_local_${preparedLocalSong.id}`, initialMeta.coverUrl).then((resolvedCoverUrl) => {
                if (askedSongKeyRef.current === initialSongKey) {
                    setManagedCachedCoverUrl(resolvedCoverUrl);
                }
            }).catch((error: unknown) => {
                console.warn('[LocalPlayback] Failed to load cached cover:', error);
            });
        } else {
            setManagedCachedCoverUrl(null);
        }

        setIsLyricsLoading(true);

        const landed = landingQueue(queueRewritten(), options.unifiedQueue
            ? replacePlaybackSongInQueue(options.unifiedQueue, initialMeta.unifiedSong)
            : queue.length > 0
                ? buildLocalQueue(queue, initialMeta.unifiedSong, initialMeta.catalog)
                : [initialMeta.unifiedSong], initialMeta.unifiedSong, providerDropsAtStart);
        const finalQueue = landed.queue;
        registerExternalAudioSongs([preparedLocalSong, ...queue]);
        if (landed.write) setPlayQueue(landed.write);
        void persistLastPlaybackCache(initialMeta.unifiedSong, finalQueue);
        // As playSong does for an online song: this song and the one after it are analysed for the
        // blend between them, and online songs queued nearby are fetched ahead.
        if (finalQueue.length > 0) {
            void prefetchNearbySongs(initialMeta.unifiedSong, finalQueue, audioQuality, userId);
        }

        if (options.shouldNavigateToPlayer ?? true) {
            navigateToPlaybackView();
        }
        settlePlayerStateForStart(shouldAutoPlay);
        if (shouldReportShiftedLyricFile(preparedLocalSong, initialMeta.lyricsSource)) {
            setStatusMsg({
                type: 'info',
                text: t('status.lyricFileIssueShifted', { title: initialMeta.unifiedSong.name }),
                durationMs: 8000,
            });
        } else if (!start.quiet) {
            setStatusMsg({ type: 'success', text: t('status.localMusicLoaded') });
        }
        void restoreCachedThemeForSong(initialMeta.unifiedSong).catch((error: unknown) => {
            console.warn('[LocalPlayback] Theme load error:', error);
        });

        // The work left running below asks this after each of its waits, and writes nothing more of
        // this song once the answer is yes: another song was asked for (the key moved; a platform
        // switch asks for none), or the plays in flight were dropped (opening the stage does that,
        // and the key stays on this song until the stage asks for its own). `stillWanted` is not
        // the question here: it also says no once a newer play has only started, and one that gives
        // up (a file that cannot be read) leaves this song playing with its lyrics still to come.
        const droppedBefore = playsDroppedSoFar();
        const overtaken = () => askedSongKeyRef.current !== initialSongKey || playsDroppedSoFar() !== droppedBefore;

        void (async () => {
            let prewarmBaseSong = preparedLocalSong;

            try {
                let coverPreparedSong = preparedLocalSong;
                if (!onHifi) {
                    try {
                        coverPreparedSong = await ensureLocalSongCoverAsset(preparedLocalSong);
                    } catch (error) {
                        console.warn('[LocalPlayback] Failed to ensure local cover asset:', error);
                    }
                    if (coverPreparedSong !== preparedLocalSong) {
                        patchLocalSongsInState([coverPreparedSong]);
                    }
                    prewarmBaseSong = coverPreparedSong;
                    if (overtaken()) return;
                }

                const { updatedLocalSong, matchedSongResult } = await handleLocalSongMatch(coverPreparedSong);
                prewarmBaseSong = updatedLocalSong;
                if (overtaken()) return;

                const updatedMeta = await resolveLocalMetadataUI(updatedLocalSong, matchedSongResult);
                if (overtaken()) return;
                setCurrentSong(previous => isSamePlaybackSong(previous, updatedMeta.unifiedSong) ? updatedMeta.unifiedSong : previous);
                setLyrics(updatedMeta.lyrics);
                setActiveLocalLyricsSource(updatedMeta.lyricsSource);
                setIsLyricsLoading(false);
                // The load has ended; a song it left without lyrics may get some from a mod.
                supplyLyricsAfterEmptyLoad();

                if (updatedMeta.coverUrl && updatedMeta.coverUrl !== initialMeta.coverUrl) {
                    void loadCachedOrFetchCover(`cover_local_${updatedLocalSong.id}`, updatedMeta.coverUrl).then((resolvedCoverUrl) => {
                        if (askedSongKeyRef.current === initialSongKey) {
                            setManagedCachedCoverUrl(resolvedCoverUrl);
                        }
                    }).catch((error: unknown) => {
                        console.warn('[LocalPlayback] Failed to load updated cached cover:', error);
                    });
                } else if (!updatedMeta.coverUrl) {
                    setManagedCachedCoverUrl(null);
                }

                void restoreCachedThemeForSong(updatedMeta.unifiedSong).catch((error: unknown) => {
                    console.warn('[LocalPlayback] Theme load error:', error);
                });
            } catch (error) {
                console.warn('[LocalPlayback] Local song match pipeline failed:', error);
                if (!overtaken()) {
                    setIsLyricsLoading(false);
                    supplyLyricsAfterEmptyLoad();
                }
            } finally {
                if (askedSongKeyRef.current === initialSongKey) {
                    prewarmNearbyLocalSongs(prewarmBaseSong, queue);
                }
            }
        })();
    }, [
        audioQuality,
        autoPlaySourceRef,
        blobUrlRef,
        cancelPendingPrewarm,
        clearSuppressedAutoplay,
        handleLocalSongMatch,
        interruptStagePlaybackForMainTransition,
        lastAudioRecoverySourceRef,
        navigateToPlaybackView,
        patchLocalSongsInState,
        pendingResumeTimeRef,
        persistLastPlaybackCache,
        prewarmNearbyLocalSongs,
        resolveLocalMetadataUI,
        restoreCachedThemeForSong,
        setIsLyricsLoading,
        setLyrics,
        setManagedCachedCoverUrl,
        shouldAutoPlayRef,
        t,
        userId,
    ]);

    return {
        handleLocalQueueAdd,
        onPlayLocalSong,
    };
}
