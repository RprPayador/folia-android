// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLibraryHomeResources } from '@/library/app/useLibraryHomeResources';
import type { HomeSurfaceProps } from '@/components/app/home/homeSurfaceTypes';
import type { LibraryHomeResources } from '@/library/core/home/homeModel.contract';
import { EMPTY_NAVIDROME_HOME_DATA } from '@/library/core/home/navidrome/navidromeHomeModel';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import {
    clearNavidromeConfig,
    saveNavidromeConfig,
} from '@/services/navidromeService';
import type { NavidromeConfig } from '@/types/navidrome';

// test/unit/library/app/libraryHomeNavidromeConfig.test.ts
// Verifies that useLibraryHomeResources invalidates and reloads navidromeOverview on Navidrome config changes.

const config: NavidromeConfig = {
    serverUrl: 'https://navidrome.test',
    username: 'folio',
    passwordHash: 'secret',
};

let root: Root | null = null;

const mountHomeResources = async (): Promise<LibraryHomeResources> => {
    let captured: LibraryHomeResources | null = null;
    const Probe = () => {
        captured = useLibraryHomeResources({} as HomeSurfaceProps);
        return null;
    };
    const host = document.createElement('div');
    await act(async () => {
        root = createRoot(host);
        root.render(createElement(Probe));
    });
    if (!captured) {
        throw new Error('Expected useLibraryHomeResources to mount');
    }
    return captured;
};

describe('useLibraryHomeResources Navidrome config synchronization', () => {
    beforeEach(() => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        localStorage.clear();
        useSearchNavigationStore.setState({ homeViewTab: 'playlist' });
    });

    afterEach(() => {
        act(() => root?.unmount());
        root = null;
        localStorage.clear();
        vi.restoreAllMocks();
    });

    it('invalidates and reloads navidromeOverview when config changes while on the navidrome tab', async () => {
        useSearchNavigationStore.setState({ homeViewTab: 'navidrome' });
        const resources = await mountHomeResources();
        const invalidate = vi.spyOn(resources.navidromeOverview, 'invalidate');
        const load = vi.spyOn(resources.navidromeOverview, 'load').mockResolvedValue();

        saveNavidromeConfig(config);
        expect(invalidate).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledTimes(1);

        clearNavidromeConfig();
        expect(invalidate).toHaveBeenCalledTimes(2);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('reloads navidromeOverview on another tab when a loaded or error snapshot exists, and clears snapshot on logout', async () => {
        useSearchNavigationStore.setState({ homeViewTab: 'playlist' });
        const resources = await mountHomeResources();
        const invalidate = vi.spyOn(resources.navidromeOverview, 'invalidate');
        const load = vi.spyOn(resources.navidromeOverview, 'load').mockResolvedValue();

        // No loaded/error snapshot on another tab -> invalidate only, do not fetch eagerly
        vi.spyOn(resources.navidromeOverview, 'getSnapshot').mockReturnValue({
            config: null,
            isLoading: false,
            data: EMPTY_NAVIDROME_HOME_DATA,
            error: null,
        });
        saveNavidromeConfig(config);
        expect(invalidate).toHaveBeenCalledTimes(1);
        expect(load).not.toHaveBeenCalled();

        // Existing error snapshot on another tab -> invalidate and reload
        vi.spyOn(resources.navidromeOverview, 'getSnapshot').mockReturnValue({
            config,
            isLoading: false,
            data: EMPTY_NAVIDROME_HOME_DATA,
            error: { kind: 'auth', subsonicCode: 40, message: 'Wrong username or password' },
        });
        clearNavidromeConfig();
        expect(invalidate).toHaveBeenCalledTimes(2);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('stops listening for Navidrome config changes after unmount', async () => {
        useSearchNavigationStore.setState({ homeViewTab: 'navidrome' });
        const resources = await mountHomeResources();
        const invalidate = vi.spyOn(resources.navidromeOverview, 'invalidate');
        const load = vi.spyOn(resources.navidromeOverview, 'load').mockResolvedValue();

        act(() => root?.unmount());
        root = null;
        invalidate.mockClear();
        load.mockClear();

        saveNavidromeConfig(config);
        expect(invalidate).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
    });
});
