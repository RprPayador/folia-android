import type { UnifiedSong } from '../../types';
import type { MediaId, ProviderCollection, ProviderPage } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';

// "One song per album" queue for Bandcamp's Music Feed: each feed card names a representative track
// (`providerData.featuredTrack`); when the card has none (or its detail is missing) the album's first
// playable track stands in. Cards are resolved a few at a time so the button answers quickly.

export interface BandcampFeaturedQueueDeps {
    getSongDetail: (id: MediaId) => Promise<UnifiedSong | null>;
    getAlbumTracks: (collection: ProviderCollection) => Promise<ProviderPage<UnifiedSong>>;
}

const readFeaturedTrackId = (collection: ProviderCollection): MediaId | undefined => {
    const hint = collection.providerData?.featuredTrack;
    if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return undefined;
    const id = (hint as { id?: unknown }).id;
    if (typeof id === 'string' && id.trim()) return id;
    if (typeof id === 'number' && Number.isFinite(id)) return id;
    return undefined;
};

/** Resolves one feed album's representative song: the named featured track, else the first playable album track. */
export const resolveBandcampFeaturedSong = async (
    collection: ProviderCollection,
    deps: BandcampFeaturedQueueDeps,
): Promise<UnifiedSong | null> => {
    const featuredId = readFeaturedTrackId(collection);
    if (featuredId !== undefined) {
        const song = await deps.getSongDetail(featuredId).catch(() => null);
        if (song) return song;
    }
    const page = await deps.getAlbumTracks(collection).catch(() => null);
    if (!page || page.items.length === 0) return null;
    if (featuredId !== undefined) {
        const matched = page.items.find(song => String(song.id) === String(featuredId));
        if (matched) return matched;
    }
    return page.items[0];
};

const defaultDeps: BandcampFeaturedQueueDeps = {
    getSongDetail: id => omni.getSongDetail('bandcamp', id),
    getAlbumTracks: collection => omni.getCollectionTracks(collection, { limit: 10, offset: 0 }),
};

/**
 * Builds the queue of one representative song per feed album, in feed order, dropping duplicates and
 * albums with nothing playable. `concurrency` caps how many cards are resolved at once.
 */
export const collectBandcampFeedQueue = async (
    collections: readonly ProviderCollection[],
    deps: BandcampFeaturedQueueDeps = defaultDeps,
    concurrency = 4,
): Promise<UnifiedSong[]> => {
    const results: Array<UnifiedSong | null> = new Array(collections.length).fill(null);
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(concurrency, collections.length));
    const workers = Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= collections.length) return;
            results[index] = await resolveBandcampFeaturedSong(collections[index], deps);
        }
    });
    await Promise.all(workers);

    const seen = new Set<string>();
    const queue: UnifiedSong[] = [];
    for (const song of results) {
        if (!song) continue;
        const key = `${song.sourceRef?.kind === 'online' ? song.sourceRef.providerId : 'bandcamp'}:${String(song.id)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(song);
    }
    return queue;
};

/** Builds the one-per-album queue and starts playback from its first song, with the whole queue as context. */
export const playBandcampFeedQueue = async (
    collections: readonly ProviderCollection[],
    onPlaySong: (song: UnifiedSong, queue: UnifiedSong[]) => void,
    deps: BandcampFeaturedQueueDeps = defaultDeps,
    concurrency = 4,
): Promise<UnifiedSong[]> => {
    const queue = await collectBandcampFeedQueue(collections, deps, concurrency);
    if (queue.length > 0) onPlaySong(queue[0], queue);
    return queue;
};
