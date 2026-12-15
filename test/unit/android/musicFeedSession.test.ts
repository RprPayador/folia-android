// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { omni } from '../../../src/services/onlineMusic/omni';
import type { ProviderExploreItem, ProviderExploreItemsPage } from '../../../src/types/onlineMusic';
import { collectBandcampFeedQueue } from '../../../src/components/android/bandcampFeedQueue';
import {
    initializeMusicFeed,
    loadMoreMusicFeed,
    refreshMusicFeed,
    retryMusicFeed,
    useBandcampMusicFeed,
} from '../../../src/components/android/useBandcampMusicFeed';

// Exercise the real session store through its hook: refreshes and pagination must preserve existing
// entries and never decide what the playback store contains.
const release = (id: string): ProviderExploreItem => ({
    kind: 'collection',
    collection: { id: `bc:a:${id}`, type: 'album', providerId: 'bandcamp', name: `Album ${id}` },
});
const page = (ids: string[], moreCursor?: string): ProviderExploreItemsPage => ({
    items: ids.map(release),
    ...(moreCursor ? { moreCursor } : {}),
});
const ids = (items: readonly ProviderExploreItem[]) => items.map(item => (
    item.kind === 'collection' ? item.collection.id : ''
));

describe('Bandcamp Music Feed session', () => {
    const read = vi.spyOn(omni, 'getProviderExploreSectionItems');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const Probe = ({ owner, active, report }: {
        owner: string | null;
        active: boolean;
        report: (value: ReturnType<typeof useBandcampMusicFeed>) => void;
    }) => {
        report(useBandcampMusicFeed(owner, active));
        return null;
    };
    let current: ReturnType<typeof useBandcampMusicFeed> = null;
    let root: ReturnType<typeof createRoot>;
    const start = () => {
        root = createRoot(document.createElement('div'));
    };
    start();
    const render = async (owner: string | null = 'fan', active = true) => {
        await act(async () => {
            root.render(createElement(Probe, { owner, active, report: value => { current = value; } }));
        });
        await act(async () => { await Promise.resolve(); });
    };

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    });
    afterEach(async () => {
        await render(null);
        act(() => root.unmount());
        read.mockReset();
        current = null;
        start();
        vi.unstubAllGlobals();
    });

    it('isolates pending reads across accounts and does not reload when the tab reopens', async () => {
        let finishFirst: (value: ProviderExploreItemsPage) => void = () => undefined;
        const delayed = new Promise<ProviderExploreItemsPage>(resolve => { finishFirst = resolve; });
        read.mockReturnValueOnce(delayed).mockResolvedValueOnce(page(['second']));
        await render('first');
        await render('second');
        await act(async () => { finishFirst(page(['first'])); await delayed; });
        await render('second', false);
        await render('second');
        expect(read).toHaveBeenCalledTimes(2);
        expect(ids(current?.items ?? [])).toEqual(['bc:a:second']);
        await render(null);
        expect(current).toBeNull();
    });

    it('prepends only real new entries, keeps no-change identity and survives failures', async () => {
        read.mockResolvedValueOnce(page(['4', '3'], 'mf:30'));
        await render();
        const initial = current?.items;
        expect(ids(initial ?? [])).toEqual(['bc:a:4', 'bc:a:3']);
        expect(current?.items).toHaveLength(2);

        read.mockResolvedValueOnce(page(['4', '3'], 'mf:30'));
        await act(() => refreshMusicFeed());
        expect(current?.items).toBe(initial);
        expect(current?.refreshNotice).toBe('unchanged');

        read.mockResolvedValueOnce(page(['7', '6', '5', '4', '3']));
        await act(() => refreshMusicFeed());
        expect(ids(current?.items ?? [])).toEqual(['bc:a:7', 'bc:a:6', 'bc:a:5', 'bc:a:4', 'bc:a:3']);
        expect(current?.items.slice(3)).toEqual(initial);
        expect(current?.cursor).toBe('mf:30');

        const beforeFailure = current?.items;
        read.mockRejectedValueOnce(new Error('offline'));
        await act(() => refreshMusicFeed());
        expect(current?.items).toBe(beforeFailure);
        expect(current?.failedRead).toBe('latest');
        read.mockResolvedValueOnce(page(['4', '3']));
        await act(() => retryMusicFeed());
        expect(current?.items).toBe(beforeFailure);
        expect(current?.failedRead).toBeUndefined();
    });

    it('appends older pages with overlap deduplication, stops at the end and retries failures', async () => {
        read.mockResolvedValueOnce(page(['10', '9', '8'], 'mf:80'));
        await render();
        read.mockResolvedValueOnce(page(['9', '8', '7', '6'], 'mf:60'));
        await act(() => loadMoreMusicFeed());
        await act(async () => { await Promise.resolve(); });
        expect(ids(current?.items ?? [])).toEqual(['bc:a:10', 'bc:a:9', 'bc:a:8', 'bc:a:7', 'bc:a:6']);
        expect(current?.isLoadingMore).toBe(false);

        read.mockRejectedValueOnce(new Error('offline'));
        await act(() => loadMoreMusicFeed());
        await act(async () => { await Promise.resolve(); });
        expect(current?.moreError).toBe(true);
        expect(ids(current?.items ?? [])).toEqual(['bc:a:10', 'bc:a:9', 'bc:a:8', 'bc:a:7', 'bc:a:6']);
        await act(() => loadMoreMusicFeed());
        await act(async () => { await Promise.resolve(); });
        expect(read).toHaveBeenCalledTimes(3);

        read.mockResolvedValueOnce(page(['5'], 'mf:60'));
        await act(() => retryMusicFeed());
        expect(current?.reachedEnd).toBe(true);
        expect(current?.moreError).toBe(false);
        expect(ids(current?.items ?? [])).toEqual(['bc:a:10', 'bc:a:9', 'bc:a:8', 'bc:a:7', 'bc:a:6', 'bc:a:5']);
        await act(() => loadMoreMusicFeed());
        await act(async () => { await Promise.resolve(); });
        expect(read).toHaveBeenCalledTimes(4);
        expect(read.mock.calls.map(call => call[1])).toEqual(['mf:', 'mf:80', 'mf:60', 'mf:60']);
    });

    it('merges pagination and refresh into current state without touching the playback queue', async () => {
        read.mockResolvedValueOnce(page(['5', '4'], 'mf:40'));
        await render();
        const originalQueue = await collectBandcampFeedQueue([], {
            getSongDetail: async () => null,
            getAlbumTracks: async () => ({ items: [], hasMore: false, nextOffset: 0 }),
        });
        const more = page(['4', '3'], 'mf:30');
        const latest = page(['6', '5']);
        let finishMore: (value: ProviderExploreItemsPage) => void = () => undefined;
        let finishLatest: (value: ProviderExploreItemsPage) => void = () => undefined;
        read.mockReturnValueOnce(new Promise(resolve => { finishMore = resolve; }));
        let pendingMore: Promise<void>;
        act(() => { pendingMore = loadMoreMusicFeed(); });
        read.mockReturnValueOnce(new Promise(resolve => { finishLatest = resolve; }));
        let pendingLatest: Promise<void>;
        act(() => { pendingLatest = refreshMusicFeed(); });
        await act(async () => { finishLatest(latest); await pendingLatest; });
        await act(async () => { finishMore(more); await pendingMore; });
        expect(ids(current?.items ?? [])).toEqual(['bc:a:6', 'bc:a:5', 'bc:a:4', 'bc:a:3']);
        expect(current?.cursor).toBe('mf:30');
        expect(current?.isRefreshing).toBe(false);
        expect(current?.isLoadingMore).toBe(false);
        expect(originalQueue).toEqual([]);
        expect(read).toHaveBeenCalledTimes(3);
    });

    it('discards an older response after an account switch', async () => {
        read.mockResolvedValueOnce(page(['old'], 'mf:10'));
        await render('old');
        let finishMore: (value: ProviderExploreItemsPage) => void = () => undefined;
        read.mockReturnValueOnce(new Promise(resolve => { finishMore = resolve; }));
        let pendingMore: Promise<void>;
        act(() => { pendingMore = loadMoreMusicFeed(); });
        read.mockResolvedValueOnce(page(['new'], 'mf:20'));
        await render('new');
        await act(async () => { finishMore(page(['stale'])); await pendingMore; });
        expect(ids(current?.items ?? [])).toEqual(['bc:a:new']);
        await act(() => initializeMusicFeed());
        expect(read).toHaveBeenCalledTimes(3);
    });
});
