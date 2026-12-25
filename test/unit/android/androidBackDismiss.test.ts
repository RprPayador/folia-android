// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAndroidBackDismiss } from '../../../src/hooks/useAndroidBackDismiss';
import { registerAndroidBackHandler, runAndroidBackHandlers } from '../../../src/utils/androidRuntime';
import { resolveAndroidShouldImmerse } from '../../../src/hooks/useAndroidNativeBridge';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { Popover } from '../../../src/components/modal/settings/kit/Popover';
import PlayerControlSlotPicker from '../../../src/components/floating-player/PlayerControlSlotPicker';
import CommandPalette from '../../../src/components/command-palette/CommandPalette';
import { LocalFolderAccessPrompt } from '../../../src/components/local-folder-access/LocalFolderAccessPrompt';
import {
    closeLocalFolderAccessPrompt,
    useLocalFolderAccessStore,
} from '../../../src/components/local-folder-access/localFolderAccessCheck';
import { Sheet } from '../../../src/components/shared/Sheet';
import type { CommandPaletteCommand, CommandPaletteContext } from '../../../src/components/command-palette/types';
import type { Theme } from '../../../src/types';

// Verifies useAndroidBackDismiss LIFO behavior, overlay back dismissal, and CommandPalette immersive state sync.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, fallback?: string) => (typeof fallback === 'string' ? fallback : key),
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

