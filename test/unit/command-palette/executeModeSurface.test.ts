import { describe, expect, it, vi } from 'vitest';
import { getAvailableCommandPaletteCommands } from '@/components/command-palette/commandRegistry';
import { executeModeSurface } from '@/components/command-palette/surfaces/executeModeSurface';
import type { CommandSurfaceArgs, CommandSurfaceRenderArgs } from '@/components/command-palette/surfaces/types';
import type { CommandPaletteCommand, CommandPaletteContext } from '@/components/command-palette/types';
import { PlayerState, type SongResult, type Theme } from '@/types';

// test/unit/command-palette/executeModeSurface.test.ts
// 验证解耦 commandRegistry 反向导入后，executeModeSurface 仍按当前 context 实时解析快捷命令。

const createContext = (overrides?: { view?: 'home' | 'player' | 'lattice'; isFmMode?: boolean }): CommandPaletteContext => ({
    scope: { view: overrides?.view ?? 'player', filter: null, grid: null, directory: null, artist: null, chrome: null },
    shared: {
        t: (_key: string, fallback?: string) => fallback ?? '',
        setStatusMsg: vi.fn(),
        currentSong: { id: 1, name: 'Song' } as unknown as SongResult,
        lyrics: null,
        playerState: PlayerState.PAUSED,
    },
    search: {
        currentSearchSourceTab: 'netease',
        localSongs: [],
        localLibraryCatalog: { entities: [], assignments: [] },
        navigateToSearch: vi.fn(),
        submitSearch: vi.fn(async () => true),
        searchHistory: () => [],
    },
    playback: {
        volume: 0.5,
        isMuted: false,
        setVolume: vi.fn(),
        stepVolume: vi.fn(),
        toggleMute: vi.fn(),
        toggleSongLike: vi.fn(),
        isSongLiked: false,
        openAddToPlaylist: vi.fn(),
        canAddCurrentSongToPlaylist: true,
        previewVolume: vi.fn(),
        isFmMode: overrides?.isFmMode ?? false,
        personalFmSelection: { mode: 'DEFAULT' as const, scene: null },
        isPersonalFmModeSupported: true,
        setPersonalFmSelection: vi.fn(),
        isRecommendationPreferencesOffered: () => false,
        togglePlay: vi.fn(),
        toggleLoop: vi.fn(),
        next: vi.fn(),
        prev: vi.fn(),
        queue: [],
        queuePaletteKeepOpen: false,
        setQueuePaletteKeepOpen: vi.fn(),
        playSong: vi.fn(),
        shuffleQueue: vi.fn(),
        clearQueue: vi.fn(),
        applyQueueBatchOperation: vi.fn(() => true),
        removeQueueSong: vi.fn(),
        moveQueueSongToNext: vi.fn(),
        moveQueueSongToEnd: vi.fn(),
        setReplayGainMode: vi.fn(),
        openAudioEqualizer: vi.fn(),
        applyAudioSoundPreset: vi.fn(),
        hasModEqualizerCurve: () => false,
        releaseModEqualizerCurve: vi.fn(),
        runAutoMatchBestLyric: vi.fn(async () => true),
        toggleCurrentSongPureMusicMark: vi.fn(async () => true),
        canToggleCurrentSongPureMusicMark: true,
        isHifiRoute: () => false,
        openHifiSignalPath: vi.fn(),
    },
    navigation: {
        navigateToHome: vi.fn(),
        navigateToPlayer: vi.fn(),
        navigateToLattice: vi.fn(),
        locatePlayingSongOnWall: vi.fn(),
        locatePlayingSong: vi.fn(),
        selectHomeViewTab: vi.fn(),
        toggleBrowserFullscreen: vi.fn(async () => true),
        toggleRemoteControlWindow: vi.fn(async () => true),
        toggleMainWindowAlwaysOnTop: vi.fn(async () => true),
        isWallpaperMode: false,
        isWindowAlwaysOnTopSupported: true,
    },
    panel: {
        setPanelTab: vi.fn(),
        setIsPanelOpen: vi.fn(),
    },
    settings: {
        toggleRememberHomeCardPosition: vi.fn(),
        openSettings: vi.fn(),
        lyricStaffPolicy: 'smart' as const,
        cycleLyricStaffPolicy: vi.fn(),
        lyricStaffAbsorbMode: 'off' as const,
        cycleLyricStaffAbsorbMode: vi.fn(),
        setAppLanguagePreference: vi.fn(async () => undefined),
        toggleTransparentBackground: vi.fn(),
        toggleDaylightMode: vi.fn(),
        toggleBottomSubtitleOverlay: vi.fn(),
        subtitleContentMode: 'translation',
        cycleSubtitleContentMode: vi.fn(),
        toggleSubtitleOverlayBackground: vi.fn(),
        playbackEntryView: 'player' as const,
        setPlaybackEntryView: vi.fn(),
        librarySuiteOptions: vi.fn(() => []),
        activeLibrarySuite: vi.fn(() => 'grid'),
        canChooseLibrarySuite: vi.fn(() => true),
        chooseLibrarySuite: vi.fn(),
        isLibraryWallLookAvailable: vi.fn(() => false),
        isGridLibraryActive: vi.fn(() => true),
        canUseGridViewSquareCards: vi.fn(() => true),
        canAutoScanLocalLibrary: vi.fn(() => false),
        canReportPlayback: vi.fn(() => false),
        canUseStemMixer: vi.fn(() => false),
        isHifiSupported: () => false,
        isHifiEnabled: () => false,
        isHifiVolumeConfirmed: () => false,
        canRedetectHifiRuntime: () => false,
        canInstallHifiRuntime: () => false,
        gpuPreference: () => 'auto',
        libraryWallLook: vi.fn(() => 'partial' as const),
        setLibraryWallLook: vi.fn(),
        cycleLibraryWallLook: vi.fn(),
        libraryWallBackdropScale: vi.fn(() => 1),
        setLibraryWallBackdropScale: vi.fn(),
        libraryWallBackdropBlur: vi.fn(() => 0),
        setLibraryWallBackdropBlur: vi.fn(),
        libraryWallBackdropOverlay: vi.fn(() => 0),
        setLibraryWallBackdropOverlay: vi.fn(),
        libraryWallWindowCount: vi.fn(() => 1),
        stepLibraryWallWindowCount: vi.fn(),
        isLatticePosterTintAvailable: vi.fn(() => false),
        themeGenerationSource: 'cover' as const,
        setThemeGenerationSource: vi.fn(),
        canUseTransitionPerformance: () => false,
        generateThemeForCurrentSong: vi.fn(async () => true),
        openQuickThemeEditor: vi.fn(),
        toggleSmartBeat: vi.fn(),
        copyObsCss: vi.fn(async () => true),
        toggleDesktopWallpaperMode: vi.fn(async () => true),
        toggleDesktopLyricApi: vi.fn(async () => true),
        togglePreventSleepDuringPlayback: vi.fn(),
        toggleBackgroundThrottling: vi.fn(),
        setDesktopZoomFactor: vi.fn(async () => true),
        stepDesktopZoomFactor: vi.fn(async () => true),
        resetDesktopZoomFactor: vi.fn(async () => true),
        syncNow: vi.fn(async () => true),
        canSyncNow: false,
        isLyricSegmentationAvailable: () => false,
        openLyricExport: vi.fn(),
        openScratchpad: vi.fn(),
        openSongNote: vi.fn(),
        openSongNoteTag: vi.fn(),
        canOpenSongNote: false,
        openMods: vi.fn(),
        openModStore: vi.fn(),
        setVisualizerMode: vi.fn(),
        toggleRandomVisualizerModePerSong: vi.fn(),
        toggleGlowBlurQuantize: vi.fn(),
        setVisualizerBackgroundMode: vi.fn(),
        setMonetBackgroundVariant: vi.fn(),
        setLatentFluidEnabled: vi.fn(),
        openSceneSettings: vi.fn(),
        applyScenePreset: vi.fn(),
        canApplyScenePreset: false,
        toggleReduceMotion: vi.fn(),
    },
    visualizer: {
        visualizerMode: 'classic',
        visualizerBackgroundMode: 'latent',
        setVisualizerMode: vi.fn(),
        visualizerPickerKeepOpen: false,
        setVisualizerPickerKeepOpen: vi.fn(),
        toggleRandomVisualizerModePerSong: vi.fn(),
        toggleGlowBlurQuantize: vi.fn(),
        setVisualizerBackgroundMode: vi.fn(),
        setMonetBackgroundTuning: vi.fn(),
        setLatentBackgroundTuning: vi.fn(),
        cycleNebbiaBehind: vi.fn(() => 'aquarium' as const),
        cycleNebbiaGlass: vi.fn(() => 'dew' as const),
        toggleVideoLayer: vi.fn(),
        setSmartBeatMode: vi.fn(),
        toggleSmartBeat: vi.fn(),
        pickVideoLayerFile: vi.fn(async () => null),
        usesWordSegmentation: true,
        lyricSegmentation: {
            record: null,
            isAiAvailable: true,
            save: vi.fn(async () => undefined),
            reset: vi.fn(async () => undefined),
        },
    },
} as unknown as CommandPaletteContext);

