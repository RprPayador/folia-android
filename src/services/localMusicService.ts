// Compatibility facade re-exporting all public local music service symbols from src/services/localMusic/*.

export {
    EMBEDDED_METADATA_VERSION,
    LOCAL_MUSIC_UPDATED_EVENT,
    LOCAL_MUSIC_SCAN_PROGRESS_EVENT,
    LocalFolderUnavailableError,
    LocalFolderAccessLostError,
    extractMetadataFromFilename,
} from './localMusic/pathAndSnapshot';

export {
    querySavedHandlePermission,
    getAudioFromLocalSong,
    getFileFromLocalSong,
    getLocalSongArrayBuffer,
    ensureLocalSongCoverAsset,
    getAudioFromFile,
} from './localMusic/handleAndCover';

export {
    importFolder,
    importDirectoryHandle,
} from './localMusic/importAndHydration';

export {
    deleteLocalSong,
    deleteSongsByIds,
    removeImportedRoot,
    probeLocalRootAccess,
    reauthorizeLocalRoot,
    resyncFolder,
    resyncAllFolders,
    clearFolderIgnore,
    deleteFolderSongs,
    type LocalFolderRescanOptions,
    type LocalRootAccess,
    type LocalRootReauthorizeResult,
} from './localMusic/rootLifecycle';

export {
    matchLyrics,
} from './localMusic/lyricMatcher';
