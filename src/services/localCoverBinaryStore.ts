import {
  getAndroidLocalCoverBridge,
  getElectronBridgeWithMethods,
  isAndroidRuntime,
} from '../platform/runtime';
import type { LocalCoverAssetBackend } from '../types/localCover';
import { isBlob } from '../utils/blobGuards';

// src/services/localCoverBinaryStore.ts
// Persists canonical local covers outside IndexedDB with the same validated layout used by stable URLs.

const ASSET_ID_PATTERN = /^sha256:([0-9a-f]{64})$/;
const ALLOWED_MIME_TYPES = new Set([
  'image/avif',
  'image/bmp',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const OPFS_ROOT_DIRECTORY = 'folia-cache';
const OPFS_LOCAL_COVER_DIRECTORY = 'local-cover-assets';
const LOCAL_COVER_THUMBNAIL_SIZES = [512, 1024] as const;
const LOCAL_COVER_REMOVE_CONCURRENCY = 6;
const ELECTRON_BULK_REMOVE_CHUNK_SIZE = 200;
const ANDROID_BULK_REMOVE_CHUNK_SIZE = 200;
const BASE64_ENCODE_CHUNK_SIZE = 0x8000;

export interface LocalCoverBinaryWriteResult {
  backend: LocalCoverAssetBackend;
  mimeType: string;
  size: number;
}

interface LocalCoverFileDescriptor {
  id: string;
  mimeType: string;
  size: number;
  updatedAt: number;
}

export const isValidLocalCoverAssetId = (value: unknown): value is string => (
  typeof value === 'string' && ASSET_ID_PATTERN.test(value)
);

export const normalizeLocalCoverMimeType = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.toLowerCase();
  return ALLOWED_MIME_TYPES.has(normalized) ? normalized : null;
};

const getAssetDigest = (assetId: string): string | null => ASSET_ID_PATTERN.exec(assetId)?.[1] || null;

const getElectronLocalCoverBridge = () => getElectronBridgeWithMethods(
  'hasLocalCoverAsset',
  'saveLocalCoverAsset',
  'removeLocalCoverAsset',
);

const encodeArrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_ENCODE_CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_ENCODE_CHUNK_SIZE));
  }
  return btoa(binary);
};

export const isLocalCoverAndroidRuntimeSupported = (): boolean => (
  Boolean(getAndroidLocalCoverBridge())
);

export const isLocalCoverWebRuntimeSupported = (): boolean => {
  if (typeof window === 'undefined') return false;
  if (getElectronLocalCoverBridge()) return false;
  if (isAndroidRuntime()) return false;
  const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  return (window.location.protocol === 'https:' || isLocalhost)
    && window.isSecureContext
    && typeof navigator.storage?.getDirectory === 'function';
};

export const isLocalCoverAssetRuntimeSupported = (): boolean => (
  Boolean(getElectronLocalCoverBridge())
  || isLocalCoverAndroidRuntimeSupported()
  || isLocalCoverWebRuntimeSupported()
);

const getRawOpfsDirectory = async (create: boolean): Promise<FileSystemDirectoryHandle | null> => {
  const storage = typeof navigator !== 'undefined'
    ? (navigator as { storage?: StorageManager }).storage
    : undefined;
  if (!storage || typeof storage.getDirectory !== 'function') return null;
  try {
    const root = await storage.getDirectory();
    const cacheRoot = await root.getDirectoryHandle(OPFS_ROOT_DIRECTORY, { create });
    return await cacheRoot.getDirectoryHandle(OPFS_LOCAL_COVER_DIRECTORY, { create });
  } catch {
    return null;
  }
};

const getOpfsDirectory = async (create: boolean): Promise<FileSystemDirectoryHandle | null> => {
  if (!isLocalCoverWebRuntimeSupported()) return null;
  return getRawOpfsDirectory(create);
};

const getFileNames = (assetId: string) => {
  const digest = getAssetDigest(assetId);
  return digest ? { data: `${digest}.bin`, metadata: `${digest}.json` } : null;
};

const readOpfsDescriptor = async (
  directory: FileSystemDirectoryHandle,
  assetId: string,
): Promise<{ descriptor: LocalCoverFileDescriptor; file: File } | null> => {
  const names = getFileNames(assetId);
  if (!names) return null;
  try {
    const [file, rawMetadata] = await Promise.all([
      directory.getFileHandle(names.data).then(handle => handle.getFile()),
      directory.getFileHandle(names.metadata).then(handle => handle.getFile()).then(value => value.text()),
    ]);
    const descriptor = JSON.parse(rawMetadata) as Partial<LocalCoverFileDescriptor>;
    const mimeType = normalizeLocalCoverMimeType(descriptor.mimeType);
    if (descriptor.id !== assetId || !mimeType || descriptor.size !== file.size || file.size <= 0) return null;
    return {
      descriptor: { id: assetId, mimeType, size: file.size, updatedAt: Number(descriptor.updatedAt) || 0 },
      file,
    };
  } catch {
    return null;
  }
};

