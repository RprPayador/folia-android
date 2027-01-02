// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type CappellaAvatarImage, type CappellaEmojiImage, type MonetBackgroundImage, type MonetPortraitImage, type SongResult, type TemperaLayerImage, type Theme } from '@/types';
import type { ObsBrowserSourceAudio, ObsBrowserSourceClock, ObsBrowserSourceConfig, ObsBrowserSourceStatus } from '@/types/obsBrowserSource';
import { audioBands, audioPower, currentTime } from '@/stores/motionSignals';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useStageSettingsStore } from '@/stores/useStageSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { useVisualizerAssetStore } from '@/stores/useVisualizerAssetStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import { stubElectronBridge } from '../helpers/electronBridge';

// test/unit/hooks/useObsBrowserSourcePublisher.test.ts
// 真实挂载 useObsBrowserSourcePublisher 的确定性行为单测：覆盖状态订阅、启用门控下的 Blob 封面内联、
// 自定义图片与 IndexedDB Tempera 图层异步内联及 URL.revokeObjectURL 释放、配置去重与失败回滚、
// HiFi/AutoMix 显示音频源与 previewClipStartMsOfAudioSource 计算、250ms 时钟与 50ms 频谱推送及清理，
// 以及 0.35s 跳转阈值与 80ms 最小节流间隔。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockResolveCoverUrl = vi.fn<(url: string | null) => Promise<string | null>>(async (url) => (
    url ? `data:image/png;base64,inlined:${url}` : null
));
const mockResolveImageAsset = vi.fn(async <T extends { url: string }>(asset: T) => ({
    ...asset,
    url: `data:image/png;base64,asset:${asset.url}`,
}));
const mockResolveImageAssets = vi.fn(async <T extends { url: string }>(assets: T[]) => (
    assets.map((asset) => ({ ...asset, url: `data:image/png;base64,list:${asset.url}` }))
));

vi.mock('@/utils/obsBrowserSource', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        resolveObsBrowserSourceCoverUrl: (url: string | null) => mockResolveCoverUrl(url),
        resolveObsBrowserSourceImageAsset: <T extends { url: string }>(asset: T) => mockResolveImageAsset(asset),
        resolveObsBrowserSourceImageAssets: <T extends { url: string }>(assets: T[]) => mockResolveImageAssets(assets),
    };
});

const mockLoadTemperaLayerImageBlobs = vi.fn<(pool: TemperaLayerImage[]) => Promise<Map<string, Blob>>>(
    async () => new Map(),
);
vi.mock('@/services/temperaLayerImages', () => ({
    loadTemperaLayerImageBlobs: (pool: TemperaLayerImage[]) => mockLoadTemperaLayerImageBlobs(pool),
}));

const mockGetObservedMedia = vi.fn((fallback: HTMLAudioElement | null) => fallback);
vi.mock('@/services/hifi/hifiMediaShim', () => ({
    getObservedMedia: (fallback: HTMLAudioElement | null) => mockGetObservedMedia(fallback),
}));

const mockPreviewClipStartMs = vi.fn<(src: string) => number>(() => 0);
vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        previewClipStartMsOfAudioSource: (src: string) => mockPreviewClipStartMs(src),
    },
}));

let mockTemperaLayerImages: TemperaLayerImage[] | undefined;
let mockBackgroundCustomImage: MonetBackgroundImage | null = null;

vi.mock('@/components/visualizer/useVisualizerTunings', () => ({
    useVisualizerTunings: () => ({
        tempera: { layerImages: mockTemperaLayerImages },
    }),
}));

vi.mock('@/components/visualizer/useVisualizerBackgroundConfig', () => ({
    useVisualizerBackgroundConfig: () => ({
        mode: 'cover',
        opacity: 1,
        customImage: mockBackgroundCustomImage,
    }),
}));

vi.mock('react-i18next', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { resolvedLanguage: 'zh-CN', language: 'zh-CN' },
    }),
}));

const { useObsBrowserSourcePublisher } = await import('@/hooks/useObsBrowserSourcePublisher');

const SAMPLE_THEME: Theme = {
    name: 'Test Theme',
    backgroundColor: '#000000',
    primaryColor: '#ffffff',
    accentColor: '#ff0066',
    secondaryColor: '#cccccc',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const makeSong = (id: string): SongResult => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: 'a1', name: 'Artist A' }],
    album: { id: 'al1', name: 'Album A' },
    durationMs: 200_000,
});

