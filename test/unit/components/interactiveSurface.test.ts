// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InteractiveSurface } from '../../../src/components/shared/InteractiveSurface';
import SongCredits from '../../../src/components/panelTab/shell/SongCredits';
import type { SongResult } from '../../../src/types';

// test/unit/components/interactiveSurface.test.ts
// Verifies InteractiveSurface sibling overlay button behavior, nested control isolation, and native SongCredits buttons.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('InteractiveSurface and native interactive controls', () => {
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

    it('renders a sibling overlay button with ARIA attributes and activates on click without firing for nested buttons', async () => {
        const onSurfaceClick = vi.fn();
        const onNestedClick = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(
                    InteractiveSurface,
                    {
                        onClick: onSurfaceClick,
                        'aria-label': 'Play Track One',
                        'aria-pressed': true,
                        'aria-current': 'true',
                    },
                    React.createElement('span', { className: 'track-title' }, 'Track One'),
                    React.createElement(
                        'button',
                        {
                            type: 'button',
                            className: 'nested-action',
                            onClick: onNestedClick,
                        },
                        'Collect',
                    ),
                ),
            );
        });

        const buttons = container.querySelectorAll('button');
        expect(buttons.length).toBe(2);

        const overlayButton = buttons[0];
        const nestedButton = buttons[1];
        expect(overlayButton.getAttribute('type')).toBe('button');
        expect(overlayButton.getAttribute('aria-label')).toBe('Play Track One');
        expect(overlayButton.getAttribute('aria-pressed')).toBe('true');
        expect(overlayButton.getAttribute('aria-current')).toBe('true');

        await act(async () => {
            overlayButton.click();
        });
        expect(onSurfaceClick).toHaveBeenCalledTimes(1);
        expect(onNestedClick).toHaveBeenCalledTimes(0);

        await act(async () => {
            const title = container.querySelector('.track-title') as HTMLElement;
            title.click();
        });
        expect(onSurfaceClick).toHaveBeenCalledTimes(2);

        await act(async () => {
            nestedButton.click();
        });
        expect(onNestedClick).toHaveBeenCalledTimes(1);
        expect(onSurfaceClick).toHaveBeenCalledTimes(2);
    });

    it('suppresses activation when disabled and prevents repeated Enter keydown', async () => {
        const onSurfaceClick = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(
                    InteractiveSurface,
                    {
                        onClick: onSurfaceClick,
                        'aria-label': 'Disabled Row',
                        disabled: true,
                    },
                    React.createElement('span', null, 'Row'),
                ),
            );
        });

        const overlayButton = container.querySelector('button');
        expect(overlayButton?.disabled).toBe(true);

        await act(async () => {
            overlayButton?.click();
            (container.firstElementChild as HTMLElement | null)?.click();
        });
        expect(onSurfaceClick).not.toHaveBeenCalled();

        await act(async () => {
            root.render(
                React.createElement(
                    InteractiveSurface,
                    {
                        onClick: onSurfaceClick,
                        'aria-label': 'Enabled Row',
                    },
                    React.createElement('span', null, 'Row'),
                ),
            );
        });

        const enabledButton = container.querySelector('button') as HTMLButtonElement;
        const repeatEnter = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
        await act(async () => {
            enabledButton.dispatchEvent(repeatEnter);
        });
        expect(repeatEnter.defaultPrevented).toBe(true);
    });

    it('renders native buttons in SongCredits when artist and album handlers are provided', async () => {
        const onSelectArtist = vi.fn();
        const onAlbumSelect = vi.fn();
        const onOpenCurrentLocalAlbum = vi.fn();
        const onOpenCurrentLocalArtist = vi.fn();
        const song = {
            id: 'song-1',
            name: 'Track One',
            isLocal: true,
            localRef: { songId: 'song-1' },
            artists: [{ id: 'artist-1', name: 'Artist A' }],
            album: { id: 'album-1', name: 'Album B', picUrl: '' },
            duration: 180000,
        } as unknown as SongResult;

        await act(async () => {
            root.render(
                React.createElement(SongCredits, {
                    currentSong: song,
                    onAlbumSelect,
                    onSelectArtist,
                    onOpenCurrentLocalAlbum,
                    onOpenCurrentLocalArtist,
                    onOpenCurrentNavidromeAlbum: vi.fn(),
                    onOpenCurrentNavidromeArtist: vi.fn(),
                    onCopySongInfoSuccess: vi.fn(),
                }),
            );
        });

        const buttons = Array.from(container.querySelectorAll('button'));
        expect(buttons.length).toBeGreaterThanOrEqual(2);
        const artistButton = buttons.find(btn => btn.textContent?.includes('Artist A'));
        const albumButton = buttons.find(btn => btn.textContent?.includes('Album B'));
        expect(artistButton).toBeDefined();
        expect(albumButton).toBeDefined();

        await act(async () => {
            artistButton?.click();
            albumButton?.click();
        });
        expect(onOpenCurrentLocalArtist).toHaveBeenCalledTimes(1);
        expect(onOpenCurrentLocalAlbum).toHaveBeenCalledTimes(1);
    });
});
