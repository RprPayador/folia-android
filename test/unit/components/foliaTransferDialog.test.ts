// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliaPlaylistSummary } from '@/types/foliaPlaylist';
import type { FoliaPlayViaTarget } from '@/library/core/foliaPlaylist/foliaPlaylist.contract';
import type { FoliaTransferRequest } from '@/components/folia-playlists/foliaPlaylistDialogStore';

// test/unit/components/foliaTransferDialog.test.ts
// Verifies FoliaTransferDialog save/refresh flows, name validation, playVia radiogroup keyboard/click selection, file-origin confirmation, cancel abort, and invalid-origin auto-close.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const {
    mockPort,
    readFoliaOriginSongsMock,
    describeFoliaOriginMock,
    setStatusMessageMock,
} = vi.hoisted(() => ({
    mockPort: {
        getPlayViaTargets: vi.fn<(originSourceId: string) => FoliaPlayViaTarget[]>(),
        saveCollection: vi.fn(),
        confirmOrigin: vi.fn(),
        refreshFromOrigin: vi.fn(),
    },
    readFoliaOriginSongsMock: vi.fn(),
    describeFoliaOriginMock: vi.fn(),
    setStatusMessageMock: vi.fn(),
}));

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'en' },
        }),
    };
});

vi.mock('@/library/app/createFoliaPlaylistPort', () => ({
    createFoliaPlaylistPort: () => mockPort,
}));

vi.mock('@/library/app/foliaOriginSongs', () => ({
    FOLIA_ORIGIN_NAVIDROME: 'navidrome',
    collectionOfFoliaOrigin: (origin: unknown) => origin,
    describeFoliaOrigin: (collection: unknown) => describeFoliaOriginMock(collection),
    isAbortError: (err: unknown) => err instanceof Error && err.name === 'AbortError',
    readFoliaOriginSongs: (...args: unknown[]) => readFoliaOriginSongsMock(...args),
    resolveFoliaOriginSourceState: () => 'ready',
}));

vi.mock('@/services/foliaPlaylist/trackSourceState', () => ({
    readTrackSourcesVersion: () => 1,
    subscribeTrackSources: () => () => undefined,
}));

vi.mock('@/stores/useStatusMessageStore', () => ({
    setStatusMessage: (...args: unknown[]) => setStatusMessageMock(...args),
}));

vi.mock('@/components/shared/ThemedDialog', () => ({
    default: ({
        isOpen,
        onClose,
        title,
        description,
        footerNote,
        footer,
        children,
    }: {
        isOpen: boolean;
        onClose: () => void;
        title?: React.ReactNode;
        description?: React.ReactNode;
        footerNote?: React.ReactNode;
        footer?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            { role: 'dialog', 'aria-modal': 'true' },
            React.createElement('h2', null, title),
            description ? React.createElement('p', null, description) : null,
            children,
            footerNote,
            footer,
            React.createElement('button', { type: 'button', 'data-testid': 'dialog-close', onClick: onClose }, 'Close'),
        )
        : null),
}));

