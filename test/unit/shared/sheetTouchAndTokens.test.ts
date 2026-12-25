// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import Sheet, { SheetButton } from '../../../src/components/shared/Sheet';
import TextInputDialog from '../../../src/components/shared/TextInputDialog';
import PlaylistSelectionDialog from '../../../src/components/shared/PlaylistSelectionDialog';
import { AndroidReleaseNotesContent } from '../../../src/components/android/AndroidReleaseNotesContent';
import LegacyModelsPrompt from '../../../src/components/modal/LegacyModelsPrompt';
import DeleteFolderConfirmModal from '../../../src/components/modal/DeleteFolderConfirmModal';
import UnavailableReplacementDialog from '../../../src/components/modal/UnavailableReplacementDialog';
import { settingsTokens } from '../../../src/components/modal/settings/kit/kitTheme';
import { getContrastRatio } from '../../../src/utils/themeColorMath';

// test/unit/shared/sheetTouchAndTokens.test.ts
// Regression coverage for shared Sheet 44px touch scoping, touch press feedback,
// coarse-pointer icon visibility, and --st-* semantic token migration.

let root: Root | null = null;
let host: HTMLElement | null = null;

const render = async (element: React.ReactElement) => {
    if (!root) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    }
    await act(async () => {
        root!.render(element);
    });
};

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {
        root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    document.body.replaceChildren();
    delete (window as unknown as { electron?: unknown }).electron;
});

describe('Sheet semantic hooks and active press feedback', () => {
    it('adds semantic classes, data attributes, and active press classes while preserving ARIA', async () => {
        await render(React.createElement(Sheet, {
            isOpen: true,
            onClose: () => {},
            title: 'Touch Sheet',
            headerActions: React.createElement('button', { type: 'button' }, 'Action'),
            footer: React.createElement(SheetButton, { variant: 'primary' }, 'Save'),
            children: React.createElement('p', null, 'Body'),
        }));

        const panel = document.querySelector<HTMLElement>('[role="dialog"]');
        expect(panel).not.toBeNull();
        expect(panel?.getAttribute('aria-modal')).toBe('true');
        expect(panel?.classList.contains('st-window')).toBe(true);
        expect(panel?.classList.contains('st-sheet')).toBe(true);
        expect(panel?.getAttribute('data-sheet-panel')).toBe('true');

        const closeBtn = document.querySelector<HTMLButtonElement>('[data-sheet-close="true"]');
        expect(closeBtn).not.toBeNull();
        expect(closeBtn?.className).toContain('st-sheet-close');
        expect(closeBtn?.className).toContain('h-8');
        expect(closeBtn?.className).toContain('w-8');
        expect(closeBtn?.className).toContain('active:bg-[var(--st-fill2)]');
        expect(closeBtn?.className).toContain('active:scale-[0.95]');

        const headerActions = document.querySelector<HTMLElement>('[data-sheet-header-actions]');
        expect(headerActions?.className).toContain('st-sheet-header-actions');

        const sheetBtn = document.querySelector<HTMLButtonElement>('[data-sheet-button="primary"]');
        expect(sheetBtn).not.toBeNull();
        expect(sheetBtn?.className).toContain('st-sheet-button');
        expect(sheetBtn?.className).toContain('h-8');
        expect(sheetBtn?.className).toContain('touch-manipulation');
        expect(sheetBtn?.className).toContain('enabled:active:scale-[0.97]');
    });
});

describe('android.css 44px touch rules scoping', () => {
    const css = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/android/android.css'),
        'utf8',
    );

    it('scopes 44px Sheet rules under html[data-android-app=true] and @media (pointer: coarse)', () => {
        expect(css).toContain("html[data-android-app='true'] .st-window .st-sheet-close");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-sheet-button");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-sheet-header-actions button");
        expect(css).toContain("html[data-android-app='true'] .st-window.st-sheet [role='tablist'] button");
        expect(css).toContain("html[data-android-app='true'] .st-window.st-sheet .st-sheet-body input[type='text']");
        expect(css).toContain("html[data-android-app='true'] .st-window.st-sheet .st-sheet-body input[type='search']");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-playlist-picker-add");
        expect(css).toContain('@media (pointer: coarse)');
        expect(css).toContain('min-height: 44px;');
        expect(css).toContain('min-width: 44px;');
    });

    it('does not leak unscoped .st-sheet-close or .st-sheet-button rules at top level', () => {
        expect(css).not.toMatch(/^\s*\.st-sheet-close\s*\{/m);
        expect(css).not.toMatch(/^\s*\.st-sheet-button\s*\{/m);
    });
});

