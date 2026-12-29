import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    clearLocalCoverBinaries,
    hasLocalCoverBinary,
    isLocalCoverAndroidRuntimeSupported,
    isLocalCoverAssetRuntimeSupported,
    isLocalCoverWebRuntimeSupported,
    removeLocalCoverBinaries,
    removeLocalCoverBinary,
    writeLocalCoverBinary,
} from '../../../src/services/localCoverBinaryStore';

// test/unit/services/localCoverBinaryStore.test.ts
// Verifies Android WebView is excluded from Web OPFS runtime detection and routes cover binary operations to the Android native bridge.

const ASSET_ID_A = `sha256:${'a'.repeat(64)}`;
const ASSET_ID_B = `sha256:${'b'.repeat(64)}`;

const createMockAndroidBridge = () => ({
    hasLocalCoverAsset: vi.fn(async () => ({ exists: true })),
    saveLocalCoverAsset: vi.fn(async ({ mimeType }: { assetId: string; mimeType: string; dataBase64: string }) => ({
        saved: true,
        mimeType,
        size: 12,
    })),
    removeLocalCoverAsset: vi.fn(async () => ({ removed: true })),
    removeLocalCoverAssets: vi.fn(async ({ assetIds }: { assetIds: string[] }) => ({
        removedCount: assetIds.length,
    })),
    clearLocalCoverAssets: vi.fn(async () => ({ cleared: true })),
});

const stubAndroidCapacitorWindow = (pluginOverrides: Record<string, unknown>) => {
    vi.stubGlobal('window', {
        location: { protocol: 'https:', hostname: 'localhost' },
        isSecureContext: true,
        Capacitor: {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: pluginOverrides,
            },
        },
    });
    vi.stubGlobal('navigator', {
        storage: {
            getDirectory: vi.fn(),
        },
    });
};

describe('localCoverBinaryStore Android native bridge', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('excludes Android Capacitor WebView from Web OPFS runtime detection even when navigator.storage.getDirectory exists', () => {
        const bridge = createMockAndroidBridge();
        stubAndroidCapacitorWindow(bridge);

        expect(isLocalCoverWebRuntimeSupported()).toBe(false);
        expect(isLocalCoverAndroidRuntimeSupported()).toBe(true);
        expect(isLocalCoverAssetRuntimeSupported()).toBe(true);
    });

    it('reports no supported local cover runtime on Android when the native cover bridge is absent', () => {
        stubAndroidCapacitorWindow({});

        expect(isLocalCoverWebRuntimeSupported()).toBe(false);
        expect(isLocalCoverAndroidRuntimeSupported()).toBe(false);
        expect(isLocalCoverAssetRuntimeSupported()).toBe(false);
    });

    it('routes has, write, remove, batch remove, and clear calls through the Android native cover bridge', async () => {
        const bridge = createMockAndroidBridge();
        stubAndroidCapacitorWindow(bridge);

        const coverBlob = new Blob(['cover-binary'], { type: 'image/png' });

        expect(await hasLocalCoverBinary(ASSET_ID_A)).toBe(true);
        expect(bridge.hasLocalCoverAsset).toHaveBeenCalledWith({ assetId: ASSET_ID_A });

        const written = await writeLocalCoverBinary(ASSET_ID_A, coverBlob);
        expect(written).toEqual({
            backend: 'android',
            mimeType: 'image/png',
            size: coverBlob.size,
        });
        expect(bridge.saveLocalCoverAsset).toHaveBeenCalledWith({
            assetId: ASSET_ID_A,
            mimeType: 'image/png',
            dataBase64: btoa('cover-binary'),
        });

        await removeLocalCoverBinary(ASSET_ID_A);
        expect(bridge.removeLocalCoverAsset).toHaveBeenCalledWith({ assetId: ASSET_ID_A });

        await removeLocalCoverBinaries([ASSET_ID_A, ASSET_ID_B, ASSET_ID_A, 'invalid-id']);
        expect(bridge.removeLocalCoverAssets).toHaveBeenCalledWith({
            assetIds: [ASSET_ID_A, ASSET_ID_B],
        });

        await clearLocalCoverBinaries();
        expect(bridge.clearLocalCoverAssets).toHaveBeenCalledOnce();
    });

    it('preserves standard Web PWA OPFS detection outside Electron and Android', () => {
        vi.stubGlobal('window', {
            location: { protocol: 'https:', hostname: 'music.example.com' },
            isSecureContext: true,
        });
        vi.stubGlobal('navigator', {
            storage: {
                getDirectory: vi.fn(),
            },
        });

        expect(isLocalCoverAndroidRuntimeSupported()).toBe(false);
        expect(isLocalCoverWebRuntimeSupported()).toBe(true);
        expect(isLocalCoverAssetRuntimeSupported()).toBe(true);
    });
});
