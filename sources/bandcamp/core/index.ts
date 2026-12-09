import type { FoliumSourceDef } from '@folia/folium';
import { setBandcampEnv, type BandcampSourceEnv } from './bandcampEnv';
import { createBandcampSource, resetBandcampRuntimeCache } from './bandcampProvider';

// Public core entrypoint for the Bandcamp Folium 2 source mod.

export type {
    BandcampAuthStatus,
    BandcampProxyRequest,
    BandcampProxyResponse,
    BandcampSourceEnv,
    BandcampTransport,
    BandcampWebLoginResult,
} from './bandcampEnv';
export { BANDCAMP_COVER_HOSTS as COVER_HOSTS, bandcampArtUrl, bandcampCovers, bandcampPhotoUrl } from './bandcampCovers';
export {
    buildBandcampCollectionId,
    buildBandcampSongId,
    decodeHtmlEntities,
    extractHtmlDataJson,
    formatBandcampPlainLyrics,
    isBandcampFastlyChallengeHtml,
    normalizeBandcampUrl,
    parseBandcampElasticSearchJson,
    parseBandcampFuzzySearchJson,
    parseBandcampSearchHtml,
    parseCollectionSummary,
    parseDiscoverResponse,
    parseDiscoverV3Response,
    parseFanCollectionItems,
    parseFanProfileAvatar,
    parseMusicFeedHtml,
    parseMusicFeedUpdates,
    parseTralbumData,
    parseTralbumHtml,
    type BandcampCollectionSummary,
    type BandcampDiscoverPage,
    type BandcampFanItemsPage,
    type BandcampFeedStoryItem,
    type BandcampFeedSubtitleBuilder,
    type BandcampMusicFeedPage,
    type BandcampParsedTralbum,
    type BandcampSearchResult,
} from './bandcampParsers';

/** Registers and returns the Bandcamp FoliumSourceDef. */
export const createSource = (env: BandcampSourceEnv): FoliumSourceDef => {
    setBandcampEnv(env);
    resetBandcampRuntimeCache();
    return createBandcampSource();
};

/** Clears Bandcamp in-memory session and metadata caches on teardown. */
export const disposeSource = (): void => {
    resetBandcampRuntimeCache();
};
