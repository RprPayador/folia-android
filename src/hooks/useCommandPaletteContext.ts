import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/config';
import { selectDisplayLyrics, selectDisplayPlayerState, usePlaybackStore } from '../stores/usePlaybackStore';
import { setIsPanelOpen, setPanelTab, useAppViewStore } from '../stores/useAppViewStore';
import { useGridSurfaceStore } from '../stores/useGridSurfaceStore';
import { useLibraryDirectorySurfaceStore } from '../library/core/directory/useLibraryDirectorySurfaceStore';
import { useLibraryArtistSurfaceStore } from '../library/core/artist/useLibraryArtistSurfaceStore';
import { useLibrarySuiteChromeStore } from '../library/core/suite/useLibrarySuiteChromeStore';
import { useShallow } from 'zustand/react/shallow';
import type { CommandPaletteContext } from '../components/command-palette/types';
import {
    buildNavigationCommandContext,
    buildPanelCommandContext,
    buildPlaybackCommandContext,
    buildSharedCommandContext,
    type NavigationCommandContextDeps,
    type PanelCommandContextDeps,
    type PlaybackCommandContextDeps,
    type SharedCommandContextDeps,
} from '../components/app/command-palette-context/buildAppOwnedCommandContext';
import { buildSearchCommandContext, type SearchCommandContextDeps } from '../components/app/command-palette-context/buildSearchCommandContext';
import { buildSettingsCommandContext, type SettingsCommandContextDeps } from '../components/app/command-palette-context/buildSettingsCommandContext';
import { buildVisualizerCommandContext } from '../components/app/command-palette-context/buildVisualizerCommandContext';
import { useAddToPlaylistStore } from '../stores/useAddToPlaylistStore';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import { useAutomixSettingsStore } from '../stores/useAutomixSettingsStore';
import { useDesktopSettingsStore } from '../stores/useDesktopSettingsStore';
import { useLyricSettingsStore } from '../stores/useLyricSettingsStore';
import { usePersonalFmModeStore } from '../stores/usePersonalFmModeStore';
import { useOnlineProviderAccountStore } from '../stores/useOnlineProviderAccountStore';
import { usePlayerChromeSettingsStore } from '../stores/usePlayerChromeSettingsStore';
import { useSleepTimerStore } from '../stores/useSleepTimerStore';
import { useTypographySettingsStore } from '../stores/useTypographySettingsStore';
import { useVisualizerSettingsStore } from '../stores/useVisualizerSettingsStore';
import { useLyricSegmentationStore } from '../stores/useLyricSegmentationStore';
import { useLatticeSettingsStore } from '../stores/useLatticeSettingsStore';
import { useInteractionSettingsStore } from '../stores/useInteractionSettingsStore';
import type { LyricSegmentationActions } from '../components/app/playback/createLyricSegmentationActions';
import { selectNativeHomeTabWithoutSurface } from '../components/app/home/foliumHomePageDismissal';
import { isRecommendationPreferencesOffered } from '../components/recommendationPreferences/useRecommendationPreferencesStore';
import { omni } from '../services/onlineMusic/omni';

// src/hooks/useCommandPaletteContext.ts
// Assembles the command palette's namespaced context.
//
// Split into two entry points:
// - `buildCommandPaletteContextSnapshot`: pure, hook-free snapshot builder reading Zustand stores
//   via `.getState()`, used on demand while the palette is closed (hotkeys, external button gates).
// - `useCommandPaletteContext` / `CommandPaletteContextSubscriber`: mounted only while the palette
//   is open so narrow store subscriptions refresh availability and previews live without re-rendering
//   the closed host or root App.

/** What this hook fills in from stores, i18n and the display selectors. */
const AMBIENT_KEYS = [
    't', 'currentSong', 'lyrics', 'playerState',
    'queue', 'isFmMode', 'isRecommendationPreferencesOffered',
    'selectHomeViewTab', 'setPanelTab', 'setIsPanelOpen',
] as const;

