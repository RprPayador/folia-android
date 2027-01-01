import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import type { SongResult } from '../../types';
import type { AutomixDeckId } from '../../services/automix/automixSession';
import { getNavidromeConfig } from '../../services/navidromeService';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl, getSongDurationMs } from '../../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import type {
    AndroidMediaQueueItemPayload,
    AndroidMediaRepeatMode,
    AndroidMediaShuffleMode,
    AndroidMediaStatePayload,
} from '../../platform/runtime';
import type {
    AndroidBridgeRuntime,
    AndroidBridgeSharedRefs,
    AndroidPushMediaStateOptions,
    AndroidSyncedMediaStructure,
} from './bridgeContext';
import {
    ANDROID_QUEUE_INLINE_COVER_CONCURRENCY,
    buildAndroidMediaQueuePayload,
    createBoundedInlineCoverCache,
    fingerprintAndroidCoverValue,
    getAndroidInlineCoverCacheKey,
    isValidInlineAndroidCoverDataUrl,
    normalizeAndroidNativeLocalCoverUrl,
    resolveAndroidLocalCoverDataUrl,
    resolveSongMediaId,
    resolveTrackRequiresNetwork,
    selectAdjacentInlineCoverTargets,
    shouldInlineAndroidCoverUrl,
    type BoundedInlineCoverCache,
} from './mediaResolution';

// Synchronizes active track metadata, artwork, queue window, and playback progress heartbeats to Android MediaPlaybackService.

const POSITION_SYNC_INTERVAL_MS = 10000;

interface QueueSnapshot {
    queue: AndroidMediaQueueItemPayload[];
    queueSignature: string;
}

const buildQueueSnapshotPayload = (
    playQueue: SongResult[],
    currentSong: SongResult,
    unknownArtistLabel: string,
    inlineCoverCache: BoundedInlineCoverCache,
    navidromeServerUrl: string | null,
): QueueSnapshot => {
    const queue = buildAndroidMediaQueuePayload(
        playQueue,
        currentSong,
        unknownArtistLabel,
        undefined,
        {
            inlineCoverByKey: inlineCoverCache.toReadonlyMap(),
            navidromeServerUrl,
        },
    );
    const queueSignature = queue
        .map(item => `${item.mediaId}|${item.title}|${item.artist}|${item.album}|${fingerprintAndroidCoverValue(item.coverUrl ?? '')}|${item.durationMs ?? 0}|${item.requiresNetwork ? 1 : 0}`)
        .join('\n');
    return { queue, queueSignature };
};

export interface UseAndroidMediaStateSyncParams {
    runtime: AndroidBridgeRuntime;
    refs: AndroidBridgeSharedRefs;
    isPlaybackHydrated: boolean;
    currentSong: SongResult | null;
    cachedCoverUrl: string | null;
    duration: number;
    currentTime: MotionValue<number>;
    audioRef?: RefObject<HTMLAudioElement | null>;
    getDisplayAudioElement?: () => HTMLAudioElement | null;
    activeDeck?: AutomixDeckId;
    isShowingTail?: boolean;
    unknownArtistLabel: string;
    isPlaying: boolean;
    isBuffering: boolean;
    pendingNetworkRecovery?: boolean;
    effectiveIsPlaying: boolean;
    effectiveRepeatMode: AndroidMediaRepeatMode;
    effectiveShuffleMode: AndroidMediaShuffleMode;
    playQueue: SongResult[];
    storeAudioSrc: string | null;
    dismissalRecoveryTick: number;
}

