// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import SearchComposition from '@/components/app/search/SearchComposition';
import SearchResultsList from '@/components/app/search/SearchResultsList';
import RadioBackdrop from '@/components/app/lattice/radio/RadioBackdrop';
import { resolveRadioMetrics } from '@/components/app/lattice/radio/radioWallModel';
import { PlayerState, type UnifiedSong } from '@/types';

// test/unit/search/searchCompositionAndBackdrop.test.ts
// Verifies decorative bar removal on SearchComposition & RadioBackdrop, solid search plane,
// focus-ring-within scoping, and footer/trailing safe padding styles.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/app/lattice/LatticeTransportContext', () => ({
    useLatticeTransport: () => ({ playerState: PlayerState.PAUSED }),
}));

vi.mock('@/hooks/useReducedMotionFor', () => ({
    useReducedMotionFor: () => false,
}));

vi.mock('@/components/app/lattice/radio/RadioOrbits', () => ({
    default: () => React.createElement('canvas', { className: 'lattice-radio-orbits' }),
}));

vi.mock('@/components/app/lattice/radio/RadioSpectrum', () => ({
    default: () => React.createElement('canvas', { className: 'lattice-radio-spectrum' }),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => {
        root?.unmount();
    });
    root = null;
    container = null;
    document.body.replaceChildren();
});

describe('SearchComposition decorative figures', () => {
    it('omits .search-figure.is-bar across song, album, and playlist kinds while preserving remaining figures and source sweep', () => {
        for (const kind of ['song', 'album', 'playlist'] as const) {
            act(() => {
                root!.render(
                    React.createElement(SearchComposition, {
                        kind,
                        query: 'ambient',
                        source: 'netease',
                        sourceIndex: 0,
                    }),
                );
            });

            expect(container!.querySelector('.search-figure.is-bar')).toBeNull();
            expect(container!.querySelectorAll('.search-figure.is-line')).toHaveLength(2);
            expect(container!.querySelector('.search-figure.is-slab')).not.toBeNull();
            expect(container!.querySelector('.search-figure.is-disc')).not.toBeNull();
            expect(container!.querySelector('.search-figure.is-dot')).not.toBeNull();
            expect(container!.querySelector('.search-figure.is-hatch')).not.toBeNull();
            expect(container!.querySelector('.search-figure.is-dots')).not.toBeNull();
            expect(container!.querySelector('.search-figure.is-word')?.textContent).toBe('ambient');
        }

        act(() => {
            root!.render(
                React.createElement(SearchComposition, {
                    kind: 'song',
                    query: 'ambient',
                    source: 'local',
                    sourceIndex: 1,
                }),
            );
        });
        expect(container!.querySelector('.search-sweep')).not.toBeNull();
        expect(container!.querySelector('.search-figure.is-bar')).toBeNull();
    });
});

describe('RadioBackdrop decorative figures', () => {
    it('omits .lattice-radio-figure.is-bar and .is-tick while preserving core radio wave visuals', () => {
        const metrics = resolveRadioMetrics(1480, 924);
        const rail = motionValue(0);

        act(() => {
            root!.render(
                React.createElement(RadioBackdrop, {
                    metrics,
                    rail,
                    anchor: 0,
                    word: '私人 FM',
                    entering: false,
                }),
            );
        });

        expect(container!.querySelector('.lattice-radio-figure.is-bar')).toBeNull();
        expect(container!.querySelector('.lattice-radio-figure.is-tick')).toBeNull();
        expect(container!.querySelector('.lattice-radio-waves')).not.toBeNull();
        expect(container!.querySelector('.lattice-radio-dial')).not.toBeNull();
        expect(container!.querySelector('.lattice-radio-needle')).not.toBeNull();
        expect(container!.querySelector('.lattice-radio-figure.is-hatch')).not.toBeNull();
        expect(container!.querySelector('.lattice-radio-figure.is-transmitter')).not.toBeNull();
        expect(container!.querySelector('.lattice-radio-figure.is-word')?.textContent).toBe('私人 FM');
    });
});

describe('SearchResultsList trailing safe padding class', () => {
    it('attaches .search-list-scroll to the virtualized scroll container for song lists without blocking onReachEnd', () => {
        const origRO = globalThis.ResizeObserver;
        globalThis.ResizeObserver = class {
            observe() { return undefined; }
            unobserve() { return undefined; }
            disconnect() { return undefined; }
        } as unknown as typeof ResizeObserver;

        try {
            const tracks: UnifiedSong[] = Array.from({ length: 3 }, (_, idx) => ({
                id: `song-${idx + 1}`,
                name: `Track ${idx + 1}`,
                artists: [{ id: `artist-${idx + 1}`, name: `Artist ${idx + 1}` }],
                album: { id: `album-${idx + 1}`, name: `Album ${idx + 1}`, coverUrl: '' },
                durationMs: 180000,
                sourceRef: { kind: 'local', mediaId: `song-${idx + 1}` },
            }));
            const onReachEnd = vi.fn();

            act(() => {
                root!.render(
                    React.createElement(SearchResultsList, {
                        tracks,
                        revealKey: 'local:song:test',
                        scrollTop: 0,
                        onScrollTopChange: () => undefined,
                        onPlayTrack: () => undefined,
                        onAddTrackToQueue: () => undefined,
                        onOpenArtist: () => undefined,
                        onOpenAlbum: () => undefined,
                        onOpenCollection: () => undefined,
                        onReachEnd,
                    }),
                );
            });

            const listEl = container!.querySelector('[role="list"]');
            expect(listEl).not.toBeNull();
            expect(listEl?.classList.contains('search-list-scroll')).toBe(true);
            expect(listEl?.classList.contains('custom-scrollbar')).toBe(true);
        } finally {
            globalThis.ResizeObserver = origRO;
        }
    });
});

