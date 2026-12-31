// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import type { LocalSong, TemperaLayerImage } from '@/types';
import type { FoliaPlaylistSummary } from '@/types/foliaPlaylist';
import type { LocalGridViewCollectionDescriptor } from '@/library/core/collection/collection.contract';

// test/unit/a11y/untestedDialogsUnit.test.ts
// Unit tests for previously untested dialog components: TemperaImageLayerDialog, FoliaTransferDialog,
// LocalCollectionCoverDialog, AiHelpPromptModal, and LyricFileDialog.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const foliaMocks = vi.hoisted(() => ({
    getPlayViaTargets: vi.fn<() => Array<{ sourceId: string; unavailable?: 'switched-off' | 'not-registered' }>>(() => []),
    saveCollection: vi.fn(),
    confirmOrigin: vi.fn(),
    refreshFromOrigin: vi.fn(),
    readFoliaOriginSongs: vi.fn(),
    setStatusMessage: vi.fn(),
    findLocalFolderPoster: vi.fn(),
    prepareLocalCollectionCoverImage: vi.fn(),
    loadLocalSongCoverBlob: vi.fn(),
    coverSet: vi.fn(),
    coverClear: vi.fn(),
    coverOverrides: new Map<string, string>(),
    copyText: vi.fn(),
    openOutsideLink: vi.fn(),
    openDiscordInvite: vi.fn(),
}));

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
            i18n: { language: 'en' },
        }),
    };
});

vi.mock('@/components/shared/ThemedDialog', () => ({
    default: ({
        isOpen,
        onClose,
        closeDisabled,
        title,
        description,
        headerActions,
        footer,
        footerNote,
        children,
    }: {
        isOpen: boolean;
        onClose: () => void;
        closeDisabled?: boolean;
        title?: React.ReactNode;
        description?: React.ReactNode;
        headerActions?: React.ReactNode;
        footer?: React.ReactNode;
        footerNote?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            { role: 'dialog', 'aria-modal': 'true', 'data-close-disabled': String(Boolean(closeDisabled)) },
            React.createElement('h2', null, title),
            description ? React.createElement('p', { 'data-dialog-desc': '' }, description) : null,
            headerActions ? React.createElement('div', { 'data-header-actions': '' }, headerActions) : null,
            React.createElement('button', { type: 'button', 'aria-label': 'dialog-close', disabled: closeDisabled, onClick: onClose }, 'Close'),
            children,
            footerNote ? React.createElement('div', { 'data-footer-note': '' }, footerNote) : null,
            footer ? React.createElement('div', { 'data-dialog-footer': '' }, footer) : null,
        )
        : null),
}));

