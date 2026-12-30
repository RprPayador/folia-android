import type { SongResult, DualTheme } from '../../types';
import {
    getCacheEntriesByPrefix,
    getManyFromCache,
    readCacheKeysByPrefix,
    removeCacheEntriesByPrefix,
    saveManyToCache,
    saveToCache,
} from '../db';
import { removeStoredKey } from '../../stores/storagePrimitives';
import { sanitizeDualTheme } from '../themeSanitizer';
import { getSyncConfig, isSyncConfigured, setSyncStatus } from './syncConfig';
import {
    getRemoteState,
    getRemoteSettings,
    getRemoteThemes,
    getRemoteThemeManifest,
    getRemoteThemesByBuckets,
    listRemoteThemes,
    putRemoteSettings,
    putRemoteThemes,
} from './syncClient';
import {
    createNeteaseSongIdFingerprint,
    createSongSyncFingerprint,
    createSongSyncFingerprintCandidates,
} from './syncFingerprint';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { buildThemeBucketSummaries, getThemeBucketId } from './syncMerkle';
import {
    createLegacyNeteaseThemeSyncRecord,
    readThemeSyncRegistry,
    getThemeCacheKeyFromFingerprint,
    getThemeSyncRegistryRecords,
    registerThemeSyncRecordForSong,
    replaceThemeSyncRecords,
    upsertThemeSyncRecord,
    upsertThemeSyncRecords,
    type ThemeSyncRegistryRecord,
} from './themeSyncRegistry';
import type {
    SyncLibraryExportBundle,
    SyncRemoteState,
    SyncedSettingsRecord,
    SyncedThemeRecord,
    SyncedThemeSource,
} from './syncTypes';

// src/services/sync/syncRepository.ts
// High-level sync operations for settings and row-addressed AI theme records.

const DUAL_THEME_CACHE_PREFIX = 'dual_theme_';
const LEGACY_NETEASE_THEME_KEY_PATTERN = /^dual_theme_(\d+)$/;
const THEME_SYNC_WATERMARK_KEY = 'folia_sync_theme_watermark_v1';
const THEME_BATCH_SIZE = 100;
const THEME_BUCKET_FETCH_SIZE = 32;
const MAX_SYNC_HTTP_CONCURRENCY = 4;
const LIST_PAGE_SIZE = 500;

type ThemeSyncWatermark = {
    remoteThemesUpdatedAt: string | null;
    remoteThemeCount: number;
    localRegistrySignature: string;
};

export type ThemeSyncUploadResult = {
    uploadedCount: number;
    downloadedCount: number;
    checkedLocalThemeCount: number;
    diffBucketCount: number;
    skippedRemoteThemeScan: boolean;
};

const isBrowser = () => typeof window !== 'undefined';

const getConfiguredSync = () => {
    const config = getSyncConfig();
    return isSyncConfigured(config) ? config : null;
};

const isRemoteNewer = (remoteUpdatedAt: string | null | undefined, localUpdatedAt: string | null | undefined) => {
    if (!remoteUpdatedAt) {
        return false;
    }
    return !localUpdatedAt || Date.parse(remoteUpdatedAt) > Date.parse(localUpdatedAt);
};

const readThemeSyncWatermark = (): ThemeSyncWatermark | null => {
    if (!isBrowser()) {
        return null;
    }

    try {
        const parsed = JSON.parse(window.localStorage.getItem(THEME_SYNC_WATERMARK_KEY) ?? 'null') as Partial<ThemeSyncWatermark> | null;
        if (!parsed || typeof parsed.localRegistrySignature !== 'string') {
            return null;
        }

        return {
            remoteThemesUpdatedAt: typeof parsed.remoteThemesUpdatedAt === 'string' ? parsed.remoteThemesUpdatedAt : null,
            remoteThemeCount: typeof parsed.remoteThemeCount === 'number' ? parsed.remoteThemeCount : -1,
            localRegistrySignature: parsed.localRegistrySignature,
        };
    } catch {
        return null;
    }
};

