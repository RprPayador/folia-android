import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocalSongs, removeFromCache, saveLocalSong, saveToCache } from '../../../../services/db';
import { untransformedLyrics } from '../../../../services/hostExtensionHooks';
import { applyMatchedMetadata } from '../../../../services/localLibraryCatalogService';
import { getLocalLibraryCatalogSnapshot } from '../../../../services/localLibraryEntityRepository';
import { setLocalSongPureMusicMark } from '../../../../services/localSongMatchSelectionService';
import { getNavidromeConfig } from '../../../../services/navidromeService';
import { readCachedPlaybackLyrics } from '../../../../services/onlineMusic/cachedPlaybackLyrics';
import { omni } from '../../../../services/onlineMusic/omni';
import { getProviderSongMetadata } from '../../../../services/onlineMusic/songMetadata';
import { resolveLocalSongMetadata } from '../../../../services/playbackAdapters';
import { getPrefetchedData } from '../../../../services/prefetchService';
import { setIsPanelOpen } from '../../../../stores/useAppViewStore';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import { useLyricSettingsStore } from '../../../../stores/useLyricSettingsStore';
import {
    setActiveLocalLyricsSource,
    setCurrentLineIndex,
    setCurrentSong,
    usePlaybackStore,
} from '../../../../stores/usePlaybackStore';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
import type { LocalSong, LyricData, OnlineLyricsState, SongResult } from '../../../../types';
import type { PlaybackNavigationOptions } from '../../../../types/appPlayback';
import { getNavidromeMatchCacheKey, type NavidromeMatchData, type NavidromeSong } from '../../../../types/navidrome';
import type { MediaId } from '../../../../types/onlineMusic';
import { hydrateNavidromeLyricPayload, resolvePreferredNavidromeLyrics } from '../../../../utils/appNavidromeLyrics';
import {
    getPlaybackSongKey,
    getPlaybackSourceRef,
    isLocalPlaybackSong,
    isNavidromePlaybackSong,
    isSamePlaybackSong,
    isStagePlaybackSong,
    resolveNavidromePlaybackCarrier,
} from '../../../../utils/appPlaybackGuards';
import { autoMatchBestLyric } from '../../../../utils/lyrics/autoMatchBestLyric';
import { resolveExplicitFileTimedLyricFormat } from '../../../../utils/lyrics/formatDetection';
import { applyUploadedLocalLyrics } from '../../../../utils/lyrics/localLyricsUpload';
import { resolveLocalSongLyrics } from '../../../../utils/lyrics/localSongLyrics';
import { buildLocalSongLyricMatchContext } from '../../../../utils/lyrics/localSongMatchContext';
import { lyricsBeforeRules } from '../../../../utils/lyrics/lyricLineRules';
import { LyricParserFactory } from '../../../../utils/lyrics/LyricParserFactory';
import { getPlatformLyricSource } from '../../../../utils/lyrics/lyricSources';
import {
    getOnlineLyricsStateCacheKey,
    loadOnlineLyricsState,
    resolveOnlineLyrics,
    saveOnlineLyricsState,
} from '../../../../utils/onlineLyricsState';
import { supplyLyricsAfterEmptyLoad } from '../createLyricsSetter';
import { askedSongKeyRef } from '../currentSong';

// src/components/app/playback/start/useLibraryLyricsController.ts

// A save takes a moment (a lyric match, uploaded lyrics), and the listener may have moved on when it
// ends. What follows it, a replay of the song or a reload of its lyrics, is for the song the save
// was for: only while the player is still asked for that song and shows it.
const isStillPlaying = (song: SongResult): boolean => {
    const key = getPlaybackSongKey(song);
    const shown = usePlaybackStore.getState().currentSong;
    return askedSongKeyRef.current === key && shown !== null && getPlaybackSongKey(shown) === key;
};

