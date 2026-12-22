// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtistPicture } from '../../../src/library/suites/grid/artist/ArtistPicture';

// test/unit/components/canvasAndAltTextAccessibility.test.ts
// Verifies decorative canvas aria-hidden attributes, sr-only lyric fallbacks, ArtistPicture alt text, and removal of placeholder alt strings.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(__dirname, '../../..');

describe('Decorative canvas and alt text accessibility', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
    });

    it('renders ArtistPicture with empty alt by default and supports custom alt', async () => {
        await act(async () => {
            root.render(
                React.createElement(ArtistPicture, {
                    url: 'https://example.com/artist-a.jpg',
                    instant: true,
                }),
            );
        });

        const defaultImg = container.querySelector('img');
        expect(defaultImg).not.toBeNull();
        expect(defaultImg?.getAttribute('alt')).toBe('');

        await act(async () => {
            root.render(
                React.createElement(ArtistPicture, {
                    url: 'https://example.com/artist-a.jpg',
                    instant: true,
                    alt: 'Artist Portrait',
                }),
            );
        });

        const namedImg = container.querySelector('img');
        expect(namedImg?.getAttribute('alt')).toBe('Artist Portrait');
    });

    it('marks incoming cross-fade image in ArtistPicture as decorative and aria-hidden', async () => {
        await act(async () => {
            root.render(
                React.createElement(ArtistPicture, {
                    url: 'https://example.com/artist-1.jpg',
                    instant: false,
                    alt: 'Artist One',
                }),
            );
        });

        await act(async () => {
            root.render(
                React.createElement(ArtistPicture, {
                    url: 'https://example.com/artist-2.jpg',
                    instant: false,
                    alt: 'Artist Two',
                }),
            );
        });

        const images = Array.from(container.querySelectorAll('img'));
        expect(images.length).toBe(2);
        expect(images[0].getAttribute('alt')).toBe('Artist Two');
        expect(images[0].getAttribute('aria-hidden')).toBeNull();
        expect(images[1].getAttribute('alt')).toBe('');
        expect(images[1].getAttribute('aria-hidden')).toBe('true');
    });

    it('marks all 4 decorative visualizer canvases aria-hidden and exposes sr-only lyric text in Cadenza and Fume', () => {
        const audioOverlay = readFileSync(path.join(ROOT, 'src/components/visualizer/monet/AudioOverlay.tsx'), 'utf8');
        const sora = readFileSync(path.join(ROOT, 'src/components/visualizer/backgrounds/sora/SoraBackground.tsx'), 'utf8');
        const cadenza = readFileSync(path.join(ROOT, 'src/components/visualizer/cadenza/VisualizerCadenza.tsx'), 'utf8');
        const fume = readFileSync(path.join(ROOT, 'src/components/visualizer/fume/VisualizerFume.tsx'), 'utf8');

        expect(audioOverlay).toMatch(/<canvas[^>]*aria-hidden="true"/);
        expect(sora).toMatch(/<canvas[\s\S]*?aria-hidden="true"/);
        expect(cadenza).toMatch(/<canvas[^>]*aria-hidden="true"/);
        expect(fume).toMatch(/<canvas[^>]*aria-hidden="true"/);

        expect(cadenza).toContain('className="sr-only"');
        expect(cadenza).toContain('activeLine.fullText');
        expect(fume).toContain('className="sr-only"');
        expect(fume).toContain('runtime.activeLine.fullText');
    });

    it('removes hardcoded English placeholder alt strings in remediated components', () => {
        const filesToCheck = [
            { file: 'src/library/suites/grid/artist/ArtistPicture.tsx', forbidden: /alt="avatar"/ },
            { file: 'src/library/suites/grid/collection/GridView.tsx', forbidden: /alt="avatar"/ },
            { file: 'src/components/modal/lyric-match/LyricMatchWindow.tsx', forbidden: /alt="Cover"/ },
            { file: 'src/components/panelTab/shell/SongHeader.tsx', forbidden: /alt="Art"/ },
            { file: 'src/components/visualizer/cappella/CappellaMessageRow.tsx', forbidden: /alt="emo"/ },
        ];

        for (const { file, forbidden } of filesToCheck) {
            const content = readFileSync(path.join(ROOT, file), 'utf8');
            expect(content, `${file} still contains placeholder alt`).not.toMatch(forbidden);
        }
    });
});
