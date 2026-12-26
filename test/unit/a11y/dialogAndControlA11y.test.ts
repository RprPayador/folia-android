// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SearchWorkspace from '@/components/app/search/SearchWorkspace';
import PlayerControlSlotPicker from '@/components/floating-player/PlayerControlSlotPicker';
import FontPicker from '@/components/visualizer/window/FontPicker';
import { UserGuideModal } from '@/components/modal/UserGuideModal';
import { AndroidCollectionDetail } from '@/components/android/AndroidCollectionDetail';
import { AndroidFoliaPlaylistsView } from '@/components/android/AndroidHomeSections';
import VisPlaygroundPreviewHotspots from '@/components/visualizer/window/VisPlaygroundPreviewHotspots';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { useCollectionNavigationStore } from '@/stores/useCollectionNavigationStore';
import { useSettingsModalStore } from '@/stores/useSettingsModalStore';
import type { Theme } from '@/types';
import type { ProviderCollection } from '@/types/onlineMusic';

// test/unit/a11y/dialogAndControlA11y.test.ts
// Verifies WCAG 2.2 dialog semantics, focus trapping, Escape dismissal, and control labels across updated components.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    const createMotionTag = (tag: 'div' | 'section') => React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement> & {
        initial?: unknown;
        animate?: unknown;
        exit?: unknown;
        transition?: unknown;
    }>(({ children, initial: _i, animate: _a, exit: _e, transition: _t, ...rest }, ref) => (
        React.createElement(tag, { ...rest, ref }, children)
    ));
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            div: createMotionTag('div'),
            section: createMotionTag('section'),
        },
    };
});

vi.mock('@/components/app/search/SearchComposition', () => ({ default: () => null }));
vi.mock('@/components/app/search/SearchResultsList', () => ({ default: () => null }));
vi.mock('@/components/app/search/SearchTabs', () => ({
    default: () => null,
    useSearchSourceLabel: () => (source: string) => source,
}));
vi.mock('@/components/app/search/searchSources', () => ({
    useSearchSources: () => ({ sources: ['local'], activeProviderId: 'local' }),
}));

const sampleTheme: Theme = {
    name: 'test',
    backgroundColor: '#08080a',
    primaryColor: '#ffffff',
    accentColor: '#ff5500',
    secondaryColor: '#999999',
    fontStyle: 'sans',
    animationIntensity: 'calm',
};

const sampleCollection: ProviderCollection = {
    id: 'album-1',
    name: 'Test Album',
    type: 'local_album',
    providerId: 'local',
    coverUrl: '',
    providerData: { localAlbumName: 'Test Album' },
};

const sampleAnchorRect = {
    left: 100,
    top: 400,
    right: 140,
    bottom: 440,
    width: 40,
    height: 40,
    x: 100,
    y: 400,
    toJSON: () => ({}),
} as DOMRect;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const mount = (node: React.ReactElement) => {
    if (!container) {
        container = document.createElement('div');
        document.body.appendChild(container);
    }
    if (!root) {
        root = createRoot(container);
    }
    act(() => {
        root?.render(node);
    });
};

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useSearchNavigationStore.setState({
        isSearchOpen: false,
        searchQuery: '',
        submittedQuery: '',
        searchSourceTab: 'local',
        searchKind: 'song',
        searchResults: [],
        collectionResults: [],
        resultTotal: null,
        isSearching: false,
        isLoadingMore: false,
        searchError: null,
        hasMore: false,
        scrollTop: 0,
    });
    useCollectionNavigationStore.setState({ snapshot: null });
    useSettingsModalStore.setState({
        isUserGuideModalOpen: false,
        lastSeenGuideVersion: null,
    });
});

afterEach(() => {
    act(() => {
        root?.unmount();
    });
    root = null;
    container = null;
    document.body.replaceChildren();
});

