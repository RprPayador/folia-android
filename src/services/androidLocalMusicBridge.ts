// Compatibility facade re-exporting all public Android local music bridge symbols from src/services/androidLocalMusic/*.

export {
    type AndroidLocalRootRecord,
    type AndroidLocalRootsMap,
    type AndroidLocalImportHooks,
    type AndroidLocalRootAccess,
    type AndroidLocalReauthorizeResult,
} from './androidLocalMusic/types';

export {
    getAndroidLocalRoots,
    resolveAndroidRootTreeUri,
} from './androidLocalMusic/rootRegistry';

export {
    buildSnapshotTreeFromScanResult,
} from './androidLocalMusic/snapshotAndAssets';

export {
    importAndroidLocalFolder,
} from './androidLocalMusic/scanOrchestrator';

export {
    resolveAndroidLocalAudioUrl,
    fetchAndroidLocalSongBlob,
    ensureAndroidLocalSongCoverAsset,
} from './androidLocalMusic/mediaAndCover';

export {
    probeAndroidLocalRootAccess,
    reauthorizeAndroidLocalRoot,
    releaseAndroidLocalRoot,
    cleanupAndroidLocalRootsIfUnused,
    cleanupAndroidLocalRootIfUnused,
} from './androidLocalMusic/rootLifecycle';
