// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import {
    getAndroidBackHandlerCount,
    runAndroidBackHandlers,
} from '../../../src/utils/androidRuntime';
import { WallToolsSurface } from '../../../src/components/wall/WallToolsButton';
import { WallToolsHostContext, type WallToolsHost } from '../../../src/components/wall/wallToolsHost';
import { useLatticeSettingsStore } from '../../../src/stores/useLatticeSettingsStore';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import TemperaImageImportMenu from '../../../src/components/visualizer/tempera/TemperaImageImportMenu';
import { temperaDialogTokens } from '../../../src/components/visualizer/tempera/temperaDialogTokens';
import { Sheet } from '../../../src/components/shared/Sheet';
import { CustomSelect } from '../../../src/components/shared/CustomSelect';
import type { UnifiedSong } from '../../../src/types';

// test/unit/android/androidBackStackAndPointerDismiss.test.ts
// Verifies Android LIFO back-stack dismissal for WallToolsSurface, WallToolsQueueIsland (drag + header substates),
// TemperaImageImportMenu inside Sheet, and capture-phase pointerdown outside dismissal for TemperaImageImportMenu and CustomSelect.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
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
        delete win.Capacitor;
    }
};

const createPointerEvent = (type: string, init: Record<string, unknown> = {}): Event => {
    const baseInit = { bubbles: true, cancelable: true, ...init };
    if (typeof PointerEvent !== 'undefined') {
        return new PointerEvent(type, baseInit as PointerEventInit);
    }
    const event = new MouseEvent(type, baseInit as MouseEventInit);
    for (const [key, value] of Object.entries(init)) {
        if (!(key in event)) {
            Object.defineProperty(event, key, { value, configurable: true });
        }
    }
    return event;
};

const makeSong = (id: string, name: string): UnifiedSong => ({
    id,
    name,
    artist: 'Artist',
    album: 'Album',
    source: 'local',
    duration: 180,
} as unknown as UnifiedSong);

const HOST_SNAPSHOT = {
    themeGeneration: 'ready' as const,
    canShuffleQueue: true,
};

const createHost = (): WallToolsHost => ({
    getSnapshot: () => HOST_SNAPSHOT,
    subscribe: () => () => {},
    shuffleQueue: vi.fn(),
    generateTheme: vi.fn(),
    previewVolume: vi.fn(),
    openPlayer: vi.fn(),
    openSettings: vi.fn(),
    playQueueSong: vi.fn(),
    playQueueSongNext: vi.fn(),
    moveQueueSong: vi.fn(),
    moveQueueSongToEnd: vi.fn(),
    removeQueueSong: vi.fn(),
    clearQueue: vi.fn(),
    saveQueueAsPlaylist: vi.fn().mockResolvedValue(undefined),
});

const identityT = ((key: string) => key) as unknown as TFunction;