const writeThemeSyncWatermark = (watermark: ThemeSyncWatermark) => {
    if (isBrowser()) {
        window.localStorage.setItem(THEME_SYNC_WATERMARK_KEY, JSON.stringify(watermark));
    }
};

const clearThemeSyncWatermark = () => {
    removeStoredKey(THEME_SYNC_WATERMARK_KEY);
};

const getLocalThemeRegistrySignature = (records: ThemeSyncRegistryRecord[]) => {
    let latestUpdatedAt = '';
    let hash = 2166136261;
    const tokens = records
        .map(record => `${record.fingerprint}\u0000${record.cacheKey}\u0000${record.updatedAt}\u0000${record.source}`)
        .sort();

    tokens.forEach((token) => {
        for (let index = 0; index < token.length; index += 1) {
            hash ^= token.charCodeAt(index);
            hash = Math.imul(hash, 16777619);
        }
    });
    records.forEach((record) => {
        if (record.updatedAt > latestUpdatedAt) {
            latestUpdatedAt = record.updatedAt;
        }
    });

    return `${records.length}:${latestUpdatedAt}:${hash >>> 0}`;
};

const areThemeBucketsEqual = (
    localBucket: ReturnType<typeof buildThemeBucketSummaries>[number],
    remoteBucket: ReturnType<typeof buildThemeBucketSummaries>[number],
) => (
    localBucket.count === remoteBucket.count
    && localBucket.hash === remoteBucket.hash
    && localBucket.updatedAt === remoteBucket.updatedAt
);

const areDualThemesEqual = (left: DualTheme, right: DualTheme) => (
    JSON.stringify(sanitizeDualTheme(left)) === JSON.stringify(sanitizeDualTheme(right))
);

const isThemeWatermarkFresh = (
    watermark: ThemeSyncWatermark | null,
    remoteState: SyncRemoteState,
    localRegistrySignature: string,
) => (
    watermark !== null
    && watermark.remoteThemesUpdatedAt === remoteState.themesUpdatedAt
    && watermark.remoteThemeCount === remoteState.themeCount
    && watermark.localRegistrySignature === localRegistrySignature
);

export const fetchRemoteSyncState = async (): Promise<SyncRemoteState | null> => {
    const config = getConfiguredSync();
    if (!config) {
        return null;
    }

    const state = await getRemoteState(config);
    if (!state) {
        throw new Error('Invalid sync state response');
    }
    return state;
};

export const fetchRemoteSettingsIfNewer = async (
    localUpdatedAt: string | null,
    remoteState?: SyncRemoteState | null,
): Promise<SyncedSettingsRecord | null> => {
    const config = getConfiguredSync();
    if (!config) {
        return null;
    }
    if (remoteState && !isRemoteNewer(remoteState.settingsUpdatedAt, localUpdatedAt)) {
        return null;
    }

    const remoteSettings = await getRemoteSettings(config);
    if (!remoteSettings || !isRemoteNewer(remoteSettings.updatedAt, localUpdatedAt)) {
        return null;
    }

    return remoteSettings;
};

export const pushRemoteSettings = async (record: SyncedSettingsRecord) => {
    const config = getConfiguredSync();
    if (!config) {
        return false;
    }

    await putRemoteSettings(config, record);
    setSyncStatus({ state: 'success', lastSyncAt: new Date().toISOString(), lastError: null });
    return true;
};

const chunkItems = <T>(items: readonly T[], chunkSize: number): T[][] => {
    const chunks: T[][] = [];
    for (let index = 0; index < items.length; index += chunkSize) {
        chunks.push(items.slice(index, index + chunkSize));
    }
    return chunks;
};

