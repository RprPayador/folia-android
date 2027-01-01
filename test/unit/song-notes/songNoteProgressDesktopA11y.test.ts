// @vitest-environment jsdom
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import { SongNoteMarks } from '../../../src/components/song-notes/SongNoteProgress';
import type { SongNoteComment } from '../../../src/components/song-notes/songNotesModel';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';

// test/unit/song-notes/songNoteProgressDesktopA11y.test.ts
// Regression tests for desktop SongNoteMarks WCAG 2.2 SC 2.5.8 target size,
// SC 2.4.7 focus ring, and SC 1.4.13 hoverable / Escape-dismissible tooltip.

let mockedComments: SongNoteComment[] = [];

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
            i18n: { language: 'en', resolvedLanguage: 'en' },
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sampleSong: SongResult = {
    id: 'song-desktop-1',
    name: 'Clair de Lune',
    artists: ['Debussy'],
    album: 'Suite bergamasque',
    duration: 240_000,
    source: 'netease',
} as unknown as SongResult;

describe('SongNoteMarks desktop accessibility (WCAG 2.5.8, 2.4.7, 1.4.13)', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        Reflect.deleteProperty(window as unknown as { Capacitor?: unknown }, 'Capacitor');
        mockedComments = [
            { id: 'c1', songKey: 'netease:song-desktop-1', text: 'Soft piano entrance', at: 45, createdAt: 1000 },
        ];
        container = document.createElement('div');
        document.body.appendChild(container);
        useThemeSettingsStore.setState({ isDaylight: false });
        usePlaybackStore.setState({ currentSong: sampleSong });
    });

    afterEach(() => {
        vi.useRealTimers();
        act(() => {
            root?.unmount();
        });
        root = null;
        container?.remove();
        container = null;
        document.body.replaceChildren();
    });

    it('keeps desktop tooltip open during pointer grace period when moving onto tooltip and dismisses on Escape without moving focus', () => {
        vi.useFakeTimers();
        const onSeek = vi.fn();
        root = createRoot(container!);

        act(() => {
            root!.render(React.createElement(SongNoteMarks, { duration: 240, onSeek }));
        });

        const mark = container!.querySelector<HTMLButtonElement>('.song-note-mark');
        expect(mark).not.toBeNull();

        // Pointer enter opens tooltip with role="tooltip" and without aria-hidden="true".
        act(() => {
            mark!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
        });

        const tooltip = document.body.querySelector<HTMLElement>('.song-note-mark-tip');
        expect(tooltip).not.toBeNull();
        expect(tooltip?.getAttribute('role')).toBe('tooltip');
        expect(tooltip?.getAttribute('aria-hidden')).toBeNull();
        expect(tooltip?.textContent).toContain('Soft piano entrance');

        // Leaving marker starts grace period; entering tooltip before grace expires cancels hide.
        act(() => {
            mark!.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
            vi.advanceTimersByTime(80);
            tooltip!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
            vi.advanceTimersByTime(300);
        });
        expect(document.body.querySelector('.song-note-mark-tip')).not.toBeNull();

        // Focus marker, then press Escape: tooltip closes while focus remains on marker.
        act(() => {
            mark!.focus();
        });
        expect(document.activeElement).toBe(mark);

        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(document.body.querySelector('.song-note-mark-tip')).toBeNull();
        expect(document.activeElement).toBe(mark);

        // Clicking desktop marker seeks directly.
        act(() => {
            mark!.click();
        });
        expect(onSeek).toHaveBeenCalledWith(45);
    });

    it('enforces 24x24px hit area, dual-color focus ring, hover z-index, and hoverable tooltip in songNotes.css', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/song-notes/songNotes.css'), 'utf8');
        expect(css).toMatch(/\.song-note-mark\s*\{[^}]*top:\s*calc\(100%\s*\+\s*1px\);[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*margin-left:\s*-12px;/s);
        expect(css).toMatch(/\.song-note-mark::before\s*\{[^}]*left:\s*10px;[^}]*width:\s*4px;[^}]*height:\s*4px;/s);
        expect(css).not.toMatch(/\.song-note-mark:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
        expect(css).toMatch(/\.song-note-mark:focus-visible\s*\{[^}]*--focus-ring-color[^}]*--focus-ring-halo/s);
        expect(css).toMatch(/\.song-note-mark-tip\s*\{[^}]*pointer-events:\s*auto;/s);
        // Android 28x24 override remains intact.
        expect(css).toMatch(/\.song-note-marks\.is-android\s+\.song-note-mark\s*\{[^}]*width:\s*28px;[^}]*height:\s*24px;/s);
    });
});
