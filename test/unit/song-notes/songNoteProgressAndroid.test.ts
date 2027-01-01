// @vitest-environment jsdom
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult, Theme } from '../../../src/types';
import { SettingsKitThemeContext } from '../../../src/components/modal/settings/kit/kitTheme';
import { getOpenDialogCount } from '../../../src/components/shared/useDialogA11y';
import { SongNoteMarks, SongNotePinHost } from '../../../src/components/song-notes/SongNoteProgress';
import { closeSongNotePin, useSongNotePinStore } from '../../../src/components/song-notes/songNotePin';
import type { SongNoteComment } from '../../../src/components/song-notes/songNotesModel';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { registerAndroidBackHandler, runAndroidBackHandlers } from '../../../src/utils/androidRuntime';

const writeSongCommentMock = vi.fn<(song: unknown, text: unknown, at: unknown) => Promise<{ ok: true }>>(async () => ({ ok: true as const }));
let mockedComments: SongNoteComment[] = [];

vi.mock('../../../src/components/song-notes/songNoteActions', () => ({
    writeSongComment: (song: unknown, text: unknown, at: unknown) => writeSongCommentMock(song, text, at),
}));

vi.mock('../../../src/components/song-notes/useSongNotesStore', () => ({
    useSongNote: () => ({ comments: mockedComments, tags: [], loading: false }),
}));

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, params?: Record<string, unknown>) => (
                params && 'at' in params ? `${key}:${String(params.at)}` : key
            ),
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
        Reflect.deleteProperty(win, 'Capacitor');
    }
};

const sampleSong: SongResult = {
    id: 'song-42',
    name: 'Nocturne',
    artists: ['Chopin'],
    album: 'Op. 9',
    duration: 240_000,
    source: 'netease',
} as unknown as SongResult;

const sampleAnchor = {
    left: 160,
    top: 620,
    right: 200,
    bottom: 660,
    width: 40,
    height: 40,
    x: 160,
    y: 620,
    toJSON: () => ({}),
} as DOMRect;

type MockVisualViewport = {
    height: number;
    offsetTop: number;
    addEventListener: (type: string, listener: EventListener) => void;
    removeEventListener: (type: string, listener: EventListener) => void;
    dispatch: (type: 'resize' | 'scroll') => void;
};

const createMockVisualViewport = (initialHeight: number, initialOffsetTop = 0): MockVisualViewport => {
    const listeners = new Map<string, Set<EventListener>>();
    return {
        height: initialHeight,
        offsetTop: initialOffsetTop,
        addEventListener(type: string, listener: EventListener) {
            const set = listeners.get(type) ?? new Set<EventListener>();
            set.add(listener);
            listeners.set(type, set);
        },
        removeEventListener(type: string, listener: EventListener) {
            listeners.get(type)?.delete(listener);
        },
        dispatch(type: 'resize' | 'scroll') {
            for (const listener of Array.from(listeners.get(type) ?? [])) {
                listener(new Event(type));
            }
        },
    };
};

