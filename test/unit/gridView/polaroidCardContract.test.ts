// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import i18next from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PolaroidCard } from '../../../src/library/suites/grid/shared/PolaroidCard';
import type { LibraryCatalogLinkHint } from '../../../src/library/core/suite/suite.contract';
import type { SongResult, Theme } from '../../../src/types';

// test/unit/gridView/polaroidCardContract.test.ts
// Verifies PolaroidCard strongly typed TFunction and LibraryCatalogLinkHint navigation callbacks.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const theme: Theme = {
    name: 'Test Theme',
    backgroundColor: '#000000',
    primaryColor: '#ffffff',
    accentColor: '#38bdf8',
    secondaryColor: '#94a3b8',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

describe('PolaroidCard type contract', () => {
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
        vi.restoreAllMocks();
    });

    it('forwards strongly typed artist and album hints and renders localized action labels', async () => {
        const i18n = i18next.createInstance();
        await i18n.init({ lng: 'en', resources: {} });
        const artistCalls: Array<{ id: number | string; hint?: LibraryCatalogLinkHint }> = [];
        const albumCalls: Array<{ id: number | string; hint?: LibraryCatalogLinkHint }> = [];
        const onSelectArtist = vi.fn((artistId: number | string, artist?: LibraryCatalogLinkHint) => {
            artistCalls.push({ id: artistId, hint: artist });
        });
        const onSelectAlbum = vi.fn((albumId: number | string, album?: LibraryCatalogLinkHint) => {
            albumCalls.push({ id: albumId, hint: album });
        });
        const track: SongResult = {
            id: 'track-1',
            name: 'Starlight',
            artists: [{ id: 'artist-1', name: 'Aimer' }],
            album: { id: 'album-1', name: 'Dawn', coverUrl: 'https://example.com/dawn.jpg' },
            durationMs: 215000,
            sourceRef: { kind: 'local', mediaId: 'track-1' },
        };

        await act(async () => {
            root.render(
                React.createElement(PolaroidCard, {
                    item: {
                        id: 'entry-1',
                        name: 'Starlight',
                        description: 'Aimer',
                        coverUrl: 'https://example.com/dawn.jpg',
                        rawTrack: track,
                    },
                    isDaylight: false,
                    theme,
                    onSelect: vi.fn(),
                    onCenter: vi.fn(),
                    onAddQueue: vi.fn(),
                    onCollect: vi.fn(),
                    onSaveToPlaylist: vi.fn(),
                    mode: 'tracks',
                    t: i18n.t,
                    cardWidth: 220,
                    cardHeight: 280,
                    onSelectArtist,
                    onSelectAlbum,
                    isFocused: true,
                }),
            );
        });

        const buttons = Array.from(container.querySelectorAll('button'));
        const artistButton = buttons.find(btn => btn.textContent?.includes('Aimer'));
        const albumButton = buttons.find(btn => btn.textContent?.includes('Dawn'));
        expect(artistButton).toBeDefined();
        expect(albumButton).toBeDefined();

        await act(async () => {
            artistButton?.click();
            albumButton?.click();
        });

        expect(artistCalls).toEqual([
            { id: 'artist-1', hint: expect.objectContaining({ id: 'artist-1', name: 'Aimer' }) },
        ]);
        expect(albumCalls).toEqual([
            { id: 'album-1', hint: expect.objectContaining({ id: 'album-1', name: 'Dawn' }) },
        ]);
        expect(container.querySelector('[data-grid-card-play="play"]')).not.toBeNull();
        expect(container.querySelector('[data-grid-card-quick="collect"]')).not.toBeNull();
        expect(container.querySelector('[data-grid-card-quick="save-to-playlist"]')).not.toBeNull();
    });
});