export type UseLibraryLyricsControllerParams = {
    userId?: MediaId;
    localSongs: LocalSong[];
    setLyrics: (nextLyrics: LyricData | null) => void;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    resolveLocalSongRecord: (song: SongResult | null | undefined) => LocalSong | undefined;
    resolveLatestLocalSongRecord: (song: SongResult | null | undefined) => Promise<LocalSong | undefined>;
    loadLocalSongs: () => Promise<void>;
    onRefreshLocalSongs: () => Promise<void>;
    onPlayLocalSong: (localSong: LocalSong, queue?: LocalSong[], options?: PlaybackNavigationOptions) => Promise<void>;
    onPlayNavidromeSong: (
        navidromeSong: NavidromeSong,
        queue?: NavidromeSong[],
        options?: PlaybackNavigationOptions,
    ) => Promise<void>;
};

// Manages lyric match dialog state, lyric previews, source switching, imports, pure-music marks, and best-lyric auto-match.
export function useLibraryLyricsController({
    userId,
    localSongs,
    setLyrics,
    persistLastPlaybackCache,
    resolveLocalSongRecord,
    resolveLatestLocalSongRecord,
    loadLocalSongs,
    onRefreshLocalSongs,
    onPlayLocalSong,
    onPlayNavidromeSong,
}: UseLibraryLyricsControllerParams) {
    const { t } = useTranslation();
    const audioQuality = useAudioSettingsStore(state => state.audioQuality);
    const currentSong = usePlaybackStore(state => state.currentSong);
    const lyrics = usePlaybackStore(state => state.lyrics);
    const playQueue = usePlaybackStore(state => state.playQueue);

    // The window for matching lyrics by hand: the key of the song it was opened for, or none. It
    // is open only while that song plays, and another song closes it for good.
    const [lyricMatchSongKey, setLyricMatchSongKey] = useState<string | null>(null);

    // A local song's window is filled from its library record: without the record there is no
    // window to draw, so none is open.
    const hasLyricMatchWindow = useCallback((song: SongResult): boolean => (
        !isLocalPlaybackSong(song) || resolveLocalSongRecord(song) !== undefined
    ), [resolveLocalSongRecord]);

    const isLyricMatchOpen = lyricMatchSongKey !== null && currentSong !== null
        && getPlaybackSongKey(currentSong) === lyricMatchSongKey
        && hasLyricMatchWindow(currentSong);

    useEffect(() => {
        if (lyricMatchSongKey !== null && !isLyricMatchOpen) {
            setLyricMatchSongKey(null);
        }
    }, [isLyricMatchOpen, lyricMatchSongKey]);

    const loadBaseOnlineLyrics = useCallback(async (
        onlineSong: SongResult,
        fallbackLyrics: LyricData | null = lyrics,
    ): Promise<LyricData | null> => {
        const cachedLyrics = await readCachedPlaybackLyrics(onlineSong);
        if (cachedLyrics) return cachedLyrics;

        const prefetched = getPrefetchedData(onlineSong, audioQuality);
        if (prefetched?.lyrics) return prefetched.lyrics;

        return (await omni.getLyrics(onlineSong, { userId })).lyrics ?? fallbackLyrics;
    }, [audioQuality, lyrics, userId]);

    const resolveOnlineSongLyricsState = useCallback(async (
        onlineSong: SongResult,
        fallbackLyrics: LyricData | null = lyrics,
    ): Promise<{ state: OnlineLyricsState | null; lyrics: LyricData | null; }> => {
        const state = await loadOnlineLyricsState(onlineSong);
        const baseLyrics = await loadBaseOnlineLyrics(onlineSong, fallbackLyrics);
        return {
            state,
            lyrics: resolveOnlineLyrics(state, baseLyrics),
        };
    }, [loadBaseOnlineLyrics, lyrics]);

    const loadCurrentSongLyricPreview = useCallback(async (): Promise<LyricData | null> => {
        if (!currentSong) {
            return null;
        }
        // The lyrics shown, as their source gave them: the filter rules and the mod transform are laid on at display.
        const shownSource = lyricsBeforeRules(untransformedLyrics(lyrics));

        if (isLocalPlaybackSong(currentSong)) {
            const localData = resolveLocalSongRecord(currentSong);
            if (!localData) return shownSource;
            const resolved = await resolveLocalSongLyrics(
                localData,
                useLyricSettingsStore.getState().localLyricsPriority,
            );
            return resolved.source ? resolved.lyrics : shownSource;
        }

        if (isNavidromePlaybackSong(currentSong)) {
            const navidromeSong = resolveNavidromePlaybackCarrier(currentSong);
            if (!navidromeSong) {
                return shownSource;
            }

            if ((navidromeSong as NavidromeSong & { lyricsSource?: string; matchedLyrics?: LyricData; }).lyricsSource === 'online'
                && (navidromeSong as NavidromeSong & { matchedLyrics?: LyricData; }).matchedLyrics) {
                return (navidromeSong as NavidromeSong & { matchedLyrics?: LyricData; }).matchedLyrics ?? null;
            }

            const config = getNavidromeConfig();
            if (config) {
                await hydrateNavidromeLyricPayload(config, navidromeSong);
            }

            const resolved = await resolvePreferredNavidromeLyrics(navidromeSong);
            if (resolved) return resolved;

            return shownSource;
        }

        const onlineSong = currentSong;
        const resolved = await resolveOnlineSongLyricsState(onlineSong, shownSource);
        return resolved.lyrics;
    }, [currentSong, lyrics, resolveLocalSongRecord, resolveOnlineSongLyricsState]);

    const handleUpdateLocalLyrics = useCallback(async (content: string, isTranslation: boolean, fileName?: string) => {
        if (!isLocalPlaybackSong(currentSong)) return;

        const localData = await resolveLatestLocalSongRecord(currentSong);
        if (!localData) return;

        const updatedLocalSong = applyUploadedLocalLyrics(localData, { content, isTranslation, fileName });

        try {
            await saveLocalSong(updatedLocalSong);
            await loadLocalSongs();
            if (isStillPlaying(currentSong)) {
                // The store's queue after those waits, not this render's: a whole-queue write (a mod's
                // replaceQueue) or an edit made while the lyrics were saved is what the reload lands in.
                void onPlayLocalSong(updatedLocalSong, localSongs, { unifiedQueue: usePlaybackStore.getState().playQueue });
            }
            setStatusMsg({ type: 'success', text: isTranslation ? 'Translation lyrics updated' : 'Lyrics updated' });
        } catch (error) {
            console.error('[LibraryLyrics] Failed to save local lyrics', error);
            setStatusMsg({ type: 'error', text: 'Failed to save lyrics' });
        }
    }, [currentSong, loadLocalSongs, localSongs, onPlayLocalSong, resolveLatestLocalSongRecord]);

    const handleChangeLyricsSource = useCallback(async (source: 'local' | 'embedded' | 'online') => {
        if (!isLocalPlaybackSong(currentSong)) return;

        const localData = await resolveLatestLocalSongRecord(currentSong);
        if (!localData) return;

        const updatedLocalSong = { ...localData, lyricsSource: source };
        try {
            await saveLocalSong(updatedLocalSong);

            const resolvedLyrics = await resolveLocalSongLyrics(
                updatedLocalSong,
                useLyricSettingsStore.getState().localLyricsPriority,
            );

            setLyrics(resolvedLyrics.lyrics);
            setActiveLocalLyricsSource(resolvedLyrics.source);
            setCurrentLineIndex(-1);
            setCurrentSong(prev => {
                if (!prev || !isSamePlaybackSong(prev, currentSong)) return prev;
                // 显式来源下 isPureMusic 只在选 online 时取在线判定（与 buildUnifiedLocalSong 一致），
                // 否则之后一次无关的 onRefreshLocalSongs 会把它当成纯音乐标记的切换。
                return { ...prev, isPureMusic: source === 'online' ? Boolean(updatedLocalSong.matchedIsPureMusic) : false };
            });
            // The lyrics are set; a song still playing that was left without any may get some from a mod.
            if (isStillPlaying(currentSong)) supplyLyricsAfterEmptyLoad();
            await loadLocalSongs();
            setStatusMsg({ type: 'success', text: t('status.lyricsSourceSwitched') });
        } catch (error) {
            console.error('[LibraryLyrics] Failed to save lyrics source', error);
            setStatusMsg({ type: 'error', text: 'Failed to save lyrics source' });
        }
    }, [currentSong, loadLocalSongs, resolveLatestLocalSongRecord, setLyrics, t]);

    // Opens that window for the song that plays, whatever its kind. A stage song has none.
    const openLyricMatch = useCallback(() => {
        if (!currentSong || isStagePlaybackSong(currentSong) || !hasLyricMatchWindow(currentSong)) {
            return;
        }

        setIsPanelOpen(false);
        setLyricMatchSongKey(getPlaybackSongKey(currentSong));
    }, [currentSong, hasLyricMatchWindow]);

    const closeLyricMatch = useCallback(() => {
        setLyricMatchSongKey(null);
    }, []);

    // A match was saved for `matchedFor`: its window closes. A window opened since for another song stays.
    const closeLyricMatchOf = useCallback((matchedFor: SongResult) => {
        setLyricMatchSongKey(openFor => (openFor === getPlaybackSongKey(matchedFor) ? null : openFor));
    }, []);

    // The three handlers below are given the song their window was opened for, not the song that
    // plays when the save ends.
    const handleLyricMatchComplete = useCallback(async (matchedFor: SongResult, failureMessage?: string) => {
        closeLyricMatchOf(matchedFor);
        let reloaded = false;
        try {
            if (isLocalPlaybackSong(matchedFor)) {
                await loadLocalSongs();
                const updatedList = await getLocalSongs();
                const found = updatedList.find(song => song.id === matchedFor.localRef.songId);
                if (found && isStillPlaying(matchedFor)) {
                    // The store's queue after the reads above, as for uploaded lyrics.
                    await onPlayLocalSong(found, localSongs, { unifiedQueue: usePlaybackStore.getState().playQueue });
                    reloaded = true;
                }
            }
        } catch (error) {
            console.error('[LocalLibrary] Failed to reload matched local song:', error);
        } finally {
            // One message is shown at a time, and reloading the song sets its own: what the match window
            // could not apply is said last, in place of the success, also when the reload fails.
            if (failureMessage) {
                setStatusMsg({ type: 'error', text: failureMessage });
            } else if (reloaded) {
                setStatusMsg({ type: 'success', text: t('status.matchSuccessful') || 'Match successful' });
            }
        }
    }, [closeLyricMatchOf, loadLocalSongs, localSongs, onPlayLocalSong, t]);

    // The match window switched the instrumental mark: it closes, and the records and the lyrics shown are
    // refreshed (onRefreshLocalSongs changes them where they are), without playing the song again.
    const handleLyricMatchPureMusicMarkChanged = useCallback(async (marked: boolean) => {
        setLyricMatchSongKey(null);
        await onRefreshLocalSongs();
        setStatusMsg({ type: 'success', text: t(marked ? 'status.markedPureMusic' : 'status.unmarkedPureMusic') });
    }, [onRefreshLocalSongs, t]);

    // The command palette: the instrumental mark of the local song playing, switched.
    const handleToggleCurrentSongPureMusicMark = useCallback(async (): Promise<boolean> => {
        if (!isLocalPlaybackSong(currentSong)) return false;
        const localData = await resolveLatestLocalSongRecord(currentSong);
        if (!localData) return false;
        const marked = !localData.markedPureMusic;
        try {
            await setLocalSongPureMusicMark(localData.id, marked);
            await onRefreshLocalSongs();
            setStatusMsg({ type: 'success', text: t(marked ? 'status.markedPureMusic' : 'status.unmarkedPureMusic') });
            return true;
        } catch (error) {
            console.error('[LibraryLyrics] Failed to toggle the instrumental mark', error);
            setStatusMsg({ type: 'error', text: t('localMusic.pureMusicMarkFailed') });
            return false;
        }
    }, [currentSong, onRefreshLocalSongs, resolveLatestLocalSongRecord, t]);

    const handleNaviLyricMatchComplete = useCallback(async (matchedFor: SongResult) => {
        closeLyricMatchOf(matchedFor);
        if ((matchedFor as SongResult & { isNavidrome?: boolean; }).isNavidrome && isStillPlaying(matchedFor)) {
            const navidromeQueue = playQueue
                .map(song => (song as SongResult & { navidromeData?: NavidromeSong; }).navidromeData)
                .filter((song): song is NavidromeSong => Boolean(song?.isNavidrome));
            await onPlayNavidromeSong(
                (matchedFor as SongResult & { navidromeData: NavidromeSong; }).navidromeData,
                navidromeQueue,
                { unifiedQueue: playQueue },
            );
            setStatusMsg({ type: 'success', text: t('status.matchSuccessful') || 'Match successful' });
        }
    }, [closeLyricMatchOf, onPlayNavidromeSong, playQueue, t]);

    const handleImportOnlineLyrics = useCallback(async (content: string, fileName: string) => {
        if (!currentSong || isStagePlaybackSong(currentSong) || isLocalPlaybackSong(currentSong) || isNavidromePlaybackSong(currentSong)) {
            return;
        }

        try {
            const importedLyrics = fileName.toLowerCase().endsWith('.txt')
                ? await LyricParserFactory.parse({ type: 'embedded', textContent: content })
                : await LyricParserFactory.parse({
                    type: 'local',
                    lrcContent: content,
                    formatHint: resolveExplicitFileTimedLyricFormat(fileName),
                });
            const previousState = await loadOnlineLyricsState(currentSong);
            const nextState: OnlineLyricsState = {
                lyricsSource: 'imported',
                importedLyrics,
                importedLyricsName: fileName,
                hasOnlineOverride: previousState?.hasOnlineOverride ?? false,
                onlineOverrideLyrics: previousState?.onlineOverrideLyrics ?? null,
                matchedSongId: previousState?.matchedSongId,
                matchedIsPureMusic: previousState?.matchedIsPureMusic,
                matchedLyricsSource: previousState?.matchedLyricsSource,
                matchedLyricsProviderPlatform: previousState?.matchedLyricsProviderPlatform,
            };
            await saveOnlineLyricsState(currentSong, nextState);

            if (isStillPlaying(currentSong)) {
                const updatedSong = { ...currentSong, onlineLyricsState: nextState };
                setCurrentSong(prev => isSamePlaybackSong(prev, currentSong) ? updatedSong : prev);
                setLyrics(importedLyrics);
                setCurrentLineIndex(-1);
                // An imported file of only "instrumental" lines is set as none; a mod may supply some.
                supplyLyricsAfterEmptyLoad();
                await persistLastPlaybackCache(updatedSong, playQueue);
            }
            setStatusMsg({ type: 'success', text: 'Lyrics updated' });
        } catch (error) {
            console.error('[LibraryLyrics] Failed to import online lyrics', error);
            setStatusMsg({ type: 'error', text: 'Failed to save lyrics' });
        }
    }, [currentSong, persistLastPlaybackCache, playQueue, setLyrics]);

    const handleChangeOnlineLyricsSource = useCallback(async (source: 'online' | 'imported') => {
        if (!currentSong || isStagePlaybackSong(currentSong) || isLocalPlaybackSong(currentSong) || isNavidromePlaybackSong(currentSong)) {
            return;
        }

        const previousState = await loadOnlineLyricsState(currentSong);
        const nextState: OnlineLyricsState = {
            lyricsSource: source,
            importedLyrics: previousState?.importedLyrics ?? null,
            importedLyricsName: previousState?.importedLyricsName ?? null,
            hasOnlineOverride: previousState?.hasOnlineOverride ?? false,
            onlineOverrideLyrics: previousState?.onlineOverrideLyrics ?? null,
            matchedSongId: previousState?.matchedSongId,
            matchedIsPureMusic: previousState?.matchedIsPureMusic,
            matchedLyricsSource: previousState?.matchedLyricsSource,
            matchedLyricsProviderPlatform: previousState?.matchedLyricsProviderPlatform,
        };

        if (source === 'imported' && !nextState.importedLyrics) {
            return;
        }

        try {
            await saveOnlineLyricsState(currentSong, nextState);
            const baseLyrics = await loadBaseOnlineLyrics(currentSong, lyrics);
            const nextLyrics = resolveOnlineLyrics(nextState, baseLyrics);
            const updatedSong = { ...currentSong, onlineLyricsState: nextState };
            setCurrentSong(prev => isSamePlaybackSong(prev, currentSong) ? updatedSong : prev);
            setLyrics(nextLyrics);
            setCurrentLineIndex(-1);
            // The lyrics are set; a song still playing that was left without any may get some from a mod.
            if (isStillPlaying(currentSong)) supplyLyricsAfterEmptyLoad();
            await persistLastPlaybackCache(updatedSong, playQueue);
            setStatusMsg({ type: 'success', text: t('status.lyricsSourceSwitched') || '' });
        } catch (error) {
            console.error('[LibraryLyrics] Failed to switch online lyrics source', error);
            setStatusMsg({ type: 'error', text: 'Failed to save lyrics source' });
        }
    }, [currentSong, loadBaseOnlineLyrics, lyrics, persistLastPlaybackCache, playQueue, setLyrics, t]);

    const handleOnlineLyricMatchComplete = useCallback(async (matchedFor: SongResult) => {
        closeLyricMatchOf(matchedFor);
        if (!currentSong || !isStillPlaying(matchedFor) || isStagePlaybackSong(currentSong) || isLocalPlaybackSong(currentSong) || isNavidromePlaybackSong(currentSong)) {
            return;
        }

        const resolved = await resolveOnlineSongLyricsState(currentSong, lyrics);
        if (!isStillPlaying(matchedFor)) {
            return;
        }
        const updatedSong = {
            ...currentSong,
            onlineLyricsState: resolved.state ?? undefined,
            isPureMusic: resolved.state?.lyricsSource === 'online' && typeof resolved.state.matchedIsPureMusic === 'boolean'
                ? resolved.state.matchedIsPureMusic
                : currentSong.isPureMusic,
        };
        setCurrentSong(prev => isSamePlaybackSong(prev, currentSong) ? updatedSong : prev);
        setLyrics(resolved.lyrics);
        setCurrentLineIndex(-1);
        // Still playing (checked after the wait above); a match to an instrumental leaves no lyrics,
        // and a mod may supply some.
        supplyLyricsAfterEmptyLoad();
        await persistLastPlaybackCache(updatedSong, playQueue);
        setStatusMsg({ type: 'success', text: t('status.matchSuccessful') || 'Match successful' });
    }, [closeLyricMatchOf, currentSong, lyrics, persistLastPlaybackCache, playQueue, resolveOnlineSongLyricsState, setLyrics, t]);

    const handleClearOnlineLyricsState = useCallback(async () => {
        if (!currentSong || isStagePlaybackSong(currentSong) || isLocalPlaybackSong(currentSong) || isNavidromePlaybackSong(currentSong)) {
            return;
        }

        try {
            const key = getOnlineLyricsStateCacheKey(currentSong);
            await removeFromCache(key);

            const resolved = await resolveOnlineSongLyricsState(currentSong, null);
            const updatedSong = {
                ...currentSong,
                onlineLyricsState: undefined,
            };
            setCurrentSong(prev => isSamePlaybackSong(prev, currentSong) ? updatedSong : prev);
            setLyrics(resolved.lyrics);
            setCurrentLineIndex(-1);
            // The lyrics are set; a song still playing that was left without any may get some from a mod.
            if (isStillPlaying(currentSong)) supplyLyricsAfterEmptyLoad();
            await persistLastPlaybackCache(updatedSong, playQueue);
            setStatusMsg({ type: 'success', text: t('status.clearedManualLyrics') || '' });
        } catch (error) {
            console.error('[LibraryLyrics] Failed to clear online lyrics state', error);
            setStatusMsg({ type: 'error', text: t('status.clearFailed') || '' });
        }
    }, [currentSong, persistLastPlaybackCache, playQueue, resolveOnlineSongLyricsState, setLyrics, t]);

    const handleAutoMatchBestLyricForCurrentSong = useCallback(async (): Promise<boolean> => {
        if (!currentSong) {
            setStatusMsg({ type: 'info', text: t('status.noSongPlaying') || '' });
            return false;
        }

        if (isStagePlaybackSong(currentSong)) {
            setStatusMsg({ type: 'info', text: t('status.stageActionUnavailable') || '' });
            return false;
        }

        const settingsLyricSettings = useLyricSettingsStore.getState();
        setStatusMsg({ type: 'info', activity: 'loading', text: t('status.matchingBestLyrics') || '' });

        try {
            if (isLocalPlaybackSong(currentSong)) {
                // 读库里的最新记录：下面整条写回，不能带着 localSongs 里过期的字段（例如刚打的纯音乐标记）。
                const localData = await resolveLatestLocalSongRecord(currentSong);
                if (!localData) return false;
                const catalog = await getLocalLibraryCatalogSnapshot();
                const resolvedMetadata = resolveLocalSongMetadata(localData.id, catalog);
                const matchContext = buildLocalSongLyricMatchContext(localData, {
                    artistNames: resolvedMetadata.artists.map(artist => artist.name),
                    albumName: resolvedMetadata.album?.name,
                });
                const bestMatch = await autoMatchBestLyric(matchContext.title, matchContext.artist, matchContext.durationMs, {
                    album: matchContext.album,
                    preferredSource: settingsLyricSettings.preferredAlternativeLyricSource,
                    metadataCandidate: matchContext.metadataCandidate,
                });

                if (!bestMatch) {
                    setStatusMsg({ type: 'info', text: t('status.bestLyricsNotFound') || '' });
                    return false;
                }
                if ('isPureMusic' in bestMatch) {
                    setStatusMsg({ type: 'info', text: t('status.bestLyricsPureMusic') || '' });
                    return false;
                }

                const updatedLocalSong: LocalSong = {
                    ...localData,
                    matchedLyrics: bestMatch.lyrics,
                    matchedLyricsSongId: bestMatch.id,
                    matchedLyricsSource: bestMatch.source,
                    matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
                    matchedIsPureMusic: false,
                    // 用户主动要了最佳歌词，纯音乐标记随之取消。
                    markedPureMusic: undefined,
                    lyricsSource: 'online',
                };
                await applyMatchedMetadata(localData.id, {}, {
                    lyricsOnly: true,
                    songPatch: updatedLocalSong,
                });
                // 快照的 isPureMusic 跟记录走（标记被清掉了），localSongs 也刷新，匹配窗口才不会还显示已标记。
                const updatedSong = { ...currentSong, isPureMusic: false };
                setCurrentSong(prev => isSamePlaybackSong(prev, currentSong) ? updatedSong : prev);
                setLyrics(bestMatch.lyrics);
                setActiveLocalLyricsSource('online');
                setCurrentLineIndex(-1);
                await loadLocalSongs();
                await persistLastPlaybackCache(updatedSong, playQueue);
                setStatusMsg({ type: 'success', text: t('status.bestLyricsMatched') || '' });
                return true;
            }

            if (isNavidromePlaybackSong(currentSong)) {
                const navidromeSong = resolveNavidromePlaybackCarrier(currentSong);
                if (!navidromeSong) {
                    setStatusMsg({ type: 'error', text: t('status.bestLyricsMatchFailed') || '' });
                    return false;
                }

                const navidromeMetadata = getProviderSongMetadata(navidromeSong);
                const artistName = navidromeMetadata.artists.map(artist => artist.name).filter(Boolean).join(', ');
                const albumName = navidromeMetadata.album.name || '';
                const bestMatch = await autoMatchBestLyric(navidromeSong.name, artistName, navidromeMetadata.durationMs, {
                    album: albumName,
                    preferredSource: settingsLyricSettings.preferredAlternativeLyricSource,
                });

                if (!bestMatch) {
                    setStatusMsg({ type: 'info', text: t('status.bestLyricsNotFound') || '' });
                    return false;
                }
                if ('isPureMusic' in bestMatch) {
                    setStatusMsg({ type: 'info', text: t('status.bestLyricsPureMusic') || '' });
                    return false;
                }

                const matchData: NavidromeMatchData = {
                    matchedLyrics: bestMatch.lyrics,
                    matchedLyricsSource: bestMatch.source,
                    matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
                    lyricsSource: 'online',
                    useOnlineLyrics: true,
                    matchedSongId: bestMatch.source === 'netease' || (bestMatch.source === 'amll' && bestMatch.matchedLyricsProviderPlatform === 'ncm')
                        ? bestMatch.id
                        : undefined,
                    matchedIsPureMusic: false,
                };
                await saveToCache(getNavidromeMatchCacheKey(navidromeSong), matchData);

                const updatedSong = {
                    ...currentSong,
                    matchedLyrics: bestMatch.lyrics,
                    matchedLyricsSource: bestMatch.source,
                    matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
                    matchedIsPureMusic: false,
                    lyricsSource: 'online' as const,
                    useOnlineLyrics: true,
                };
                setCurrentSong(prev => isSamePlaybackSong(prev, currentSong) ? updatedSong : prev);
                setLyrics(bestMatch.lyrics);
                setCurrentLineIndex(-1);
                await persistLastPlaybackCache(updatedSong, playQueue);
                setStatusMsg({ type: 'success', text: t('status.bestLyricsMatched') || '' });
                return true;
            }

            const currentSongMetadata = getProviderSongMetadata(currentSong);
            const artistName = currentSongMetadata.artists.map(artist => artist.name).filter(Boolean).join(', ');
            const albumName = currentSongMetadata.album.name || '';
            const sourceRef = getPlaybackSourceRef(currentSong);
            const ownLyricsResult = await omni.getLyrics(currentSong);
            const ownLyricSource = getPlatformLyricSource(sourceRef.kind === 'online' ? sourceRef.providerId : null);
            const bestMatch = await autoMatchBestLyric(currentSong.name, artistName, currentSongMetadata.durationMs, {
                album: albumName,
                preferredSource: settingsLyricSettings.preferredAlternativeLyricSource,
                keepOwnWordTiming: settingsLyricSettings.keepProviderWordTiming,
                alternateArtist: () => omni.getAlternateArtistName(currentSong),
                searchAlias: () => omni.getLyricSearchAlias(currentSong),
                providerCandidate: ownLyricSource
                    ? { providerId: ownLyricSource.id, song: currentSong, lyricsResult: ownLyricsResult }
                    : undefined,
            });

            if (!bestMatch) {
                setStatusMsg({ type: 'info', text: t('status.bestLyricsNotFound') || '' });
                return false;
            }
            if ('isPureMusic' in bestMatch) {
                setStatusMsg({ type: 'info', text: t('status.bestLyricsPureMusic') });
                return false;
            }

            const previousState = await loadOnlineLyricsState(currentSong);
            const usesOwnProviderLyrics = sourceRef.kind === 'online' && bestMatch.source === sourceRef.providerId;
            const nextState: OnlineLyricsState = {
                lyricsSource: 'online',
                importedLyrics: previousState?.importedLyrics ?? null,
                importedLyricsName: previousState?.importedLyricsName ?? null,
                hasOnlineOverride: !usesOwnProviderLyrics,
                onlineOverrideLyrics: usesOwnProviderLyrics ? null : bestMatch.lyrics,
                matchedSongId: bestMatch.id,
                matchedIsPureMusic: false,
                matchedLyricsSource: bestMatch.source,
                matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
            };
            await saveOnlineLyricsState(currentSong, nextState);

            const updatedSong = { ...currentSong, onlineLyricsState: nextState, isPureMusic: false };
            setCurrentSong(prev => isSamePlaybackSong(prev, currentSong) ? updatedSong : prev);
            setLyrics(bestMatch.lyrics);
            setCurrentLineIndex(-1);
            await persistLastPlaybackCache(updatedSong, playQueue);
            setStatusMsg({ type: 'success', text: t('status.bestLyricsMatched') || '' });
            return true;
        } catch (error) {
            console.error('[CommandPalette] Failed to auto-match best lyric:', error);
            setStatusMsg({ type: 'error', text: t('status.bestLyricsMatchFailed') || '' });
            return false;
        }
    }, [
        currentSong,
        loadLocalSongs,
        persistLastPlaybackCache,
        playQueue,
        resolveLatestLocalSongRecord,
        setLyrics,
        t,
    ]);

    return {
        isLyricMatchOpen,
        openLyricMatch,
        closeLyricMatch,
        loadCurrentSongLyricPreview,
        handleUpdateLocalLyrics,
        handleChangeLyricsSource,
        handleImportOnlineLyrics,
        handleChangeOnlineLyricsSource,
        handleLyricMatchComplete,
        handleLyricMatchPureMusicMarkChanged,
        handleToggleCurrentSongPureMusicMark,
        handleNaviLyricMatchComplete,
        handleOnlineLyricMatchComplete,
        handleClearOnlineLyricsState,
        handleAutoMatchBestLyricForCurrentSong,
    };
}