const runWithBoundedConcurrency = async <TItem, TResult>(
    items: readonly TItem[],
    concurrency: number,
    worker: (item: TItem, index: number) => Promise<TResult>,
): Promise<TResult[]> => {
    if (items.length === 0) {
        return [];
    }

    const limit = Math.max(1, Math.min(concurrency, items.length));
    const results = new Array<TResult>(items.length);
    let nextIndex = 0;
    let aborted = false;

    const runWorker = async () => {
        while (!aborted && nextIndex < items.length) {
            const currentIndex = nextIndex;
            nextIndex += 1;
            try {
                results[currentIndex] = await worker(items[currentIndex], currentIndex);
            } catch (error) {
                aborted = true;
                throw error;
            }
        }
    };

    await Promise.all(Array.from({ length: limit }, () => runWorker()));
    return results;
};

const prepareRemoteThemeLocalWrite = (
    record: SyncedThemeRecord,
    preferredCacheKey?: string,
) => {
    const cacheKey = preferredCacheKey ?? getThemeCacheKeyFromFingerprint(record.fingerprint);
    if (!cacheKey) {
        return null;
    }

    return {
        cacheEntry: {
            key: cacheKey,
            data: sanitizeDualTheme(record.theme),
        },
        registryRecord: {
            fingerprint: record.fingerprint,
            cacheKey,
            updatedAt: record.updatedAt,
            source: record.source,
        },
    };
};

const saveRemoteThemeToLocalCache = async (
    record: SyncedThemeRecord,
    preferredCacheKey?: string,
    skipRegistryUpdate = false,
) => {
    const prepared = prepareRemoteThemeLocalWrite(record, preferredCacheKey);
    if (!prepared) {
        return null;
    }

    await saveToCache(prepared.cacheEntry.key, prepared.cacheEntry.data);
    if (!skipRegistryUpdate) {
        await upsertThemeSyncRecord(prepared.registryRecord);
    }
    return prepared.registryRecord;
};

export const getSyncedThemeForSong = async (song: SongResult | null): Promise<DualTheme | null> => {
    const config = getConfiguredSync();
    if (!config) {
        return null;
    }

    const fingerprints = createSongSyncFingerprintCandidates(song);
    if (fingerprints.length === 0) {
        return null;
    }

    const records = await getRemoteThemes(config, fingerprints);
    const recordByFingerprint = new Map(records.map(record => [record.fingerprint, record]));
    const matched = fingerprints.map(fingerprint => recordByFingerprint.get(fingerprint)).find(Boolean);
    if (!matched) {
        return null;
    }

    const theme = sanitizeDualTheme(matched.theme);
    if (song?.id != null) {
        await saveToCache(`dual_theme_${getPlaybackSongKey(song)}`, theme);
    }
    await saveRemoteThemeToLocalCache(matched);
    return theme;
};

export const saveSyncedThemeForSong = async (
    song: SongResult | null,
    theme: DualTheme,
    source: SyncedThemeSource,
) => {
    const config = getConfiguredSync();
    const fingerprint = createSongSyncFingerprint(song);
    const updatedAt = new Date().toISOString();
    if (fingerprint) {
        await registerThemeSyncRecordForSong(song, source, updatedAt);
    }
    if (!config || !fingerprint) {
        return false;
    }

    const record = {
        fingerprint,
        theme: sanitizeDualTheme(theme),
        source,
        updatedAt,
    };
    await putRemoteThemes(config, [record]);
    setSyncStatus({ state: 'success', lastSyncAt: updatedAt, lastError: null });
    console.info('[sync] Theme uploaded', {
        fingerprint,
        source,
        updatedAt,
    });
    return true;
};

