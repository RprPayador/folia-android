import { DualTheme, SongResult, Theme } from '../types';
import { getFromCache, getManyFromCache, saveToCache } from './db';
import type { CacheEntryRecord } from './repositories/cacheRepository';
import { createSongSyncFingerprintCandidates } from './sync/syncFingerprint';
import {
    readThemeSyncRegistryRecordsByFingerprints,
    registerThemeSyncRecordForSongIfMissing,
} from './sync/themeSyncRegistry';
import { sanitizeDualTheme, sanitizeTheme, FALLBACK_AI_DUAL_THEME } from './themeSanitizer';
import { getPlaybackSongKey } from '../utils/appPlaybackGuards';

export type ThemeCacheSongKey = string | number;

export type CachedThemeState =
    | { kind: 'dual'; theme: DualTheme }
    | { kind: 'legacy'; theme: Theme }
    | { kind: 'none' };

const resolveCachedThemeStateFromMap = (
    cachedEntries: ReadonlyMap<string, CacheEntryRecord<DualTheme | Theme>>,
    songKey: ThemeCacheSongKey,
): CachedThemeState => {
    const dualTheme = cachedEntries.get(`dual_theme_${songKey}`)?.data as DualTheme | undefined;
    if (dualTheme) {
        return { kind: 'dual', theme: sanitizeDualTheme(dualTheme) };
    }

    const legacyTheme = cachedEntries.get(`theme_${songKey}`)?.data as Theme | undefined;
    if (legacyTheme) {
        return { kind: 'legacy', theme: sanitizeTheme(legacyTheme, FALLBACK_AI_DUAL_THEME.dark) };
    }

    return { kind: 'none' };
};

export async function getCachedThemeState(songKey: ThemeCacheSongKey): Promise<CachedThemeState> {
    const cachedEntries = await getManyFromCache<DualTheme | Theme>([
        `dual_theme_${songKey}`,
        `theme_${songKey}`,
    ]);
    return resolveCachedThemeStateFromMap(cachedEntries, songKey);
}


export async function getCachedThemeStateForSong(song: SongResult | null): Promise<CachedThemeState> {
    if (!song) {
        return { kind: 'none' };
    }

    const candidateFingerprints = createSongSyncFingerprintCandidates(song);
    const registry = candidateFingerprints.length > 0
        ? await readThemeSyncRegistryRecordsByFingerprints(candidateFingerprints)
        : {};
    const registryRecord = candidateFingerprints
        .map(fingerprint => registry[fingerprint])
        .find(Boolean);
    if (registryRecord) {
        const syncedLocalTheme = await getFromCache<DualTheme>(registryRecord.cacheKey);
        if (syncedLocalTheme) {
            return { kind: 'dual', theme: sanitizeDualTheme(syncedLocalTheme) };
        }
    }

    const sourceAwareSongKey = getPlaybackSongKey(song);
    const legacySongKey = String(song.id);
    const candidateKeys = [
        `dual_theme_${sourceAwareSongKey}`,
        `theme_${sourceAwareSongKey}`,
    ];
    if (legacySongKey !== sourceAwareSongKey) {
        candidateKeys.push(
            `dual_theme_${legacySongKey}`,
            `theme_${legacySongKey}`,
        );
    }

    const cachedEntries = await getManyFromCache<DualTheme | Theme>(candidateKeys);
    const localThemeState = resolveCachedThemeStateFromMap(cachedEntries, sourceAwareSongKey);
    if (localThemeState.kind !== 'none') {
        if (localThemeState.kind === 'dual') {
            await registerThemeSyncRecordForSongIfMissing(song, 'manual');
        }
        return localThemeState;
    }

    if (legacySongKey !== sourceAwareSongKey) {
        const legacyThemeState = resolveCachedThemeStateFromMap(cachedEntries, legacySongKey);
        if (legacyThemeState.kind === 'dual') {
            await saveToCache(`dual_theme_${sourceAwareSongKey}`, legacyThemeState.theme);
            await registerThemeSyncRecordForSongIfMissing(song, 'manual');
        } else if (legacyThemeState.kind === 'legacy') {
            await saveToCache(`theme_${sourceAwareSongKey}`, legacyThemeState.theme);
        }
        if (legacyThemeState.kind !== 'none') return legacyThemeState;
    }

    return { kind: 'none' };
}

export async function getLastDualTheme(): Promise<DualTheme | null> {
    const dualTheme = await getFromCache<DualTheme>('last_dual_theme');
    return dualTheme ? sanitizeDualTheme(dualTheme) : null;
}

export async function getLastLegacyTheme(): Promise<Theme | null> {
    const legacyTheme = await getFromCache<Theme>('last_theme');
    return legacyTheme ? sanitizeTheme(legacyTheme, FALLBACK_AI_DUAL_THEME.dark) : null;
}