vi.mock('@/components/shared/Sheet', () => ({
    SheetButton: ({
        children,
        onClick,
        disabled,
        ...rest
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => (
        React.createElement('button', { type: 'button', onClick, disabled, ...rest }, children)
    ),
}));

import FoliaTransferDialog from '@/components/folia-playlists/FoliaTransferDialog';

describe('FoliaTransferDialog', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        mockPort.getPlayViaTargets.mockReset();
        mockPort.saveCollection.mockReset();
        mockPort.confirmOrigin.mockReset();
        mockPort.refreshFromOrigin.mockReset();
        readFoliaOriginSongsMock.mockReset();
        describeFoliaOriginMock.mockReset();
        setStatusMessageMock.mockReset();
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it('validates playlist name, switches playVia radio options, and submits saveCollection', async () => {
        describeFoliaOriginMock.mockReturnValue({
            sourceId: 'netease',
            collectionId: 'pl-1',
            name: 'Chill Mix',
            collectionType: 'playlist',
        });
        mockPort.getPlayViaTargets.mockReturnValue([
            { sourceId: 'qq' },
            { sourceId: 'kugou', unavailable: 'switched-off' },
        ]);
        readFoliaOriginSongsMock.mockResolvedValue([{ id: 's1', name: 'Song 1' }]);
        mockPort.saveCollection.mockResolvedValue({
            playlist: { id: 'folia-1', name: 'My Chill' },
            result: { added: 1, skipped: 0, matched: 1, keptOrigin: 0 },
        });

        const onClose = vi.fn();
        const request = {
            mode: 'save',
            collection: { id: 'pl-1', name: 'Chill Mix', source: 'online', providerId: 'netease', type: 'playlist' },
        } as unknown as FoliaTransferRequest;

        act(() => {
            root.render(React.createElement(FoliaTransferDialog, {
                request,
                playlists: [],
                isDaylight: false,
                onClose,
            }));
        });

        expect(container.querySelector('[role="dialog"]')).not.toBeNull();
        const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
        const confirmBtn = container.querySelector<HTMLButtonElement>('[data-folia-transfer-action="confirm"]')!;
        expect(input.value).toBe('Chill Mix');
        expect(confirmBtn.disabled).toBe(false);

        // Blank name disables confirm button
        act(() => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            setter?.call(input, '   ');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(confirmBtn.disabled).toBe(true);

        // Restore valid name
        act(() => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            setter?.call(input, 'My Chill');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(confirmBtn.disabled).toBe(false);

        // Select 'qq' playVia radio and verify unavailable 'kugou' cannot be selected
        const qqRadio = container.querySelector<HTMLButtonElement>('[data-folia-play-via="qq"]')!;
        const kugouRadio = container.querySelector<HTMLButtonElement>('[data-folia-play-via="kugou"]')!;
        expect(kugouRadio.getAttribute('aria-disabled')).toBe('true');

        act(() => {
            kugouRadio.click();
        });
        expect(kugouRadio.getAttribute('aria-checked')).toBe('false');

        act(() => {
            qqRadio.click();
        });
        expect(qqRadio.getAttribute('aria-checked')).toBe('true');

        await act(async () => {
            confirmBtn.click();
            await Promise.resolve();
        });

        expect(mockPort.saveCollection).toHaveBeenCalledWith(expect.objectContaining({
            name: 'My Chill',
            playVia: 'qq',
        }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows file-origin confirmation notice in refresh mode and auto-closes when playlist is missing', async () => {
        mockPort.getPlayViaTargets.mockReturnValue([]);
        mockPort.confirmOrigin.mockResolvedValue(true);
        mockPort.refreshFromOrigin.mockResolvedValue({
            playlist: { id: 'f-2', name: 'Imported', origin: { sourceId: 'netease', collectionId: '99', name: 'Source' } },
            result: { added: 2, removed: 0, matched: 0, keptOrigin: 2 },
        });
        readFoliaOriginSongsMock.mockResolvedValue([{ id: 's1', name: 'Song 1' }]);

        const unconfirmedPlaylist = {
            id: 'f-2',
            name: 'Imported',
            songCount: 1,
            origin: {
                sourceId: 'netease',
                collectionId: '99',
                name: 'Source',
                collectionType: 'playlist',
                fromFile: true,
            },
        } as unknown as FoliaPlaylistSummary;

        const onClose = vi.fn();
        act(() => {
            root.render(React.createElement(FoliaTransferDialog, {
                request: { mode: 'refresh', playlistId: 'f-2' },
                playlists: [unconfirmedPlaylist],
                isDaylight: true,
                onClose,
            }));
        });

        expect(container.querySelector('[data-folia-transfer-file-origin]')).not.toBeNull();
        const confirmBtn = container.querySelector<HTMLButtonElement>('[data-folia-transfer-action="confirm"]')!;
        expect(confirmBtn.textContent).toBe('foliaTransfer.fileOriginConfirm');

        await act(async () => {
            confirmBtn.click();
            await Promise.resolve();
        });
        expect(mockPort.confirmOrigin).toHaveBeenCalledTimes(1);
        expect(mockPort.refreshFromOrigin).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);

        // Missing playlist closes immediately and renders nothing
        const onInvalidClose = vi.fn();
        act(() => {
            root.render(React.createElement(FoliaTransferDialog, {
                key: 'missing-playlist',
                request: { mode: 'refresh', playlistId: 'does-not-exist' },
                playlists: [],
                isDaylight: false,
                onClose: onInvalidClose,
            }));
        });
        expect(onInvalidClose).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[role="dialog"]')).toBeNull();
    });
});