const hydrateLegacyNeteaseThemeSyncRecords = async () => {
    const [cacheKeys, registry] = await Promise.all([
        readCacheKeysByPrefix(DUAL_THEME_CACHE_PREFIX, ['api_cache']),
        readThemeSyncRegistry(),
    ]);
    const registeredFingerprints = new Set(Object.keys(registry));
    const missingKeys = cacheKeys.filter((key) => {
        const match = LEGACY_NETEASE_THEME_KEY_PATTERN.exec(key);
        if (!match) {
            return false;
        }
        const fingerprint = createNeteaseSongIdFingerprint(match[1]);
        return fingerprint !== null && !registeredFingerprints.has(fingerprint);
    });
    if (missingKeys.length === 0) {
        return;
    }

    const entriesByKey = await getManyFromCache<DualTheme>(missingKeys);
    const recordsToUpsert: NonNullable<ReturnType<typeof createLegacyNeteaseThemeSyncRecord>>[] = [];
    for (const key of missingKeys) {
        const entry = entriesByKey.get(key);
        if (!entry) {
            continue;
        }
        const record = createLegacyNeteaseThemeSyncRecord(entry.key, entry.timestamp);
        if (record && !registeredFingerprints.has(record.fingerprint)) {
            recordsToUpsert.push(record);
        }
    }
    if (recordsToUpsert.length > 0) {
        await upsertThemeSyncRecords(recordsToUpsert);
    }
};

const collectLocalThemeUploadEntries = async (
    remoteRecords: Map<string, SyncedThemeRecord>,
    localRecords?: ThemeSyncRegistryRecord[],
) => {
    const uploadEntries: SyncedThemeRecord[] = [];
    const resolvedLocalRecords = localRecords ?? await getThemeSyncRegistryRecords();
    const candidates = resolvedLocalRecords.filter((record) => {
        const remoteRecord = remoteRecords.get(record.fingerprint);
        return !remoteRecord || isRemoteNewer(record.updatedAt, remoteRecord.updatedAt);
    });
    if (candidates.length === 0) {
        return uploadEntries;
    }

    const cachedEntries = await getManyFromCache<DualTheme>(candidates.map(record => record.cacheKey));
    const recordsToAlign: ThemeSyncRegistryRecord[] = [];

    for (const record of candidates) {
        const theme = cachedEntries.get(record.cacheKey)?.data;
        if (!theme) {
            continue;
        }

        const remoteRecord = remoteRecords.get(record.fingerprint);
        if (remoteRecord && areDualThemesEqual(theme, remoteRecord.theme)) {
            recordsToAlign.push({
                ...record,
                updatedAt: remoteRecord.updatedAt,
                source: remoteRecord.source,
            });
            continue;
        }

        uploadEntries.push({
            fingerprint: record.fingerprint,
            theme: sanitizeDualTheme(theme),
            source: record.source,
            updatedAt: record.updatedAt,
        });
    }

    if (recordsToAlign.length > 0) {
        await upsertThemeSyncRecords(recordsToAlign);
    }

    return uploadEntries;
};

const getRemoteThemesForBuckets = async (bucketIds: number[]) => {
    const config = getConfiguredSync();
    if (!config || bucketIds.length === 0) {
        return [];
    }

    const batches = chunkItems(bucketIds, THEME_BUCKET_FETCH_SIZE);
    const batchResults = await runWithBoundedConcurrency(
        batches,
        MAX_SYNC_HTTP_CONCURRENCY,
        batch => getRemoteThemesByBuckets(config, batch),
    );
    return batchResults.flat();
};

const uploadThemeBatches = async (
    config: NonNullable<ReturnType<typeof getConfiguredSync>>,
    themes: readonly SyncedThemeRecord[],
) => {
    const batches = chunkItems(themes, THEME_BATCH_SIZE);
    await runWithBoundedConcurrency(
        batches,
        MAX_SYNC_HTTP_CONCURRENCY,
        batch => putRemoteThemes(config, batch),
    );
};