type AmbientKey = (typeof AMBIENT_KEYS)[number];

type CommandPaletteTranslator = (key: string, fallback?: string) => string;

const defaultTranslate: CommandPaletteTranslator = (key, fallback) => i18n.t(key, fallback ?? '');

// The palette's filtered list only needs to change when the answer changes.
const subscribeRecommendationPreferencesAvailability = (onChange: () => void) => {
    const unsubscribeAccount = useOnlineProviderAccountStore.subscribe(onChange);
    const unsubscribeProviders = omni.subscribeProviders(onChange);
    return () => {
        unsubscribeAccount();
        unsubscribeProviders();
    };
};

export type CommandPaletteContextDeps = Omit<
    SharedCommandContextDeps
    & SearchCommandContextDeps
    & PlaybackCommandContextDeps
    & NavigationCommandContextDeps
    & PanelCommandContextDeps
    & SettingsCommandContextDeps,
    AmbientKey
>;

/**
 * Builds a fresh 8-namespace CommandPaletteContext snapshot on demand via Zustand `.getState()`.
 * Contains no React hooks so closed-state hotkeys and external command bridges incur zero subscriptions.
 */
export const buildCommandPaletteContextSnapshot = (
    deps: CommandPaletteContextDeps,
    lyricSegmentationActions: LyricSegmentationActions,
    translate: CommandPaletteTranslator = defaultTranslate,
): CommandPaletteContext => {
    const playback = usePlaybackStore.getState();
    const appView = useAppViewStore.getState();
    const ambient = {
        t: translate,
        currentSong: playback.currentSong,
        lyrics: selectDisplayLyrics(playback),
        playerState: selectDisplayPlayerState(playback),
        queue: playback.playQueue,
        isFmMode: playback.isFmMode,
        isRecommendationPreferencesOffered,
        // 首页 surface 不在时选原生页签：写 homeViewTab，并关掉开着的模组首页页面（见 foliumHomePageDismissal）。
        selectHomeViewTab: selectNativeHomeTabWithoutSurface,
        setPanelTab,
        setIsPanelOpen,
    };
    const fullDeps = { ...deps, ...ambient } as CommandPaletteContextDeps & typeof ambient;
    return {
        shared: buildSharedCommandContext(fullDeps),
        scope: {
            view: appView.view,
            filter: appView.commandFilter,
            grid: useGridSurfaceStore.getState().gridSurface,
            directory: useLibraryDirectorySurfaceStore.getState().directorySurface,
            artist: useLibraryArtistSurfaceStore.getState().artistSurface,
            chrome: useLibrarySuiteChromeStore.getState().chrome,
        },
        search: buildSearchCommandContext(fullDeps),
        playback: buildPlaybackCommandContext(fullDeps),
        navigation: buildNavigationCommandContext(fullDeps),
        panel: buildPanelCommandContext(fullDeps),
        settings: buildSettingsCommandContext(fullDeps),
        visualizer: buildVisualizerCommandContext(lyricSegmentationActions),
    };
};

