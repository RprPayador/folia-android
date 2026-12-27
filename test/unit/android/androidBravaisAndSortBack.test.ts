// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BravaisSeamHomeTools from '../../../src/library/suites/bravais/BravaisSeamHomeTools';
import { closeBravaisHomePopover } from '../../../src/library/suites/bravais/bravaisHomeUiStore';
import type { BravaisHomeSeam, BravaisHomeTool, BravaisHomeToolId } from '../../../src/library/suites/bravais/bravaisHomeModels';
import { BravaisSeamCollectionMenu } from '../../../src/library/suites/bravais/BravaisSeamCollection';
import type { BravaisSeamCollection as BravaisSeamCollectionModel } from '../../../src/library/suites/bravais/bravaisSeamModels';
import BravaisListPanel, { type BravaisPanelActions } from '../../../src/library/suites/bravais/BravaisListPanel';
import { useBravaisStageAndroidBack } from '../../../src/library/suites/bravais/BravaisStage';
import type { BravaisBackStep } from '../../../src/library/suites/bravais/bravaisBack';
import type { BravaisLayer } from '../../../src/library/suites/bravais/bravaisLayer';
import { LocalTrackSortMenu } from '../../../src/components/shared/LocalTrackSortMenu';
import { useLoginWindowStore } from '../../../src/components/login/loginWindowStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import {
    getAndroidBackHandlerCount,
    registerAndroidBackHandler,
    runAndroidBackHandlers,
} from '../../../src/utils/androidRuntime';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => {
                const { children, ...rest } = props;
                const domProps: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(rest)) {
                    if (!['initial', 'animate', 'exit', 'transition', 'variants'].includes(k)) {
                        domProps[k] = v;
                    }
                }
                return React.createElement('div', { ...domProps, ref }, children);
            }),
        },
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setNativeAndroid = (enabled: boolean) => {
    const win = window as unknown as { Capacitor?: unknown };
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        Reflect.deleteProperty(win, 'Capacitor');
    }
};

const makeTool = (id: BravaisHomeToolId): BravaisHomeTool => ({
    id,
    label: id,
    run: vi.fn(),
});

class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}