beforeAll(() => {
    HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
    Element.prototype.scrollIntoView = vi.fn();
    if (typeof ResizeObserver === 'undefined') {
        class StubResizeObserver {
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        (globalThis as unknown as { ResizeObserver: typeof StubResizeObserver }).ResizeObserver = StubResizeObserver;
    }
    if (typeof window.matchMedia !== 'function') {
        window.matchMedia = (query: string) => ({
            matches: query.includes('min-width'),
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList;
    }
});

describe('Android back-stack LIFO dismissal and pointerdown outside close', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        setNativeAndroid(true);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useLatticeSettingsStore.setState({ wallToolsQueueIslandOpen: false });
        usePlaybackStore.setState({
            playQueue: [makeSong('s1', 'Track One'), makeSong('s2', 'Track Two')],
            currentSong: makeSong('s1', 'Track One'),
            activePlaybackContext: 'default',
            isPrivateFM: false,
        } as unknown as Partial<ReturnType<typeof usePlaybackStore.getState>>);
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
        setNativeAndroid(false);
        useLatticeSettingsStore.setState({ wallToolsQueueIslandOpen: false });
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    const renderWallTools = async (host: WallToolsHost) => {
        await act(async () => {
            root?.render(
                React.createElement(
                    WallToolsHostContext.Provider,
                    { value: host },
                    React.createElement(WallToolsSurface, {
                        idPrefix: 'test-wall',
                        label: 'Wall Tools',
                        isDaylight: false,
                        entries: [],
                        help: React.createElement('li', null, 'Help item'),
                    }),
                ),
            );
        });
    };

    const openWallToolsPanel = async () => {
        const trigger = container?.querySelector<HTMLButtonElement>('button[title="Wall Tools"]');
        expect(trigger).not.toBeNull();
        await act(async () => {
            trigger?.click();
        });
        expect(container?.querySelector('#test-wall-panel')).not.toBeNull();
    };

    it('registers WallToolsSurface on the Android back stack when open and closes panel + help on back press', async () => {
        const beforeCount = getAndroidBackHandlerCount();
        await renderWallTools(createHost());
        expect(getAndroidBackHandlerCount()).toBe(beforeCount);

        await openWallToolsPanel();
        expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(true);
        expect(getAndroidBackHandlerCount()).toBe(beforeCount + 1);

        // Open the help section as well; back press should close both panel and help.
        const helpTrigger = container?.querySelector<HTMLButtonElement>('.lattice-tools-help-trigger');
        await act(async () => {
            helpTrigger?.click();
        });
        expect(helpTrigger?.getAttribute('aria-expanded')).toBe('true');

        let handled = false;
        await act(async () => {
            handled = runAndroidBackHandlers();
        });
        expect(handled).toBe(true);
        expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(false);
        expect(getAndroidBackHandlerCount()).toBe(beforeCount);
    });

    it('dismisses WallToolsQueueIslandHeader substates (naming, searching, clearPending) before closing WallToolsSurface', async () => {
        useLatticeSettingsStore.setState({ wallToolsQueueIslandOpen: true });
        await renderWallTools(createHost());
        await openWallToolsPanel();
        expect(container?.querySelector('[data-queue-island]')).not.toBeNull();

        // 1. Inline naming substate
        const saveBtn = container?.querySelector<HTMLButtonElement>('[data-queue-island-action="save"]');
        expect(saveBtn).not.toBeNull();
        await act(async () => {
            saveBtn?.click();
        });
        expect(container?.querySelector('.lattice-tools-island-input')).not.toBeNull();

        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(container?.querySelector('.lattice-tools-island-input')).toBeNull();
        expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(true);

        // 2. Inline search substate
        const searchBtn = container?.querySelector<HTMLButtonElement>('[data-queue-island-action="search"]');
        expect(searchBtn).not.toBeNull();
        await act(async () => {
            searchBtn?.click();
        });
        expect(container?.querySelector('.lattice-tools-island-header')?.classList.contains('is-searching')).toBe(true);

        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(container?.querySelector('.lattice-tools-island-header')?.classList.contains('is-searching')).toBe(false);
        expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(true);

        // 3. Clear-pending confirmation substate
        const clearBtn = container?.querySelector<HTMLButtonElement>('[data-queue-island-action="clear"]');
        expect(clearBtn).not.toBeNull();
        await act(async () => {
            clearBtn?.click();
        });
        expect(clearBtn?.classList.contains('is-confirming')).toBe(true);

        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(container?.querySelector('[data-queue-island-action="clear"]')?.classList.contains('is-confirming')).toBe(false);
        expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(true);

        // 4. Next back press closes the WallToolsSurface panel itself
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(false);
    });

    it('cancels active queue drag in WallToolsQueueIsland on first back press while keeping panel open', async () => {
        HTMLElement.prototype.setPointerCapture = vi.fn();
        HTMLElement.prototype.releasePointerCapture = vi.fn();
        HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
        const clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
            configurable: true,
            get() {
                return 240;
            },
        });

        try {
            useLatticeSettingsStore.setState({ wallToolsQueueIslandOpen: true });
            await renderWallTools(createHost());
            await openWallToolsPanel();

            const listFrame = container?.querySelector<HTMLElement>('.lattice-tools-island-list');
            const dragHandle = container?.querySelector<HTMLElement>('[data-queue-index="0"] .lattice-tools-island-handle');
            expect(listFrame).not.toBeNull();
            expect(dragHandle).not.toBeNull();

            await act(async () => {
                dragHandle?.dispatchEvent(createPointerEvent('pointerdown', {
                    button: 0,
                    buttons: 1,
                    isPrimary: true,
                    pointerId: 1,
                    clientX: 16,
                    clientY: 16,
                }));
            });
            await act(async () => {
                listFrame?.dispatchEvent(createPointerEvent('pointermove', {
                    button: 0,
                    buttons: 1,
                    isPrimary: true,
                    pointerId: 1,
                    clientX: 16,
                    clientY: 48,
                }));
            });
            expect(listFrame?.classList.contains('is-dragging')).toBe(true);

            // First back cancels drag only; panel stays open.
            await act(async () => {
                expect(runAndroidBackHandlers()).toBe(true);
            });
            expect(listFrame?.classList.contains('is-dragging')).toBe(false);
            expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(true);

            // Second back closes panel.
            await act(async () => {
                expect(runAndroidBackHandlers()).toBe(true);
            });
            expect(container?.querySelector('.lattice-tools')?.classList.contains('is-open')).toBe(false);
        } finally {
            if (clientHeightDescriptor) {
                Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDescriptor);
            }
        }
    });

    it('dismisses TemperaImageImportMenu before parent Sheet on back press and closes immediately on outside pointerdown', async () => {
        const onSheetClose = vi.fn();
        const onChoose = vi.fn();
        const tokens = temperaDialogTokens(false);

        await act(async () => {
            root?.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement('button', { type: 'button', 'data-testid': 'outside-area' }, 'Outside'),
                    React.createElement(Sheet, {
                        isOpen: true,
                        onClose: onSheetClose,
                        isDaylight: false,
                        title: 'Tempera Layers',
                        children: React.createElement(TemperaImageImportMenu, {
                            disabled: false,
                            appendDisabled: false,
                            isDaylight: false,
                            tokens,
                            t: identityT,
                            onChoose,
                        }),
                    }),
                ),
            );
        });

        const trigger = document.body.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
        expect(trigger).not.toBeNull();

        // Open import menu
        await act(async () => {
            trigger?.click();
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');
        expect(document.body.querySelector('[role="menu"]')).not.toBeNull();

        // First Android back closes only TemperaImageImportMenu; parent Sheet remains open.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');
        expect(document.body.querySelector('[role="menu"]')).toBeNull();
        expect(onSheetClose).not.toHaveBeenCalled();

        // Re-open import menu and verify outside pointerdown closes it immediately.
        await act(async () => {
            trigger?.click();
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');

        // Pointerdown inside menu does not close it.
        await act(async () => {
            document.body.querySelector('[role="menu"]')?.dispatchEvent(createPointerEvent('pointerdown'));
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');

        // Pointerdown outside closes it immediately.
        const outside = container?.querySelector('[data-testid="outside-area"]');
        await act(async () => {
            outside?.dispatchEvent(createPointerEvent('pointerdown'));
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');
        expect(onSheetClose).not.toHaveBeenCalled();

        // Next Android back reaches parent Sheet.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(onSheetClose).toHaveBeenCalledTimes(1);
    });

    it('closes CustomSelect on outside pointerdown and Android back while preserving trigger and menu interaction', async () => {
        const onChange = vi.fn();
        await act(async () => {
            root?.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement('div', { 'data-testid': 'outside-select' }, 'Outside'),
                    React.createElement(CustomSelect, {
                        value: 'a',
                        onChange,
                        ariaLabel: 'Sample',
                        options: [
                            { value: 'a', label: 'Alpha' },
                            { value: 'b', label: 'Beta' },
                        ],
                    }),
                ),
            );
        });

        const trigger = container?.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]');
        expect(trigger).not.toBeNull();

        // Open menu
        await act(async () => {
            trigger?.click();
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');

        // Pointerdown inside menu keeps it open.
        await act(async () => {
            document.querySelector('[role="listbox"]')?.dispatchEvent(createPointerEvent('pointerdown'));
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');

        // Pointerdown outside closes menu immediately.
        await act(async () => {
            container?.querySelector('[data-testid="outside-select"]')?.dispatchEvent(createPointerEvent('pointerdown'));
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');

        // Re-open and dismiss with Android back press.
        await act(async () => {
            trigger?.click();
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');

        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    });
});