export const useAndroidMediaStateSync = ({
    runtime,
    refs,
    isPlaybackHydrated,
    currentSong,
    cachedCoverUrl,
    duration,
    currentTime,
    audioRef,
    getDisplayAudioElement,
    activeDeck,
    isShowingTail,
    unknownArtistLabel,
    isPlaying,
    isBuffering,
    pendingNetworkRecovery = false,
    effectiveIsPlaying,
    effectiveRepeatMode,
    effectiveShuffleMode,
    playQueue,
    storeAudioSrc,
    dismissalRecoveryTick,
}: UseAndroidMediaStateSyncParams): void => {
    const getDisplayAudioElementRef = useRef(getDisplayAudioElement);
    getDisplayAudioElementRef.current = getDisplayAudioElement;
    const inlineCoverCacheRef = useRef<BoundedInlineCoverCache | null>(null);
    const inlineCoverVersionRef = useRef(0);
    const cachedQueueSnapshotRef = useRef<{
        currentSong: SongResult;
        playQueue: SongResult[];
        unknownArtistLabel: string;
        navidromeServerUrl: string | null;
        inlineCoverVersion: number;
        snapshot: QueueSnapshot;
    } | null>(null);

    // Push track metadata and playback state to Android 14 MediaPlaybackService.
    // Mirror live playback state and artwork to native MediaPlaybackService.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;
        const plugin = runtime.getAndroidNativePlugin();
        if (!plugin) return undefined;

        const dismissalController = refs.dismissalControllerRef.current;
        if (!dismissalController) return undefined;
        if (!inlineCoverCacheRef.current) {
            inlineCoverCacheRef.current = createBoundedInlineCoverCache();
        }
        const inlineCoverCache = inlineCoverCacheRef.current;

        if (!currentSong) {
            dismissalController.syncWithPlayback({ hasSong: false, effectiveIsPlaying: false });
            refs.pushMediaStateRef.current = null;
            refs.stopPositionSyncTimerRef.current = null;
            refs.localCoverCacheRef.current = null;
            inlineCoverCache.clear();
            inlineCoverVersionRef.current += 1;
            cachedQueueSnapshotRef.current = null;
            refs.lastSyncedMediaStructureRef.current = null;
            if (!isPlaybackHydrated) {
                return undefined;
            }
            void plugin.clearMediaState().catch((error: unknown) => console.warn('[AndroidBridge] Failed to clear media state', error));
            return undefined;
        }

        const dismissalSync = dismissalController.syncWithPlayback({ hasSong: true, effectiveIsPlaying });
        if (!dismissalSync.allowSync) {
            refs.pushMediaStateRef.current = null;
            refs.stopPositionSyncTimerRef.current = null;
            refs.lastSyncedMediaStructureRef.current = null;
            return undefined;
        }

        const navidromeServerUrl = getNavidromeConfig()?.serverUrl ?? null;
        const rawCover = (cachedCoverUrl || getSongCoverUrl(currentSong) || '').trim();
        const nativeLocalCoverPath = normalizeAndroidNativeLocalCoverUrl(rawCover);
        const currentCoverCacheKey = getAndroidInlineCoverCacheKey(rawCover);
        // Share the 600px player/Monet/expanded-poster bucket so song switches avoid an extra 512px fetch/decode.
        let resolvedCoverUrl = '';
        let needsCurrentCoverResolve = false;
        if (nativeLocalCoverPath) {
            resolvedCoverUrl = nativeLocalCoverPath;
        } else if (isValidInlineAndroidCoverDataUrl(rawCover)) {
            resolvedCoverUrl = rawCover;
        } else if (shouldInlineAndroidCoverUrl(rawCover, currentSong, navidromeServerUrl)) {
            const cachedInline = currentCoverCacheKey ? inlineCoverCache.get(currentCoverCacheKey) : undefined;
            if (cachedInline !== undefined) {
                resolvedCoverUrl = cachedInline;
                refs.localCoverCacheRef.current = { rawCover, dataUrl: cachedInline };
            } else if (refs.localCoverCacheRef.current?.rawCover === rawCover) {
                resolvedCoverUrl = refs.localCoverCacheRef.current.dataUrl;
                if (currentCoverCacheKey) {
                    inlineCoverCache.set(currentCoverCacheKey, resolvedCoverUrl);
                    inlineCoverVersionRef.current += 1;
                }
            } else {
                needsCurrentCoverResolve = true;
            }
        } else if (rawCover.startsWith('https://')) {
            resolvedCoverUrl = getSizedCoverUrl(rawCover, 600);
        }

        const mediaId = resolveSongMediaId(currentSong);
        const title = currentSong.name || 'Folia';
        const normalizedTitle = title.trim() ? title : 'Folia';
        const artist = getSongArtistLabel(currentSong) || unknownArtistLabel;
        const album = getSongAlbumLabel(currentSong) || '';

        const getOrBuildQueueSnapshot = (forceRebuild = false): QueueSnapshot => {
            const cached = cachedQueueSnapshotRef.current;
            if (
                !forceRebuild
                && cached
                && cached.currentSong === currentSong
                && cached.playQueue === playQueue
                && cached.unknownArtistLabel === unknownArtistLabel
                && cached.navidromeServerUrl === navidromeServerUrl
                && cached.inlineCoverVersion === inlineCoverVersionRef.current
            ) {
                return cached.snapshot;
            }
            const snapshot = buildQueueSnapshotPayload(
                playQueue,
                currentSong,
                unknownArtistLabel,
                inlineCoverCache,
                navidromeServerUrl,
            );
            cachedQueueSnapshotRef.current = {
                currentSong,
                playQueue,
                unknownArtistLabel,
                navidromeServerUrl,
                inlineCoverVersion: inlineCoverVersionRef.current,
                snapshot,
            };
            return snapshot;
        };
        let { queue, queueSignature } = getOrBuildQueueSnapshot();

        let lastStatePushAtMs = 0;

        const pushState = (overridePositionSec?: number, options?: AndroidPushMediaStateOptions) => {
            if (dismissalController.getState() !== 'none') return;
            lastStatePushAtMs = Date.now();
            const displayAudioEl = getDisplayAudioElementRef.current?.() ?? audioRef?.current;
            const signalPos = currentTime.get();
            const audioPos = displayAudioEl?.currentTime;
            const audioDur = displayAudioEl?.duration;
            const posSec = typeof overridePositionSec === 'number' && Number.isFinite(overridePositionSec)
                ? overridePositionSec
                : (Number.isFinite(signalPos) && signalPos > 0)
                    ? signalPos
                    : (typeof audioPos === 'number' && Number.isFinite(audioPos) && audioPos > 0 ? audioPos : signalPos);
            const providerDurMs = getSongDurationMs(currentSong);
            const fallbackDurMs = providerDurMs > 0
                ? providerDurMs
                : (typeof currentSong.durationMs === 'number' && Number.isFinite(currentSong.durationMs)
                    ? currentSong.durationMs
                    : 0);
            const safeDurMs = Number.isFinite(duration) && duration > 0
                ? Math.round(duration * 1000)
                : (typeof audioDur === 'number' && Number.isFinite(audioDur) && audioDur > 0
                    ? Math.round(audioDur * 1000)
                    : Math.max(0, Math.round(fallbackDurMs)));
            const rawPosMs = Number.isFinite(posSec) && posSec > 0 ? Math.round(posSec * 1000) : 0;
            const safePosMs = safeDurMs > 0 ? Math.min(rawPosMs, safeDurMs) : rawPosMs;
            const activeAudioSrc = displayAudioEl?.currentSrc || displayAudioEl?.src || storeAudioSrc;
            const requiresNetwork = resolveTrackRequiresNetwork(currentSong, activeAudioSrc);
            const activeMediaStreamCount = isPlaying || isBuffering
                ? (isShowingTail ? 2 : 1)
                : 0;
            const forceFullSync = Boolean(options?.forceFullSync);
            const coverFingerprint = fingerprintAndroidCoverValue(resolvedCoverUrl);
            const prevSynced = refs.lastSyncedMediaStructureRef.current;
            const isSameSyncedTrack = prevSynced !== null
                && prevSynced.mediaId === mediaId
                && prevSynced.title === normalizedTitle
                && prevSynced.artist === artist
                && prevSynced.album === album;
            const omitCover = !forceFullSync && isSameSyncedTrack && prevSynced.coverUrl === coverFingerprint;
            const omitQueue = !forceFullSync && isSameSyncedTrack && prevSynced.queueSignature === queueSignature;
            const payload: AndroidMediaStatePayload = {
                title,
                artist,
                album,
                isPlaying,
                isBuffering,
                pendingNetworkRecovery: pendingNetworkRecovery && !isPlaying && !isBuffering,
                activeMediaStreamCount,
                requiresNetwork,
                mediaId,
                durationMs: safeDurMs,
                positionMs: safePosMs,
                repeatMode: effectiveRepeatMode,
                shuffleMode: effectiveShuffleMode,
            };
            if (!omitCover) {
                payload.coverUrl = resolvedCoverUrl;
            }
            if (!omitQueue) {
                payload.queue = queue;
            }
            if (refs.lastCloseGenerationRef.current > 0) {
                payload.closeAckGeneration = refs.lastCloseGenerationRef.current;
            }
            const nextSyncedStructure: AndroidSyncedMediaStructure = {
                mediaId,
                title: normalizedTitle,
                artist,
                album,
                coverUrl: coverFingerprint,
                queueSignature,
            };
            refs.lastSyncedMediaStructureRef.current = nextSyncedStructure;
            void plugin.updateMediaState(payload).catch((error: unknown) => {
                if (refs.lastSyncedMediaStructureRef.current === nextSyncedStructure) {
                    refs.lastSyncedMediaStructureRef.current = null;
                }
                console.warn('[AndroidBridge] Failed to sync media state', error);
            });
        };

        let cancelled = false;
        const abortController = typeof AbortController === 'function' ? new AbortController() : null;
        const signal = abortController?.signal;
        const isStale = () => cancelled || Boolean(signal?.aborted);
        refs.pushMediaStateRef.current = pushState;
        pushState();

        if (needsCurrentCoverResolve) {
            void resolveAndroidLocalCoverDataUrl(rawCover, { signal }).then(dataUrl => {
                if (isStale()) return;
                if (currentCoverCacheKey) {
                    inlineCoverCache.set(currentCoverCacheKey, dataUrl);
                    inlineCoverVersionRef.current += 1;
                }
                refs.localCoverCacheRef.current = { rawCover, dataUrl };
                if (dataUrl && dismissalController.getState() === 'none') {
                    resolvedCoverUrl = dataUrl;
                    ({ queue, queueSignature } = getOrBuildQueueSnapshot(true));
                    pushState();
                }
            });
        }

        const adjacentTargets = selectAdjacentInlineCoverTargets(playQueue, currentSong, {
            navidromeServerUrl,
            excludeCacheKey: needsCurrentCoverResolve ? currentCoverCacheKey : undefined,
        }).filter(target => !inlineCoverCache.has(target.cacheKey));

        if (adjacentTargets.length > 0) {
            let nextIndex = 0;
            let resolvedAnyAdjacentCover = false;
            const workerCount = Math.min(ANDROID_QUEUE_INLINE_COVER_CONCURRENCY, adjacentTargets.length);
            const runWorker = async () => {
                while (!isStale()) {
                    const targetIndex = nextIndex;
                    nextIndex += 1;
                    if (targetIndex >= adjacentTargets.length) return;
                    const target = adjacentTargets[targetIndex];
                    const dataUrl = await resolveAndroidLocalCoverDataUrl(target.rawCover, { signal });
                    if (isStale()) return;
                    inlineCoverCache.set(target.cacheKey, dataUrl);
                    inlineCoverVersionRef.current += 1;
                    if (dataUrl) {
                        resolvedAnyAdjacentCover = true;
                    }
                }
            };
            void Promise.all(Array.from({ length: workerCount }, () => runWorker())).then(() => {
                if (isStale() || !resolvedAnyAdjacentCover) return;
                if (dismissalController.getState() !== 'none') return;
                ({ queue, queueSignature } = getOrBuildQueueSnapshot(true));
                pushState();
            });
        }

        const displayAudioEl = getDisplayAudioElementRef.current?.() ?? audioRef?.current;
        const handleAudioSeeked = () => {
            if (!displayAudioEl || dismissalController.getState() !== 'none') return;
            const nextPos = displayAudioEl.currentTime;
            if (Number.isFinite(nextPos)) {
                pushState(Math.max(0, nextPos), { progressOnly: true });
            }
        };
        const handleAudioDurationReady = () => {
            if (!displayAudioEl || dismissalController.getState() !== 'none') return;
            if (Number.isFinite(displayAudioEl.duration) && displayAudioEl.duration > 0) {
                pushState(undefined, { progressOnly: true });
            }
        };
        const handleAudioTimeUpdate = () => {
            if (!effectiveIsPlaying || !displayAudioEl || dismissalController.getState() !== 'none') return;
            if (Date.now() - lastStatePushAtMs < POSITION_SYNC_INTERVAL_MS) return;
            pushState(undefined, { progressOnly: true });
        };
        if (displayAudioEl && typeof displayAudioEl.addEventListener === 'function') {
            displayAudioEl.addEventListener('seeked', handleAudioSeeked);
            displayAudioEl.addEventListener('loadedmetadata', handleAudioDurationReady);
            displayAudioEl.addEventListener('durationchange', handleAudioDurationReady);
            displayAudioEl.addEventListener('timeupdate', handleAudioTimeUpdate);
        }

        let timer: number | null = null;
        const stopTimer = () => {
            if (timer !== null) {
                window.clearInterval(timer);
                timer = null;
            }
        };
        if (effectiveIsPlaying) {
            timer = window.setInterval(() => pushState(undefined, { progressOnly: true }), POSITION_SYNC_INTERVAL_MS);
        }
        refs.stopPositionSyncTimerRef.current = stopTimer;

        return () => {
            cancelled = true;
            abortController?.abort();
            stopTimer();
            if (displayAudioEl && typeof displayAudioEl.removeEventListener === 'function') {
                displayAudioEl.removeEventListener('seeked', handleAudioSeeked);
                displayAudioEl.removeEventListener('loadedmetadata', handleAudioDurationReady);
                displayAudioEl.removeEventListener('durationchange', handleAudioDurationReady);
                displayAudioEl.removeEventListener('timeupdate', handleAudioTimeUpdate);
            }
            if (refs.pushMediaStateRef.current === pushState) {
                refs.pushMediaStateRef.current = null;
            }
            if (refs.stopPositionSyncTimerRef.current === stopTimer) {
                refs.stopPositionSyncTimerRef.current = null;
            }
        };
    }, [activeDeck, audioRef, cachedCoverUrl, currentSong, currentTime, dismissalRecoveryTick, duration, effectiveIsPlaying, effectiveRepeatMode, effectiveShuffleMode, isBuffering, isPlaybackHydrated, isPlaying, isShowingTail, pendingNetworkRecovery, playQueue, refs, runtime, storeAudioSrc, unknownArtistLabel]);
};
