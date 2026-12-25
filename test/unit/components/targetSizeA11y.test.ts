// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PlayerControlLayoutEditor from '@/components/modal/settings/pages/player/PlayerControlLayoutEditor';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';

// test/unit/components/targetSizeA11y.test.ts
// Verifies WCAG 2.2 SC 2.5.8 target size hit-area expansion contracts across PlayerControlLayoutEditor,
// Ponder, WallToolsQueueIsland, RemoteSheet, and RemoteQueue.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

const readRepoFile = (relPath: string) => readFileSync(resolve(process.cwd(), relPath), 'utf8');

describe('PlayerControlLayoutEditor remove button target size (WCAG 2.5.8)', () => {
    it('uses 16px visual badge with 24x24px ::after hit box, shifted anchor, and removes without triggering drag', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const initialIsland = usePlayerChromeSettingsStore.getState().playerCapsuleIsland;
        expect(initialIsland.length).toBeGreaterThan(0);
        const firstId = initialIsland[0];

        act(() => {
            root!.render(React.createElement(PlayerControlLayoutEditor));
        });

        const removeBtn = container.querySelector<HTMLButtonElement>(`[data-control-remove="${firstId}"]`)!;
        expect(removeBtn).not.toBeNull();
        expect(removeBtn.className).toContain('h-4');
        expect(removeBtn.className).toContain('w-4');
        expect(removeBtn.className).toContain('-left-2');
        expect(removeBtn.className).toContain('-top-2');
        expect(removeBtn.className).toContain('after:-inset-1');

        act(() => {
            removeBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
            removeBtn.click();
        });

        expect(usePlayerChromeSettingsStore.getState().playerCapsuleIsland).not.toContain(firstId);
    });
});

describe('CSS 24x24px target size contracts (WCAG 2.5.8)', () => {
    it('defines 24px timeline/tick sizing while preserving 4px track and 6px dot in ponder.css', () => {
        const css = readRepoFile('src/components/ponder/ponder.css');
        expect(css).toMatch(/\.pd-timeline\s*\{[^}]*height:\s*24px;/s);
        expect(css).toMatch(/\.pd-seg-track\s*\{[^}]*top:\s*10px;[^}]*height:\s*4px;/s);
        expect(css).toMatch(/\.pd-tick\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*margin-left:\s*-12px;/s);
        expect(css).toMatch(/\.pd-tick::before\s*\{[^}]*width:\s*6px;[^}]*height:\s*6px;[^}]*margin:\s*9px;/s);
    });

    it('expands WallToolsQueueIsland search close via ::after and widens drag handle to 24px', () => {
        const css = readRepoFile('src/components/wall/WallToolsQueueIsland.css');
        expect(css).toMatch(/\.lattice-tools-island-search-close\s*\{[^}]*position:\s*relative;[^}]*width:\s*20px;[^}]*height:\s*20px;/s);
        expect(css).toMatch(/\.lattice-tools-island-search-close::after\s*\{[^}]*inset:\s*-2px;/s);
        expect(css).toMatch(/\.lattice-tools-island-handle\s*\{[^}]*width:\s*24px;[^}]*height:\s*32px;/s);
    });

    it('expands RemoteSheet controls and RemoteQueue clear button while keeping 124px sheet height', () => {
        const sheetCss = readRepoFile('src/components/remote/RemoteSheet.css');
        expect(sheetCss).toMatch(/\.remote-sheet\s*\{[^}]*height:\s*124px;/s);
        expect(sheetCss).toMatch(/\.remote-sheet__tab::after\s*\{[^}]*min-width:\s*24px;[^}]*height:\s*max\(100%,\s*24px\);/s);
        expect(sheetCss).toMatch(/\.remote-seg__cell\s*\{[^}]*position:\s*relative;[^}]*min-width:\s*24px;/s);
        expect(sheetCss).toMatch(/\.remote-seg__cell::after\s*\{[^}]*inset:\s*-3px\s+0;/s);
        expect(sheetCss).toMatch(/\.remote-row\s+\.remote-btn::after\s*\{[^}]*inset:\s*-1px\s+0;/s);

        const queueCss = readRepoFile('src/components/remote/RemoteQueue.css');
        expect(queueCss).toMatch(/\.remote-queue-search__clear\s*\{[^}]*position:\s*relative;[^}]*width:\s*20px;[^}]*height:\s*20px;/s);
        expect(queueCss).toMatch(/\.remote-queue-search__clear::after\s*\{[^}]*inset:\s*-2px;/s);
    });
});