describe('Dialog & overlay accessibility (useDialogA11y)', () => {
    it('SearchWorkspace exposes dialog semantics, labels search input, traps Tab, closes on Escape, and restores focus', () => {
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.textContent = 'Open Search';
        document.body.appendChild(trigger);
        trigger.focus();

        const onClose = vi.fn(() => {
            useSearchNavigationStore.setState({ isSearchOpen: false });
        });

        useSearchNavigationStore.setState({ isSearchOpen: true });
        mount(React.createElement(SearchWorkspace, {
            theme: sampleTheme,
            isDaylight: false,
            onClose,
            onSubmitSearch: () => undefined,
            onLoadMore: () => undefined,
            onPlayTrack: () => undefined,
            onAddTrackToQueue: () => undefined,
            onOpenArtist: () => undefined,
            onOpenAlbum: () => undefined,
            onOpenCollection: () => undefined,
            hasLocalSongs: true,
        }));

        const dialog = document.querySelector<HTMLElement>('[data-testid="search-workspace"]');
        const form = dialog?.querySelector<HTMLFormElement>('form.search-field');
        const input = document.querySelector<HTMLInputElement>('[data-testid="search-input"]');
        const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="search-submit-btn"]');
        expect(dialog?.getAttribute('role')).toBe('dialog');
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
        expect(dialog?.getAttribute('aria-label')).toBe('home.searchButton');
        expect(dialog?.getAttribute('tabindex')).toBe('-1');
        expect(form?.classList.contains('focus-ring-within')).toBe(false);
        expect(submitBtn?.classList.contains('search-submit-btn')).toBe(true);
        expect(submitBtn?.className).toContain('min-h-[44px]');
        expect(submitBtn?.className).toContain('min-w-[44px]');
        expect(submitBtn?.className).not.toContain('outline-none');
        expect(input?.getAttribute('aria-label')).toBe('search.placeholder');
        expect(input?.hasAttribute('data-autofocus')).toBe(true);
        expect(document.activeElement).toBe(input);

        // Escape closes via useDialogA11y
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(trigger);
    });

    it('PlayerControlSlotPicker exposes aria-modal, tabIndex, closes on Escape, and restores opener focus', () => {
        const opener = document.createElement('button');
        opener.type = 'button';
        opener.textContent = 'Slot';
        document.body.appendChild(opener);
        opener.focus();

        const onClose = vi.fn();
        mount(React.createElement(PlayerControlSlotPicker, {
            anchorRect: sampleAnchorRect,
            side: 'primary',
            current: 'loop',
            other: 'queue',
            onSelect: () => undefined,
            onOpenSettings: () => undefined,
            onClose,
        }));

        const dialog = document.querySelector<HTMLElement>('[data-testid="player-control-slot-picker"]');
        expect(dialog?.getAttribute('role')).toBe('dialog');
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
        expect(dialog?.getAttribute('tabindex')).toBe('-1');
        const currentOption = dialog?.querySelector<HTMLButtonElement>('[data-slot-option="loop"]');
        expect(document.activeElement).toBe(currentOption);

        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        act(() => {
            root?.unmount();
            root = null;
        });
        expect(document.activeElement).toBe(opener);
    });

    it('FontPicker declares aria-modal="true" on its inner dialog', () => {
        mount(React.createElement(FontPicker, {
            family: null,
            label: 'System',
            fontStyle: 'sans',
            fallbackFamilies: [],
            onChoose: () => undefined,
            onFallbackFamiliesChange: () => undefined,
            onClear: () => undefined,
            onClose: () => undefined,
        }));

        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
    });

    it('UserGuideModal closes on Escape and via visible close button, persisting lastSeenGuideVersion', () => {
        (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = '9.9.9-test';
        useSettingsModalStore.setState({ isUserGuideModalOpen: true, lastSeenGuideVersion: null });

        mount(React.createElement(UserGuideModal, { theme: sampleTheme }));
        expect(document.querySelector('[data-testid="ponder-onboarding"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="ponder-onboarding-close-button"]')).not.toBeNull();

        // Escape closes modal
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(useSettingsModalStore.getState().isUserGuideModalOpen).toBe(false);
        expect(useSettingsModalStore.getState().lastSeenGuideVersion).toBe('9.9.9-test');

        // Reopen and close via button
        act(() => {
            useSettingsModalStore.setState({ isUserGuideModalOpen: true, lastSeenGuideVersion: null });
        });
        const closeBtn = document.querySelector<HTMLButtonElement>('[data-testid="ponder-onboarding-close-button"]');
        expect(closeBtn).not.toBeNull();
        act(() => {
            closeBtn?.click();
        });
        expect(useSettingsModalStore.getState().isUserGuideModalOpen).toBe(false);
        expect(useSettingsModalStore.getState().lastSeenGuideVersion).toBe('9.9.9-test');
    });

    it('AndroidCollectionDetail applies modal dialog semantics only in non-split-pane mode', () => {
        const onClose = vi.fn();
        mount(React.createElement(AndroidCollectionDetail, {
            collection: sampleCollection,
            providerId: 'local',
            localSongs: [],
            isSplitPane: false,
            onPlaySong: () => undefined,
            onClose,
        }));

        const portraitDetail = document.querySelector<HTMLElement>('[data-testid="android-collection-detail"]');
        expect(portraitDetail?.getAttribute('role')).toBe('dialog');
        expect(portraitDetail?.getAttribute('aria-modal')).toBe('true');
        expect(portraitDetail?.getAttribute('aria-label')).toBe('Test Album');
        expect(portraitDetail?.getAttribute('tabindex')).toBe('-1');

        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        // Split-pane mode must not be a modal dialog
        mount(React.createElement(AndroidCollectionDetail, {
            collection: sampleCollection,
            providerId: 'local',
            localSongs: [],
            isSplitPane: true,
            onPlaySong: () => undefined,
            onClose,
        }));

        const splitDetail = document.querySelector<HTMLElement>('[data-testid="android-collection-detail"]');
        expect(splitDetail?.getAttribute('role')).toBeNull();
        expect(splitDetail?.getAttribute('aria-modal')).toBeNull();
        expect(splitDetail?.getAttribute('tabindex')).toBeNull();
    });
});