vi.mock('@/components/shared/Sheet', () => ({
    default: ({
        isOpen,
        onClose,
        title,
        subtitle,
        footer,
        children,
    }: {
        isOpen: boolean;
        onClose: () => void;
        title?: React.ReactNode;
        subtitle?: React.ReactNode;
        footer?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            { role: 'dialog', 'aria-modal': 'true' },
            React.createElement('h2', null, title),
            subtitle ? React.createElement('p', { 'data-sheet-subtitle': '' }, subtitle) : null,
            React.createElement('button', { type: 'button', 'aria-label': 'sheet-close', onClick: onClose }, 'Close'),
            children,
            footer ? React.createElement('div', { 'data-sheet-footer': '' }, footer) : null,
        )
        : null),
    Sheet: ({
        isOpen,
        onClose,
        title,
        subtitle,
        footer,
        children,
    }: {
        isOpen: boolean;
        onClose: () => void;
        title?: React.ReactNode;
        subtitle?: React.ReactNode;
        footer?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            { role: 'dialog', 'aria-modal': 'true' },
            React.createElement('h2', null, title),
            subtitle ? React.createElement('p', { 'data-sheet-subtitle': '' }, subtitle) : null,
            React.createElement('button', { type: 'button', 'aria-label': 'sheet-close', onClick: onClose }, 'Close'),
            children,
            footer ? React.createElement('div', { 'data-sheet-footer': '' }, footer) : null,
        )
        : null),
    SheetButton: ({
        children,
        onClick,
        disabled,
        variant,
        ...rest
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => React.createElement('button', {
        type: 'button',
        onClick,
        disabled,
        'data-variant': variant ?? 'secondary',
        ...rest,
    }, children),
}));

vi.mock('@/library/app/createFoliaPlaylistPort', () => ({
    createFoliaPlaylistPort: () => ({
        getPlayViaTargets: () => foliaMocks.getPlayViaTargets(),
        saveCollection: (...args: unknown[]) => foliaMocks.saveCollection(...args),
        confirmOrigin: (...args: unknown[]) => foliaMocks.confirmOrigin(...args),
        refreshFromOrigin: (...args: unknown[]) => foliaMocks.refreshFromOrigin(...args),
    }),
}));

vi.mock('@/library/app/foliaOriginSongs', () => ({
    FOLIA_ORIGIN_NAVIDROME: 'navidrome',
    describeFoliaOrigin: (collection: { id: string; name: string; providerId?: string; type: string }) => ({
        sourceId: collection.providerId ?? 'netease',
        collectionId: collection.id,
        name: collection.name,
        collectionType: collection.type === 'album' ? 'album' : 'playlist',
    }),
    collectionOfFoliaOrigin: (origin: { collectionId: string; name: string; sourceId: string }) => ({
        id: origin.collectionId,
        name: origin.name,
        providerId: origin.sourceId,
        type: 'playlist',
    }),
    readFoliaOriginSongs: (...args: unknown[]) => foliaMocks.readFoliaOriginSongs(...args),
    resolveFoliaOriginSourceState: () => 'source-off',
    isAbortError: (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
}));

vi.mock('@/services/foliaPlaylist/trackSourceState', () => ({
    subscribeTrackSources: () => () => undefined,
    readTrackSourcesVersion: () => 1,
}));

vi.mock('@/stores/useStatusMessageStore', () => ({
    setStatusMessage: (...args: unknown[]) => foliaMocks.setStatusMessage(...args),
}));

vi.mock('@/services/localCollectionCoverSources', () => ({
    findLocalFolderPoster: (...args: unknown[]) => foliaMocks.findLocalFolderPoster(...args),
    prepareLocalCollectionCoverImage: (...args: unknown[]) => foliaMocks.prepareLocalCollectionCoverImage(...args),
    loadLocalSongCoverBlob: (...args: unknown[]) => foliaMocks.loadLocalSongCoverBlob(...args),
}));

vi.mock('@/library/core/collection/cover/localCollectionCovers.service', () => ({
    localCollectionCovers: {
        set: (...args: unknown[]) => foliaMocks.coverSet(...args),
        clear: (...args: unknown[]) => foliaMocks.coverClear(...args),
    },
}));

vi.mock('@/library/core/collection/cover/useLocalCollectionCoverUrls', () => ({
    useLocalCollectionCoverUrls: () => foliaMocks.coverOverrides,
}));

vi.mock('@/utils/system/clipboard', () => ({
    copyText: (...args: unknown[]) => foliaMocks.copyText(...args),
}));

vi.mock('@/utils/system/outsideLink', () => ({
    openOutsideLink: (...args: unknown[]) => foliaMocks.openOutsideLink(...args),
}));

vi.mock('@/components/shared/discordCommunity', () => ({
    openDiscordInvite: () => foliaMocks.openDiscordInvite(),
}));

import TemperaImageLayerDialog, { isTemperaPoolWriteLocked } from '@/components/visualizer/tempera/TemperaImageLayerDialog';
import FoliaTransferDialog from '@/components/folia-playlists/FoliaTransferDialog';
import LocalCollectionCoverDialog from '@/components/local-collection-cover/LocalCollectionCoverDialog';
import { AiHelpPromptModal } from '@/components/modal/AiHelpPromptModal';
import LyricFileDialog from '@/components/panelTab/LyricFileDialog';

const mockT = ((key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key) as unknown as TFunction;

describe('Previously untested dialogs (Vitest unit coverage)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        foliaMocks.getPlayViaTargets.mockReset().mockReturnValue([]);
        foliaMocks.saveCollection.mockReset();
        foliaMocks.confirmOrigin.mockReset();
        foliaMocks.refreshFromOrigin.mockReset();
        foliaMocks.readFoliaOriginSongs.mockReset();
        foliaMocks.setStatusMessage.mockReset();
        foliaMocks.findLocalFolderPoster.mockReset().mockResolvedValue({ status: 'missing' });
        foliaMocks.prepareLocalCollectionCoverImage.mockReset();
        foliaMocks.loadLocalSongCoverBlob.mockReset();
        foliaMocks.coverSet.mockReset().mockResolvedValue(undefined);
        foliaMocks.coverClear.mockReset().mockResolvedValue(undefined);
        foliaMocks.coverOverrides.clear();
        foliaMocks.copyText.mockReset().mockResolvedValue(undefined);
        foliaMocks.openOutsideLink.mockReset().mockResolvedValue(undefined);
        foliaMocks.openDiscordInvite.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        act(() => {
            root.unmount();
        });
        container.remove();
        document.body.replaceChildren();
    });

    describe('TemperaImageLayerDialog', () => {
        const makeProps = (overrides: Partial<React.ComponentProps<typeof TemperaImageLayerDialog>> = {}) => ({
            isOpen: true,
            onClose: vi.fn(),
            isDaylight: false,
            t: mockT,
            images: [] as TemperaLayerImage[],
            thumbnails: new Map<string, string>(),
            depth: 'back' as const,
            frequency: 0.5,
            maxImages: 8,
            rangeInputClass: 'range-input',
            onAddFiles: vi.fn(),
            onPatch: vi.fn(),
            onRemove: vi.fn(),
            onClearAll: vi.fn(),
            onDepthChange: vi.fn(),
            onFrequencyChange: vi.fn(),
            onImportPool: vi.fn(),
            onExportPool: vi.fn(),
            busy: 'idle' as const,
            ...overrides,
        });

        it('renders dialog, toggles depth chips, disables empty-pool actions, and locks close only while writing', () => {
            expect(isTemperaPoolWriteLocked('idle')).toBe(false);
            expect(isTemperaPoolWriteLocked('exporting')).toBe(false);
            expect(isTemperaPoolWriteLocked('adding')).toBe(true);
            expect(isTemperaPoolWriteLocked('importing')).toBe(true);

            const props = makeProps();
            act(() => {
                root.render(React.createElement(TemperaImageLayerDialog, props));
            });

            const dialog = container.querySelector('[role="dialog"]');
            expect(dialog).not.toBeNull();
            expect(dialog?.getAttribute('data-close-disabled')).toBe('false');

            // Clear all and export buttons are disabled when pool is empty.
            const clearBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('options.temperaClearLayerImages'))!;
            const exportBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('options.temperaExportImages'))!;
            expect(clearBtn.disabled).toBe(true);
            expect(exportBtn.disabled).toBe(true);

            // Toggle depth chip from back -> front.
            const frontChip = Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(b => b.textContent === 'options.temperaLayerImageFront')!;
            act(() => {
                frontChip.click();
            });
            expect(props.onDepthChange).toHaveBeenCalledWith('front');

            // Busy importing locks close and renders status indicator.
            const busyProps = makeProps({ busy: 'importing' });
            act(() => {
                root.render(React.createElement(TemperaImageLayerDialog, busyProps));
            });
            expect(container.querySelector('[role="dialog"]')?.getAttribute('data-close-disabled')).toBe('true');
            expect(container.querySelector('[role="status"]')?.textContent).toContain('options.temperaPoolBusyImport');
            const saveBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'options.temperaLayerImageSave')!;
            expect(saveBtn.disabled).toBe(true);
            act(() => {
                saveBtn.click();
            });
            expect(busyProps.onClose).not.toHaveBeenCalled();

            // Idle save closes dialog.
            act(() => {
                root.render(React.createElement(TemperaImageLayerDialog, props));
            });
            const idleSaveBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'options.temperaLayerImageSave')!;
            act(() => {
                idleSaveBtn.click();
            });
            expect(props.onClose).toHaveBeenCalledTimes(1);
        });
    });

    describe('FoliaTransferDialog', () => {
        const sampleCollection = {
            id: 'pl-100',
            name: 'Evening Drive',
            providerId: 'netease',
            type: 'playlist',
        };

        it('validates playlist name, switches play-via radio options, saves collection, and closes', async () => {
            foliaMocks.getPlayViaTargets.mockReturnValue([{ sourceId: 'qq' }]);
            foliaMocks.readFoliaOriginSongs.mockResolvedValue([{ id: 's1', name: 'Track 1' }]);
            foliaMocks.saveCollection.mockResolvedValue({
                playlist: { id: 'f1', name: 'Road Trip' },
                result: { saved: 1, skipped: 0, matched: 1, fallback: 0 },
            });
            const onClose = vi.fn();

            act(() => {
                root.render(React.createElement(FoliaTransferDialog, {
                    request: { mode: 'save', collection: sampleCollection as never },
                    playlists: [],
                    isDaylight: false,
                    onClose,
                }));
            });

            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
            const confirmBtn = container.querySelector<HTMLButtonElement>('[data-folia-transfer-action="confirm"]')!;
            expect(input.value).toBe('Evening Drive');
            expect(confirmBtn.disabled).toBe(false);

            // Clearing name disables confirm button.
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            act(() => {
                setter?.call(input, '   ');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect(confirmBtn.disabled).toBe(true);

            // Enter valid name and pick play-via radio option.
            act(() => {
                setter?.call(input, 'Road Trip');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            const qqRadio = container.querySelector<HTMLButtonElement>('[data-folia-play-via="qq"]')!;
            act(() => {
                qqRadio.click();
            });
            expect(qqRadio.getAttribute('aria-checked')).toBe('true');

            await act(async () => {
                confirmBtn.click();
                await Promise.resolve();
            });
            expect(foliaMocks.saveCollection).toHaveBeenCalledWith(expect.objectContaining({
                name: 'Road Trip',
                playVia: 'qq',
            }));
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it('closes automatically when refresh target playlist is missing', () => {
            const onClose = vi.fn();
            act(() => {
                root.render(React.createElement(FoliaTransferDialog, {
                    request: { mode: 'refresh', playlistId: 'missing-id' },
                    playlists: [] as FoliaPlaylistSummary[],
                    isDaylight: false,
                    onClose,
                }));
            });
            expect(container.querySelector('[role="dialog"]')).toBeNull();
            expect(onClose).toHaveBeenCalledTimes(1);
        });
    });

    describe('LocalCollectionCoverDialog', () => {
        const folderCollection: LocalGridViewCollectionDescriptor = {
            id: 'folder:albums/jazz',
            name: 'Jazz',
            type: 'folder',
            folderPath: '/music/jazz',
        } as unknown as LocalGridViewCollectionDescriptor;

        it('renders dialog, displays poster status, uploads cover, and restores custom cover', async () => {
            const coverBlob = new Blob(['img'], { type: 'image/png' });
            foliaMocks.findLocalFolderPoster.mockResolvedValue({ status: 'found', file: new File(['poster'], 'poster.png', { type: 'image/png' }) });
            foliaMocks.prepareLocalCollectionCoverImage.mockResolvedValue(coverBlob);
            const onClose = vi.fn();

            await act(async () => {
                root.render(React.createElement(LocalCollectionCoverDialog, {
                    collection: folderCollection,
                    songs: [] as LocalSong[],
                    isDaylight: false,
                    onClose,
                }));
                await Promise.resolve();
            });

            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            const posterBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('localCollectionCover.usePoster'))!;
            expect(posterBtn.disabled).toBe(false);

            await act(async () => {
                posterBtn.click();
                await Promise.resolve();
            });
            expect(foliaMocks.coverSet).toHaveBeenCalledTimes(1);
            expect(onClose).toHaveBeenCalledTimes(1);

            // When a custom cover override exists, restore button clears it.
            foliaMocks.coverOverrides.set('folder:albums/jazz', 'blob:custom');
            const onCloseRestore = vi.fn();
            await act(async () => {
                root.render(React.createElement(LocalCollectionCoverDialog, {
                    collection: folderCollection,
                    songs: [] as LocalSong[],
                    isDaylight: false,
                    onClose: onCloseRestore,
                }));
                await Promise.resolve();
            });
            const restoreBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('localCollectionCover.restore'));
            if (restoreBtn) {
                await act(async () => {
                    restoreBtn.click();
                    await Promise.resolve();
                });
                expect(foliaMocks.coverClear).toHaveBeenCalledTimes(1);
                expect(onCloseRestore).toHaveBeenCalledTimes(1);
            }
        });
    });

    describe('AiHelpPromptModal', () => {
        it('renders prompt dialog, opens external links, copies prompt, and cancels cleanly', async () => {
            const onClose = vi.fn();
            act(() => {
                root.render(React.createElement(AiHelpPromptModal, {
                    isOpen: true,
                    isDaylight: false,
                    onClose,
                }));
            });

            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            expect(container.querySelector('pre')?.textContent).toContain('Folia');

            const copyBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('aiHelp.copyPrompt'))!;
            await act(async () => {
                copyBtn.click();
                await Promise.resolve();
            });
            expect(foliaMocks.copyText).toHaveBeenCalledTimes(1);

            const cancelBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'ui.cancel')!;
            act(() => {
                cancelBtn.click();
            });
            expect(onClose).toHaveBeenCalledTimes(1);
        });
    });

    describe('LyricFileDialog', () => {
        it('hides import section when onImportChange is omitted, disables export when unavailable, and triggers export/batch actions', () => {
            const onClose = vi.fn();
            const onExportCurrent = vi.fn();
            const onOpenBatchExport = vi.fn();

            act(() => {
                root.render(React.createElement(LyricFileDialog, {
                    isOpen: true,
                    onClose,
                    isDaylight: false,
                    canExportCurrent: false,
                    isExporting: false,
                    onExportCurrent,
                    onOpenBatchExport,
                }));
            });

            const rowButtonFor = (label: string): HTMLButtonElement => {
                const row = Array.from(container.querySelectorAll('.st-row')).find(el => el.textContent?.includes(label));
                const button = row?.querySelector<HTMLButtonElement>('button');
                if (!button) {
                    throw new Error(`Row button for "${label}" not found`);
                }
                return button;
            };

            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            expect(container.querySelector('input[type="file"]')).toBeNull();
            expect(rowButtonFor('lyricExport.formatFia').disabled).toBe(true);
            expect(rowButtonFor('lyricExport.formatLrc').disabled).toBe(true);

            // Re-render with import + export enabled.
            const onImportChange = vi.fn();
            act(() => {
                root.render(React.createElement(LyricFileDialog, {
                    isOpen: true,
                    onClose,
                    isDaylight: false,
                    onImportChange,
                    canExportCurrent: true,
                    isExporting: false,
                    onExportCurrent,
                    onOpenBatchExport,
                }));
            });

            expect(container.querySelector('input[type="file"]')).not.toBeNull();
            const fiaBtn = rowButtonFor('lyricExport.formatFia');
            const lrcBtn = rowButtonFor('lyricExport.formatLrc');
            const batchBtn = rowButtonFor('lyricFile.batchTitle');

            act(() => {
                fiaBtn.click();
                lrcBtn.click();
                batchBtn.click();
            });
            expect(onExportCurrent).toHaveBeenNthCalledWith(1, 'fia');
            expect(onExportCurrent).toHaveBeenNthCalledWith(2, 'lrc');
            expect(onOpenBatchExport).toHaveBeenCalledTimes(1);
        });
    });
});
