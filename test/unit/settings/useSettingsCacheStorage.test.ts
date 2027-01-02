// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Unit tests for useSettingsCacheStorage: usage loading, byte formatting, per-category clearing side effects, and Electron cache directory selection.

const mockDb = vi.hoisted(() => ({
    getCacheUsageByCategory: vi.fn(),
    clearCacheByCategory: vi.fn(),
}));
const mockForgetSettledDrumHits = vi.hoisted(() => vi.fn());
const mockClearBalanceRuntime = vi.hoisted(() => vi.fn());
const mockGetElectronBridge = vi.hoisted(() => vi.fn());

vi.mock('../../../src/services/db', () => mockDb);
vi.mock('../../../src/services/analysis/drumHits', () => ({
    forgetSettledDrumHits: mockForgetSettledDrumHits,
}));
vi.mock('../../../src/services/volumeBalance/balanceRecords', () => ({
    clearBalanceRuntime: mockClearBalanceRuntime,
}));
vi.mock('../../../src/platform/runtime', () => ({
    getElectronBridge: mockGetElectronBridge,
}));

import { useSettingsCacheStorage } from '../../../src/components/modal/settings/hooks/useSettingsCacheStorage';

type HookResult = ReturnType<typeof useSettingsCacheStorage>;

describe('useSettingsCacheStorage', () => {
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;
    let latest: HookResult | null = null;

    const mountHook = async (activeTab: 'help' | 'options') => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        const Harness: React.FC<{ tab: 'help' | 'options' }> = ({ tab }) => {
            latest = useSettingsCacheStorage(tab);
            return null;
        };

        await act(async () => {
            root?.render(React.createElement(Harness, { tab: activeTab }));
            await Promise.resolve();
        });
    };

    const getLatest = (): HookResult => {
        if (!latest) {
            throw new Error('Hook did not mount');
        }
        return latest;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockDb.getCacheUsageByCategory.mockResolvedValue({
            playlist: 0,
            lyrics: 2048,
            cover: 1024 * 1024 * 1.5,
            media: 1024 * 1024 * 1024,
            analysis: 512,
            volumeBalance: 1024,
            mediaCount: 12,
        });
        mockDb.clearCacheByCategory.mockResolvedValue(undefined);
        mockGetElectronBridge.mockReturnValue(null);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        host?.remove();
        host = null;
        latest = null;
    });

    it('loads and formats cache usage when activeTab is options, and skips when help', async () => {
        await mountHook('help');
        expect(mockDb.getCacheUsageByCategory).not.toHaveBeenCalled();

        await act(async () => {
            root?.unmount();
        });
        root = null;
        host?.remove();
        host = null;

        await mountHook('options');
        expect(mockDb.getCacheUsageByCategory).toHaveBeenCalledTimes(1);
        expect(getLatest().cacheSizes).toEqual({
            playlist: '0 B',
            lyrics: '2 KB',
            cover: '1.5 MB',
            media: '1 GB',
            analysis: '512 B',
            volumeBalance: '1 KB',
        });
        expect(getLatest().mediaCount).toBe(12);
    });

    it('clears volumeBalance runtime before clearing storage and forgets drum hits after clearing analysis', async () => {
        await mountHook('options');
        mockDb.getCacheUsageByCategory.mockClear();

        await act(async () => {
            await getLatest().handleClear('volumeBalance');
        });
        expect(mockClearBalanceRuntime).toHaveBeenCalledTimes(1);
        expect(mockDb.clearCacheByCategory).toHaveBeenCalledWith('volumeBalance');
        expect(mockForgetSettledDrumHits).not.toHaveBeenCalled();
        expect(mockDb.getCacheUsageByCategory).toHaveBeenCalledTimes(1);
        expect(getLatest().isCleaning).toBeNull();

        await act(async () => {
            await getLatest().handleClear('analysis');
        });
        expect(mockDb.clearCacheByCategory).toHaveBeenCalledWith('analysis');
        expect(mockForgetSettledDrumHits).toHaveBeenCalledTimes(1);
        expect(getLatest().isCleaning).toBeNull();
    });

    it('applies initial cache directory and updates directory via Electron picker', async () => {
        const chooseCacheDirectory = vi.fn().mockResolvedValue({
            path: '/custom/folia-cache',
            isDefault: false,
        });
        mockGetElectronBridge.mockReturnValue({ chooseCacheDirectory });

        await mountHook('help');

        await act(async () => {
            getLatest().applyInitialCacheDirectory({ path: '/default/cache', isDefault: true });
        });
        expect(getLatest().cacheDirectory).toBe('/default/cache');
        expect(getLatest().cacheDirectoryIsDefault).toBe(true);

        await act(async () => {
            await getLatest().handleChooseCacheDirectory();
        });
        expect(chooseCacheDirectory).toHaveBeenCalledTimes(1);
        expect(getLatest().cacheDirectory).toBe('/custom/folia-cache');
        expect(getLatest().cacheDirectoryIsDefault).toBe(false);
        expect(getLatest().cacheDirectoryStatus).toBe('idle');
    });
});