describe('High-frequency dialog touch upgrades', () => {
    it('adds touch-manipulation to TextInputDialog input while keeping desktop h-9', async () => {
        await render(React.createElement(TextInputDialog, {
            isOpen: true,
            title: 'Rename',
            onClose: () => {},
            onConfirm: () => {},
        }));

        const input = document.querySelector<HTMLInputElement>('input[type="text"]');
        expect(input).not.toBeNull();
        expect(input?.className).toContain('h-9');
        expect(input?.className).toContain('touch-manipulation');
    });

    it('keeps PlaylistSelectionDialog data attributes, active feedback, and coarse-pointer Plus icon', async () => {
        const playlists = Array.from({ length: 8 }, (_, index) => ({
            id: `p-${index}`,
            name: `Playlist ${index}`,
        }));

        await render(React.createElement(PlaylistSelectionDialog, {
            isOpen: true,
            title: 'Add to playlist',
            playlists,
            panes: [
                { id: 'folia', label: 'Folia' },
                { id: 'source', label: 'Source' },
            ],
            activePane: 'folia',
            onPaneChange: () => {},
            onClose: () => {},
            onSelect: () => {},
            onCreateNamed: async () => {},
        }));

        const inactiveTab = document.querySelector<HTMLButtonElement>('[data-playlist-picker-pane="source"]');
        expect(inactiveTab?.className).toContain('touch-manipulation');
        expect(inactiveTab?.className).toContain('enabled:active:bg-[var(--st-fill2)]');

        const searchLabel = document.querySelector<HTMLElement>('[data-playlist-picker-search]');
        expect(searchLabel?.className).toContain('touch-manipulation');

        const row = document.querySelector<HTMLButtonElement>('[data-playlist-picker-item="playlist"]');
        expect(row?.className).toContain('touch-manipulation');
        expect(row?.className).toContain('enabled:active:bg-[var(--st-fill2)]');

        const plusIcon = document.querySelector<SVGElement>('[data-playlist-picker-add]');
        expect(plusIcon).not.toBeNull();
        expect(plusIcon?.getAttribute('class')).toContain('st-playlist-picker-add');
        expect(plusIcon?.getAttribute('class')).toContain('[@media(pointer:coarse)]:opacity-100');

        const createBtn = document.querySelector<HTMLButtonElement>('[data-playlist-picker-create]');
        expect(createBtn?.className).toContain('touch-manipulation');
        expect(createBtn?.className).toContain('enabled:active:bg-[var(--st-fill2)]');
    });

    it('upgrades AndroidReleaseNotesContent action buttons to 44px with active feedback and preserves testids', async () => {
        await render(React.createElement(AndroidReleaseNotesContent));

        expect(document.querySelector('[data-testid="android-release-notes"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="android-release-badge"]')).not.toBeNull();

        const checkBtn = document.querySelector<HTMLButtonElement>('[data-testid="android-release-dialog-check-btn"]');
        const openBtn = document.querySelector<HTMLButtonElement>('[data-testid="android-release-dialog-open-github"]');
        expect(checkBtn?.className).toContain('min-h-11');
        expect(checkBtn?.className).toContain('touch-manipulation');
        expect(checkBtn?.className).toContain('enabled:active:scale-[0.97]');
        expect(openBtn?.className).toContain('min-h-11');
        expect(openBtn?.className).toContain('touch-manipulation');
        expect(openBtn?.className).toContain('active:scale-[0.97]');
    });
});

describe('Semantic token migration for hardcoded modals', () => {
    it('migrates LegacyModelsPrompt to SheetButton and satisfies >= 3.00:1 Daylight boundary contrast', async () => {
        vi.useFakeTimers();
        (window as unknown as { electron: Record<string, unknown> }).electron = {
            checkLegacyModels: async () => ({ dir: '/tmp/models', count: 2, bytes: 10 * 1024 * 1024 }),
            resolveLegacyModels: async () => ({ ok: true }),
            openLegacyModelsFolder: async () => {},
        };

        await render(React.createElement(LegacyModelsPrompt, { isDaylight: true }));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(8100);
        });

        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        expect(dialog).not.toBeNull();
        const html = dialog?.innerHTML ?? '';
        expect(html).not.toContain('bg-white');
        expect(html).not.toContain('text-zinc-');
        expect(html).not.toContain('border-black/10');

        const deleteBtn = dialog?.querySelector<HTMLButtonElement>('[data-sheet-button="danger"]');
        expect(deleteBtn).not.toBeNull();

        const daylightTokens = settingsTokens(true) as Record<string, string>;
        const winBg = daylightTokens['--st-win'];
        const errBg = daylightTokens['--st-err'];
        expect(getContrastRatio(errBg, winBg)).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio('#ffffff', errBg)).toBeGreaterThanOrEqual(4.5);
    });

    it('migrates DeleteFolderConfirmModal to --st-* tokens without hardcoded zinc/blue/red classes', async () => {
        await render(React.createElement(DeleteFolderConfirmModal, {
            isOpen: true,
            folderName: 'Music',
            songCount: 12,
            onConfirm: () => {},
            onCancel: () => {},
            isDaylight: true,
        }));

        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        const html = dialog?.innerHTML ?? '';
        expect(html).toContain('var(--st-err)');
        expect(html).toContain('var(--st-t1)');
        expect(html).toContain('var(--st-t2)');
        expect(html).toContain('var(--st-fill)');
        expect(html).toContain('var(--st-line)');
        expect(html).toContain('var(--st-accent)');
        expect(html).not.toContain('text-zinc-');
        expect(html).not.toContain('bg-blue-500');
        expect(html).not.toContain('text-red-500');
    });

    it('migrates UnavailableReplacementDialog to --st-* tokens without hardcoded border-black/8 or text-zinc-*', async () => {
        await render(React.createElement(UnavailableReplacementDialog, {
            isOpen: true,
            originalSong: null,
            replacementSong: null,
            isDaylight: true,
            onClose: () => {},
            onConfirm: () => {},
        }));

        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        const html = dialog?.innerHTML ?? '';
        expect(html).toContain('var(--st-card)');
        expect(html).toContain('var(--st-fill)');
        expect(html).toContain('var(--st-line)');
        expect(html).toContain('var(--st-t1)');
        expect(html).toContain('var(--st-t2)');
        expect(html).toContain('var(--st-t3)');
        expect(html).not.toContain('border-black/8');
        expect(html).not.toContain('bg-black/[0.025]');
        expect(html).not.toContain('text-zinc-');
    });
});
