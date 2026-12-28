// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { PlayerState } from '../../../src/types';
import * as bridgeModule from '../../../src/hooks/useAndroidNativeBridge';
import { warnAndroidBridge } from '../../../src/hooks/android-bridge/bridgeLogging';
import { resolveAndroidLocalCoverDataUrl } from '../../../src/hooks/android-bridge/mediaResolution';
import * as db from '../../../src/services/db';
import * as navidromeService from '../../../src/services/navidromeService';
import { omni } from '../../../src/services/onlineMusic/omni';
import { createFakeFoliaAndroidPlugin } from './fakeFoliaAndroidPlugin';

// Verifies facade export parity and structured [AndroidBridge] warning logs for all previously silent catch paths.

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    if (root) {
        act(() => {
            root?.unmount();
        });
        root = null;
    }
    if (container) {
        container.remove();
        container = null;
    }
    delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    vi.restoreAllMocks();
});

describe('useAndroidNativeBridge facade & structured error logging', () => {
    it('preserves all public runtime exports on src/hooks/useAndroidNativeBridge.ts', () => {
        const expectedExports = [
            'ANDROID_CLOSING_FALLBACK_TIMEOUT_MS',
            'resolveTrackRequiresNetwork',
            'resolveSongMediaId',
            'buildAndroidMediaQueuePayload',
            'resolveSongByMediaId',
            'resolveSongByVoiceSearch',
            'extractExternalPlayUrl',
            'parseSongRefFromExternalUrl',
            'resolvePlayDeepLinkSong',
            'shouldUseDarkAndroidBarIcons',
            'buildExternalAudioLocalSong',
            'buildExternalAudioLocalSongs',
            'resolveAndroidShouldImmerse',
            'resolveAndroidBackInterceptionEnabled',
            'createAndroidDismissalController',
            'requiresPlaybackHydration',
            'useAndroidNativeBridge',
        ] as const;
        for (const key of expectedExports) {
            expect(bridgeModule[key], `Missing export ${key}`).toBeDefined();
        }
    });

    it('formats warnAndroidBridge with [AndroidBridge] prefix and raw error object', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const boom = new Error('boom');

        warnAndroidBridge('testStage', boom);
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] testStage failed', boom);

        warnAndroidBridge('testStageWithCtx', boom, { id: 'abc' });
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] testStageWithCtx failed', { id: 'abc' }, boom);
    });

    it('logs structured warnings across resolveSongByMediaId fallback branches while returning null', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const idbErr = new Error('idb failed');
        const localErr = new Error('local db failed');
        const naviErr = new Error('navidrome failed');
        const omniErr = new Error('omni failed');

        vi.spyOn(db, 'getFromCache').mockRejectedValue(idbErr);
        vi.spyOn(db, 'getLocalSongs').mockRejectedValue(localErr);
        vi.spyOn(navidromeService, 'getNavidromeConfig').mockReturnValue({
            serverUrl: 'https://navi.example.com',
            username: 'alice',
            passwordHash: 'hash',
            salt: '',
        });
        vi.spyOn(navidromeService.navidromeApi, 'getSong').mockRejectedValue(naviErr);
        vi.spyOn(omni, 'getSongDetail').mockRejectedValue(omniErr);

        const localRes = await bridgeModule.resolveSongByMediaId('local:track-1', { currentSong: null, playQueue: [] });
        expect(localRes).toBeNull();
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] resolveSongByMediaId.cachedQueue failed',
            { mediaId: 'local:track-1' },
            idbErr,
        );
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] resolveSongByMediaId.localLibrary failed',
            { mediaId: 'local:track-1' },
            localErr,
        );

        const naviRes = await bridgeModule.resolveSongByMediaId('navidrome:nv-1', { currentSong: null, playQueue: [] });
        expect(naviRes).toBeNull();
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] resolveSongByMediaId.navidrome failed',
            { mediaId: 'navidrome:nv-1' },
            naviErr,
        );

        const providerRes = await bridgeModule.resolveSongByMediaId('netease:123', { currentSong: null, playQueue: [] });
        expect(providerRes).toBeNull();
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] resolveSongByMediaId.providerDetail failed',
            { mediaId: 'netease:123', providerId: 'netease' },
            omniErr,
        );
    });

    it('logs structured warnings for malformed URLs and local cover fetch failures', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        expect(bridgeModule.extractExternalPlayUrl('not a valid url')).toBe('');
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] extractExternalPlayUrl.parse failed',
            expect.any(TypeError),
        );

        const fetchErr = new Error('cover fetch failed');
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(fetchErr);
        const cover = await resolveAndroidLocalCoverDataUrl('/__folia_cover/test.jpg');
        expect(cover).toBe('');
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] resolveAndroidLocalCoverDataUrl.fetch failed',
            { rawCover: '/__folia_cover/test.jpg' },
            fetchErr,
        );
    });

    it('logs structured warnings when system bar, keep-screen-on, and back interception plugin calls reject', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const barErr = new Error('bar error');
        const keepErr = new Error('keep screen error');
        const backErr = new Error('back interception error');

        const { plugin } = createFakeFoliaAndroidPlugin();
        plugin.setSystemBarAppearance.mockRejectedValue(barErr);
        plugin.setKeepScreenOn.mockRejectedValue(keepErr);
        plugin.setBackInterceptionEnabled.mockRejectedValue(backErr);

        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: plugin },
        };

        const Harness: React.FC = () => {
            const currentTime = React.useMemo(() => motionValue(0), []);
            bridgeModule.useAndroidNativeBridge({
                currentSong: null,
                cachedCoverUrl: null,
                playerState: PlayerState.IDLE,
                duration: 0,
                currentTime,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: true,
                onNavigateHome: () => undefined,
                onCloseOverlay: () => false,
                onPlay: () => undefined,
                onPause: () => undefined,
                onPrev: () => undefined,
                onNext: () => undefined,
                onSeek: () => undefined,
            });
            return null;
        };

        await act(async () => {
            root?.render(React.createElement(Harness));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setSystemBarAppearance failed',
            { light: false },
            barErr,
        );
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setKeepScreenOn failed',
            { enabled: false },
            keepErr,
        );
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setBackInterceptionEnabled failed',
            { enabled: true },
            backErr,
        );

        await act(async () => {
            root?.unmount();
            await Promise.resolve();
            await Promise.resolve();
        });
        root = null;

        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setKeepScreenOn.cleanup failed',
            { enabled: false },
            keepErr,
        );
    });
});
