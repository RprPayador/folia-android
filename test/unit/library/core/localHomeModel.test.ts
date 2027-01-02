import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import type { LocalLibraryGroup, LocalSong } from '@/types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '@/types/localLibrary';
import type { FoliaPlaylist } from '@/types/foliaPlaylist';
import { summaryOfFoliaPlaylist } from '../../helpers/foliaPlaylistSummary';

const localEntries = (songIds: string[]) => songIds.map(id => ({ key: `local:${id}`, song: { id }, addedAt: 1 }));
import {
    buildLocalHomeCards,
    buildLocalHomeGroups,
    getLocalCoverUrl,
    localBatchSelectionType,
    localHomeSectionOfRow,
    LOCAL_HOME_SECTIONS,
    resolveLocalHomeActions,
} from '@/library/core/home/localHomeModel';
import { buildFoliaHomeGroups, resolveFoliaHomeActions } from '@/library/core/home/foliaHomeModel';

// test/unit/library/core/localHomeModel.test.ts
// 本地页签的模型（原 localGrid3DModel 与 LocalGrid3DView 里的 section / 卡片 / 动作）：注入的封面解析、
// 虚拟「全部歌曲」、section 定义与 activeRow 映射、卡片带歌曲 id 与 isVirtual、批量 section、三个导入动作的状态。

const t = ((key: string) => key) as unknown as TFunction;
const song = (id: string, folderName: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    folderName,
    fileName: `${id}.mp3`,
    importedMetadata: { albumName: `Album ${folderName}`, artistNames: ['Artist'] },
    addedAt: Number(id.replace(/\D/g, '')) || 0,
    ...patch,
} as unknown as LocalSong);

const noCover = () => null;

describe('buildLocalHomeGroups', () => {
    it('puts the virtual All Songs folder first and sorts real folders by name', () => {
        const songs = [song('s1', 'B'), song('s2', 'A'), song('s3', 'B')];
        const groups = buildLocalHomeGroups(songs, t, undefined, noCover);
        expect(groups.folders.map(group => [group.id, group.isVirtual ?? false, group.trackCount])).toEqual([
            ['folder-__all-songs__', true, 3],
            ['folder-A', false, 1],
            ['folder-B', false, 2],
        ]);
    });

    it('resolves covers through the injected resolver (newest song with a cover wins)', () => {
        const songs = [
            song('s1', 'A', { localCoverAssetId: 'old' }),
            song('s9', 'A', { localCoverAssetId: 'new' }),
        ];
        const resolver = (assetId: string | undefined, size?: number) => (assetId ? `cover:${assetId}${size ? `@${size}` : ''}` : null);
        const groups = buildLocalHomeGroups(songs, t, undefined, resolver);
        expect(groups.folders.find(group => group.id === 'folder-A')?.coverUrl).toBe('cover:new@512');
    });

    it('aggregates multiple songs per catalog entity in place and collects unknown album/artist groups', () => {
        const s1 = song('s1', 'A', { addedAt: 10, discNumber: 1, trackNumber: 2, localCoverAssetId: 'c1' });
        const s2 = song('s2', 'A', { addedAt: 30, discNumber: 1, trackNumber: 1, localCoverAssetId: 'c2' });
        const s3 = song('s3', 'B', { addedAt: 20 });
        const entities: LocalLibraryEntity[] = [
            {
                id: 'album-1',
                kind: 'album',
                displayName: 'Debut Album',
                aliases: ['Debut Album'],
                normalizedAliases: ['debut album'],
                createdAt: 1,
                updatedAt: 1,
            },
            {
                id: 'album-merged',
                kind: 'album',
                displayName: 'Merged Album',
                aliases: ['Merged Album'],
                normalizedAliases: ['merged album'],
                mergedInto: 'album-1',
                createdAt: 1,
                updatedAt: 1,
            },
            {
                id: 'artist-1',
                kind: 'artist',
                displayName: 'Main Artist',
                aliases: ['Main Artist'],
                normalizedAliases: ['main artist'],
                createdAt: 1,
                updatedAt: 1,
            },
            {
                id: 'artist-2',
                kind: 'artist',
                displayName: 'Guest Artist',
                aliases: ['Guest Artist'],
                normalizedAliases: ['guest artist'],
                createdAt: 1,
                updatedAt: 1,
            },
        ];
        const assignments: LocalLibraryAssignment[] = [
            {
                songId: 's1',
                artistEntityIds: ['artist-1', 'artist-2'],
                artistOrigin: 'import',
                albumEntityId: 'album-1',
                albumOrigin: 'import',
                updatedAt: 1,
            },
            {
                songId: 's2',
                artistEntityIds: ['artist-1'],
                artistOrigin: 'import',
                albumEntityId: 'album-1',
                albumOrigin: 'import',
                updatedAt: 1,
            },
            {
                songId: 'missing-song',
                artistEntityIds: ['artist-1'],
                artistOrigin: 'import',
                albumEntityId: 'album-1',
                albumOrigin: 'import',
                updatedAt: 1,
            },
        ];
        const resolver = (assetId: string | undefined, size?: number) => (assetId ? `cover:${assetId}${size ? `@${size}` : ''}` : null);

        const groups = buildLocalHomeGroups([s1, s2, s3], t, { entities, assignments }, resolver);

        expect(groups.albums.map(group => [group.id, group.songs.map(item => item.id), group.coverUrl, group.isVirtual ?? false])).toEqual([
            ['album-1', ['s2', 's1'], 'cover:c2@512', false],
            ['album-__unknown__', ['s3'], undefined, true],
        ]);
        expect(groups.artists.map(group => [group.id, group.songs.map(item => item.id), group.coverUrl, group.isVirtual ?? false])).toEqual([
            ['artist-2', ['s1'], 'cover:c1@512', false],
            ['artist-__unknown__', ['s3'], undefined, true],
            ['artist-1', ['s1', 's2'], 'cover:c2@512', false],
        ]);
    });
});