export const useCommandPaletteContext = (
    deps: CommandPaletteContextDeps,
    lyricSegmentationActions: LyricSegmentationActions,
): CommandPaletteContext => {
    const { t } = useTranslation();
    const currentSong = usePlaybackStore(state => state.currentSong);
    const queue = usePlaybackStore(state => state.playQueue);
    const isFmMode = usePlaybackStore(state => state.isFmMode);
    const queuePaletteKeepOpen = useInteractionSettingsStore(state => state.queuePaletteKeepOpen);
    const visualizerPickerKeepOpen = useInteractionSettingsStore(state => state.visualizerPickerKeepOpen);
    // What is on screen, transitions included: surfaces that publish lyrics (the mod runtime
    // snapshot) must send the rendered ones, not a guess rebuilt from the song's stored state.
    const lyrics = usePlaybackStore(selectDisplayLyrics);
    // The transport the listener can hear, like the main controls, the remote and the taskbar.
    // The raw state goes IDLE for the length of an arm while the outgoing deck is still playing,
    // and the palette read that as "paused": its Play command called toggle, which during a blend
    // pauses - so Play paused - while Pause saw no PLAYING to toggle and did nothing at all. Both
    // commands named the opposite of what they did, for up to half a minute per track.
    const playerState = usePlaybackStore(selectDisplayPlayerState);
    const recommendationPreferencesOffered = useSyncExternalStore(
        subscribeRecommendationPreferencesAvailability,
        isRecommendationPreferencesOffered,
    );
    const translate = useMemo<CommandPaletteTranslator>(
        () => (key: string, fallback?: string) => t(key, fallback ?? ''),
        [t],
    );

    // Narrow subscriptions: these are the store fields the palette displays or gates on.
    const settingsSignals = useTypographySettingsStore(useShallow(state => ({
        subtitleContentMode: state.subtitleContentMode,
    })));
    const chromeSignals = usePlayerChromeSettingsStore(useShallow(state => ({
        transparentPlayerBackground: state.transparentPlayerBackground,
        hidePlayerProgressBar: state.hidePlayerProgressBar,
    })));
    const desktopSignals = useDesktopSettingsStore(useShallow(state => ({
        modSystemEnabled: state.modSystemEnabled,
        wallpaperMode: state.wallpaperMode,
    })));
    const automixSignals = useAutomixSettingsStore(useShallow(state => ({
        automixEnabled: state.automixEnabled,
        transitionMode: state.transitionMode,
        transitionPerformance: state.transitionPerformance,
    })));
    const sleepTimerSignals = useSleepTimerStore(useShallow(state => ({
        sleepTimerEnabled: state.sleepTimerEnabled,
        sleepTimerHours: state.sleepTimerHours,
        sleepTimerMinutes: state.sleepTimerMinutes,
        sleepTimerDeadlineMs: state.sleepTimerDeadlineMs,
    })));
    const latticeSignals = useLatticeSettingsStore(useShallow(state => ({
        latticePosterTintEnabled: state.latticePosterTintEnabled,
        latticePosterTintUseCustomColor: state.latticePosterTintUseCustomColor,
        latticePosterTintColor: state.latticePosterTintColor,
        latticePosterTintIntensity: state.latticePosterTintIntensity,
    })));
    const audioSignals = useAudioSettingsStore(useShallow(state => ({
        volume: state.volume,
        isMuted: state.isMuted,
    })));
    const visualizerSignals = useVisualizerSettingsStore(useShallow(state => ({
        visualizerMode: state.visualizerMode,
        visualizerBackgroundMode: state.visualizerBackgroundMode,
        randomVisualizerModePerSong: state.randomVisualizerModePerSong,
    })));
    // Read through getState() by the builder, so the subscription has to be here or the command
    // would keep the answer it had when the context was last built.
    const canAddCurrentSongToPlaylist = useAddToPlaylistStore(state => state.availability.canAdd);
    const lyricStaffPolicy = useLyricSettingsStore(state => state.lyricStaffPolicy);
    const lyricStaffAbsorbMode = useLyricSettingsStore(state => state.lyricStaffAbsorbMode);
    const personalFmSelection = usePersonalFmModeStore(state => state.selection);
    const personalFmCatalogs = usePersonalFmModeStore(state => state.catalogs);
    const providerFmSelections = usePersonalFmModeStore(state => state.providerSelections);
    // The picker follows the extra radio on air: its choice and catalogue are read at build time too.
    const fmStations = usePersonalFmModeStore(state => state.stations);
    const fmStationCatalogs = usePersonalFmModeStore(state => state.stationCatalogs);
    const fmOnAir = usePlaybackStore(state => state.isFmMode);
    const activeProviderId = useOnlineProviderAccountStore(state => state.activeProviderId);
    // Which surface the palette is opening over; commands that only apply to one of them gate on it.
    const view = useAppViewStore(state => state.view);
    // Whoever currently reads typed characters. Identity only changes when a grid takes or gives up
    // the keyboard, so it does not rebuild the context per keystroke — the query itself never
    // travels through here, the palette's own input holds it.
    const commandFilter = useAppViewStore(state => state.commandFilter);
    // The track grid's own actions. Same shape as the filter above: the handle's identity is stable
    // for as long as one grid owns the screen, and everything that changes per render is read back
    // through its getState, not rebuilt here.
    const gridSurface = useGridSurfaceStore(state => state.gridSurface);
    // The home directory's batch and hidden-view actions, published by GridMap while it is interactive.
    const directorySurface = useLibraryDirectorySurfaceStore(state => state.directorySurface);
    // The artist page's top-song, reload and entity actions, published while it is interactive.
    const artistSurface = useLibraryArtistSurfaceStore(state => state.artistSurface);
    // The library suite whose own chrome (seam, panels…) is on screen, published while it is interactive.
    const suiteChrome = useLibrarySuiteChromeStore(state => state.chrome);
    // Subscribed, not read through getState: the segmentation surface and the panel chip both show
    // whether the current song has a saved split, so the context has to be rebuilt when it changes.
    const lyricSegmentationRecord = useLyricSegmentationStore(state => state.record);

    // Callbacks are reached through a latest-ref because commands invoke them at execute time,
    // never during render; only the *values* drive re-memoisation.
    const depsRef = useRef(deps);
    depsRef.current = deps;

    const stableCallbacks = useMemo(() => {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(depsRef.current)) {
            if (typeof (depsRef.current as Record<string, unknown>)[key] === 'function') {
                out[key] = (...args: unknown[]) => (
                    (depsRef.current as unknown as Record<string, (...a: unknown[]) => unknown>)[key](...args)
                );
            }
        }
        return out;
    }, []);

    const valueDeps = Object.entries(deps)
        .filter(([, value]) => typeof value !== 'function')
        .map(([, value]) => value);

    return useMemo(() => {
        const stableDeps = { ...deps, ...stableCallbacks };
        return buildCommandPaletteContextSnapshot(stableDeps, lyricSegmentationActions, translate);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- value list is derived, shape is fixed
    }, [
        ...valueDeps,
        translate,
        currentSong,
        lyrics,
        playerState,
        queue,
        isFmMode,
        queuePaletteKeepOpen,
        visualizerPickerKeepOpen,
        settingsSignals, chromeSignals, desktopSignals, automixSignals,
        sleepTimerSignals, latticeSignals, audioSignals, visualizerSignals,
        lyricStaffPolicy, lyricStaffAbsorbMode, personalFmSelection, personalFmCatalogs, providerFmSelections, fmStations, fmStationCatalogs, fmOnAir, activeProviderId, view, commandFilter, gridSurface, directorySurface, artistSurface, suiteChrome, canAddCurrentSongToPlaylist,
        recommendationPreferencesOffered,
        lyricSegmentationRecord, lyricSegmentationActions,
    ]);
};

type CommandPaletteContextSubscriberProps = {
    deps: CommandPaletteContextDeps;
    lyricSegmentationActions: LyricSegmentationActions;
    onContextChange: (context: CommandPaletteContext | null) => void;
};

/**
 * Open-only subscription shell: mounts only while the command palette is open and releases
 * every palette-exclusive Zustand subscription as soon as the palette closes.
 */
export const CommandPaletteContextSubscriber = ({
    deps,
    lyricSegmentationActions,
    onContextChange,
}: CommandPaletteContextSubscriberProps) => {
    const context = useCommandPaletteContext(deps, lyricSegmentationActions);
    useLayoutEffect(() => {
        onContextChange(context);
    }, [context, onContextChange]);
    useLayoutEffect(() => () => {
        onContextChange(null);
    }, [onContextChange]);
    return null;
};
