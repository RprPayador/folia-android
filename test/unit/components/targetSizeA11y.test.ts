// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TFunction } from 'i18next';
import PlayerControlLayoutEditor from '@/components/modal/settings/pages/player/PlayerControlLayoutEditor';
import { PolaroidCard } from '@/library/suites/grid/shared/PolaroidCard';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import type { Theme } from '@/types';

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

    it('keeps WallTools panel scrollable within 100dvh safe area while prioritizing queue island shrink and 44px Android targets', () => {
        const panelCss = readRepoFile('src/components/wall/WallToolsButton.css');
        expect(panelCss).toMatch(/\.lattice-tools-stack\s*\{[^}]*max-height:\s*calc\(100vh[^;]*;[^}]*max-height:\s*calc\(100dvh[^;]*;/s);
        expect(panelCss).toMatch(/\.lattice-tools\.has-above\s+\.lattice-tools-stack\s*\{[^}]*max-height:\s*calc\(100vh[^;]*;[^}]*max-height:\s*calc\(100dvh[^;]*;/s);
        expect(panelCss).toMatch(/\.lattice-tools-panel\s*\{[^}]*flex:\s*0\s+1\s+auto;[^}]*min-height:\s*0;[^}]*max-height:\s*100%;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/s);
        expect(panelCss).toMatch(/\.lattice-tools-panel\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0;/s);

        const islandCss = readRepoFile('src/components/wall/WallToolsQueueIsland.css');
        expect(islandCss).toMatch(/\.lattice-tools-island\s*\{[^}]*min-height:\s*112px;[^}]*flex:\s*0\s+1000\s+auto;/s);

        const androidCss = readRepoFile('src/components/android/android.css');
        expect(androidCss).toContain('--wall-tools-panel-width: min(312px, calc(100vw - var(--folia-safe-left, 0px) - var(--folia-safe-right, 0px) - 32px));');
        expect(androidCss).toMatch(/html\[data-android-app='true'\]\s+\.lattice-tools-slider\s*\{[^}]*min-height:\s*44px;/s);
        expect(androidCss).toMatch(/html\[data-android-app='true'\]\s+\.lattice-tools-slider-icon\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/s);
        expect(androidCss).toMatch(/html\[data-android-app='true'\]\s+\.lattice-tools-lights-toggle\s*\{[^}]*min-height:\s*44px;/s);
        expect(androidCss).toMatch(/html\[data-android-app='true'\]\s+\.lattice-tools-help-trigger\s*\{[^}]*width:\s*44px;[^}]*min-height:\s*44px;/s);
        expect(androidCss).toMatch(/@media\s*\(max-width:\s*344px\)\s*\{[\s\S]*?\.lattice-tools-quick\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(44px,\s*1fr\)\);/s);
    });

    it('expands scratchpad comments timeline mark hit box to 24x24px with ::before visual tick', () => {
        const commentsCss = readRepoFile('src/components/app/scratchpad/comments.css');
        expect(commentsCss).toMatch(/\.scratchpad-comments-timeline\s*\{[^}]*height:\s*24px;/s);
        expect(commentsCss).toMatch(/\.scratchpad-comments-timeline-track\s*\{[^}]*top:\s*11px;/s);
        expect(commentsCss).toMatch(/\.scratchpad-comments-timeline-mark\s*\{[^}]*top:\s*0;[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*margin-left:\s*-12px;/s);
        expect(commentsCss).toMatch(/\.scratchpad-comments-timeline-mark::before\s*\{[^}]*width:\s*3px;[^}]*height:\s*14px;/s);
        expect(commentsCss).toMatch(/\.scratchpad-comments-timeline-now\s*\{[^}]*top:\s*8px;/s);
    });
});

describe('PolaroidCard and Grid3D target size & hover popover contracts (WCAG 2.5.8 / 1.4.13)', () => {
    const theme: Theme = {
        name: 'Test',
        backgroundColor: '#111111',
        primaryColor: '#ffffff',
        accentColor: '#3366ff',
        secondaryColor: '#999999',
        fontStyle: 'sans',
        animationIntensity: 'normal',
    };

    it('renders PolaroidCard editMetadataButton and openAlbum with >= 24x24px hit area classes in both layouts', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const onSelectAlbum = vi.fn();
        const onEditLocalMetadata = vi.fn();
        const t = ((key: string) => key) as unknown as TFunction;

        for (const fullBleedCover of [true, false]) {
            act(() => {
                root!.render(React.createElement(PolaroidCard, {
                    item: {
                        id: 'track-1',
                        name: 'Song Title',
                        description: 'Artist A',
                        rawTrack: {
                            id: 'track-1',
                            name: 'Song Title',
                            artists: [{ id: 'artist-1', name: 'Artist A' }],
                            album: { id: 'album-1', name: 'Album One' },
                            durationMs: 180000,
                        },
                    },
                    isDaylight: false,
                    theme,
                    onSelect: vi.fn(),
                    onCenter: vi.fn(),
                    mode: 'tracks',
                    t,
                    cardWidth: 220,
                    cardHeight: 280,
                    isFocused: true,
                    fullBleedCover,
                    onSelectArtist: vi.fn(),
                    onSelectAlbum,
                    onEditLocalMetadata,
                }));
            });

            const editBtn = container.querySelector<HTMLButtonElement>('button[data-ponder="local-metadata-match"]');
            expect(editBtn).not.toBeNull();
            expect(editBtn?.className).toContain('h-6');
            expect(editBtn?.className).toContain('w-6');
            expect(editBtn?.className).toContain('min-h-6');
            expect(editBtn?.className).toContain('min-w-6');
            expect(editBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

            const albumBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
                .find(btn => btn.textContent === 'Album One');
            expect(albumBtn).not.toBeNull();
            expect(albumBtn?.className).toContain('min-h-6');
            expect(albumBtn?.className).toContain('min-w-6');
        }
    });

    it('uses native >= 24x24px submit buttons for Grid3D search bars and hover-bridged Escape-dismissible scan popover', () => {
        const grid3dSrc = readRepoFile('src/library/suites/grid/home/Grid3D.tsx');
        const submitMatches = grid3dSrc.match(/type="submit"[\s\S]*?aria-label=\{t\('home\.searchButton'\)\}[\s\S]*?min-h-6 min-w-6[\s\S]*?<Search[^>]*aria-hidden="true"/g);
        expect(submitMatches).toHaveLength(2);

        expect(grid3dSrc).toContain('SCAN_POPOVER_CLOSE_GRACE_MS = 150');
        expect(grid3dSrc).toContain('aria-expanded={scanDetailsExpanded}');
        expect(grid3dSrc).toContain('aria-controls={scanProgressPopoverId}');
        expect(grid3dSrc).toContain('className="absolute left-0 top-full z-40 pt-2"');
        expect(grid3dSrc).toMatch(/event\.key === 'Escape' && !event\.isComposing/);
    });
});
