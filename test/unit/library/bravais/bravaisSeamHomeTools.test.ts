import { describe, expect, it } from 'vitest';
import type { BravaisHomeSeam, BravaisHomeTool, BravaisHomeToolId } from '@/library/suites/bravais/bravaisHomeModels';
import { homePageLayout, splitHomeTools } from '@/library/suites/bravais/BravaisSeamHomeTools';

// test/unit/library/bravais/bravaisSeamHomeTools.test.ts
// fb3：首页窄缝的工具格固定四格（搜索、设置、队列、「⋯」），其余进「⋯」——本页签的在前、app 级的在后。

const tool = (id: BravaisHomeToolId): BravaisHomeTool => ({ id, label: id, run: () => undefined });
const ids = (tools: readonly BravaisHomeTool[]) => tools.map(entry => entry.id);

describe('splitHomeTools', () => {
    it('keeps the stage (when offered), search, settings and queue in the dock in that order and moves the rest into the menu', () => {
        // useBravaisHomeChrome / BravaisHomeDirectory 给的顺序：搜索、本页签的、app 级的（队列、播放页、舞台、设置）。
        const split = splitHomeTools(['search', 'directory', 'manage-hidden', 'queue', 'player', 'stage', 'settings'].map(id => tool(id as BravaisHomeToolId)));
        // fb11：舞台模式开着（有 stage 这个工具）时舞台入口排在工具格最前（单独一行），不在「⋯」里。
        expect(ids(split.dock)).toEqual(['stage', 'search', 'settings', 'queue']);
        expect(ids(split.page)).toEqual(['directory', 'manage-hidden']);
        expect(ids(split.app)).toEqual(['player']);
    });

    it('puts the Navidrome refresh with the page items and leaves out tools the host does not offer', () => {
        const split = splitHomeTools(['search', 'refresh-navidrome', 'player'].map(id => tool(id as BravaisHomeToolId)));
        expect(ids(split.dock)).toEqual(['search']);
        expect(ids(split.page)).toEqual(['refresh-navidrome']);
        expect(ids(split.app)).toEqual(['player']);
    });

    it('shrinks the dock to search only and moves settings, queue, stage and page tools into the menu under compactDock', () => {
        const tools = ['search', 'directory', 'manage-hidden', 'queue', 'player', 'stage', 'settings'].map(id => tool(id as BravaisHomeToolId));
        const split = splitHomeTools(tools, { compactDock: true });
        expect(ids(split.dock)).toEqual(['search']);
        expect(ids(split.page)).toEqual(['directory', 'manage-hidden']);
        expect(ids(split.app)).toEqual(['stage', 'settings', 'queue', 'player']);

        const home: BravaisHomeSeam = {
            tools,
            menuLabel: 'More',
            pageToolsLabel: 'Page',
            search: {
                title: 'Search',
                placeholder: 'Search',
                hint: 'Search online',
                submitLabel: 'Go',
                closeLabel: 'Close',
                onSubmit: () => undefined,
            },
        };
        expect(homePageLayout(home, false)).toEqual({ columns: 2, cells: 1 });
        expect(homePageLayout(home, false, { compactDock: true })).toEqual({ columns: 2, cells: 0 });
        expect(homePageLayout(home, true, { compactDock: true })).toEqual({ columns: 1, cells: 0 });
    });
});
