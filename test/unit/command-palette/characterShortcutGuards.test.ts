// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCommandPalette } from '@/components/command-palette/useCommandPalette';
import type { CommandPaletteContext } from '@/components/command-palette/types';
import { useInteractionSettingsStore } from '@/stores/useInteractionSettingsStore';
import { useAppViewStore } from '@/stores/useAppViewStore';

// test/unit/command-palette/characterShortcutGuards.test.ts
// Verifies useCommandPalette respects characterKeyShortcutMode for KeyS, :, and direct type-to-filter while preserving Ctrl+K, IME, and custom Alt+<letter> shortcuts.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'en' },
        }),
    };
});

type PaletteSnapshot = {
    isOpen: boolean;
    query: string;
    activeCommandId: string | null;
    close: () => void;
};

const makeNamespaceProxy = (overrides: Record<string, unknown> = {}) => new Proxy(overrides, {
    get(target, prop) {
        if (prop in target) {
            return target[prop as string];
        }
        if (typeof prop === 'string' && (prop.startsWith('is') || prop.startsWith('can') || prop.startsWith('has') || prop.startsWith('get'))) {
            return () => false;
        }
        return vi.fn();
    },
});

const makeContext = ({
    hasFilterTarget = false,
    toggleMute = vi.fn(),
}: {
    hasFilterTarget?: boolean;
    toggleMute?: () => void;
} = {}): CommandPaletteContext => ({
    shared: makeNamespaceProxy({
        t: (key: string) => key,
        showStatus: vi.fn(),
        currentSong: null,
        lyrics: null,
    }),
    scope: {
        view: 'library',
        filter: hasFilterTarget ? {
            placeholder: 'Filter',
            getQuery: () => '',
            setQuery: vi.fn(),
            clear: vi.fn(),
        } : null,
        grid: null,
        directory: null,
        artist: null,
        chrome: null,
    },
    search: makeNamespaceProxy(),
    playback: makeNamespaceProxy({
        hasCurrentSong: true,
        hasQueue: true,
        queue: [],
        currentSong: null,
        lyrics: null,
        isPlaying: false,
        isMuted: false,
        isFmMode: false,
        togglePlay: vi.fn(),
        toggleMute,
    }),
    navigation: makeNamespaceProxy(),
    panel: makeNamespaceProxy({
        isPanelOpen: false,
    }),
    settings: makeNamespaceProxy(),
    visualizer: makeNamespaceProxy(),
} as unknown as CommandPaletteContext);

describe('useCommandPalette characterKeyShortcutMode guards', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: PaletteSnapshot | null = null;

    const Harness = ({ context }: { context: CommandPaletteContext }) => {
        const palette = useCommandPalette({
            isBlocked: false,
            context,
        });
        latest = {
            isOpen: palette.isOpen,
            query: palette.query,
            activeCommandId: palette.activeCommand?.id ?? null,
            close: palette.close,
        };
        return React.createElement('div', { 'data-open': String(palette.isOpen) });
    };

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        latest = null;
        useAppViewStore.setState({ view: 'home' });
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'enabled',
            gridCommandPaletteHotkey: false,
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'enabled',
            gridCommandPaletteHotkey: false,
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
        vi.clearAllMocks();
    });

    it('gates KeyS and : according to characterKeyShortcutMode while keeping Ctrl+K active', () => {
        const context = makeContext();
        act(() => {
            root.render(React.createElement(Harness, { context }));
        });

        // enabled: bare s opens palette
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(true);
        act(() => latest?.close());

        // enabled: bare : opens palette in execute mode
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ':', code: 'Semicolon', shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(true);
        expect(latest?.activeCommandId).not.toBeNull();
        act(() => latest?.close());

        // require-modifier: bare s and : do not open; Alt+S and Alt+Shift+; open
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'require-modifier' });

        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', bubbles: true, cancelable: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ':', code: 'Semicolon', shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(false);

        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ß', code: 'KeyS', altKey: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(true);
        act(() => latest?.close());

        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Ú', code: 'Semicolon', altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(true);
        expect(latest?.activeCommandId).not.toBeNull();
        act(() => latest?.close());

        // disabled: neither bare nor Alt opens, but Ctrl+K still opens
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'disabled' });
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', bubbles: true, cancelable: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', altKey: true, bubbles: true, cancelable: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ':', code: 'Semicolon', altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(false);

        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(true);
    });

    it('gates bare type-to-filter on characterKeyShortcutMode === enabled and preserves IME Process in enabled mode', () => {
        const context = makeContext({ hasFilterTarget: true });
        act(() => {
            root.render(React.createElement(Harness, { context }));
        });

        // require-modifier disables bare type-to-filter and IME auto-open
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'require-modifier' });
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', code: 'KeyA', isComposing: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(false);

        // disabled disables bare type-to-filter
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'disabled' });
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(false);

        // enabled preserves IME Process opening filter-view
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'enabled' });
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', code: 'KeyA', isComposing: true, bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(true);
        expect(latest?.activeCommandId).toBe('filter-view');
        act(() => latest?.close());

        // enabled allows bare type-to-filter
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }));
        });
        expect(latest?.isOpen).toBe(true);
        expect(latest?.activeCommandId).toBe('filter-view');
    });

    it('gives customShortcutLetter priority over Alt+S in require-modifier mode', () => {
        const toggleMute = vi.fn();
        const context = makeContext({ toggleMute });
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'require-modifier',
            customShortcutLetter: 's',
            customShortcutCommandId: 'playback-mute',
        });

        act(() => {
            root.render(React.createElement(Harness, { context }));
        });

        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ß', code: 'KeyS', altKey: true, bubbles: true, cancelable: true }));
        });

        expect(toggleMute).toHaveBeenCalledTimes(1);
        expect(latest?.isOpen).toBe(false);
    });
});