const createFakeAudio = (src: string): HTMLAudioElement => {
    const audio = document.createElement('audio');
    Object.defineProperty(audio, 'currentSrc', {
        configurable: true,
        get: () => src,
    });
    document.body.appendChild(audio);
    return audio;
};

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
};

type HookSnapshot = ReturnType<typeof useObsBrowserSourcePublisher>;

type HarnessProps = {
    isElectronWindow?: boolean;
    audioRef: React.RefObject<HTMLAudioElement | null>;
    getDisplayAudioElement?: () => HTMLAudioElement | null;
    coverUrl?: string | null;
    offsetMs?: number;
    hideTranslationSubtitle?: boolean;
    seed?: string | number;
    onSnapshot: (snapshot: HookSnapshot) => void;
};

const ObsHarness: React.FC<HarnessProps> = ({
    isElectronWindow = true,
    audioRef,
    getDisplayAudioElement,
    coverUrl = 'https://cdn.example/cover.jpg',
    offsetMs = 0,
    hideTranslationSubtitle = false,
    seed = 'seed-1',
    onSnapshot,
}) => {
    const result = useObsBrowserSourcePublisher({
        isElectronWindow,
        audioRef,
        getDisplayAudioElement,
        stageSource: null,
        coverUrl,
        offsetMs,
        theme: SAMPLE_THEME,
        hideTranslationSubtitle,
        seed,
    });
    onSnapshot(result);
    return null;
};