describe('getLocalCoverUrl', () => {
    const resolver = (assetId: string | undefined, size?: number) => (
        assetId ? `cover:${assetId}${size ? `@${size}` : ''}` : null
    );

    it('returns undefined for empty arrays or when no song has any cover', () => {
        expect(getLocalCoverUrl([], resolver)).toBeUndefined();
        expect(getLocalCoverUrl([song('s1', 'A'), song('s2', 'A')], resolver)).toBeUndefined();
    });

    it('preserves first-seen priority when addedAt is equal or missing (treated as 0)', () => {
        const tied = [
            song('s1', 'A', { addedAt: 100, localCoverAssetId: 'first' }),
            song('s2', 'A', { addedAt: 100, localCoverAssetId: 'second' }),
        ];
        expect(getLocalCoverUrl(tied, resolver)).toBe('cover:first@512');

        const missingAddedAt = [
            song('s1', 'A', { addedAt: undefined as unknown as number, localCoverAssetId: 'first-zero' }),
            song('s2', 'A', { addedAt: 0, localCoverAssetId: 'second-zero' }),
        ];
        expect(getLocalCoverUrl(missingAddedAt, resolver)).toBe('cover:first-zero@512');
    });

    it('keeps an older song with cover when a newer song has no cover, without mutating input', () => {
        const olderWithCover = song('s1', 'A', { addedAt: 10, localCoverAssetId: 'old-cover' });
        const newerNoCover = song('s2', 'A', { addedAt: 50 });
        const inputA = [olderWithCover, newerNoCover];
        const inputB = [newerNoCover, olderWithCover];

        expect(getLocalCoverUrl(inputA, resolver)).toBe('cover:old-cover@512');
        expect(getLocalCoverUrl(inputB, resolver)).toBe('cover:old-cover@512');
        expect(inputA).toEqual([olderWithCover, newerNoCover]);
        expect(inputB).toEqual([newerNoCover, olderWithCover]);
    });

    it('respects useOnlineCover priority and skips cover lookups for dominated older songs', () => {
        const spyResolver = vi.fn(resolver);
        const songs = [
            song('s3', 'A', {
                addedAt: 30,
                localCoverAssetId: 'local-30',
                useOnlineCover: true,
                onlineMetadata: {
                    source: 'netease',
                    artists: [],
                    coverUrl: 'https://img/online-30.jpg',
                    matchMode: 'manual',
                    matchedAt: 1,
                },
            }),
            song('s2', 'A', { addedAt: 20, localCoverAssetId: 'local-20' }),
            song('s1', 'A', { addedAt: 30, localCoverAssetId: 'local-30-tie' }),
        ];

        expect(getLocalCoverUrl(songs, spyResolver)).toBe('https://img/online-30.jpg');
        // Dominated songs (s2 with 20, s1 with tied 30) must not be queried against coverAssetUrl.
        expect(spyResolver.mock.calls.map(([assetId]) => assetId)).toEqual(['local-30']);

        const preferLocal = [
            song('s4', 'A', {
                addedAt: 40,
                localCoverAssetId: 'local-40',
                useOnlineCover: false,
                onlineMetadata: {
                    source: 'netease',
                    artists: [],
                    coverUrl: 'https://img/online-40.jpg',
                    matchMode: 'manual',
                    matchedAt: 1,
                },
            }),
        ];
        expect(getLocalCoverUrl(preferLocal, resolver)).toBe('cover:local-40@512');
    });
});