export const pushMissingLocalThemesToRemote = async (
    remoteState?: SyncRemoteState | null,
): Promise<ThemeSyncUploadResult> => {
    const config = getConfiguredSync();
    if (!config) {
        return {
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: 0,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        };
    }

    const state = remoteState ?? await fetchRemoteSyncState();
    if (!state) {
        return {
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: 0,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        };
    }

    await hydrateLegacyNeteaseThemeSyncRecords();
    const localRecords = await getThemeSyncRegistryRecords();
    const localRegistrySignature = getLocalThemeRegistrySignature(localRecords);
    const existingWatermark = readThemeSyncWatermark();
    if (isThemeWatermarkFresh(existingWatermark, state, localRegistrySignature)) {
        return {
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: localRecords.length,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        };
    }

    const remoteManifest = await getRemoteThemeManifest(config);
    if (!remoteManifest) {
        throw new Error('Invalid theme manifest response');
    }

    const localBuckets = buildThemeBucketSummaries(localRecords);
    const remoteBuckets = new Map(remoteManifest.buckets.map(bucket => [bucket.bucketId, bucket]));
    const diffBucketIds = localBuckets
        .filter(localBucket => !areThemeBucketsEqual(localBucket, remoteBuckets.get(localBucket.bucketId) ?? {
            bucketId: localBucket.bucketId,
            count: 0,
            hash: '0',
            updatedAt: null,
        }))
        .map(bucket => bucket.bucketId);
    if (diffBucketIds.length === 0) {
        writeThemeSyncWatermark({
            remoteThemesUpdatedAt: state.themesUpdatedAt,
            remoteThemeCount: state.themeCount,
            localRegistrySignature,
        });
        return {
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: localRecords.length,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        };
    }

    const diffBucketIdSet = new Set(diffBucketIds);
    const affectedLocalRecords = localRecords.filter(record => diffBucketIdSet.has(getThemeBucketId(record.fingerprint)));
    const remoteRecords = await getRemoteThemesForBuckets(diffBucketIds);
    const remoteRecordMap = new Map(remoteRecords.map(record => [record.fingerprint, record]));
    const localRecordMap = new Map(localRecords.map(record => [record.fingerprint, record]));
    const downloadedCacheEntries: Array<{ key: string; data: DualTheme }> = [];
    const downloadedRegistryRecords: ThemeSyncRegistryRecord[] = [];

    for (const remoteRecord of remoteRecords) {
        const localRecord = localRecordMap.get(remoteRecord.fingerprint);
        if (localRecord && !isRemoteNewer(remoteRecord.updatedAt, localRecord.updatedAt)) {
            continue;
        }

        const prepared = prepareRemoteThemeLocalWrite(remoteRecord, localRecord?.cacheKey);
        if (prepared) {
            downloadedCacheEntries.push(prepared.cacheEntry);
            downloadedRegistryRecords.push(prepared.registryRecord);
        }
    }
    if (downloadedCacheEntries.length > 0) {
        await saveManyToCache(downloadedCacheEntries);
    }
    if (downloadedRegistryRecords.length > 0) {
        await upsertThemeSyncRecords(downloadedRegistryRecords);
    }
    const downloadedCount = downloadedRegistryRecords.length;

    const uploadEntries = await collectLocalThemeUploadEntries(remoteRecordMap, affectedLocalRecords);
    await uploadThemeBatches(config, uploadEntries);

    if (uploadEntries.length === 0) {
        const nextLocalRecords = await getThemeSyncRegistryRecords();
        const nextLocalBuckets = buildThemeBucketSummaries(nextLocalRecords);
        const bucketsAreNowEqual = diffBucketIds.every((bucketId) => {
            const remoteBucket = remoteBuckets.get(bucketId);
            return remoteBucket !== undefined && areThemeBucketsEqual(nextLocalBuckets[bucketId], remoteBucket);
        });
        if (bucketsAreNowEqual) {
            writeThemeSyncWatermark({
                remoteThemesUpdatedAt: state.themesUpdatedAt,
                remoteThemeCount: state.themeCount,
                localRegistrySignature: getLocalThemeRegistrySignature(nextLocalRecords),
            });
        }
    }

    if (uploadEntries.length > 0) {
        setSyncStatus({ state: 'success', lastSyncAt: new Date().toISOString(), lastError: null });
    }
    return {
        uploadedCount: uploadEntries.length,
        downloadedCount,
        checkedLocalThemeCount: localRecords.length,
        diffBucketCount: diffBucketIds.length,
        skippedRemoteThemeScan: false,
    };
};