describe('useObsBrowserSourcePublisher', () => {
    let container: HTMLDivElement;
    let root: Root;
    let audio: HTMLAudioElement;
    let audioRef: React.MutableRefObject<HTMLAudioElement | null>;
    let restoreBridge: () => void;
    let latestSnapshot: HookSnapshot | null = null;
    let statusChangedHandler: ((status: ObsBrowserSourceStatus) => void) | null = null;
    let unsubscribeStatusSpy: ReturnType<typeof vi.fn>;
    let getStatusMock: ReturnType<typeof vi.fn<() => Promise<ObsBrowserSourceStatus>>>;
    let publishConfigMock: ReturnType<typeof vi.fn<(config: ObsBrowserSourceConfig) => Promise<void>>>;
    let publishClockMock: ReturnType<typeof vi.fn<(clock: ObsBrowserSourceClock) => Promise<void>>>;
    let publishAudioMock: ReturnType<typeof vi.fn<(audio: ObsBrowserSourceAudio) => Promise<void>>>;

    const initialPlayback = usePlaybackStore.getState();
    const initialTheme = useThemeSettingsStore.getState();
    const initialChrome = usePlayerChromeSettingsStore.getState();
    const initialVisualizer = useVisualizerSettingsStore.getState();
    const initialAssets = useVisualizerAssetStore.getState();
    const initialStage = useStageSettingsStore.getState();

    const mount = (overrides: Partial<HarnessProps> = {}) => {
        act(() => {
            root.render(React.createElement(ObsHarness, {
                audioRef,
                onSnapshot: (snap) => { latestSnapshot = snap; },
                ...overrides,
            }));
        });
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
        vi.clearAllMocks();

        mockTemperaLayerImages = undefined;
        mockBackgroundCustomImage = null;
        mockPreviewClipStartMs.mockReturnValue(0);
        mockGetObservedMedia.mockImplementation((fallback) => fallback);
        mockResolveCoverUrl.mockImplementation(async (url) => (
            url ? `data:image/png;base64,inlined:${url}` : null
        ));
        mockResolveImageAsset.mockImplementation(async (asset) => ({
            ...asset,
            url: `data:image/png;base64,asset:${asset.url}`,
        }));
        mockResolveImageAssets.mockImplementation(async (assets) => (
            assets.map((asset) => ({ ...asset, url: `data:image/png;base64,list:${asset.url}` }))
        ));
        mockLoadTemperaLayerImageBlobs.mockResolvedValue(new Map());

        statusChangedHandler = null;
        unsubscribeStatusSpy = vi.fn();
        getStatusMock = vi.fn(async () => ({
            enabled: false,
            port: 0,
            token: null,
            url: null,
            clientCount: 0,
        }));
        publishConfigMock = vi.fn(async () => {});
        publishClockMock = vi.fn(async () => {});
        publishAudioMock = vi.fn(async () => {});

        restoreBridge = stubElectronBridge({
            getObsBrowserSourceStatus: getStatusMock,
            onObsBrowserSourceStatusChanged: vi.fn((cb: (status: ObsBrowserSourceStatus) => void) => {
                statusChangedHandler = cb;
                return unsubscribeStatusSpy;
            }),
            publishObsBrowserSourceConfig: publishConfigMock,
            publishObsBrowserSourceClock: publishClockMock,
            publishObsBrowserSourceAudio: publishAudioMock,
        });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        audio = createFakeAudio('https://cdn.example/main.mp3');
        audioRef = { current: audio };
        latestSnapshot = null;

        currentTime.set(0);
        audioPower.set(0);
        audioBands.bass.set(0);
        audioBands.lowMid.set(0);
        audioBands.mid.set(0);
        audioBands.vocal.set(0);
        audioBands.treble.set(0);
        audioBands.spectrum?.set(new Uint8Array(0));

        usePlaybackStore.setState({
            activePlaybackContext: 'main',
            playbackRoute: 'web',
            currentSong: makeSong('obs-1'),
            lyrics: null,
            duration: 200,
            playerState: PlayerState.PLAYING,
            transitionDisplay: null,
        });
        useThemeSettingsStore.setState({ isDaylight: false, staticMode: false });
        usePlayerChromeSettingsStore.setState({
            transparentPlayerBackground: false,
            enablePlayerPageNativeBlur: false,
        });
        useVisualizerAssetStore.setState({
            cappellaCustomEmojiImages: [],
            cappellaCustomAvatarImages: [],
            monetPortraitImage: null,
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        audio.remove();
        restoreBridge();
        currentTime.set(0);
        audioPower.set(0);
        audioBands.bass.set(0);
        audioBands.lowMid.set(0);
        audioBands.mid.set(0);
        audioBands.vocal.set(0);
        audioBands.treble.set(0);
        audioBands.spectrum?.set(new Uint8Array(0));
        usePlaybackStore.setState({
            activePlaybackContext: initialPlayback.activePlaybackContext,
            playbackRoute: initialPlayback.playbackRoute,
            currentSong: initialPlayback.currentSong,
            lyrics: initialPlayback.lyrics,
            duration: initialPlayback.duration,
            playerState: initialPlayback.playerState,
            transitionDisplay: initialPlayback.transitionDisplay,
        });
        useThemeSettingsStore.setState({
            isDaylight: initialTheme.isDaylight,
            staticMode: initialTheme.staticMode,
        });
        usePlayerChromeSettingsStore.setState({
            transparentPlayerBackground: initialChrome.transparentPlayerBackground,
            enablePlayerPageNativeBlur: initialChrome.enablePlayerPageNativeBlur,
        });
        useVisualizerSettingsStore.setState({
            visualizerMode: initialVisualizer.visualizerMode,
            visualizerOpacity: initialVisualizer.visualizerOpacity,
        });
        useVisualizerAssetStore.setState({
            cappellaCustomEmojiImages: initialAssets.cappellaCustomEmojiImages,
            cappellaCustomAvatarImages: initialAssets.cappellaCustomAvatarImages,
            monetPortraitImage: initialAssets.monetPortraitImage,
        });
        useStageSettingsStore.setState({
            stageTrackPillInObs: initialStage.stageTrackPillInObs,
        });
        vi.useRealTimers();
    });

    it('subscribes to OBS status, derives isObsBrowserSourceRendering, and cleans up on unmount', async () => {
        getStatusMock.mockResolvedValueOnce({
            enabled: true,
            port: 3737,
            token: 'tok',
            url: 'http://127.0.0.1:3737',
            clientCount: 0,
        });

        mount();
        await flushMicrotasks();

        expect(getStatusMock).toHaveBeenCalledTimes(1);
        expect(latestSnapshot?.obsBrowserSourceStatus.enabled).toBe(true);
        expect(latestSnapshot?.isObsBrowserSourceRendering).toBe(false);

        // Client connects -> rendering becomes true
        act(() => {
            statusChangedHandler?.({
                enabled: true,
                port: 3737,
                token: 'tok',
                url: 'http://127.0.0.1:3737',
                clientCount: 2,
            });
        });
        expect(latestSnapshot?.isObsBrowserSourceRendering).toBe(true);

        // Unmount unsubscribes status listener
        act(() => {
            root.unmount();
        });
        expect(unsubscribeStatusSpy).toHaveBeenCalledTimes(1);
    });

    it('inlines blob covers only when enabled, cancels late resolutions on unmount, and warns on failure', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        mount({ coverUrl: 'blob:http://localhost/cover-1' });
        await flushMicrotasks();

        // Disabled -> must not inline blob cover
        expect(mockResolveCoverUrl).not.toHaveBeenCalled();

        // Enable OBS -> inlines blob cover and publishes inlined data URL
        let resolveCover!: (url: string | null) => void;
        mockResolveCoverUrl.mockImplementationOnce(() => new Promise<string | null>((resolve) => {
            resolveCover = resolve;
        }));
        act(() => {
            statusChangedHandler?.({ enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1 });
        });
        expect(mockResolveCoverUrl).toHaveBeenCalledWith('blob:http://localhost/cover-1');

        resolveCover('data:image/png;base64,blob-ok');
        await flushMicrotasks();
        const lastPublished = publishConfigMock.mock.calls.at(-1)?.[0];
        expect(lastPublished?.coverUrl).toBe('data:image/png;base64,blob-ok');

        // Failure case warns without throwing
        mockResolveCoverUrl.mockRejectedValueOnce(new Error('blob read error'));
        mount({ coverUrl: 'blob:http://localhost/cover-bad' });
        await flushMicrotasks();
        expect(warnSpy).toHaveBeenCalledWith('[OBS] Failed to resolve blob cover for browser source', expect.any(Error));

        // Unmount cancels pending blob resolution
        let resolveLate!: (url: string | null) => void;
        mockResolveCoverUrl.mockImplementationOnce(() => new Promise<string | null>((resolve) => {
            resolveLate = resolve;
        }));
        mount({ coverUrl: 'blob:http://localhost/cover-late' });
        act(() => {
            root.unmount();
        });
        resolveLate('data:image/png;base64,too-late');
        await flushMicrotasks();

        warnSpy.mockRestore();
    });

    it('inlines custom images and Tempera IndexedDB blobs, revokes object URLs, and falls back to empty on error', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tempera-1');
        const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

        const emoji: CappellaEmojiImage[] = [{ id: 'e1', name: 'e1', url: 'blob:e1' } as CappellaEmojiImage];
        const avatar: CappellaAvatarImage[] = [{ id: 'a1', name: 'a1', url: 'blob:a1' } as CappellaAvatarImage];
        const bgImg = { id: 'bg1', name: 'bg1', url: 'blob:bg1' } as unknown as MonetBackgroundImage;
        const portrait = { id: 'p1', name: 'p1', url: 'blob:p1' } as unknown as MonetPortraitImage;
        const temperaPool: TemperaLayerImage[] = [{ id: 't1', name: 'layer-1' } as TemperaLayerImage];

        mockBackgroundCustomImage = bgImg;
        mockTemperaLayerImages = temperaPool;
        mockLoadTemperaLayerImageBlobs.mockResolvedValueOnce(new Map([['t1', new Blob(['img'])]]));

        useVisualizerAssetStore.setState({
            cappellaCustomEmojiImages: emoji,
            cappellaCustomAvatarImages: avatar,
            monetPortraitImage: portrait,
        });
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });

        mount();
        await flushMicrotasks();

        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
        expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:tempera-1');
        const published = publishConfigMock.mock.calls.at(-1)?.[0];
        expect(published?.temperaLayerImageAssets).toEqual([
            { id: 't1', name: 'layer-1', url: 'data:image/png;base64,inlined:blob:tempera-1' },
        ]);
        expect(published?.cappellaCustomEmojiImages).toEqual([
            { id: 'e1', name: 'e1', url: 'data:image/png;base64,list:blob:e1' },
        ]);
        expect(published?.monetPortraitImage).toEqual({
            id: 'p1', name: 'p1', url: 'data:image/png;base64,asset:blob:p1',
        });

        // Error fallback resets custom images to empty/null
        mockLoadTemperaLayerImageBlobs.mockRejectedValueOnce(new Error('idb failed'));
        mockTemperaLayerImages = [{ id: 't2', name: 'layer-2' } as TemperaLayerImage];
        mount({ seed: 'seed-2' });
        await flushMicrotasks();

        expect(warnSpy).toHaveBeenCalledWith('[OBS] Failed to resolve custom images for browser source', expect.any(Error));
        const fallbackPublished = publishConfigMock.mock.calls.at(-1)?.[0];
        expect(fallbackPublished?.temperaLayerImageAssets).toEqual([]);
        expect(fallbackPublished?.monetPortraitImage).toBeNull();

        createObjectUrlSpy.mockRestore();
        revokeObjectUrlSpy.mockRestore();
        warnSpy.mockRestore();
    });

    it('deduplicates identical config publications, rolls back on failure for retry, and resets when disabled', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });

        mount({ seed: 'same-seed' });
        await flushMicrotasks();
        const countAfterInitial = publishConfigMock.mock.calls.length;
        expect(countAfterInitial).toBeGreaterThanOrEqual(1);

        // Re-rendering with identical visual config must not republish
        mount({ seed: 'same-seed' });
        await flushMicrotasks();
        expect(publishConfigMock).toHaveBeenCalledTimes(countAfterInitial);

        // Reject next publication -> tracker rolls back so re-rendering retries same config
        publishConfigMock.mockRejectedValueOnce(new Error('ipc busy'));
        mount({ seed: 'retry-seed' });
        await flushMicrotasks();
        const countAfterFailure = publishConfigMock.mock.calls.length;
        expect(warnSpy).toHaveBeenCalledWith('[OBS] Failed to publish browser source config', expect.any(Error));

        // Re-trigger effect with updatedAt change (disable -> enable or new config memo)
        // Changing offsetMs doesn't change config, so flip enabled false -> true to verify tracker.reset()
        act(() => {
            statusChangedHandler?.({ enabled: false, port: 0, token: null, url: null, clientCount: 0 });
        });
        await flushMicrotasks();
        act(() => {
            statusChangedHandler?.({ enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1 });
        });
        await flushMicrotasks();
        expect(publishConfigMock.mock.calls.length).toBeGreaterThan(countAfterFailure);

        warnSpy.mockRestore();
    });

    it('uses display audio element via getObservedMedia and applies previewClipStartMs only in main context', async () => {
        const displayDeck = createFakeAudio('https://cdn.example/outgoing-preview.mp3');
        mockPreviewClipStartMs.mockImplementation((src) => (src.includes('outgoing-preview') ? 15_000 : 0));
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });

        currentTime.set(10);
        mount({ getDisplayAudioElement: () => displayDeck, offsetMs: 200 });
        await flushMicrotasks();

        expect(mockGetObservedMedia).toHaveBeenCalledWith(displayDeck);
        expect(mockPreviewClipStartMs).toHaveBeenCalledWith('https://cdn.example/outgoing-preview.mp3');
        // lyricOffsetMs = 200 - 15000 = -14800
        const mainClock = publishClockMock.mock.calls.at(-1)?.[0];
        expect(mainClock?.lyricOffsetMs).toBe(-14800);

        // Stage context does not apply preview clip offset
        mockPreviewClipStartMs.mockClear();
        act(() => {
            usePlaybackStore.setState({ activePlaybackContext: 'stage' });
        });
        await flushMicrotasks();
        expect(mockPreviewClipStartMs).not.toHaveBeenCalled();
        const stageClock = publishClockMock.mock.calls.at(-1)?.[0];
        expect(stageClock?.lyricOffsetMs).toBe(200);

        displayDeck.remove();
    });

    it('publishes clock every 250ms and audio spectrum every 50ms while rendering, and stops on client disconnect/unmount', async () => {
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });

        audioPower.set(0.6);
        audioBands.bass.set(0.7);
        audioBands.spectrum?.set(new Uint8Array([10, 20, 30, 40]));

        mount();
        await flushMicrotasks();

        // Immediate publish on mount
        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock.mock.calls[0][0].audioPower).toBe(0.6);
        expect(publishAudioMock.mock.calls[0][0].bands.bass).toBe(0.7);

        // Advance 250ms -> +1 clock, +5 audio
        await act(async () => {
            await vi.advanceTimersByTimeAsync(250);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(2);
        expect(publishAudioMock).toHaveBeenCalledTimes(6);

        // Client disconnects -> intervals stop
        act(() => {
            statusChangedHandler?.({ enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 0 });
        });
        const clocksAtDisconnect = publishClockMock.mock.calls.length;
        const audioAtDisconnect = publishAudioMock.mock.calls.length;

        await act(async () => {
            await vi.advanceTimersByTimeAsync(500);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(clocksAtDisconnect);
        expect(publishAudioMock).toHaveBeenCalledTimes(audioAtDisconnect);
    });

    it('enforces 0.35s seek jump threshold and 80ms minimum throttle interval on currentTime changes', async () => {
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });
        usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        currentTime.set(10);

        mount();
        await flushMicrotasks();
        expect(publishClockMock).toHaveBeenCalledTimes(1);

        // Jump >= 0.35s within 50ms (< 80ms min interval) -> throttled
        vi.advanceTimersByTime(50);
        act(() => {
            currentTime.set(12);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(1);

        // Advance to 90ms (>= 80ms): small change (< 0.35s from lastPublished 10s) -> ignored
        vi.advanceTimersByTime(40);
        act(() => {
            currentTime.set(10.2);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(1);

        // Jump >= 0.35s at >= 80ms -> publishes immediately
        act(() => {
            currentTime.set(15);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(2);
        expect(publishClockMock.mock.calls[1][0].currentTime).toBe(15);
    });

    it('skips custom image and Tempera IndexedDB reads while OBS is disabled, resolves on enable, and releases on disable', async () => {
        const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tempera-gated');
        const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

        const emoji: CappellaEmojiImage[] = [{ id: 'e1', name: 'e1', url: 'blob:e1' } as CappellaEmojiImage];
        const avatar: CappellaAvatarImage[] = [{ id: 'a1', name: 'a1', url: 'blob:a1' } as CappellaAvatarImage];
        const bgImg = { id: 'bg1', name: 'bg1', url: 'blob:bg1' } as unknown as MonetBackgroundImage;
        const portrait = { id: 'p1', name: 'p1', url: 'blob:p1' } as unknown as MonetPortraitImage;
        const temperaPool: TemperaLayerImage[] = [{ id: 't1', name: 'layer-1' } as TemperaLayerImage];

        mockBackgroundCustomImage = bgImg;
        mockTemperaLayerImages = temperaPool;
        mockLoadTemperaLayerImageBlobs.mockResolvedValue(new Map([['t1', new Blob(['img'])]]));

        useVisualizerAssetStore.setState({
            cappellaCustomEmojiImages: emoji,
            cappellaCustomAvatarImages: avatar,
            monetPortraitImage: portrait,
        });

        let renderCount = 0;
        mount({
            onSnapshot: (snap) => {
                latestSnapshot = snap;
                renderCount += 1;
            },
        });
        await flushMicrotasks();

        // Disabled on mount: no IndexedDB reads, no image inlining, no redundant state-driven renders
        expect(mockLoadTemperaLayerImageBlobs).not.toHaveBeenCalled();
        expect(mockResolveImageAssets).not.toHaveBeenCalled();
        expect(mockResolveImageAsset).not.toHaveBeenCalled();
        expect(renderCount).toBe(2);

        // Enable OBS -> resolves and publishes custom images & Tempera assets
        act(() => {
            statusChangedHandler?.({ enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1 });
        });
        await flushMicrotasks();

        expect(mockLoadTemperaLayerImageBlobs).toHaveBeenCalledTimes(1);
        expect(mockResolveImageAssets).toHaveBeenCalledTimes(2);
        expect(mockResolveImageAsset).toHaveBeenCalledTimes(2);
        const enabledConfig = publishConfigMock.mock.calls.at(-1)?.[0];
        expect(enabledConfig?.temperaLayerImageAssets).toEqual([
            { id: 't1', name: 'layer-1', url: 'data:image/png;base64,inlined:blob:tempera-gated' },
        ]);
        expect(enabledConfig?.cappellaCustomEmojiImages).toEqual([
            { id: 'e1', name: 'e1', url: 'data:image/png;base64,list:blob:e1' },
        ]);
        expect(enabledConfig?.monetPortraitImage).toEqual({
            id: 'p1', name: 'p1', url: 'data:image/png;base64,asset:blob:p1',
        });

        // Disable OBS -> releases inlined custom images from state
        act(() => {
            statusChangedHandler?.({ enabled: false, port: 0, token: null, url: null, clientCount: 0 });
        });
        await flushMicrotasks();

        // Re-enable OBS while asset resolution is still pending: immediate config publish must be empty
        // (proving obsCustomImages was reset on disable rather than retaining stale Base64 data URLs)
        const temperaResolvers: ((value: Map<string, Blob>) => void)[] = [];
        mockLoadTemperaLayerImageBlobs.mockImplementationOnce(() => new Promise<Map<string, Blob>>((resolve) => {
            temperaResolvers.push(resolve);
        }));
        publishConfigMock.mockClear();

        act(() => {
            statusChangedHandler?.({ enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1 });
        });
        const immediateReenableConfig = publishConfigMock.mock.calls[0]?.[0];
        expect(immediateReenableConfig?.temperaLayerImageAssets).toEqual([]);
        expect(immediateReenableConfig?.cappellaCustomEmojiImages).toEqual([]);
        expect(immediateReenableConfig?.cappellaCustomAvatarImages).toEqual([]);
        expect(immediateReenableConfig?.monetPortraitImage).toBeNull();
        expect(immediateReenableConfig?.background?.customImage).toBeNull();

        // Disable before the pending resolution finishes -> cancelled resolution must not write stale state
        act(() => {
            statusChangedHandler?.({ enabled: false, port: 0, token: null, url: null, clientCount: 0 });
        });
        temperaResolvers.shift()?.(new Map([['t1', new Blob(['stale'])]]));
        await flushMicrotasks();

        createObjectUrlSpy.mockRestore();
        revokeObjectUrlSpy.mockRestore();
    });

    it('gates 250ms clock and 50ms audio intervals to PLAYING state, preserves paused seek sync, and emits trailing snapshots on pause/idle', async () => {
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });
        usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        currentTime.set(10);
        audioPower.set(0.75);
        audioBands.bass.set(0.8);
        audioBands.spectrum?.set(new Uint8Array([12, 24, 36]));

        mount();
        await flushMicrotasks();

        // Paused with connected OBS client: isObsBrowserSourceRendering stays true,
        // single clock snapshot sent, no audio polling or repeated clock polling
        expect(latestSnapshot?.isObsBrowserSourceRendering).toBe(true);
        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishClockMock.mock.calls[0][0].playerState).toBe(PlayerState.PAUSED);
        expect(publishAudioMock).not.toHaveBeenCalled();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock).not.toHaveBeenCalled();

        // Paused seek jump still publishes immediately
        act(() => {
            currentTime.set(20);
        });
        await flushMicrotasks();
        expect(publishClockMock).toHaveBeenCalledTimes(2);
        expect(publishClockMock.mock.calls[1][0].currentTime).toBe(20);

        // Switch to PLAYING -> starts both 250ms clock and 50ms audio intervals
        publishClockMock.mockClear();
        publishAudioMock.mockClear();
        act(() => {
            usePlaybackStore.setState({ playerState: PlayerState.PLAYING });
        });
        await flushMicrotasks();

        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishClockMock.mock.calls[0][0].playerState).toBe(PlayerState.PLAYING);
        expect(publishAudioMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock.mock.calls[0][0].audioPower).toBe(0.75);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(250);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(2);
        expect(publishAudioMock).toHaveBeenCalledTimes(6);

        // Switch from PLAYING to PAUSED -> sends one PAUSED clock + one trailing silent audio snapshot, then stops
        publishClockMock.mockClear();
        publishAudioMock.mockClear();
        act(() => {
            usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        });
        await flushMicrotasks();

        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishClockMock.mock.calls[0][0].playerState).toBe(PlayerState.PAUSED);
        expect(publishAudioMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock.mock.calls[0][0]).toMatchObject({
            audioPower: 0,
            bands: { bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0 },
            spectrum: [],
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock).toHaveBeenCalledTimes(1);

        // Resume PLAYING then switch to IDLE -> also emits one IDLE clock + one trailing silent audio snapshot
        act(() => {
            usePlaybackStore.setState({ playerState: PlayerState.PLAYING });
        });
        await flushMicrotasks();
        publishClockMock.mockClear();
        publishAudioMock.mockClear();

        act(() => {
            usePlaybackStore.setState({ playerState: PlayerState.IDLE });
        });
        await flushMicrotasks();

        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishClockMock.mock.calls[0][0].playerState).toBe(PlayerState.IDLE);
        expect(publishAudioMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock.mock.calls[0][0].audioPower).toBe(0);
        expect(publishAudioMock.mock.calls[0][0].spectrum).toEqual([]);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(1);
        expect(publishAudioMock).toHaveBeenCalledTimes(1);
    });

    it('applies in-flight backpressure to clock IPC, flushes pending explicit updates after settlement, and clears on disconnect/unmount', async () => {
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });

        const clockResolvers: (() => void)[] = [];
        publishClockMock.mockImplementation(() => new Promise<void>((resolve) => {
            clockResolvers.push(resolve);
        }));

        currentTime.set(5);
        mount();
        await flushMicrotasks();

        // Initial clock IPC is in-flight
        expect(publishClockMock).toHaveBeenCalledTimes(1);

        // Periodic 250ms ticks while in-flight are dropped
        await act(async () => {
            await vi.advanceTimersByTimeAsync(750);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(1);

        // Explicit state change while in-flight queues a pending flush instead of overlapping
        currentTime.set(12);
        act(() => {
            usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        });
        expect(publishClockMock).toHaveBeenCalledTimes(1);

        // Settling the in-flight IPC immediately flushes the latest PAUSED snapshot
        clockResolvers.shift()?.();
        await flushMicrotasks();

        expect(publishClockMock).toHaveBeenCalledTimes(2);
        expect(publishClockMock.mock.calls[1][0].playerState).toBe(PlayerState.PAUSED);
        expect(publishClockMock.mock.calls[1][0].currentTime).toBe(12);

        // Queue another explicit seek jump while the 2nd IPC is in-flight, then disconnect before settlement
        vi.advanceTimersByTime(100);
        act(() => {
            currentTime.set(30);
        });
        expect(publishClockMock).toHaveBeenCalledTimes(2);

        act(() => {
            statusChangedHandler?.({ enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 0 });
        });
        clockResolvers.shift()?.();
        await flushMicrotasks();

        // Pending clock was cleared on disconnect -> no stale flush
        expect(publishClockMock).toHaveBeenCalledTimes(2);

        // Reconnect, trigger in-flight clock + explicit update, then unmount before settlement
        act(() => {
            statusChangedHandler?.({ enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1 });
        });
        expect(publishClockMock).toHaveBeenCalledTimes(3);

        act(() => {
            usePlaybackStore.setState({ playerState: PlayerState.PLAYING });
        });
        act(() => {
            root.unmount();
        });
        clockResolvers.shift()?.();
        await flushMicrotasks();

        // Pending clock was cleared on unmount -> no stale flush
        expect(publishClockMock).toHaveBeenCalledTimes(3);
    });

    it('drops overlapping periodic audio IPC ticks while an audio publish is in flight and still sends trailing silent snapshot on pause', async () => {
        getStatusMock.mockResolvedValueOnce({
            enabled: true, port: 3737, token: 't', url: 'http://127.0.0.1:3737', clientCount: 1,
        });

        const audioResolvers: (() => void)[] = [];
        publishAudioMock.mockImplementation(() => new Promise<void>((resolve) => {
            audioResolvers.push(resolve);
        }));

        audioPower.set(0.5);
        mount();
        await flushMicrotasks();

        // Initial audio IPC is in-flight
        expect(publishAudioMock).toHaveBeenCalledTimes(1);

        // Multiple 50ms ticks while in-flight are dropped
        await act(async () => {
            await vi.advanceTimersByTimeAsync(200);
        });
        expect(publishAudioMock).toHaveBeenCalledTimes(1);

        // Settle in-flight IPC -> next 50ms tick publishes normally
        audioResolvers.shift()?.();
        await flushMicrotasks();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(50);
        });
        expect(publishAudioMock).toHaveBeenCalledTimes(2);

        // Pausing while the 2nd audio IPC is still in-flight still sends the trailing silent snapshot
        act(() => {
            usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        });
        expect(publishAudioMock).toHaveBeenCalledTimes(3);
        expect(publishAudioMock.mock.calls[2][0]).toMatchObject({
            audioPower: 0,
            bands: { bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0 },
            spectrum: [],
        });

        // Settle remaining promises cleanly
        while (audioResolvers.length > 0) {
            audioResolvers.shift()?.();
        }
        await flushMicrotasks();
    });
});