export const hasLocalCoverBinary = async (assetId: string): Promise<boolean> => {
  if (!isValidLocalCoverAssetId(assetId)) return false;
  const electronBridge = getElectronLocalCoverBridge();
  if (electronBridge) return electronBridge.hasLocalCoverAsset(assetId);
  const androidBridge = getAndroidLocalCoverBridge();
  if (androidBridge) {
    const result = await androidBridge.hasLocalCoverAsset({ assetId });
    return result.exists;
  }
  const directory = await getOpfsDirectory(false);
  return directory ? Boolean(await readOpfsDescriptor(directory, assetId)) : false;
};

export const writeLocalCoverBinary = async (
  assetId: string,
  value: unknown,
): Promise<LocalCoverBinaryWriteResult | null> => {
  const mimeType = isBlob(value) ? normalizeLocalCoverMimeType(value.type) : null;
  if (!isValidLocalCoverAssetId(assetId) || !isBlob(value) || value.size <= 0 || !mimeType) return null;

  const electronBridge = getElectronLocalCoverBridge();
  if (electronBridge) {
    await electronBridge.saveLocalCoverAsset(assetId, await value.arrayBuffer(), mimeType);
    return { backend: 'electron', mimeType, size: value.size };
  }

  const androidBridge = getAndroidLocalCoverBridge();
  if (androidBridge) {
    const dataBase64 = encodeArrayBufferToBase64(await value.arrayBuffer());
    await androidBridge.saveLocalCoverAsset({ assetId, mimeType, dataBase64 });
    return { backend: 'android', mimeType, size: value.size };
  }

  const directory = await getOpfsDirectory(true);
  const names = getFileNames(assetId);
  if (!directory || !names) return null;
  const dataHandle = await directory.getFileHandle(names.data, { create: true });
  const metadataHandle = await directory.getFileHandle(names.metadata, { create: true });
  const dataWritable = await dataHandle.createWritable();
  try {
    await dataWritable.write(value);
    await dataWritable.close();
  } catch (error) {
    await dataWritable.abort().catch(() => undefined);
    throw error;
  }
  const descriptor: LocalCoverFileDescriptor = {
    id: assetId,
    mimeType,
    size: value.size,
    updatedAt: Date.now(),
  };
  const metadataWritable = await metadataHandle.createWritable();
  try {
    await metadataWritable.write(JSON.stringify(descriptor));
    await metadataWritable.close();
  } catch (error) {
    await metadataWritable.abort().catch(() => undefined);
    await directory.removeEntry(names.data).catch(() => undefined);
    throw error;
  }
  return { backend: 'opfs', mimeType, size: value.size };
};

const isNotFoundError = (error: unknown): boolean => (
  typeof error === 'object'
  && error !== null
  && 'name' in error
  && (error as { name?: unknown }).name === 'NotFoundError'
);

const removeOpfsEntryIfPresent = async (
  directory: FileSystemDirectoryHandle,
  entryName: string,
): Promise<void> => {
  try {
    await directory.removeEntry(entryName);
  } catch (error) {
    if (isNotFoundError(error)) return;
    throw error;
  }
};

const removeOpfsAssetEntries = async (
  directory: FileSystemDirectoryHandle,
  assetId: string,
): Promise<void> => {
  const names = getFileNames(assetId);
  if (!names) return;
  const results = await Promise.allSettled([
    removeOpfsEntryIfPresent(directory, names.data),
    removeOpfsEntryIfPresent(directory, names.metadata),
    ...LOCAL_COVER_THUMBNAIL_SIZES.map(size => (
      removeOpfsEntryIfPresent(directory, `${names.data}.${size}.webp`)
    )),
  ]);
  const firstFailure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (firstFailure) throw firstFailure.reason;
};

const runWithConcurrency = async <T>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<void>,
): Promise<void> => {
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      await task(items[index]);
    }
  };
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
};

export const removeLocalCoverBinary = async (assetId: string): Promise<void> => {
  if (!isValidLocalCoverAssetId(assetId)) return;
  const electronBridge = getElectronLocalCoverBridge();
  if (electronBridge) {
    await electronBridge.removeLocalCoverAsset(assetId);
    return;
  }
  const androidBridge = getAndroidLocalCoverBridge();
  if (androidBridge) {
    await androidBridge.removeLocalCoverAsset({ assetId });
    return;
  }
  const directory = await getOpfsDirectory(false);
  const names = getFileNames(assetId);
  if (!directory || !names) return;
  await Promise.all([
    directory.removeEntry(names.data).catch(() => undefined),
    directory.removeEntry(names.metadata).catch(() => undefined),
    ...LOCAL_COVER_THUMBNAIL_SIZES.map(size => (
      directory.removeEntry(`${names.data}.${size}.webp`).catch(() => undefined)
    )),
  ]);
};