const createArgs = (
    context: CommandPaletteContext,
    query: string,
    overrides: Partial<CommandSurfaceArgs> = {},
): CommandSurfaceArgs => ({
    context,
    query,
    setQuery: vi.fn(),
    matches: [],
    activeIndex: 0,
    setActiveIndex: vi.fn(),
    isExecuting: false,
    executeMatch: vi.fn(async () => true),
    executeCommand: vi.fn(async () => true),
    close: vi.fn(),
    ...overrides,
});

const createRenderArgs = (
    context: CommandPaletteContext,
    query: string,
): CommandSurfaceRenderArgs => ({
    ...createArgs(context, query),
    isDaylight: false,
    theme: {} as Theme,
});

describe('executeModeSurface', () => {
    it('resolves exact shortcut on query change and submit using live available commands', async () => {
        const context = createContext({ view: 'player' });
        const nextCommand = getAvailableCommandPaletteCommands(context).find(
            command => command.executeShortcut === 'n',
        );
        expect(nextCommand).toBeDefined();

        const executeCommand = vi.fn(async () => true);
        const queryResult = await executeModeSurface.onQueryChange?.(createArgs(context, 'n', { executeCommand }));
        expect(queryResult).toBe(true);
        expect(executeCommand).toHaveBeenCalledWith(nextCommand);

        const partialResult = await executeModeSurface.onQueryChange?.(createArgs(context, '', { executeCommand }));
        expect(partialResult).toBeNull();

        executeCommand.mockClear();
        const submitResult = await executeModeSurface.onSubmit?.(createArgs(context, 'n', { executeCommand }));
        expect(submitResult).toBe(true);
        expect(executeCommand).toHaveBeenCalledWith(nextCommand);

        const invalidSubmit = await executeModeSurface.onSubmit?.(createArgs(context, 'zzzz', { executeCommand }));
        expect(invalidSubmit).toBe(false);
    });

    it('re-evaluates shortcut availability dynamically for each context', async () => {
        const executeCommand = vi.fn(async () => true);
        const playerProps = executeModeSurface.mapProps?.(createRenderArgs(createContext({ view: 'player' }), '')) as {
            isInvalid: boolean;
            candidates: CommandPaletteCommand[];
        };
        const latticeProps = executeModeSurface.mapProps?.(createRenderArgs(createContext({ view: 'lattice' }), '')) as {
            isInvalid: boolean;
            candidates: CommandPaletteCommand[];
        };

        expect(playerProps.isInvalid).toBe(false);
        expect(playerProps.candidates.length).toBeGreaterThan(0);
        expect(latticeProps.candidates.some(item => item.executeShortcut === 'c' && item.id === 'lattice-focus-current')).toBe(true);
        expect(playerProps.candidates.some(item => item.id === 'lattice-focus-current')).toBe(false);

        const invalidProps = executeModeSurface.mapProps?.(createRenderArgs(createContext({ view: 'player' }), 'zzzz')) as {
            isInvalid: boolean;
            candidates: unknown[];
        };
        expect(invalidProps.isInvalid).toBe(true);
        expect(invalidProps.candidates).toEqual([]);

        // 在 lattice 视图下按 c 应实时命中 lattice-focus-current。
        const latticeResult = await executeModeSurface.onQueryChange?.(
            createArgs(createContext({ view: 'lattice' }), 'c', { executeCommand }),
        );
        expect(latticeResult).toBe(true);
        expect(executeCommand).toHaveBeenCalledWith(expect.objectContaining({ id: 'lattice-focus-current' }));
    });

    it('clears a non-empty buffer on escape before closing', () => {
        const context = createContext({ view: 'player' });
        const setQuery = vi.fn();

        expect(executeModeSurface.onEscape?.(createArgs(context, 'q', { setQuery }))).toBe(true);
        expect(setQuery).toHaveBeenCalledWith('');

        expect(executeModeSurface.onEscape?.(createArgs(context, '', { setQuery }))).toBe(false);
    });
});