describe('Android back stack for Bravais menus, LocalTrackSortMenu, and BravaisListPanel touch play', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    const originalResizeObserver = globalThis.ResizeObserver;

    beforeEach(() => {
        setNativeAndroid(true);
        globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
        container = document.createElement('div');
        document.body.appendChild(container);
        closeBravaisHomePopover('menu');
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        closeBravaisHomePopover('menu');
        useLoginWindowStore.setState({ isOpen: false });
        useSettingsModalStore.setState(state => ({
            settingsModalState: { ...state.settingsModalState, isOpen: false },
        }));
        globalThis.ResizeObserver = originalResizeObserver;
        setNativeAndroid(false);
    });

    it('registers BravaisSeamHomeTools menu on Android back stack and closes it on back press', async () => {
        const home: BravaisHomeSeam = {
            tools: (['search', 'directory', 'manage-hidden', 'queue', 'player', 'settings'] as BravaisHomeToolId[]).map(makeTool),
            menuLabel: 'More',
            pageToolsLabel: 'Page',
            search: {
                title: 'Search',
                placeholder: 'Search',
                hint: 'Search online',
                submitLabel: 'Go',
                closeLabel: 'Close',
                onSubmit: vi.fn(),
            },
        };

        const baseCount = getAndroidBackHandlerCount();
        root = createRoot(container as HTMLDivElement);
        await act(async () => {
            root?.render(React.createElement(BravaisSeamHomeTools, {
                home,
                compact: false,
                compactDock: true,
                onExpand: vi.fn(),
            }));
        });
        expect(getAndroidBackHandlerCount()).toBe(baseCount);

        const moreButton = container?.querySelector<HTMLButtonElement>('[data-bravais-seam-action="more"]');
        expect(moreButton).not.toBeNull();
        await act(async () => {
            moreButton?.click();
        });
        expect(container?.querySelector('[data-bravais-seam-menu]')).not.toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(baseCount + 1);

        let handled = false;
        await act(async () => {
            handled = runAndroidBackHandlers();
        });
        expect(handled).toBe(true);
        expect(container?.querySelector('[data-bravais-seam-menu]')).toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(baseCount);
    });

    it('dismisses BravaisSeamCollectionMenu on Android back before underlying collection handler', async () => {
        const lowerCollectionBack = vi.fn(() => true);
        const unregisterCollection = registerAndroidBackHandler(lowerCollectionBack);

        const collection: BravaisSeamCollectionModel = {
            moreLabel: 'More',
            menu: [
                { id: 'rename', label: 'Rename', run: vi.fn() },
                { id: 'delete', label: 'Delete', danger: true, run: vi.fn() },
            ],
        };

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(BravaisSeamCollectionMenu, {
                    collection,
                    fold: { label: 'Fold', run: vi.fn() },
                }));
            });

            const moreBtn = container?.querySelector<HTMLButtonElement>('[data-bravais-seam-action="more"]');
            expect(moreBtn).not.toBeNull();
            await act(async () => {
                moreBtn?.click();
            });
            expect(container?.querySelector('[data-bravais-seam-menu]')).not.toBeNull();

            // First back press closes only the collection seam menu.
            let handled = false;
            await act(async () => {
                handled = runAndroidBackHandlers();
            });
            expect(handled).toBe(true);
            expect(container?.querySelector('[data-bravais-seam-menu]')).toBeNull();
            expect(lowerCollectionBack).not.toHaveBeenCalled();

            // Second back press reaches the collection stack handler.
            expect(runAndroidBackHandlers()).toBe(true);
            expect(lowerCollectionBack).toHaveBeenCalledTimes(1);
        } finally {
            unregisterCollection();
        }
    });

    it('dismisses LocalTrackSortMenu on Android back and on outside pointerdown', async () => {
        const lowerCollectionBack = vi.fn(() => true);
        const unregisterCollection = registerAndroidBackHandler(lowerCollectionBack);

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(LocalTrackSortMenu, {
                    field: 'fileName',
                    onFieldChange: vi.fn(),
                }));
            });

            const trigger = container?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
            expect(trigger).not.toBeNull();
            expect(container?.querySelector('[role="menu"]')).toBeNull();

            // Open menu -> Android back closes menu without calling lowerCollectionBack and restores focus.
            await act(async () => {
                trigger?.click();
            });
            expect(container?.querySelector('[role="menu"]')).not.toBeNull();

            let handled = false;
            await act(async () => {
                handled = runAndroidBackHandlers();
            });
            expect(handled).toBe(true);
            expect(container?.querySelector('[role="menu"]')).toBeNull();
            expect(lowerCollectionBack).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(trigger);

            // Re-open menu -> outside pointerdown closes it.
            await act(async () => {
                trigger?.click();
            });
            expect(container?.querySelector('[role="menu"]')).not.toBeNull();

            await act(async () => {
                document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            });
            expect(container?.querySelector('[role="menu"]')).toBeNull();
        } finally {
            unregisterCollection();
        }
    });

    it('renders explicit touch play buttons in BravaisListPanel that stop propagation and respect unavailable items', async () => {
        const actions: BravaisPanelActions = {
            close: vi.fn(),
            locate: vi.fn(),
            play: vi.fn(),
            fold: vi.fn(),
        };

        const layer = {
            key: 'col:album:1',
            surface: 'collection',
            mode: 'infinite',
            isInteractive: true,
            nowPlayingKey: 'track-1',
            items: [
                {
                    key: 'track-1',
                    kind: 'track',
                    title: 'First Song',
                    subtitle: 'Artist A',
                    badge: '01',
                    durationLabel: '3:20',
                },
                {
                    key: 'track-2',
                    kind: 'track',
                    title: 'Unavailable Song',
                    subtitle: 'Artist B',
                    badge: '02',
                    durationLabel: '4:10',
                    unavailable: true,
                },
            ],
            seam: {
                title: 'Test Album',
                crumb: 'Test Album',
                meta: '2 tracks',
            },
            entries: {
                hasPanel: true,
                hasForm: false,
                panelTitle: 'Tracks',
                listCrumb: 'List',
            },
        } as unknown as BravaisLayer;

        // Give the list container non-zero dimensions so react-window renders rows in jsdom.
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 400 });
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 360 });
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 400 });

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(BravaisListPanel, { layer, depth: 1, actions }));
            });

            const playBtn1 = container?.querySelector<HTMLButtonElement>('[data-bravais-list-play="track-1"]');
            const playBtn2 = container?.querySelector<HTMLButtonElement>('[data-bravais-list-play="track-2"]');
            const row1 = container?.querySelector<HTMLElement>('[data-bravais-list-row="track-1"]');

            expect(playBtn1).not.toBeNull();
            expect(playBtn1?.disabled).toBe(false);
            expect(playBtn2).not.toBeNull();
            expect(playBtn2?.disabled).toBe(true);

            // Clicking explicit play button calls play() only, NOT locate().
            await act(async () => {
                playBtn1?.click();
            });
            expect(actions.play).toHaveBeenCalledTimes(1);
            expect(actions.play).toHaveBeenCalledWith('track-1');
            expect(actions.locate).not.toHaveBeenCalled();

            // Clicking disabled play button on unavailable track does not call play().
            await act(async () => {
                playBtn2?.click();
            });
            expect(actions.play).toHaveBeenCalledTimes(1);

            // Clicking row body calls locate(); double-clicking calls play().
            await act(async () => {
                row1?.click();
            });
            expect(actions.locate).toHaveBeenCalledWith('track-1');

            await act(async () => {
                row1?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            });
            expect(actions.play).toHaveBeenCalledTimes(2);
        } finally {
            Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
            Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
            Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
        }
    });

    it('intercepts Android back in BravaisStage for panel/form steps and yields when settings or login modal is open', async () => {
        const lowerCollectionBack = vi.fn(() => true);
        const unregisterCollection = registerAndroidBackHandler(lowerCollectionBack);
        const runBack = vi.fn();

        const StageBackHarness: React.FC<{ active: boolean; step: BravaisBackStep | null }> = ({ active, step }) => {
            useBravaisStageAndroidBack({
                active,
                backStep: step,
                resolveCurrentStep: () => step,
                runBack,
            });
            return null;
        };

        try {
            root = createRoot(container as HTMLDivElement);

            // When step is 'layer', BravaisStage does not intercept -> lower collection handler runs.
            await act(async () => {
                root?.render(React.createElement(StageBackHarness, { active: true, step: 'layer' }));
            });
            expect(runAndroidBackHandlers()).toBe(true);
            expect(runBack).not.toHaveBeenCalled();
            expect(lowerCollectionBack).toHaveBeenCalledTimes(1);

            // When step is 'panel', BravaisStage intercepts before lowerCollectionBack.
            await act(async () => {
                root?.render(React.createElement(StageBackHarness, { active: true, step: 'panel' }));
            });
            expect(runAndroidBackHandlers()).toBe(true);
            expect(runBack).toHaveBeenCalledTimes(1);
            expect(lowerCollectionBack).toHaveBeenCalledTimes(1);

            // When step is 'form', BravaisStage intercepts before lowerCollectionBack.
            await act(async () => {
                root?.render(React.createElement(StageBackHarness, { active: true, step: 'form' }));
            });
            expect(runAndroidBackHandlers()).toBe(true);
            expect(runBack).toHaveBeenCalledTimes(2);
            expect(lowerCollectionBack).toHaveBeenCalledTimes(1);

            // When settings modal is open, BravaisStage yields (returns false).
            useSettingsModalStore.setState(state => ({
                settingsModalState: { ...state.settingsModalState, isOpen: true },
            }));
            expect(runAndroidBackHandlers()).toBe(true);
            expect(runBack).toHaveBeenCalledTimes(2);
            expect(lowerCollectionBack).toHaveBeenCalledTimes(2);

            // Reset settings modal, open login window -> BravaisStage also yields.
            useSettingsModalStore.setState(state => ({
                settingsModalState: { ...state.settingsModalState, isOpen: false },
            }));
            useLoginWindowStore.setState({ isOpen: true });
            expect(runAndroidBackHandlers()).toBe(true);
            expect(runBack).toHaveBeenCalledTimes(2);
            expect(lowerCollectionBack).toHaveBeenCalledTimes(3);
        } finally {
            unregisterCollection();
        }
    });
});