const sampleTheme: Theme = {
    name: 'Test',
    description: 'Test theme',
    primaryColor: '#ffffff',
    secondaryColor: '#a1a1aa',
    accentColor: '#3b82f6',
    backgroundColor: '#09090b',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const sampleContext: CommandPaletteContext = {
    shared: { currentSong: null },
    scope: { view: 'player', grid: null, directory: null, artist: null, homeList: null },
    settings: {
        isGridLibraryActive: () => false,
        gpuPreference: () => 'default',
        setGpuPreference: () => {},
        openSettings: () => {},
        toggleRememberHomeCardPosition: () => {},
        playbackEntryView: 'player',
    },
} as unknown as CommandPaletteContext;

describe('useAndroidBackDismiss and Android overlay back stack', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        setNativeAndroid(true);
        container = document.createElement('div');
        document.body.appendChild(container);
        useAndroidUiStore.setState({ isCommandPaletteOpen: false });
        closeLocalFolderAccessPrompt();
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
        useAndroidUiStore.setState({ isCommandPaletteOpen: false });
        closeLocalFolderAccessPrompt();
    });

    it('is a no-op outside Android builds', async () => {
        setNativeAndroid(false);
        const onDismiss = vi.fn();
        const Harness = () => {
            useAndroidBackDismiss(true, onDismiss);
            return null;
        };

        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(Harness));
        });

        expect(runAndroidBackHandlers()).toBe(false);
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it('preserves LIFO ordering even when outer component re-renders with a new inline callback', async () => {
        const order: string[] = [];
        const Layer: React.FC<{ enabled: boolean; onDismiss: () => void }> = ({ enabled, onDismiss }) => {
            useAndroidBackDismiss(enabled, onDismiss);
            return null;
        };

        root = createRoot(container!);
        await act(async () => {
            root!.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(Layer, { enabled: true, onDismiss: () => { order.push('outer-v1'); } }),
                    React.createElement(Layer, { enabled: true, onDismiss: () => { order.push('inner'); } }),
                ),
            );
        });

        // Re-render outer with a brand-new inline callback reference; inner must stay on top of the LIFO stack.
        await act(async () => {
            root!.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(Layer, { enabled: true, onDismiss: () => { order.push('outer-v2'); } }),
                    React.createElement(Layer, { enabled: true, onDismiss: () => { order.push('inner'); } }),
                ),
            );
        });

        expect(runAndroidBackHandlers()).toBe(true);
        expect(order).toEqual(['inner']);

        // Unmount inner; next back press runs outer's latest callback (`outer-v2`).
        await act(async () => {
            root!.render(React.createElement(Layer, { enabled: true, onDismiss: () => { order.push('outer-v2'); } }));
        });

        expect(runAndroidBackHandlers()).toBe(true);
        expect(order).toEqual(['inner', 'outer-v2']);
    });

    it('dismisses settings kit Popover before parent SettingsModal handler', async () => {
        const outerClose = vi.fn(() => true);
        const unregisterOuter = registerAndroidBackHandler(outerClose);
        const onPopoverClose = vi.fn();

        const PopoverHarness: React.FC<{ open: boolean }> = ({ open }) => {
            const anchorRef = useRef<HTMLButtonElement>(null);
            return React.createElement(
                'div',
                { className: 'st-window' },
                React.createElement('button', { ref: anchorRef, type: 'button' }, 'Trigger'),
                React.createElement(Popover, {
                    anchorRef,
                    open,
                    onClose: onPopoverClose,
                    children: React.createElement('button', { type: 'button' }, 'Option A'),
                }),
            );
        };

        try {
            root = createRoot(container!);
            await act(async () => {
                root!.render(React.createElement(PopoverHarness, { open: true }));
            });

            // First back closes Popover only; outer handler is NOT called.
            expect(runAndroidBackHandlers()).toBe(true);
            expect(onPopoverClose).toHaveBeenCalledTimes(1);
            expect(outerClose).not.toHaveBeenCalled();

            // Close popover, then second back reaches outer handler.
            await act(async () => {
                root!.render(React.createElement(PopoverHarness, { open: false }));
            });
            expect(runAndroidBackHandlers()).toBe(true);
            expect(outerClose).toHaveBeenCalledTimes(1);
        } finally {
            unregisterOuter();
        }
    });

    it('dismisses PlayerControlSlotPicker on Android back press', async () => {
        const onClose = vi.fn();
        const anchorRect = {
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

        root = createRoot(container!);
        await act(async () => {
            root!.render(
                React.createElement(PlayerControlSlotPicker, {
                    anchorRect,
                    side: 'primary',
                    current: 'loop',
                    other: 'queue',
                    onSelect: vi.fn(),
                    onOpenSettings: vi.fn(),
                    onClose,
                }),
            );
        });

        expect(runAndroidBackHandlers()).toBe(true);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('syncs CommandPalette open state to androidUiStore for immersion and follows 3-step back dismiss', async () => {
        const onClose = vi.fn();
        let consumeSurfaceEscape = true;
        const onSurfaceEscape = vi.fn(() => consumeSurfaceEscape);
        const activeCommand: CommandPaletteCommand = {
            id: 'test-surface-cmd',
            group: 'settings',
            title: 'Surface Cmd',
            description: 'Test surface',
            keywords: ['test'],
            execute: () => true,
            surface: {
                onEscape: onSurfaceEscape,
            },
        };

        const renderPalette = (isOpen: boolean) => React.createElement(CommandPalette, {
            activeIndex: 0,
            activePreview: null,
            activeCommand,
            availableCommands: [activeCommand],
            context: sampleContext,
            isDaylight: false,
            isComposing: false,
            isExecuting: false,
            isOpen,
            matches: [],
            pinnedCommands: [],
            query: '',
            theme: sampleTheme,
            onActiveCommandChange: vi.fn(),
            onActiveIndexChange: vi.fn(),
            onClose,
            onCompositionEnd: vi.fn(),
            onCompositionStart: vi.fn(),
            onExecuteActive: vi.fn(async () => true),
            onExecuteMatch: vi.fn(async () => true),
            onExecutePinnedCommand: vi.fn(async () => true),
            onQueryChange: vi.fn(),
            onQueryCommit: vi.fn(),
        });

        root = createRoot(container!);
        await act(async () => {
            root!.render(renderPalette(true));
        });

        // Opening CommandPalette marks overlay open so Android exits immersive mode.
        expect(useAndroidUiStore.getState().isCommandPaletteOpen).toBe(true);
        expect(resolveAndroidShouldImmerse({
            currentView: 'player',
            useClassicGrid: false,
            isOverlayOpen: useAndroidUiStore.getState().isCommandPaletteOpen,
        })).toBe(false);

        // First back press: delegated to surface.onEscape, does not close palette.
        expect(runAndroidBackHandlers()).toBe(true);
        expect(onSurfaceEscape).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();

        // Second back press: surface does not consume, so palette closes.
        consumeSurfaceEscape = false;
        expect(runAndroidBackHandlers()).toBe(true);
        expect(onSurfaceEscape).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);

        // Closing CommandPalette restores androidUiStore state.
        await act(async () => {
            root!.render(renderPalette(false));
        });
        expect(useAndroidUiStore.getState().isCommandPaletteOpen).toBe(false);
        expect(resolveAndroidShouldImmerse({
            currentView: 'player',
            useClassicGrid: false,
            isOverlayOpen: useAndroidUiStore.getState().isCommandPaletteOpen,
        })).toBe(true);
    });

    it('dismisses nested Sheets (LocalFolderSongInfoPanel -> LocalSongMetadataMatchDialog) and GridViewOverlayHost in strict LIFO order', async () => {
        const events: string[] = [];
        const unregisterCollection = registerAndroidBackHandler(() => {
            events.push('collection-stack');
            return true;
        });

        const NestedSheets: React.FC<{ outerOpen: boolean; innerOpen: boolean }> = ({ outerOpen, innerOpen }) => React.createElement(
            React.Fragment,
            null,
            outerOpen && React.createElement(Sheet, {
                isOpen: true,
                onClose: () => { events.push('outer-sheet'); },
                isDaylight: false,
                title: 'Outer',
                children: React.createElement('div', null, 'Outer content'),
            }),
            innerOpen && React.createElement(Sheet, {
                isOpen: true,
                onClose: () => { events.push('inner-sheet'); },
                isDaylight: false,
                title: 'Inner',
                children: React.createElement('div', null, 'Inner content'),
            }),
        );

        try {
            root = createRoot(container!);
            await act(async () => {
                root!.render(React.createElement(NestedSheets, { outerOpen: true, innerOpen: false }));
            });
            await act(async () => {
                root!.render(React.createElement(NestedSheets, { outerOpen: true, innerOpen: true }));
            });

            // 1st back closes inner sheet only.
            expect(runAndroidBackHandlers()).toBe(true);
            expect(events).toEqual(['inner-sheet']);

            await act(async () => {
                root!.render(React.createElement(NestedSheets, { outerOpen: true, innerOpen: false }));
            });

            // 2nd back closes outer sheet only.
            expect(runAndroidBackHandlers()).toBe(true);
            expect(events).toEqual(['inner-sheet', 'outer-sheet']);

            await act(async () => {
                root!.render(React.createElement(NestedSheets, { outerOpen: false, innerOpen: false }));
            });

            // 3rd back reaches underlying collection stack.
            expect(runAndroidBackHandlers()).toBe(true);
            expect(events).toEqual(['inner-sheet', 'outer-sheet', 'collection-stack']);
        } finally {
            unregisterCollection();
        }
    });

    it('dismisses LocalFolderAccessPrompt on Android back press', async () => {
        useLocalFolderAccessStore.setState({
            isOpen: true,
            rows: [{
                rootFolderName: 'Music',
                songCount: 10,
                result: null,
            }],
        });

        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(LocalFolderAccessPrompt, { theme: sampleTheme }));
        });

        let handled = false;
        await act(async () => {
            handled = runAndroidBackHandlers();
        });
        expect(handled).toBe(true);
        expect(useLocalFolderAccessStore.getState().isOpen).toBe(false);
    });
});
