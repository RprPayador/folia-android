// src/stores/storagePrimitives.ts
// The localStorage read/write primitives every settings store shares.
//
// Moved out of useSettingsUiStore so the domain stores split out of it do not have to import
// from each other just to read a boolean. Behaviour is unchanged, including the SSR guard.

const getSafeLocalStorage = (): Storage | null => {
    try {
        const windowStorage = typeof window !== 'undefined'
            ? (window as { localStorage?: Storage }).localStorage
            : undefined;
        if (windowStorage) {
            return windowStorage;
        }
        if (typeof localStorage !== 'undefined') {
            return localStorage;
        }
        return null;
    } catch {
        return null;
    }
};

export const getStoredBoolean = (key: string, fallback: boolean) => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return fallback;
    }

    try {
        const saved = storage.getItem(key);
        return saved !== null ? saved === 'true' : fallback;
    } catch {
        return fallback;
    }
};

export const setStoredBoolean = (key: string, value: boolean) => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return;
    }
    try {
        storage.setItem(key, String(value));
    } catch {
        // Storage may be unavailable or full in restricted WebViews; keep in-memory state.
    }
};

export const setStoredString = (key: string, value: string) => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return;
    }
    try {
        storage.setItem(key, value);
    } catch {
        // Storage may be unavailable or full in restricted WebViews; keep in-memory state.
    }
};

/** The stored string, or null where there is none (or the storage cannot be read). */
export const readStoredString = (key: string): string | null => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return null;
    }
    try {
        return storage.getItem(key);
    } catch {
        return null;
    }
};

export const getStoredString = (key: string, fallback: string) => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return fallback;
    }

    try {
        return storage.getItem(key) || fallback;
    } catch {
        return fallback;
    }
};

/** Parses stored JSON safely, returning null when missing, unreadable, or malformed. */
export const readStoredJson = (key: string, onParseError?: (error: unknown) => void): unknown => {
    const stored = readStoredString(key);
    if (!stored) {
        return null;
    }
    try {
        return JSON.parse(stored) as unknown;
    } catch (error) {
        onParseError?.(error);
        return null;
    }
};

/** Serializes and stores a JSON value safely, ignoring storage quota or security failures. */
export const setStoredJson = (key: string, value: unknown): void => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return;
    }
    try {
        storage.setItem(key, JSON.stringify(value));
    } catch {
        // Storage may be unavailable or full in restricted WebViews; keep in-memory state.
    }
};

/** Every stored key that starts with one of `prefixes` (Folium 2.0: a source's own keys, for its "clear data"). */
export const listStoredKeysStartingWith = (prefixes: readonly string[]): string[] => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return [];
    }
    try {
        const keys: string[] = [];
        for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index);
            if (key !== null && prefixes.some((prefix) => key.startsWith(prefix))) keys.push(key);
        }
        return keys;
    } catch {
        return [];
    }
};

export const removeStoredKey = (key: string) => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return;
    }
    try {
        storage.removeItem(key);
    } catch {
        // Storage may be unavailable in restricted WebViews; ignore deletion failure.
    }
};
