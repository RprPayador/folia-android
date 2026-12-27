import type { SafeStorageLike } from './osEncryption.ts';

// packages/folium-source-kit/src/main/sealAsSafeStorage.ts
// 将主进程 `api.seal`（结构化匹配 FoliumSourceSeal）适配为 Electron `safeStorage` 形态，供各音源会话仓库与桥接层复用。

/** 与 FoliumSourceSeal 结构一致的最小接口，保持包独立性（D308），不直接导入 @folia/folium。 */
export interface SealLike {
    available(): boolean;
    seal(plain: string): string;
    open(sealed: string): string;
}

/** 将 `api.seal` 包装为 `SafeStorageLike`。 */
export const sealAsSafeStorage = (seal: SealLike): SafeStorageLike => ({
    isEncryptionAvailable: () => seal.available(),
    encryptString: text => Buffer.from(seal.seal(text), 'base64'),
    decryptString: sealed => seal.open(sealed.toString('base64')),
});
