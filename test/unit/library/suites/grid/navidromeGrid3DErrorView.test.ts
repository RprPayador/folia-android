// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavidromeConfig, SubsonicAlbum } from '@/types/navidrome';
import type { LibraryHomeActionsController, LibraryNavidromeHomeResource, LibraryNavidromeHomeSnapshot } from '@/library/core/home/homeModel.contract';
import { EMPTY_NAVIDROME_HOME_DATA } from '@/library/core/home/navidrome/navidromeHomeModel';
import { useNavidromeHomeSectionStore } from '@/library/core/home/navidrome/useNavidromeHomeSectionStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import type { Theme } from '@/types';

// test/unit/library/suites/grid/navidromeGrid3DErrorView.test.ts
// 验证换服后非鉴权报错在 NavidromeGrid3DView 稳定展示错误页与操作入口，同服刷新失败时保留卡片并给出非阻塞错误提示。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

vi.mock('@/library/suites/grid/home/DesktopGrid3DSurface', () => ({
    default: ({ items }: { items: { id: string | number; name: string }[] }) => (
        React.createElement('div', { 'data-testid': 'mock-desktop-grid-surface' }, `items:${items.length}`)
    ),
}));

import { NavidromeGrid3DView } from '@/library/suites/grid/home/NavidromeGrid3DView';

const TEST_THEME: Theme = {
    name: 'Test',
    description: '',
    backgroundColor: '#111111',
    primaryColor: '#ffffff',
    accentColor: '#3b82f6',
    secondaryColor: '#888888',
    fontStyle: 'sans',
    animationIntensity: 'normal',
    wordColors: [],
    lyricsIcons: [],
};

const SERVER_B: NavidromeConfig = {
    serverUrl: 'https://server-b.test',
    username: 'bob',
    passwordHash: 'pw-b',
};

const SAMPLE_ALBUM: SubsonicAlbum = {
    id: 'al-1',
    name: 'Album One',
    artist: 'Artist',
    artistId: 'ar-1',
    songCount: 5,
    duration: 200,
    created: '',
};

const createMockOverviewResource = (initial: LibraryNavidromeHomeSnapshot) => {
    let snapshot = initial;
    const listeners = new Set<() => void>();
    const load = vi.fn(async () => {});
    const ensure = vi.fn(async () => {});
    const invalidate = vi.fn();

    const resource: LibraryNavidromeHomeResource = {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        load,
        ensure,
        invalidate,
    };

    const setSnapshot = (next: LibraryNavidromeHomeSnapshot) => {
        snapshot = next;
        listeners.forEach((listener) => listener());
    };

    return { resource, setSnapshot, load };
};

describe('NavidromeGrid3DView non-auth error visibility', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        localStorage.clear();
        useNavidromeHomeSectionStore.setState({ section: 'albums' });
        useStatusMessageStore.setState({ message: null, held: false });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('renders the error page with message, retry button, and go-to-settings button on non-auth failure after server switch (including playlists section)', async () => {
        const { resource, load } = createMockOverviewResource({
            config: SERVER_B,
            isLoading: false,
            data: EMPTY_NAVIDROME_HOME_DATA,
            error: { kind: 'http', httpStatus: 500, message: 'Server 500' },
        });
        const onOpenSettings = vi.fn();

        for (const section of ['albums', 'playlists'] as const) {
            useNavidromeHomeSectionStore.setState({ section });
            await act(async () => {
                root.render(React.createElement(NavidromeGrid3DView, {
                    focusedAlbumIndex: 0,
                    setFocusedAlbumIndex: vi.fn(),
                    onOpenSettings,
                    homeActions: {} as LibraryHomeActionsController,
                    overview: resource,
                    directoryKey: `navidrome:${section}`,
                    theme: TEST_THEME,
                    isDaylight: false,
                }));
            });

            expect(container.querySelector('[data-testid="mock-desktop-grid-surface"]')).toBeNull();
            expect(container.textContent).toContain('navidrome.errorHttpStatus');
            const buttons = Array.from(container.querySelectorAll('button'));
            const retryButton = buttons.find(btn => btn.textContent === 'search.retry');
            const settingsButton = buttons.find(btn => btn.textContent === 'navidrome.goToSettings');
            expect(retryButton).toBeDefined();
            expect(settingsButton).toBeDefined();

            act(() => {
                retryButton?.click();
                settingsButton?.click();
            });
        }

        expect(load).toHaveBeenCalledTimes(2);
        expect(onOpenSettings).toHaveBeenCalledTimes(2);
    });

    it('keeps cached same-server items visible and emits a non-blocking error toast on same-server refresh failure', async () => {
        const { resource, setSnapshot } = createMockOverviewResource({
            config: SERVER_B,
            isLoading: false,
            data: { ...EMPTY_NAVIDROME_HOME_DATA, albums: [SAMPLE_ALBUM] },
            error: null,
        });

        await act(async () => {
            root.render(React.createElement(NavidromeGrid3DView, {
                focusedAlbumIndex: 0,
                setFocusedAlbumIndex: vi.fn(),
                onOpenSettings: vi.fn(),
                homeActions: {} as LibraryHomeActionsController,
                overview: resource,
                directoryKey: 'navidrome:albums',
                theme: TEST_THEME,
                isDaylight: false,
            }));
        });

        expect(container.querySelector('[data-testid="mock-desktop-grid-surface"]')?.textContent).toBe('items:1');
        expect(useStatusMessageStore.getState().message).toBeNull();

        await act(async () => {
            setSnapshot({
                config: SERVER_B,
                isLoading: false,
                data: { ...EMPTY_NAVIDROME_HOME_DATA, albums: [SAMPLE_ALBUM] },
                error: { kind: 'network', message: 'Failed to fetch' },
            });
        });

        expect(container.querySelector('[data-testid="mock-desktop-grid-surface"]')?.textContent).toBe('items:1');
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: 'navidrome.errorNetwork',
        });
    });
});