describe('Search, RadioWall, and global focus CSS contracts', () => {
    const searchCss = readFileSync(path.resolve(process.cwd(), 'src/components/app/search/search.css'), 'utf8');
    const radioCss = readFileSync(path.resolve(process.cwd(), 'src/components/app/lattice/radio/RadioWall.css'), 'utf8');
    const indexCss = readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');

    it('removes dead bar styles and keeps solid paper plane, keyframe integrity, footer divider, and list tail padding in search.css', () => {
        expect(searchCss).not.toContain('.search-figure.is-bar');
        expect(searchCss).not.toContain('search-bar-in');
        expect(searchCss).toContain('@keyframes search-line-in');
        expect(searchCss).toContain('animation-name: search-line-in;');
        expect(searchCss).toContain('animation: search-line-in ');
        expect(searchCss).toMatch(/\.search-plane\s*\{[^}]*background:\s*var\(--search-paper\);/s);
        expect(searchCss).toMatch(/\.search-results-footer\s*\{[^}]*border-top:\s*1px solid var\(--search-hairline\);[^}]*background:\s*var\(--search-paper\);/s);
        expect(searchCss).toMatch(/\.search-list-scroll\s*\{[^}]*padding-bottom:\s*24px;/s);
        expect(searchCss).toMatch(/\.search-workspace\s*\{[^}]*background-color:\s*var\(--search-backdrop-fallback,\s*rgba\(8,\s*8,\s*10,\s*0\.94\)\);/s);
        expect(searchCss).toMatch(/@supports \(color: color-mix\(in srgb, black, white\)\)\s*\{[^}]*\.search-workspace\s*\{[^}]*background-color:\s*color-mix\(in srgb,\s*var\(--search-paper\)\s*94%,\s*transparent\);/s);
        expect(searchCss).toMatch(/\.search-workspace\.is-daylight\s*\{[^}]*background-color:\s*color-mix\(in srgb,\s*var\(--search-paper\)\s*96%,\s*transparent\);/s);
    });

    it('hides native search clear pseudo-elements, styles 44px custom clear button, raises contrast, and converges .is-slab responsively', () => {
        expect(searchCss).toContain('::-webkit-search-cancel-button');
        expect(searchCss).toContain('::-webkit-search-decoration');
        expect(searchCss).toContain('::-webkit-search-results-button');
        expect(searchCss).toContain('::-webkit-search-results-decoration');
        expect(searchCss).toMatch(/\.search-clear-btn\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/s);
        expect(searchCss).toContain(":root[data-reduce-motion~='uiMicroMotion'] .search-clear-btn");
        expect(searchCss).toMatch(/\.search-workspace\s*\{[^}]*--search-ink-soft:\s*rgba\(/s);
        expect(searchCss).toMatch(/\.search-workspace\.is-daylight\s*\{[^}]*--search-ink-soft:\s*rgba\(/s);
        expect(searchCss).toContain('--search-ink-soft: color-mix(in srgb, var(--search-ink) 74%, transparent);');
        expect(searchCss).toMatch(/\.search-kind-number\s*\{[^}]*opacity:\s*0\.9;/s);
        expect(searchCss).toMatch(/@media \(max-width:\s*640px\)\s*\{[\s\S]*?\.search-figure\.is-slab\s*\{[^}]*opacity:\s*0\.32;/);
        expect(searchCss).toMatch(/@media \(max-height:\s*500px\)\s*\{[\s\S]*?\.search-figure\.is-slab\s*\{[^}]*opacity:\s*0\.18;/);
    });

    it('removes dead .is-bar, .is-tick, and lattice-radio-bar-in rules from RadioWall.css', () => {
        expect(radioCss).not.toContain('.lattice-radio-figure.is-bar');
        expect(radioCss).not.toContain('.lattice-radio-figure.is-tick');
        expect(radioCss).not.toContain('lattice-radio-bar-in');
    });

    it('scopes .focus-ring-within to :has(:focus-visible) under @supports selector(:has(*)) with fallback', () => {
        expect(indexCss).toContain('@supports selector(:has(*))');
        expect(indexCss).toContain('.focus-ring-within:has(:focus-visible)');
        expect(indexCss).toContain('@supports not selector(:has(*))');
        expect(indexCss).toContain('.focus-ring-within:focus-within');
    });
});