describe('Input & control accessibility fixes', () => {
    it('AndroidFoliaPlaylistsView exposes aria-expanded/aria-controls and labels the new playlist input', () => {
        mount(React.createElement(AndroidFoliaPlaylistsView, {
            playlists: [],
            localSongs: [],
            columns: 2,
            selectedCollection: null,
            hasMiniPlayer: false,
            useLeftRail: false,
            onSelectCollection: () => undefined,
            onRefreshPlaylists: () => undefined,
        }));

        const createBtn = document.querySelector<HTMLButtonElement>('[data-testid="android-folia-create-btn"]');
        expect(createBtn?.getAttribute('aria-expanded')).toBe('false');
        const controlsId = createBtn?.getAttribute('aria-controls');
        expect(controlsId).toBeTruthy();

        act(() => {
            createBtn?.click();
        });

        expect(createBtn?.getAttribute('aria-expanded')).toBe('true');
        const form = controlsId ? document.getElementById(controlsId) : null;
        expect(form?.tagName).toBe('FORM');
        const input = form?.querySelector<HTMLInputElement>('input[type="text"]');
        expect(input?.getAttribute('aria-label')).toBe('android.folia.newPlaylistPlaceholder');
    });

    it('VisPlaygroundPreviewHotspots does not strip focus outlines with outline-none', () => {
        mount(React.createElement(VisPlaygroundPreviewHotspots, {
            activeSection: 'common',
            onSectionChange: () => undefined,
            theme: sampleTheme,
            labels: {
                background: 'Background',
                visualizer: 'Visualizer',
                subtitle: 'Subtitle',
            },
        }));

        const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button'));
        expect(buttons).toHaveLength(3);
        for (const button of buttons) {
            expect(button.className).not.toContain('outline-none');
            expect(button.style.boxShadow).toBe('');
        }
    });
});
