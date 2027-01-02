import { startTransition, useCallback, useEffect, useState } from 'react';
import { clearCacheByCategory, getCacheUsageByCategory } from '../../../../services/db';
import { forgetSettledDrumHits } from '../../../../services/analysis/drumHits';
import { clearBalanceRuntime } from '../../../../services/volumeBalance/balanceRecords';
import type { CacheCategory } from '../pages/settingsPageContext';
import { getElectronBridge } from '../../../../platform/runtime';

// Manages IndexedDB cache usage measurement, per-category clearing, and Electron cache directory selection.

const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
};

export const useSettingsCacheStorage = (activeTab: 'help' | 'options') => {
    const [cacheSizes, setCacheSizes] = useState<Record<CacheCategory, string>>({
        playlist: '0 B',
        lyrics: '0 B',
        cover: '0 B',
        media: '0 B',
        analysis: '0 B',
        volumeBalance: '0 B',
    });
    const [mediaCount, setMediaCount] = useState(0);
    const [isCleaning, setIsCleaning] = useState<CacheCategory | null>(null);
    const [cacheDirectory, setCacheDirectory] = useState<string>('');
    const [cacheDirectoryIsDefault, setCacheDirectoryIsDefault] = useState(true);
    const [cacheDirectoryStatus, setCacheDirectoryStatus] = useState<'idle' | 'choosing'>('idle');

    const applyCacheUsage = useCallback((usage: Awaited<ReturnType<typeof getCacheUsageByCategory>>) => {
        setCacheSizes({
            playlist: formatBytes(usage.playlist),
            lyrics: formatBytes(usage.lyrics),
            cover: formatBytes(usage.cover),
            media: formatBytes(usage.media),
            analysis: formatBytes(usage.analysis),
            volumeBalance: formatBytes(usage.volumeBalance),
        });
        setMediaCount(usage.mediaCount);
    }, []);

    const applyInitialCacheDirectory = useCallback((result: ElectronCacheDirectoryResult) => {
        if (result.path) {
            setCacheDirectory(result.path);
            setCacheDirectoryIsDefault(result.isDefault);
        }
    }, []);

    const fetchCacheUsage = useCallback(async () => {
        applyCacheUsage(await getCacheUsageByCategory());
    }, [applyCacheUsage]);

    useEffect(() => {
        if (activeTab !== 'options') {
            return undefined;
        }
        let cancelled = false;
        // Like the answers above, it lands while the window is opening.
        void getCacheUsageByCategory().then((usage) => {
            if (!cancelled) {
                startTransition(() => applyCacheUsage(usage));
            }
        });
        return () => {
            cancelled = true;
        };
    }, [activeTab, applyCacheUsage]);

    const handleClear = useCallback(async (category: CacheCategory) => {
        setIsCleaning(category);
        try {
            // 智能平衡's readings held in memory go with its stored ones, or they would be written back. First, so
            // a write already sent lands before the clear and none is sent after it.
            if (category === 'volumeBalance') clearBalanceRuntime();
            await clearCacheByCategory(category);
            // The drum hits' memory of which tracks are stored goes with the stored analyses.
            if (category === 'analysis') forgetSettledDrumHits();
            await fetchCacheUsage();
        } finally {
            setIsCleaning(null);
        }
    }, [fetchCacheUsage]);

    const handleChooseCacheDirectory = useCallback(async () => {
        const electron = getElectronBridge();
        if (!electron) {
            return;
        }

        setCacheDirectoryStatus('choosing');
        try {
            const result = await electron.chooseCacheDirectory();
            if (result.path) {
                setCacheDirectory(result.path);
                setCacheDirectoryIsDefault(result.isDefault);
            }
        } finally {
            setCacheDirectoryStatus('idle');
        }
    }, []);

    return {
        cacheDirectory,
        cacheDirectoryIsDefault,
        cacheDirectoryStatus,
        cacheSizes,
        isCleaning,
        mediaCount,
        applyInitialCacheDirectory,
        fetchCacheUsage,
        handleClear,
        handleChooseCacheDirectory,
    };
};
