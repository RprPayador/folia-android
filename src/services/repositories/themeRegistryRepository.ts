import { appDatabase, type ThemeRegistryRecord } from '../appDatabase';

// src/services/repositories/themeRegistryRepository.ts
// Encapsulates the dedicated theme sync registry table.

export const readThemeRegistryEntries = async <T>(): Promise<T[]> => (
  await appDatabase.theme_registry.toArray() as T[]
);

export const readThemeRegistryEntry = async <T>(fingerprint: string): Promise<T | null> => {
    if (!fingerprint) {
        return null;
    }
    const entry = await appDatabase.theme_registry.get(fingerprint);
    return (entry as T | undefined) ?? null;
};

export const readThemeRegistryEntriesByFingerprints = async <T>(
    fingerprints: readonly string[],
): Promise<Map<string, T>> => {
    const result = new Map<string, T>();
    const uniqueFingerprints = Array.from(new Set(fingerprints.filter(Boolean)));
    if (uniqueFingerprints.length === 0) {
        return result;
    }
    const entries = await appDatabase.theme_registry.bulkGet(uniqueFingerprints);
    entries.forEach((entry, index) => {
        if (entry !== undefined) {
            result.set(uniqueFingerprints[index], entry as T);
        }
    });
    return result;
};

export const writeThemeRegistryEntries = async <T extends ThemeRegistryRecord>(entries: T[]): Promise<void> => {
  if (entries.length > 0) {
    await appDatabase.theme_registry.bulkPut(entries);
  }
};

export const clearThemeRegistryEntries = async (): Promise<void> => {
  await appDatabase.theme_registry.clear();
};

export const replaceThemeRegistryEntries = async (entries: ThemeRegistryRecord[]): Promise<void> => {
  await appDatabase.transaction('rw', appDatabase.theme_registry, async () => {
    await appDatabase.theme_registry.clear();
    if (entries.length > 0) {
      await appDatabase.theme_registry.bulkPut(entries);
    }
  });
};

