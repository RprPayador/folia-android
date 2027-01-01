// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalGridViewCollectionDescriptor } from '@/library/core/collection/collection.contract';
import type { LocalFolderPosterLookup } from '@/services/localCollectionCoverSources';

// test/unit/components/localCollectionCoverDialog.test.ts
// Verifies LocalCollectionCoverDialog dialog semantics, poster lookup states, song cover picking, restore custom cover, and decode failure feedback.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockOverrides = new Map<string, string>();
const findLocalFolderPosterMock = vi.fn<(folder: string, opts?: { requestAccess?: boolean }) => Promise<LocalFolderPosterLookup>>();
const loadLocalSongCoverBlobMock = vi.fn();
const prepareLocalCollectionCoverImageMock = vi.fn();
const setCoverMock = vi.fn();
const clearCoverMock = vi.fn();
const setStatusMessageMock = vi.fn();

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
        }),
    };
});

vi.mock('@/library/core/collection/cover/useLocalCollectionCoverUrls', () => ({
    useLocalCollectionCoverUrls: () => mockOverrides,
}));

vi.mock('@/library/core/collection/cover/localCollectionCovers.service', () => ({
    localCollectionCovers: {
        set: (...args: unknown[]) => setCoverMock(...args),
        clear: (...args: unknown[]) => clearCoverMock(...args),
    },
}));

vi.mock('@/services/localCollectionCoverSources', () => ({
    findLocalFolderPoster: (folder: string, opts?: { requestAccess?: boolean }) => findLocalFolderPosterMock(folder, opts),
    loadLocalSongCoverBlob: (...args: unknown[]) => loadLocalSongCoverBlobMock(...args),
    prepareLocalCollectionCoverImage: (...args: unknown[]) => prepareLocalCollectionCoverImageMock(...args),
}));

vi.mock('@/stores/useStatusMessageStore', () => ({
    setStatusMessage: (...args: unknown[]) => setStatusMessageMock(...args),
}));

vi.mock('@/components/shared/ThemedDialog', () => ({
    default: ({
        isOpen,
        onClose,
        closeDisabled,
        title,
        footerNote,
        footer,
        children,
    }: {
        isOpen: boolean;
        onClose: () => void;
        closeDisabled?: boolean;
        title?: React.ReactNode;
        footerNote?: React.ReactNode;
        footer?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            { role: 'dialog', 'aria-modal': 'true', 'data-close-disabled': String(Boolean(closeDisabled)) },
            React.createElement('h2', null, title),
            children,
            footerNote ? React.createElement('div', { 'data-testid': 'footer-note' }, footerNote) : null,
            footer ? React.createElement('div', { 'data-testid': 'footer' }, footer) : null,
            React.createElement('button', { type: 'button', 'data-testid': 'dialog-close', onClick: onClose }, 'Close'),
        )
        : null),
}));

vi.mock('@/components/shared/Sheet', () => ({
    SheetButton: ({
        children,
        onClick,
        disabled,
    }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
        React.createElement('button', { type: 'button', onClick, disabled }, children)
    ),
}));

vi.mock('@/components/local-collection-cover/LocalCollectionCoverSongPicks', () => ({
    COVER_PICK_THUMBNAIL_SIZE: 120,
    default: ({
        songs,
        disabled,
        onPick,
    }: {
        songs: ReadonlyArray<{ id: string; title: string; covers: readonly string[] }>;
        disabled: boolean;
        onPick: (song: { id: string; title: string; covers: readonly string[] }) => void;
    }) => React.createElement(
        'div',
        { 'data-testid': 'song-picks' },
        songs.map(song => React.createElement(
            'button',
            { key: song.id, type: 'button', disabled, onClick: () => onPick(song) },
            `pick:${song.title}`,
        )),
    ),
}));

import LocalCollectionCoverDialog from '@/components/local-collection-cover/LocalCollectionCoverDialog';

const folderCollection: LocalGridViewCollectionDescriptor = {
    source: 'local',
    type: 'folder',
    id: '/music/jazz',
    name: 'Jazz',
    songIds: ['s1'],
};

