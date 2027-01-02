// src/stores/storagePrimitives.ts
// The localStorage read/write primitives every settings store shares.
//
// Moved out of useSettingsUiStore so the domain stores split out of it do not have to import
// from each other just to read a boolean. Behaviour is unchanged, including the SSR guard.

type WebStorageKind = 'localStorage' | 'sessionStorage';

const getSafeStorage = (kind: WebStorageKind): Storage | null => {
    try {
        const windowStorage = typeof window !== 'undefined'
            ? (window as { localStorage?: Storage; sessionStorage?: Storage })[kind]
            : undefined;
        if (windowStorage) {
            return windowStorage;
        }
        const globalStorage = kind === 'localStorage'
            ? (typeof localStorage !== 'undefined' ? localStorage : undefined)
            : (typeof sessionStorage !== 'undefined' ? sessionStorage : undefined);
        if (globalStorage) {
            return globalStorage;
        }
        return null;
    } catch {
        return null;
    }
};

const getSafeLocalStorage = (): Storage | null => getSafeStorage('localStorage');
const getSafeSessionStorage = (): Storage | null => getSafeStorage('sessionStorage');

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

/** The stored string, or null where there is none (or `unavailableFallback` when storage cannot be read). */
export const readStoredString = (key: string, unavailableFallback: string | null = null): string | null => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return unavailableFallback;
    }
    try {
        return storage.getItem(key);
    } catch {
        return unavailableFallback;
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
export const setStoredJson = (key: string, value: unknown, onWriteError?: (error: unknown) => void): void => {
    const storage = getSafeLocalStorage();
    if (!storage) {
        return;
    }
    try {
        storage.setItem(key, JSON.stringify(value));
    } catch (error) {
        onWriteError?.(error);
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

/** The session-stored string, or null where there is none (or sessionStorage cannot be read). */
export const readSessionString = (key: string): string | null => {
    const storage = getSafeSessionStorage();
    if (!storage) {
        return null;
    }
    try {
        return storage.getItem(key);
    } catch {
        return null;
    }
};

/** Stores a string in sessionStorage safely, ignoring quota or security failures. */
export const setSessionString = (key: string, value: string): void => {
    const storage = getSafeSessionStorage();
    if (!storage) {
        return;
    }
    try {
        storage.setItem(key, value);
    } catch {
        // Storage may be unavailable or full in restricted WebViews; keep in-memory state.
    }
};

/** Parses session-stored JSON safely, returning null when missing, unreadable, or malformed. */
export const readSessionJson = (key: string, onParseError?: (error: unknown) => void): unknown => {
    const stored = readSessionString(key);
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

/** Serializes and stores a JSON value in sessionStorage safely, ignoring quota or security failures. */
export const setSessionJson = (key: string, value: unknown): void => {
    const storage = getSafeSessionStorage();
    if (!storage) {
        return;
    }
    try {
        storage.setItem(key, JSON.stringify(value));
    } catch {
        // Storage may be unavailable or full in restricted WebViews; keep in-memory state.
    }
};

/** Removes a key from sessionStorage safely, ignoring unavailable-storage failures. */
export const removeSessionKey = (key: string): void => {
    const storage = getSafeSessionStorage();
    if (!storage) {
        return;
    }
    try {
        storage.removeItem(key);
    } catch {
        // Storage may be unavailable in restricted WebViews; ignore deletion failure.
    }
};
