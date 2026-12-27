import type { SongResult } from '../../../../types';
import type { NavidromeGridViewCollectionDescriptor } from '../collection.contract';
import type { CollectionDetail, CollectionLoadError, CollectionResource } from '../../shared/resource.contract';
import { toNavidromeErrorInfo } from '../../../../services/navidromeService';
import { getPlaybackSongKey } from '../../../../utils/appPlaybackGuards';
import { collectionRevision } from '../collectionIdentity';
import { createCollectionResourceState } from './collectionResourceState.service';
import { resolveNavidromeGridViewTracks } from './navidromeCollectionTracks.service';

// src/library/core/collection/resource/navidromeCollectionResource.service.ts
// Navidrome 集合资源：一次取完，不分页、不缓存。不复用：随机歌曲每次打开都应该重新抽。
// 读失败（抛错，或者服务没给回答、没配服务器）时是错误态（status 'error'），带着读到的那些歌（歌手可能读到了
// 一部分专辑）：页面据此知道列表不完整，空着时说「加载失败」而不是「这里没有歌」。
// 专辑读到时连同专辑信息写进 detail：从歌曲跳过来的集合描述只有 id 和名字，页头靠它补全（#1039）。

export type NavidromeTracksLoader = (descriptor: NavidromeGridViewCollectionDescriptor) => Promise<{
    tracks: SongResult[];
    failed: boolean;
    detail?: CollectionDetail;
    error?: unknown;
}>;

const toNavidromeCollectionLoadError = (error: unknown): CollectionLoadError => {
    if (error === undefined) {
        return { kind: 'generic', message: '' };
    }
    const info = toNavidromeErrorInfo(error);
    return {
        kind: 'generic',
        message: info.message,
        cause: error,
    };
};

export const createNavidromeCollectionResource = (
    key: string,
    loadTracks: NavidromeTracksLoader = resolveNavidromeGridViewTracks,
): CollectionResource => {
    const state = createCollectionResourceState(key, 'navidrome');
    let generation = 0;
    let disposed = false;
    let lastDescriptor: NavidromeGridViewCollectionDescriptor | null = null;

    // 从头取一遍；更晚的一次加载或销毁会让这一次的结果作废。
    const load = async (descriptor: NavidromeGridViewCollectionDescriptor) => {
        const current = ++generation;
        state.set({
            status: 'loading',
            tracks: [],
            error: null,
            generation: current,
            revision: collectionRevision(descriptor),
        }, 'urgent');
        let tracks: SongResult[] = [];
        let failed = false;
        let detail: CollectionDetail | undefined;
        let loadError: unknown;
        try {
            ({ tracks, failed, detail, error: loadError } = await loadTracks(descriptor));
        } catch (error) {
            console.error('[LibraryUi] Failed to load Navidrome collection tracks:', error);
            failed = true;
            loadError = error;
        }
        if (disposed || current !== generation) return;
        state.set({
            ...(failed
                ? { status: 'error', tracks, error: toNavidromeCollectionLoadError(loadError) }
                : { status: 'ready', tracks, error: null }),
            ...(detail ? { detail } : {}),
        }, 'urgent');
    };

    let started = false;

    return {
        key,
        kind: 'navidrome',
        getSnapshot: state.get,
        subscribe: state.subscribe,
        ensure: (descriptor) => {
            if (disposed || descriptor.source !== 'navidrome') return;
            lastDescriptor = descriptor;
            if (started && state.get().revision === collectionRevision(descriptor)) return;
            started = true;
            void load(descriptor);
        },
        reload: () => {
            if (disposed || !lastDescriptor || state.get().status === 'loading') return;
            started = true;
            void load(lastDescriptor);
        },
        resumeSync: () => {},
        canReuse: () => false,
        pause: () => {
            generation += 1;
        },
        dispose: () => {
            disposed = true;
            generation += 1;
            state.clear();
        },
        removeTracks: async (match) => {
            state.set({ tracks: state.get().tracks.filter(track => !match(track)) }, 'urgent');
        },
        removeAt: (index, expectedKey) => {
            const current = state.get().tracks;
            if (!current[index] || getPlaybackSongKey(current[index]) !== expectedKey) return false;
            state.set({ tracks: current.filter((_, position) => position !== index) }, 'urgent');
            return true;
        },
        replaceTrackAt: (index, expectedKey, next) => {
            const current = state.get().tracks;
            if (!current[index] || getPlaybackSongKey(current[index]) !== expectedKey) return false;
            state.set({ tracks: current.map((track, position) => (position === index ? next : track)) }, 'urgent');
            return true;
        },
        replaceAll: async (loadAll) => {
            state.set({ tracks: await loadAll() }, 'urgent');
            return true;
        },
    };
};
