import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getSyncConfig,
    getSyncStatus,
    isSyncConfigured,
    saveSyncConfig,
    setSyncStatus,
    subscribeSyncConfig,
    subscribeSyncStatus,
} from '@/services/sync/syncConfig';
import { SYNC_PROVIDER } from '@/services/sync/syncTypes';

// test/unit/sync/syncConfig.test.ts
// Verifies syncConfig persistence, normalization, event subscriptions, SSR safety, and storage exception fallback.

const SYNC_CONFIG_STORAGE_KEY = 'folia_sync_config_v1';
const SYNC_STATUS_STORAGE_KEY = 'folia_sync_status_v1';

const createLocalStorageMock = () => {
    const values = new Map<string, string>();
    return {
        getItem: vi.fn((key: string) => values.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
            values.set(key, value);
        }),
        removeItem: vi.fn((key: string) => {
            values.delete(key);
        }),
        clear: vi.fn(() => {
            values.clear();
        }),
        key: vi.fn((index: number) => Array.from(values.keys())[index] ?? null),
        get length() {
            return values.size;
        },
    } satisfies Storage;
};

const createWindowMock = (storage: Storage) => {
    const target = new EventTarget();
    return {
        localStorage: storage,
        dispatchEvent: vi.fn((event: Event) => target.dispatchEvent(event)),
        addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
            target.addEventListener(type, listener);
        }),
        removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
            target.removeEventListener(type, listener);
        }),
    };
};

describe('syncConfig', () => {
    let storage: ReturnType<typeof createLocalStorageMock>;
    let windowMock: ReturnType<typeof createWindowMock>;

    beforeEach(() => {
        storage = createLocalStorageMock();
        windowMock = createWindowMock(storage);
        vi.stubGlobal('window', windowMock);
        vi.stubGlobal('localStorage', storage);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('returns default config and status when storage is empty', () => {
        expect(getSyncConfig()).toEqual({
            provider: SYNC_PROVIDER,
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
        });
        expect(getSyncStatus()).toEqual({
            state: 'idle',
            lastSyncAt: null,
            lastError: null,
        });
        expect(isSyncConfigured()).toBe(false);
    });

    it('falls back to defaults when stored JSON is corrupted or not an object', () => {
        storage.setItem(SYNC_CONFIG_STORAGE_KEY, '{broken-json');
        storage.setItem(SYNC_STATUS_STORAGE_KEY, 'not-json');

        expect(getSyncConfig()).toEqual({
            provider: SYNC_PROVIDER,
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
        });
        expect(getSyncStatus()).toEqual({
            state: 'idle',
            lastSyncAt: null,
            lastError: null,
        });

        storage.setItem(SYNC_CONFIG_STORAGE_KEY, 'null');
        storage.setItem(SYNC_STATUS_STORAGE_KEY, '[]');
        expect(getSyncConfig()).toEqual({
            provider: SYNC_PROVIDER,
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
        });
        expect(getSyncStatus()).toEqual({
            state: 'idle',
            lastSyncAt: null,
            lastError: null,
        });
    });

    it('trims fields, strips trailing slashes on saveSyncConfig, and normalizes reads', () => {
        saveSyncConfig({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: '  https://sync.example.com///  ',
            authToken: '  my-secret-token  ',
        });

        const persisted = JSON.parse(storage.getItem(SYNC_CONFIG_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
        expect(persisted).toEqual({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'my-secret-token',
        });
        expect(getSyncConfig()).toEqual({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'my-secret-token',
        });
        expect(isSyncConfigured()).toBe(true);

        // Stored values with extra whitespace or non-string fields are normalized on read.
        storage.setItem(SYNC_CONFIG_STORAGE_KEY, JSON.stringify({
            provider: 'legacy-provider',
            enabled: 1,
            workerBaseUrl: '  https://other.example.com  ',
            authToken: 12345,
        }));
        expect(getSyncConfig()).toEqual({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: 'https://other.example.com',
            authToken: '',
        });
        expect(isSyncConfigured()).toBe(false);
    });

    it('evaluates isSyncConfigured with explicit config overrides', () => {
        expect(isSyncConfigured({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'token',
        })).toBe(true);
        expect(isSyncConfigured({
            provider: SYNC_PROVIDER,
            enabled: false,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'token',
        })).toBe(false);
        expect(isSyncConfigured({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: '',
            authToken: 'token',
        })).toBe(false);
    });

    it('merges partial status updates in setSyncStatus and notifies subscribers until unsubscribed', () => {
        const configListener = vi.fn();
        const statusListener = vi.fn();

        const unsubscribeConfig = subscribeSyncConfig(configListener);
        const unsubscribeStatus = subscribeSyncStatus(statusListener);

        saveSyncConfig({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'token',
        });
        expect(configListener).toHaveBeenCalledTimes(1);

        setSyncStatus({ state: 'syncing', lastError: null });
        expect(getSyncStatus()).toEqual({
            state: 'syncing',
            lastSyncAt: null,
            lastError: null,
        });
        expect(statusListener).toHaveBeenCalledTimes(1);

        setSyncStatus({ state: 'success', lastSyncAt: '2026-07-08T12:00:00.000Z' });
        expect(getSyncStatus()).toEqual({
            state: 'success',
            lastSyncAt: '2026-07-08T12:00:00.000Z',
            lastError: null,
        });
        expect(statusListener).toHaveBeenCalledTimes(2);

        unsubscribeConfig();
        unsubscribeStatus();

        saveSyncConfig({
            provider: SYNC_PROVIDER,
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
        });
        setSyncStatus({ state: 'error', lastError: 'boom' });

        expect(configListener).toHaveBeenCalledTimes(1);
        expect(statusListener).toHaveBeenCalledTimes(2);
    });

    it('behaves safely in SSR environments where window is undefined', () => {
        vi.stubGlobal('window', undefined);

        expect(getSyncConfig()).toEqual({
            provider: SYNC_PROVIDER,
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
        });
        expect(getSyncStatus()).toEqual({
            state: 'idle',
            lastSyncAt: null,
            lastError: null,
        });

        expect(() => saveSyncConfig({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'token',
        })).not.toThrow();
        expect(() => setSyncStatus({ state: 'syncing' })).not.toThrow();

        const unsubscribeConfig = subscribeSyncConfig(vi.fn());
        const unsubscribeStatus = subscribeSyncStatus(vi.fn());
        expect(() => unsubscribeConfig()).not.toThrow();
        expect(() => unsubscribeStatus()).not.toThrow();
    });

    it('degrades gracefully when localStorage.getItem or setItem throws SecurityError or QuotaExceededError', () => {
        const securityError = new DOMException('Storage access denied', 'SecurityError');
        const quotaError = new DOMException('Storage quota exceeded', 'QuotaExceededError');

        storage.getItem.mockImplementation(() => {
            throw securityError;
        });
        storage.setItem.mockImplementation(() => {
            throw quotaError;
        });

        expect(getSyncConfig()).toEqual({
            provider: SYNC_PROVIDER,
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
        });
        expect(getSyncStatus()).toEqual({
            state: 'idle',
            lastSyncAt: null,
            lastError: null,
        });

        const configListener = vi.fn();
        const statusListener = vi.fn();
        subscribeSyncConfig(configListener);
        subscribeSyncStatus(statusListener);

        expect(() => saveSyncConfig({
            provider: SYNC_PROVIDER,
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'token',
        })).not.toThrow();
        expect(() => setSyncStatus({ state: 'error', lastError: 'quota' })).not.toThrow();

        expect(configListener).toHaveBeenCalledTimes(1);
        expect(statusListener).toHaveBeenCalledTimes(1);
    });
});