// Removes multiple cover binaries using chunked Electron/Android native bridges (with bounded fallback) or OPFS.
export const removeLocalCoverBinaries = async (assetIds: Iterable<string>): Promise<void> => {
  const uniqueIds = Array.from(new Set(Array.from(assetIds).filter(isValidLocalCoverAssetId)));
  if (uniqueIds.length === 0) return;

  const electronBridge = getElectronLocalCoverBridge();
  if (electronBridge) {
    const removeBatch = electronBridge.removeLocalCoverAssets;
    if (typeof removeBatch === 'function') {
      for (let index = 0; index < uniqueIds.length; index += ELECTRON_BULK_REMOVE_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(index, index + ELECTRON_BULK_REMOVE_CHUNK_SIZE);
        try {
          await removeBatch(chunk);
        } catch (error) {
          console.warn('[LocalCoverBinaryStore] Failed to remove local cover asset batch via Electron IPC', error);
        }
      }
      return;
    }
    const removeSingle = electronBridge.removeLocalCoverAsset;
    await runWithConcurrency(uniqueIds, LOCAL_COVER_REMOVE_CONCURRENCY, async assetId => {
      try {
        await removeSingle(assetId);
      } catch (error) {
        console.warn(`[LocalCoverBinaryStore] Failed to remove ${assetId} via Electron IPC`, error);
      }
    });
    return;
  }

  const androidBridge = getAndroidLocalCoverBridge();
  if (androidBridge) {
    const removeBatch = androidBridge.removeLocalCoverAssets;
    if (typeof removeBatch === 'function') {
      for (let index = 0; index < uniqueIds.length; index += ANDROID_BULK_REMOVE_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(index, index + ANDROID_BULK_REMOVE_CHUNK_SIZE);
        try {
          await removeBatch({ assetIds: chunk });
        } catch (error) {
          console.warn('[LocalCoverBinaryStore] Failed to remove local cover asset batch via Android bridge', error);
        }
      }
      return;
    }
    await runWithConcurrency(uniqueIds, LOCAL_COVER_REMOVE_CONCURRENCY, async assetId => {
      try {
        await androidBridge.removeLocalCoverAsset({ assetId });
      } catch (error) {
        console.warn(`[LocalCoverBinaryStore] Failed to remove ${assetId} via Android bridge`, error);
      }
    });
    return;
  }

  const directory = await getOpfsDirectory(false);
  if (!directory) return;
  await runWithConcurrency(uniqueIds, LOCAL_COVER_REMOVE_CONCURRENCY, async assetId => {
    try {
      await removeOpfsAssetEntries(directory, assetId);
    } catch (error) {
      console.warn(`[LocalCoverBinaryStore] Failed to remove ${assetId} from OPFS`, error);
    }
  });
};

export const clearLocalCoverBinaries = async (): Promise<void> => {
  const electronBridge = getElectronLocalCoverBridge();
  if (electronBridge) {
    await electronBridge.clearLocalCoverAssets();
    return;
  }
  const androidBridge = getAndroidLocalCoverBridge();
  if (androidBridge) {
    if (typeof androidBridge.clearLocalCoverAssets === 'function') {
      await androidBridge.clearLocalCoverAssets();
    }
    return;
  }
  if (!isLocalCoverWebRuntimeSupported()) return;
  try {
    const root = await navigator.storage.getDirectory();
    const cacheRoot = await root.getDirectoryHandle(OPFS_ROOT_DIRECTORY);
    await cacheRoot.removeEntry(OPFS_LOCAL_COVER_DIRECTORY, { recursive: true });
  } catch {
    // A missing local-cover directory is already clear.
  }
};

/** Reads a previously migrated OPFS local cover directly during one-time Android recovery. */
export const readLegacyOpfsLocalCoverBinary = async (assetId: string): Promise<Blob | null> => {
  if (!isValidLocalCoverAssetId(assetId)) return null;
  const directory = await getRawOpfsDirectory(false);
  if (!directory) return null;
  const entry = await readOpfsDescriptor(directory, assetId);
  if (!entry) return null;
  return entry.file.type === entry.descriptor.mimeType
    ? entry.file
    : entry.file.slice(0, entry.file.size, entry.descriptor.mimeType);
};

/** Removes a legacy OPFS local cover copy after migrating it into Android native storage. */
export const removeLegacyOpfsLocalCoverBinary = async (assetId: string): Promise<void> => {
  if (!isValidLocalCoverAssetId(assetId)) return;
  const directory = await getRawOpfsDirectory(false);
  if (!directory) return;
  await removeOpfsAssetEntries(directory, assetId);
};