describe('buildFoliaHomeGroups', () => {
    it('lists the favourite first, counts every entry and keeps only local songs on the group', () => {
        const songs = [song('s1', 'A'), song('s2', 'A')];
        const playlists = [
            // 别的来源的条目算进首数，但分组上的 songs 只有本地歌；曲库里找不到的本地歌不算。
            { id: 'p1', name: 'Mine', entries: [...localEntries(['s1', 'missing']), { key: 'online:netease:9', song: { id: 9, album: { coverUrl: 'https://img/9.jpg' } }, addedAt: 1 }, ...localEntries(['s2'])] },
            { id: 'fav', name: 'Liked Songs', entries: localEntries(['s2']), isFavorite: true },
            { id: 'p2', name: 'Online only', entries: [{ key: 'online:netease:9', song: { id: 9, album: { coverUrl: 'https://img/9.jpg' } }, addedAt: 1 }] },
        ] as unknown as FoliaPlaylist[];
        const groups = buildFoliaHomeGroups(playlists.map(summaryOfFoliaPlaylist), songs, t, noCover);
        expect(groups.map(group => [group.id, group.name, group.isVirtual ?? false, group.songs.map(item => item.id), group.trackCount])).toEqual([
            ['playlist-fav', 'localMusic.favoritePlaylist', true, ['s2'], 1],
            ['playlist-p1', 'Mine', false, ['s1', 's2'], 3],
            ['playlist-p2', 'Online only', false, [], 1],
        ]);
        expect(groups.map(group => group.playlistId)).toEqual(['fav', 'p1', 'p2']);
    });

    it('offers new, reorder (needs two ordinary playlists), import and the scratchpad', () => {
        expect(resolveFoliaHomeActions({ reorderableCount: 1, importingPlaylist: false }).map(action => [action.id, action.disabled])).toEqual([
            ['folia-new-playlist', false],
            ['folia-reorder-playlists', true],
            ['folia-import-playlist', false],
            ['folia-open-scratchpad', false],
        ]);
        const busy = resolveFoliaHomeActions({ reorderableCount: 2, importingPlaylist: true });
        expect(busy[1].disabled).toBe(false);
        expect(busy[2]).toMatchObject({ labelKey: 'localMusic.importingPlaylist', pending: true, disabled: true });
    });
});

describe('local home sections and cards', () => {
    it('defines three sections in row order and maps any other row (the old playlists row too) to folders', () => {
        expect(LOCAL_HOME_SECTIONS.map(section => [section.key, section.row])).toEqual([
            ['folders', 0], ['albums', 1], ['artists', 2],
        ]);
        expect(localHomeSectionOfRow(2).key).toBe('artists');
        expect(localHomeSectionOfRow(3).key).toBe('folders');
        expect(localHomeSectionOfRow(9).key).toBe('folders');
    });

    it('cards carry the song ids, the virtual flag and the group itself', () => {
        const group = {
            id: 'folder-__all-songs__',
            type: 'folder',
            name: 'All Songs',
            songs: [song('s1', 'A'), song('s2', 'B')],
            trackCount: 2,
            description: 'localMusic.folder',
            isVirtual: true,
        } as unknown as LocalLibraryGroup;
        expect(buildLocalHomeCards([group])).toEqual([{
            id: 'folder-__all-songs__',
            name: 'All Songs',
            coverUrl: undefined,
            description: 'localMusic.folder',
            trackCount: 2,
            type: 'folder',
            isVirtual: true,
            trackIds: ['s1', 's2'],
            raw: group,
        }]);
    });

    it('folders, albums and artists all support batch', () => {
        expect((['folders', 'albums', 'artists'] as const).map(key => localBatchSelectionType(key))).toEqual(['folders', 'albums', 'artists']);
    });
});

describe('resolveLocalHomeActions', () => {
    const idle = { importingFolder: false, refreshingFolders: false, importingPlaylist: false, scan: null };

    it('offers import folder and refresh, both enabled when idle', () => {
        expect(resolveLocalHomeActions(idle)).toEqual([
            { id: 'import-folder', labelKey: 'localMusic.importFolder', titleKey: 'localMusic.importFolder', pending: false, disabled: false },
            { id: 'refresh-folders', labelKey: 'options.refresh', titleKey: 'options.refresh', pending: false, disabled: false },
        ]);
    });

    it('a running import disables both and relabels its own button', () => {
        const actions = resolveLocalHomeActions({ ...idle, importingFolder: true });
        expect(actions.map(action => [action.id, action.labelKey, action.pending, action.disabled])).toEqual([
            ['import-folder', 'localMusic.importing', true, true],
            ['refresh-folders', 'options.refresh', false, true],
        ]);
    });

    it('a scan shows refresh as scanning', () => {
        const actions = resolveLocalHomeActions({ ...idle, scan: { active: true, folderName: 'A', totalSongs: 2, completedSongs: 1 } });
        expect(actions[1]).toMatchObject({ labelKey: 'options.scanning', pending: true, disabled: true });
    });
});