describe('LocalCollectionCoverDialog', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        mockOverrides.clear();
        findLocalFolderPosterMock.mockReset();
        loadLocalSongCoverBlobMock.mockReset();
        prepareLocalCollectionCoverImageMock.mockReset();
        setCoverMock.mockReset();
        clearCoverMock.mockReset();
        setStatusMessageMock.mockReset();
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    const buttonByText = (text: string) => Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes(text));

    it('enables poster button when poster.png is found, saves song cover pick, and restores custom cover', async () => {
        const posterFile = new File(['png'], 'poster.png', { type: 'image/png' });
        findLocalFolderPosterMock.mockResolvedValue({ status: 'found', file: posterFile });
        loadLocalSongCoverBlobMock.mockResolvedValue(new Blob(['img'], { type: 'image/png' }));
        prepareLocalCollectionCoverImageMock.mockResolvedValue(new Blob(['resized'], { type: 'image/webp' }));
        setCoverMock.mockResolvedValue(undefined);
        clearCoverMock.mockResolvedValue(undefined);
        mockOverrides.set('folder:/music/jazz', 'blob:custom-cover');

        const onClose = vi.fn();
        await act(async () => {
            root.render(React.createElement(LocalCollectionCoverDialog, {
                collection: folderCollection,
                songs: [],
                coverSongs: [{ id: 's1', title: 'Blue Note', covers: ['cover://1'] }],
                isDaylight: false,
                onClose,
            }));
            await Promise.resolve();
        });

        expect(container.querySelector('[role="dialog"]')).not.toBeNull();
        expect(buttonByText('localCollectionCover.usePoster')?.disabled).toBe(false);
        expect(buttonByText('localCollectionCover.restore')).toBeDefined();

        // Pick a song cover -> saves and closes
        await act(async () => {
            buttonByText('pick:Blue Note')!.click();
            await Promise.resolve();
        });
        expect(setCoverMock).toHaveBeenCalledTimes(1);
        expect(setStatusMessageMock).toHaveBeenCalledWith({ type: 'success', text: 'localCollectionCover.saved' });
        expect(onClose).toHaveBeenCalledTimes(1);

        // Restore default cover -> clears and closes
        await act(async () => {
            buttonByText('localCollectionCover.restore')!.click();
            await Promise.resolve();
        });
        expect(clearCoverMock).toHaveBeenCalledWith('folder:/music/jazz');
        expect(setStatusMessageMock).toHaveBeenCalledWith({ type: 'success', text: 'localCollectionCover.restored' });
    });

    it('disables poster button when missing and shows error feedback when image decode fails', async () => {
        findLocalFolderPosterMock.mockResolvedValue({ status: 'missing' });
        loadLocalSongCoverBlobMock.mockResolvedValue(new Blob(['bad'], { type: 'text/plain' }));
        prepareLocalCollectionCoverImageMock.mockRejectedValue(new Error('bad image'));

        const onClose = vi.fn();
        await act(async () => {
            root.render(React.createElement(LocalCollectionCoverDialog, {
                collection: folderCollection,
                songs: [],
                coverSongs: [{ id: 's2', title: 'Corrupt', covers: ['cover://2'] }],
                isDaylight: true,
                onClose,
            }));
            await Promise.resolve();
        });

        expect(buttonByText('localCollectionCover.usePoster')?.disabled).toBe(true);
        expect(buttonByText('localCollectionCover.restore')).toBeUndefined();

        const liveRegion = container.querySelector('[data-testid="footer-note"] [aria-live]');
        expect(liveRegion).not.toBeNull();
        expect(liveRegion?.getAttribute('role')).toBe('status');
        expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
        expect(liveRegion?.textContent).toBe('');

        await act(async () => {
            buttonByText('pick:Corrupt')!.click();
            await Promise.resolve();
        });
        expect(onClose).not.toHaveBeenCalled();
        expect(container.querySelector('[data-testid="footer-note"] [aria-live]')).toBe(liveRegion);
        expect(liveRegion?.getAttribute('role')).toBe('alert');
        expect(liveRegion?.getAttribute('aria-live')).toBe('assertive');
        expect(liveRegion?.textContent).toContain('localCollectionCover.failed');
    });

    it('announces polite saving status while busy and hides the spinner icon from assistive tech', async () => {
        findLocalFolderPosterMock.mockResolvedValue({ status: 'missing' });
        let resolveSave: (() => void) | null = null;
        loadLocalSongCoverBlobMock.mockResolvedValue(new Blob(['img'], { type: 'image/png' }));
        prepareLocalCollectionCoverImageMock.mockResolvedValue(new Blob(['resized'], { type: 'image/webp' }));
        setCoverMock.mockImplementation(() => new Promise<void>((resolve) => {
            resolveSave = resolve;
        }));

        const onClose = vi.fn();
        await act(async () => {
            root.render(React.createElement(LocalCollectionCoverDialog, {
                collection: folderCollection,
                songs: [],
                coverSongs: [{ id: 's3', title: 'Slow Cover', covers: ['cover://3'] }],
                isDaylight: false,
                onClose,
            }));
            await Promise.resolve();
        });

        const liveRegion = container.querySelector('[data-testid="footer-note"] [aria-live]');
        expect(liveRegion).not.toBeNull();

        await act(async () => {
            buttonByText('pick:Slow Cover')!.click();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(container.querySelector('[data-testid="footer-note"] [aria-live]')).toBe(liveRegion);
        expect(liveRegion?.getAttribute('role')).toBe('status');
        expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
        expect(liveRegion?.textContent).toContain('localCollectionCover.saving');
        const spinner = liveRegion?.querySelector('svg');
        expect(spinner?.getAttribute('aria-hidden')).toBe('true');

        await act(async () => {
            resolveSave?.();
            await Promise.resolve();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
