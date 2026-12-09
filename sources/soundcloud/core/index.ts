import type { FoliumSourceDef } from '@folia/folium';
import { setSoundCloudEnv, type SoundCloudSourceEnv } from './soundcloudEnv';
import { createSoundCloudSource, resetSoundCloudRuntimeCache } from './soundcloudProvider';

// Public core entrypoint for the SoundCloud Folium 2 source mod.

export type {
    SoundCloudAuthStatus,
    SoundCloudProxyRequest,
    SoundCloudProxyResponse,
    SoundCloudSourceEnv,
    SoundCloudTransport,
    SoundCloudWebLoginResult,
} from './soundcloudEnv';
export {
    SOUNDCLOUD_COVER_HOSTS as COVER_HOSTS,
    normalizeSoundCloudCoverUrl,
    soundcloudCovers,
} from './soundcloudCovers';
export {
    SOUNDCLOUD_API_ORIGIN,
    SOUNDCLOUD_ORIGIN,
    extractSoundCloudBundleUrls,
    extractSoundCloudClientIdFromJs,
    peekCachedSoundCloudClientId,
    requestSoundCloudApi,
    resetSoundCloudClientIdCache,
    resolveSoundCloudClientId,
    withSoundCloudClientId,
    type SoundCloudApiRequestOptions,
} from './soundcloudClientId';
export {
    SOUNDCLOUD_LIKES_COLLECTION_ID,
    buildSoundCloudAlbumId,
    buildSoundCloudPlaylistId,
    buildSoundCloudSystemPlaylistId,
    buildSoundCloudTrackId,
    curateSoundCloudSelectionSections,
    extractSoundCloudNumericId,
    extractSoundCloudSystemPlaylistUrn,
    parseSoundCloudCharts,
    parseSoundCloudLibrary,
    parseSoundCloudMediaUrlResponse,
    parseSoundCloudMixedSelections,
    parseSoundCloudPlaylist,
    parseSoundCloudSearchCollections,
    parseSoundCloudSearchTracks,
    parseSoundCloudStream,
    parseSoundCloudSystemPlaylist,
    parseSoundCloudTrack,
    parseSoundCloudTrackLikes,
    parseSoundCloudUser,
    rankSoundCloudSelectionSections,
    rankSoundCloudTranscodings,
    readStoredTranscodings,
    selectSoundCloudTranscoding,
    wrapSoundCloudTrackAsCollection,
    type SoundCloudAccountProfile,
    type SoundCloudMixedSelectionsPage,
    type SoundCloudParsedPlaylistDetail,
    type SoundCloudSelectedTranscoding,
    type SoundCloudStreamPage,
    type SoundCloudStreamSubtitleBuilder,
    type SoundCloudTranscodingSummary,
} from './soundcloudParsers';

/** Registers and returns the SoundCloud FoliumSourceDef. */
export const createSource = (env: SoundCloudSourceEnv): FoliumSourceDef => {
    setSoundCloudEnv(env);
    resetSoundCloudRuntimeCache({ keepPersistedClientId: true });
    return createSoundCloudSource();
};

/** Clears SoundCloud in-memory session, client_id, and metadata caches on teardown. */
export const disposeSource = (): void => {
    resetSoundCloudRuntimeCache({ keepPersistedClientId: true });
};