export const listAllRemoteThemeRecords = async () => {
    const config = getConfiguredSync();
    if (!config) {
        return [];
    }

    const themes: SyncedThemeRecord[] = [];
    let cursor: string | null = null;
    do {
        const page = await listRemoteThemes(config, { cursor, limit: LIST_PAGE_SIZE });
        themes.push(...page.themes);
        cursor = page.cursor;
    } while (cursor);
    return themes;
};

export const mergeLocalThemesIntoRecords = async (
    remoteThemes: SyncedThemeRecord[],
) => {
    await hydrateLegacyNeteaseThemeSyncRecords();
    const recordMap = new Map(remoteThemes.map(record => [record.fingerprint, record]));
    const localUploads = await collectLocalThemeUploadEntries(recordMap);
    localUploads.forEach(record => recordMap.set(record.fingerprint, record));
    return Array.from(recordMap.values()).sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
};

export type LocalThemeCacheSnapshot = {
    entries: Array<{ key: string; data: DualTheme; timestamp: number }>;
    registryRecords: ThemeSyncRegistryRecord[];
    watermark: ThemeSyncWatermark | null;
};

export const snapshotLocalThemeCache = async (): Promise<LocalThemeCacheSnapshot> => ({
    entries: await getCacheEntriesByPrefix<DualTheme>(DUAL_THEME_CACHE_PREFIX),
    registryRecords: await getThemeSyncRegistryRecords(),
    watermark: readThemeSyncWatermark(),
});

export const restoreLocalThemeCache = async (snapshot: LocalThemeCacheSnapshot): Promise<void> => {
    await removeCacheEntriesByPrefix([DUAL_THEME_CACHE_PREFIX]);
    if (snapshot.entries.length > 0) {
        await saveManyToCache(snapshot.entries.map(entry => ({
            key: entry.key,
            data: entry.data,
        })));
    }
    await replaceThemeSyncRecords(snapshot.registryRecords);
    if (snapshot.watermark) {
        writeThemeSyncWatermark(snapshot.watermark);
    } else {
        clearThemeSyncWatermark();
    }
};

export const saveSyncLibraryBundleToLocalCache = async (bundle: SyncLibraryExportBundle) => {
    const previousSnapshot = await snapshotLocalThemeCache();
    try {
        await removeCacheEntriesByPrefix([DUAL_THEME_CACHE_PREFIX]);
        clearThemeSyncWatermark();
        const cacheEntries: Array<{ key: string; data: DualTheme }> = [];
        const registryRecords: ThemeSyncRegistryRecord[] = [];
        for (const record of bundle.themes) {
            const prepared = prepareRemoteThemeLocalWrite(record);
            if (prepared) {
                cacheEntries.push(prepared.cacheEntry);
                registryRecords.push(prepared.registryRecord);
            }
        }
        if (cacheEntries.length > 0) {
            await saveManyToCache(cacheEntries);
        }
        await replaceThemeSyncRecords(registryRecords);
    } catch (error) {
        await restoreLocalThemeCache(previousSnapshot).catch((rollbackError: unknown) => {
            console.error('[sync] Failed to rollback local theme cache after import error:', rollbackError);
        });
        throw error;
    }
};

export const pushSyncLibraryBundleToRemote = async (bundle: SyncLibraryExportBundle) => {
    const config = getConfiguredSync();
    if (!config) {
        return false;
    }

    if (bundle.settings) {
        await putRemoteSettings(config, bundle.settings);
    }
    await uploadThemeBatches(config, bundle.themes);
    setSyncStatus({ state: 'success', lastSyncAt: new Date().toISOString(), lastError: null });
    return true;
};