describe('SongNotePinHost and SongNoteMarks on Android', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    const originalInnerHeight = window.innerHeight;
    const originalInnerWidth = window.innerWidth;
    const originalVisualViewport = window.visualViewport;

    beforeEach(() => {
        setNativeAndroid(true);
        writeSongCommentMock.mockClear();
        container = document.createElement('div');
        document.body.appendChild(container);
        Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 });
        Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
        document.documentElement.style.setProperty('--folia-safe-bottom', '24px');
        useThemeSettingsStore.setState({ isDaylight: false });
        usePlaybackStore.setState({ currentSong: sampleSong });
        closeSongNotePin(false);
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
        closeSongNotePin(false);
        mockedComments = [];
        usePlaybackStore.setState({ currentSong: null });
        useThemeSettingsStore.setState({ isDaylight: false });
        document.documentElement.style.removeProperty('--folia-safe-bottom');
        document.documentElement.style.removeProperty('--folia-safe-left');
        document.documentElement.style.removeProperty('--folia-safe-right');
        document.documentElement.style.removeProperty('--text-primary');
        Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: originalInnerHeight });
        Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: originalInnerWidth });
        Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: originalVisualViewport });
        setNativeAndroid(false);
    });

    it('renders Android bottom drawer tracking visualViewport and safe-area bottom without desktop shortcut hints', async () => {
        const vv = createMockVisualViewport(800, 0);
        Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: vv });
        useSongNotePinStore.setState({ pending: { song: sampleSong, at: 75, anchor: sampleAnchor }, blurClosedAt: 0 });

        root = createRoot(container as HTMLDivElement);
        await act(async () => {
            root?.render(React.createElement(SongNotePinHost));
        });

        const drawer = document.body.querySelector<HTMLElement>('[data-song-note-pin-drawer]');
        expect(drawer).not.toBeNull();
        expect(drawer?.textContent).not.toContain('songNotes.pinKeys');
        expect(drawer?.classList.contains('android-surface-tokens')).toBe(true);
        // Includes 12px breathing gap above safe-area bottom (24 + 12 = 36px).
        expect(drawer?.style.bottom).toBe('36px');

        // Soft keyboard opens: visualViewport shrinks to 500px -> keyboard inset is 300px + 12px gap.
        await act(async () => {
            vv.height = 500;
            vv.dispatch('resize');
        });
        expect(drawer?.style.bottom).toBe('312px');

        // Viewport scrolls while keyboard is open: offsetTop = 20 -> bottom inset = 800 - 520 = 280px + 12px gap.
        await act(async () => {
            vv.offsetTop = 20;
            vv.dispatch('scroll');
        });
        expect(drawer?.style.bottom).toBe('292px');
    });

    it('preserves draft on blur and non-empty backdrop tap, and supports explicit Save / Mark Only / Discard / Android Back', async () => {
        const lowerBack = vi.fn(() => true);
        const unregisterLower = registerAndroidBackHandler(lowerBack);

        try {
            useSongNotePinStore.setState({ pending: { song: sampleSong, at: 90, anchor: sampleAnchor }, blurClosedAt: 0 });
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(SongNotePinHost));
            });

            const input = document.body.querySelector<HTMLInputElement>('.song-note-pin-popover-input');
            expect(input).not.toBeNull();

            // Type text into the input.
            await act(async () => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
                setter?.call(input, 'Beautiful piano phrase');
                input?.dispatchEvent(new Event('input', { bubbles: true }));
            });

            // Blur on Android must NOT discard or close the drawer.
            await act(async () => {
                input?.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
            });
            expect(useSongNotePinStore.getState().pending).not.toBeNull();
            expect(document.body.querySelector<HTMLInputElement>('.song-note-pin-popover-input')?.value).toBe('Beautiful piano phrase');

            // Tapping backdrop while draft is non-empty must NOT silently discard.
            const backdrop = document.body.querySelector<HTMLElement>('[data-song-note-pin-backdrop]');
            await act(async () => {
                backdrop?.click();
            });
            expect(useSongNotePinStore.getState().pending).not.toBeNull();

            // Clicking Save writes the comment with text and closes the drawer.
            const saveBtn = document.body.querySelector<HTMLButtonElement>('[data-song-note-pin-action="save"]');
            await act(async () => {
                saveBtn?.click();
            });
            expect(useSongNotePinStore.getState().pending).toBeNull();
            expect(writeSongCommentMock).toHaveBeenCalledWith(sampleSong, 'Beautiful piano phrase', 90);

            // Re-open and click Mark Only -> writes empty text mark.
            writeSongCommentMock.mockClear();
            await act(async () => {
                useSongNotePinStore.setState({ pending: { song: sampleSong, at: 112, anchor: sampleAnchor }, blurClosedAt: 0 });
            });
            const markBtn = document.body.querySelector<HTMLButtonElement>('[data-song-note-pin-action="mark"]');
            await act(async () => {
                markBtn?.click();
            });
            expect(useSongNotePinStore.getState().pending).toBeNull();
            expect(writeSongCommentMock).toHaveBeenCalledWith(sampleSong, '', 112);

            // Re-open and press Android Back -> closes drawer without reaching lowerBack.
            writeSongCommentMock.mockClear();
            await act(async () => {
                useSongNotePinStore.setState({ pending: { song: sampleSong, at: 120, anchor: sampleAnchor }, blurClosedAt: 0 });
            });
            let handled = false;
            await act(async () => {
                handled = runAndroidBackHandlers();
            });
            expect(handled).toBe(true);
            expect(useSongNotePinStore.getState().pending).toBeNull();
            expect(lowerBack).not.toHaveBeenCalled();
            expect(writeSongCommentMock).not.toHaveBeenCalled();

            // Re-open with empty draft and tap backdrop -> closes cleanly.
            await act(async () => {
                useSongNotePinStore.setState({ pending: { song: sampleSong, at: 130, anchor: sampleAnchor }, blurClosedAt: 0 });
            });
            const emptyBackdrop = document.body.querySelector<HTMLElement>('[data-song-note-pin-backdrop]');
            await act(async () => {
                emptyBackdrop?.click();
            });
            expect(useSongNotePinStore.getState().pending).toBeNull();
        } finally {
            unregisterLower();
        }
    });

    it('keeps desktop anchor popover and blur discard behavior outside Android', async () => {
        setNativeAndroid(false);
        useSongNotePinStore.setState({ pending: { song: sampleSong, at: 45, anchor: sampleAnchor }, blurClosedAt: 0 });
        const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(SongNotePinHost));
            });

            expect(document.body.querySelector('[data-song-note-pin-drawer]')).toBeNull();
            const popover = document.body.querySelector<HTMLElement>('.song-note-pin-popover');
            expect(popover).not.toBeNull();
            expect(popover?.textContent).toContain('songNotes.pinKeys');

            const input = popover?.querySelector<HTMLInputElement>('.song-note-pin-popover-input');
            await act(async () => {
                input?.focus();
                input?.blur();
            });
            expect(useSongNotePinStore.getState().pending).toBeNull();
        } finally {
            hasFocusSpy.mockRestore();
        }
    });

    it('uses 2-step touch preview, jump button, outside pointerdown dismiss, and Android back dismiss for SongNoteMarks', async () => {
        mockedComments = [{ id: 'm1', songKey: 'netease:song-42', at: 60, text: 'Chorus drop', createdAt: 1 }];
        const onSeek = vi.fn();

        root = createRoot(container as HTMLDivElement);
        await act(async () => {
            root?.render(React.createElement(SongNoteMarks, { duration: 240, onSeek }));
        });

        const group = container?.querySelector('.song-note-marks');
        expect(group?.classList.contains('is-android')).toBe(true);

        const markBtn = container?.querySelector<HTMLButtonElement>('.song-note-mark');
        expect(markBtn).not.toBeNull();

        // 1st click: shows preview bubble, does NOT seek.
        await act(async () => {
            markBtn?.click();
        });
        expect(onSeek).not.toHaveBeenCalled();
        const preview = document.body.querySelector<HTMLElement>('[data-song-note-mark-preview="m1"]');
        expect(preview).not.toBeNull();
        expect(preview?.textContent).toContain('Chorus drop');

        // Clicking Jump button inside preview seeks and closes preview.
        const jumpBtn = preview?.querySelector<HTMLButtonElement>('[data-song-note-mark-jump="m1"]');
        expect(jumpBtn).not.toBeNull();
        await act(async () => {
            jumpBtn?.click();
        });
        expect(onSeek).toHaveBeenCalledTimes(1);
        expect(onSeek).toHaveBeenCalledWith(60);
        expect(document.body.querySelector('[data-song-note-mark-preview="m1"]')).toBeNull();

        // 1st click opens again, 2nd click on same mark seeks and closes preview.
        await act(async () => {
            markBtn?.click();
        });
        expect(document.body.querySelector('[data-song-note-mark-preview="m1"]')).not.toBeNull();
        await act(async () => {
            markBtn?.click();
        });
        expect(onSeek).toHaveBeenCalledTimes(2);
        expect(onSeek).toHaveBeenLastCalledWith(60);
        expect(document.body.querySelector('[data-song-note-mark-preview="m1"]')).toBeNull();

        // Open preview and dismiss via Android Back.
        await act(async () => {
            markBtn?.click();
        });
        expect(document.body.querySelector('[data-song-note-mark-preview="m1"]')).not.toBeNull();
        let handled = false;
        await act(async () => {
            handled = runAndroidBackHandlers();
        });
        expect(handled).toBe(true);
        expect(document.body.querySelector('[data-song-note-mark-preview="m1"]')).toBeNull();

        // Open preview and dismiss via outside pointerdown.
        await act(async () => {
            markBtn?.click();
        });
        expect(document.body.querySelector('[data-song-note-mark-preview="m1"]')).not.toBeNull();
        await act(async () => {
            document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        });
        expect(document.body.querySelector('[data-song-note-mark-preview="m1"]')).toBeNull();
    });

    it('keeps desktop single-click seek behavior for SongNoteMarks', async () => {
        setNativeAndroid(false);
        mockedComments = [{ id: 'm1', songKey: 'netease:song-42', at: 60, text: 'Chorus drop', createdAt: 1 }];
        const onSeek = vi.fn();

        root = createRoot(container as HTMLDivElement);
        await act(async () => {
            root?.render(React.createElement(SongNoteMarks, { duration: 240, onSeek }));
        });

        const markBtn = container?.querySelector<HTMLButtonElement>('.song-note-mark');
        await act(async () => {
            markBtn?.click();
        });
        expect(onSeek).toHaveBeenCalledTimes(1);
        expect(onSeek).toHaveBeenCalledWith(60);
    });

    it('isolates daylight portal ink from dark-cover --text-primary and clamps Android preview bubble inside horizontal safe areas', async () => {
        useThemeSettingsStore.setState({ isDaylight: true });
        document.documentElement.style.setProperty('--text-primary', '#ffffff');
        document.documentElement.style.setProperty('--folia-safe-left', '24px');
        document.documentElement.style.setProperty('--folia-safe-right', '24px');
        useSongNotePinStore.setState({ pending: { song: sampleSong, at: 75, anchor: sampleAnchor }, blurClosedAt: 0 });
        mockedComments = [{ id: 'm1', songKey: 'netease:song-42', at: 10, text: 'Opening motif', createdAt: 1 }];

        root = createRoot(container as HTMLDivElement);
        await act(async () => {
            root?.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(SongNotePinHost),
                    React.createElement(SongNoteMarks, { duration: 240, onSeek: vi.fn() }),
                ),
            );
        });

        const drawer = document.body.querySelector<HTMLElement>('[data-song-note-pin-drawer]');
        expect(drawer).not.toBeNull();
        expect(drawer?.classList.contains('android-surface-tokens')).toBe(true);
        expect(drawer?.classList.contains('is-daylight')).toBe(true);
        expect(drawer?.classList.contains('backdrop-blur-xl')).toBe(false);
        expect(drawer?.style.color).toBe('');
        expect(drawer?.style.boxShadow).toBe('');
        expect(drawer?.style.getPropertyValue('--text-primary')).toBe('#18181b');
        expect(drawer?.style.getPropertyValue('--bg-color')).toBe('#f5f5f4');

        const markBtn = container?.querySelector<HTMLButtonElement>('.song-note-mark');
        expect(markBtn).not.toBeNull();
        vi.spyOn(markBtn as HTMLButtonElement, 'getBoundingClientRect').mockReturnValue({
            left: 4,
            top: 640,
            right: 32,
            bottom: 664,
            width: 28,
            height: 24,
            x: 4,
            y: 640,
            toJSON: () => ({}),
        } as DOMRect);

        await act(async () => {
            markBtn?.click();
        });

        const preview = document.body.querySelector<HTMLElement>('[data-song-note-mark-preview="m1"]');
        expect(preview).not.toBeNull();
        expect(preview?.classList.contains('android-surface-tokens')).toBe(true);
        expect(preview?.classList.contains('is-daylight')).toBe(true);
        expect(preview?.classList.contains('backdrop-blur-xl')).toBe(false);
        expect(preview?.style.color).toBe('');
        expect(preview?.style.boxShadow).toBe('');
        expect(preview?.style.getPropertyValue('--text-primary')).toBe('#18181b');
        expect(preview?.style.getPropertyValue('--bg-color')).toBe('#f5f5f4');
        // 390px viewport with 24px safe-left + 12px margin and 132px half-width -> min center = 168px.
        expect(preview?.style.left).toBe('168px');
    });

    it('forwards active custom theme variables from SettingsKitThemeContext to Android song-note portals without conflicting inline color overrides', async () => {
        const warmPaperTheme: Theme = {
            name: 'Warm Paper',
            backgroundColor: '#f5efe6',
            primaryColor: '#2d241b',
            secondaryColor: '#6b5b4b',
            accentColor: '#9a5b32',
            fontStyle: 'sans',
            animationIntensity: 'normal',
        };
        const deepForestTheme: Theme = {
            name: 'Deep Forest',
            backgroundColor: '#0e1a16',
            primaryColor: '#e6f2ec',
            secondaryColor: '#98b4a7',
            accentColor: '#2d8a68',
            fontStyle: 'sans',
            animationIntensity: 'normal',
        };

        useThemeSettingsStore.setState({ isDaylight: true });
        useSongNotePinStore.setState({ pending: { song: sampleSong, at: 75, anchor: sampleAnchor }, blurClosedAt: 0 });
        mockedComments = [{ id: 'm1', songKey: 'netease:song-42', at: 10, text: 'Opening motif', createdAt: 1 }];

        root = createRoot(container as HTMLDivElement);
        await act(async () => {
            root?.render(
                React.createElement(
                    SettingsKitThemeContext.Provider,
                    { value: { isDaylight: true, theme: warmPaperTheme } },
                    React.createElement(SongNotePinHost),
                    React.createElement(SongNoteMarks, { duration: 240, onSeek: vi.fn() }),
                ),
            );
        });

        const drawer = document.body.querySelector<HTMLElement>('[data-song-note-pin-drawer]');
        expect(drawer).not.toBeNull();
        expect(drawer?.style.getPropertyValue('--bg-color')).toBe('#f5efe6');
        expect(drawer?.style.getPropertyValue('--text-primary')).toBe('#2d241b');
        expect(drawer?.style.getPropertyValue('--text-secondary')).toBe('#6b5b4b');
        expect(drawer?.style.getPropertyValue('--text-accent')).toBe('#9a5b32');
        expect(drawer?.style.color).toBe('');
        expect(drawer?.style.boxShadow).toBe('');
        expect(drawer?.classList.contains('backdrop-blur-xl')).toBe(false);

        const markBtn = container?.querySelector<HTMLButtonElement>('.song-note-mark');
        expect(markBtn).not.toBeNull();
        await act(async () => {
            markBtn?.click();
        });

        const preview = document.body.querySelector<HTMLElement>('[data-song-note-mark-preview="m1"]');
        expect(preview).not.toBeNull();
        expect(preview?.style.getPropertyValue('--bg-color')).toBe('#f5efe6');
        expect(preview?.style.getPropertyValue('--text-primary')).toBe('#2d241b');
        expect(preview?.style.getPropertyValue('--text-secondary')).toBe('#6b5b4b');
        expect(preview?.style.getPropertyValue('--text-accent')).toBe('#9a5b32');
        expect(preview?.style.color).toBe('');
        expect(preview?.style.boxShadow).toBe('');

        // Switch to dark custom theme and verify variables update dynamically.
        await act(async () => {
            useThemeSettingsStore.setState({ isDaylight: false });
            root?.render(
                React.createElement(
                    SettingsKitThemeContext.Provider,
                    { value: { isDaylight: false, theme: deepForestTheme } },
                    React.createElement(SongNotePinHost),
                    React.createElement(SongNoteMarks, { duration: 240, onSeek: vi.fn() }),
                ),
            );
        });

        const darkDrawer = document.body.querySelector<HTMLElement>('[data-song-note-pin-drawer]');
        expect(darkDrawer?.classList.contains('is-daylight')).toBe(false);
        expect(darkDrawer?.style.getPropertyValue('--bg-color')).toBe('#0e1a16');
        expect(darkDrawer?.style.getPropertyValue('--text-primary')).toBe('#e6f2ec');
        expect(darkDrawer?.style.getPropertyValue('--text-secondary')).toBe('#98b4a7');
        expect(darkDrawer?.style.getPropertyValue('--text-accent')).toBe('#2d8a68');
        expect(darkDrawer?.style.color).toBe('');
        expect(darkDrawer?.style.boxShadow).toBe('');
    });

    it('enforces safe-area margins, 44px touch targets, touch-action, and Android no-blur semantic surfaces in CSS', () => {
        const songNotesCss = readFileSync(resolve(process.cwd(), 'src/components/song-notes/songNotes.css'), 'utf8');
        const androidCss = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');

        expect(songNotesCss).toContain('left: calc(var(--folia-safe-left, 0px) + 12px);');
        expect(songNotesCss).toContain('right: calc(var(--folia-safe-right, 0px) + 12px);');
        expect(songNotesCss).toContain('calc(100vw - var(--folia-safe-left, 0px) - var(--folia-safe-right, 0px) - 24px)');
        expect(songNotesCss).toMatch(/\.song-note-pin-drawer\s+\.song-note-pin-popover-close\s*\{[^}]*min-height:\s*44px;[^}]*touch-action:\s*manipulation;/);
        expect(songNotesCss).toMatch(/\.song-note-pin-drawer\s+\.song-note-pin-popover-input\s*\{[^}]*min-height:\s*44px;/);
        expect(songNotesCss).toMatch(/\.song-note-pin-drawer-btn\s*\{[^}]*min-height:\s*44px;[^}]*touch-action:\s*manipulation;/);
        expect(songNotesCss).toMatch(/\.song-note-mark-tip-jump\s*\{[^}]*min-height:\s*44px;[^}]*touch-action:\s*manipulation;/);

        expect(androidCss).toContain('.song-note-pin-drawer.android-surface-tokens');
        expect(androidCss).toContain('.song-note-mark-tip.is-interactive.android-surface-tokens');
        expect(androidCss).toContain('.song-note-pin-drawer.android-surface-tokens.is-daylight');
        expect(androidCss).toMatch(/\.song-note-pin-drawer\.android-surface-tokens,\s*\.song-note-mark-tip\.is-interactive\.android-surface-tokens\s*\{[^}]*backdrop-filter:\s*none;/);

        const songNoteSupportsMatch = androidCss.match(
            /@supports \(color: color-mix\(in srgb, #000, #fff\)\)\s*\{\s*\.song-note-pin-drawer\.android-surface-tokens,\s*\.song-note-mark-tip\.is-interactive\.android-surface-tokens\s*\{([\s\S]*?)\}\s*\.song-note-pin-drawer\.android-surface-tokens\.is-daylight,\s*\.song-note-mark-tip\.is-interactive\.android-surface-tokens\.is-daylight\s*\{([\s\S]*?)\}\s*\}/,
        );
        expect(songNoteSupportsMatch).not.toBeNull();
        const darkNoteSupports = songNoteSupportsMatch?.[1] ?? '';
        const daylightNoteSupports = songNoteSupportsMatch?.[2] ?? '';
        expect(darkNoteSupports).toContain('backdrop-filter: none;');
        expect(darkNoteSupports).toContain('color-mix(in srgb, var(--android-paper) 96%, transparent)');
        expect(darkNoteSupports).toContain('color: var(--android-ink);');
        expect(daylightNoteSupports).toContain('backdrop-filter: none;');
        expect(daylightNoteSupports).toContain('color-mix(in srgb, var(--android-paper) 96%, transparent)');
        expect(daylightNoteSupports).toContain('color: var(--android-ink);');
    });

    it('wires Android SongNotePinHost drawer to useDialogA11y with non-focusable backdrop, Tab trap, Escape behavior, and focus restore', async () => {
        const opener = document.createElement('button');
        opener.type = 'button';
        opener.textContent = 'Pin now';
        document.body.appendChild(opener);
        opener.focus();
        expect(document.activeElement).toBe(opener);

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(SongNotePinHost));
            });
            expect(getOpenDialogCount()).toBe(0);

            await act(async () => {
                useSongNotePinStore.setState({ pending: { song: sampleSong, at: 88, anchor: sampleAnchor }, blurClosedAt: 0 });
            });

            expect(getOpenDialogCount()).toBe(1);
            const backdrop = document.body.querySelector<HTMLElement>('[data-song-note-pin-backdrop]');
            expect(backdrop?.tagName).toBe('DIV');
            expect(backdrop?.getAttribute('aria-hidden')).toBe('true');
            expect(backdrop?.getAttribute('tabindex')).toBeNull();

            const drawer = document.body.querySelector<HTMLElement>('[data-song-note-pin-drawer]');
            expect(drawer?.getAttribute('role')).toBe('dialog');
            expect(drawer?.getAttribute('aria-modal')).toBe('true');

            const closeBtn = drawer!.querySelector<HTMLButtonElement>('[data-song-note-pin-action="discard"]')!;
            const input = drawer!.querySelector<HTMLInputElement>('.song-note-pin-popover-input')!;
            const markBtn = drawer!.querySelector<HTMLButtonElement>('[data-song-note-pin-action="mark"]')!;
            const saveBtn = drawer!.querySelector<HTMLButtonElement>('[data-song-note-pin-action="save"]')!;
            const rectList = [{ width: 40, height: 20 }] as unknown as DOMRectList;
            closeBtn.getClientRects = () => rectList;
            input.getClientRects = () => rectList;
            markBtn.getClientRects = () => rectList;
            saveBtn.getClientRects = () => rectList;
            expect(document.activeElement).toBe(input);

            // Tab traps strictly inside the drawer: Save -> Close, Shift+Tab Close -> Save.
            await act(async () => {
                saveBtn.focus();
            });
            const tabForward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            await act(async () => {
                saveBtn.dispatchEvent(tabForward);
            });
            expect(tabForward.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(closeBtn);

            const tabBackward = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
            await act(async () => {
                closeBtn.dispatchEvent(tabBackward);
            });
            expect(tabBackward.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(saveBtn);

            // Escape on a drawer button closes via useDialogA11y (discard) and restores focus to opener.
            await act(async () => {
                saveBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(useSongNotePinStore.getState().pending).toBeNull();
            expect(writeSongCommentMock).not.toHaveBeenCalled();
            expect(getOpenDialogCount()).toBe(0);
            expect(document.activeElement).toBe(opener);

            // Re-open and press Escape inside the input -> preserves "mark only" behavior without double-closing.
            await act(async () => {
                useSongNotePinStore.setState({ pending: { song: sampleSong, at: 102, anchor: sampleAnchor }, blurClosedAt: 0 });
            });
            const reopenedInput = document.body.querySelector<HTMLInputElement>('.song-note-pin-popover-input')!;
            expect(document.activeElement).toBe(reopenedInput);
            await act(async () => {
                reopenedInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(useSongNotePinStore.getState().pending).toBeNull();
            expect(writeSongCommentMock).toHaveBeenCalledTimes(1);
            expect(writeSongCommentMock).toHaveBeenCalledWith(sampleSong, '', 102);
            expect(getOpenDialogCount()).toBe(0);
            expect(document.activeElement).toBe(opener);
        } finally {
            opener.remove();
        }
    });
});
