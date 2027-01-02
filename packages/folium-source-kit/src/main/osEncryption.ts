// packages/folium-source-kit/src/main/osEncryption.ts
// 系统加密可用性校验：主进程与音源模组共用的唯一判断，在 Linux 降级为 basic_text 时拒绝落盘。

/** 与 Electron safeStorage 兼容的结构化接口，不直接依赖 electron 或 @folia/folium。 */
export interface SafeStorageLike {
    isEncryptionAvailable(): boolean;
    getSelectedStorageBackend?(): string;
    encryptString(text: string): Buffer;
    decryptString(sealed: Buffer): string;
}

/**
 * 校验当前运行环境能否使用系统加密。
 * Linux 无密钥环时 Electron 会退回到仅做混淆的 `basic_text` 后端，此处一律视为不可用。
 * 未传 `platform` 时同样检查 `getSelectedStorageBackend()` 是否返回 `basic_text`。
 */
export function assertEncryptionAvailable(
    safeStorage: Partial<SafeStorageLike> | null | undefined,
    platform?: string,
): void {
    if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') {
        throw new Error('Electron safeStorage is unavailable');
    }
    if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Electron safeStorage encryption is unavailable');
    }
    const shouldCheckBackend = platform === undefined || platform === 'linux';
    const backend = shouldCheckBackend && typeof safeStorage.getSelectedStorageBackend === 'function'
        ? safeStorage.getSelectedStorageBackend()
        : null;
    if (backend === 'basic_text') {
        throw new Error('Electron safeStorage selected the unencrypted basic_text backend');
    }
}

export interface EncryptionDiagnostics {
    available: boolean;
    backend: string | null;
}

/**
 * 只读诊断当前运行环境的系统加密状态，返回可用性与后端名称（Linux 下返回 `getSelectedStorageBackend()` 结果）。
 * 与 `assertEncryptionAvailable` 保持同一判定源：`basic_text` 视为不可用。
 */
export function getEncryptionDiagnostics(
    safeStorage: Partial<SafeStorageLike> | null | undefined,
    platform?: string,
): EncryptionDiagnostics {
    if (!safeStorage) {
        return { available: false, backend: null };
    }
    const shouldCheckBackend = platform === undefined || platform === 'linux';
    let backend: string | null = null;
    if (shouldCheckBackend && typeof safeStorage.getSelectedStorageBackend === 'function') {
        try {
            backend = safeStorage.getSelectedStorageBackend();
        } catch {
            return { available: false, backend: null };
        }
    }
    let encryptionAvailableFlag = false;
    if (typeof safeStorage.isEncryptionAvailable === 'function') {
        try {
            encryptionAvailableFlag = safeStorage.isEncryptionAvailable();
        } catch {
            return { available: false, backend: null };
        }
    }
    return {
        available: encryptionAvailableFlag && backend !== 'basic_text',
        backend,
    };
}

/** 当前运行环境是否可进行系统加密加解密（等价于 `assertEncryptionAvailable` 不抛错）。 */
export const encryptionAvailable = (
    safeStorage: Partial<SafeStorageLike> | null | undefined,
    platform?: string,
): boolean => {
    try {
        assertEncryptionAvailable(safeStorage, platform);
        return true;
    } catch {
        return false;
    }
};
