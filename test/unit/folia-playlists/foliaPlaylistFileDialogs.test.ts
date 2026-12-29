// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';
import type { FoliaPlaylist, FoliaPlaylistSummary } from '@/types/foliaPlaylist';
import type { PlaylistFileReadError, PlaylistFileReading } from '@/services/foliaPlaylist/foliaPlaylistFileIo';
import type { FoliaImportOutcome } from '@/components/folia-playlists/foliaPlaylistDialogStore';

const mocks = vi.hoisted(() => ({
    describeFoliaPlaylistExports: vi.fn(),
    downloadFoliaPlaylistJson: vi.fn(),
    downloadFoliaPlaylistM3u: vi.fn(),
    readPlaylistFile: vi.fn<(file: File, localSongs: readonly LocalSong[]) => Promise<PlaylistFileReading>>(),
    importPlaylistFileReading: vi.fn(),
    countImportableSongs: vi.fn<(reading: PlaylistFileReading) => number>(),
}));

vi.mock('@/components/shared/ThemedDialog', () => ({
    default: ({
        isOpen,
        title,
        description,
        footer,
        footerNote,
        children,
    }: {
        isOpen: boolean;
        title?: React.ReactNode;
        description?: React.ReactNode;
        footer?: React.ReactNode;
        footerNote?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            { role: 'dialog' },
            React.createElement('div', { 'data-dialog-title': '' }, title),
            description ? React.createElement('div', { 'data-dialog-desc': '' }, description) : null,
            children,
            footerNote ? React.createElement('div', { 'data-dialog-footer-note': '' }, footerNote) : null,
            React.createElement('div', { 'data-dialog-footer': '' }, footer),
        )
        : null),
}));

vi.mock('@/components/shared/Sheet', () => ({
    SheetButton: ({
        children,
        onClick,
        disabled,
        ...rest
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => React.createElement(
        'button',
        { type: 'button', onClick, disabled, ...rest },
        children,
    ),
}));

vi.mock('@/services/foliaPlaylist/foliaPlaylistFileIo', () => ({
    describeFoliaPlaylistExports: mocks.describeFoliaPlaylistExports,
    downloadFoliaPlaylistJson: mocks.downloadFoliaPlaylistJson,
    downloadFoliaPlaylistM3u: mocks.downloadFoliaPlaylistM3u,
    readPlaylistFile: mocks.readPlaylistFile,
    importPlaylistFileReading: mocks.importPlaylistFileReading,
    countImportableSongs: mocks.countImportableSongs,
}));

import i18n from '@/i18n/config';
import { FOLIA_PLAYLIST_FILE_MAX_ENTRIES } from '@/services/foliaPlaylist/foliaPlaylistFile';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import {
    FoliaPlaylistExportDialog,
    FoliaPlaylistImportDialog,
} from '@/components/folia-playlists/FoliaPlaylistFileDialogs';

// test/unit/folia-playlists/foliaPlaylistFileDialogs.test.ts
// 验证歌单文件导出与导入对话框的格式默认决策、单选组键盘/点击切换、导出状态反馈、
// 七类文件读取错误、收藏歌单默认合并、改名重置合并目标及并发删除失败兜底。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const samplePlaylist: FoliaPlaylist = {
    id: 'pl-1',
    name: 'Road Trip',
    entries: [],
    createdAt: 1,
    updatedAt: 1,
};

const sampleFile = (name = 'mix.folia-playlist.json') => new File(['{}'], name, { type: 'application/json' });

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

describe('FoliaPlaylistExportDialog', () => {
    let container: HTMLDivElement;
    let root: Root;

    const click = (el: Element) => {
        act(() => {
            el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };

    beforeEach(() => {
        mocks.describeFoliaPlaylistExports.mockReset().mockReturnValue({
            json: { content: '{}', exportedCount: 3, skippedCount: 0 },
            m3u: { content: '#EXTM3U', exportedCount: 3, skippedCount: 0 },
        });
        mocks.downloadFoliaPlaylistJson.mockReset().mockResolvedValue({
            content: '{}',
            exportedCount: 3,
            skippedCount: 0,
            status: 'saved',
        });
        mocks.downloadFoliaPlaylistM3u.mockReset().mockResolvedValue({
            content: '#EXTM3U',
            exportedCount: 3,
            skippedCount: 0,
            status: 'saved',
        });
        useStatusMessageStore.setState({ message: null, held: false });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        useStatusMessageStore.setState({ message: null, held: false });
        vi.restoreAllMocks();
    });

    it('defaults to m3u for all-local playlists, json when m3u skips tracks, and disables m3u when 0 exportable', () => {
        // All-local -> defaults to m3u
        act(() => {
            root.render(React.createElement(FoliaPlaylistExportDialog, {
                playlist: samplePlaylist,
                name: 'All Local',
                localSongs: [],
                isDaylight: false,
                onClose: vi.fn(),
            }));
        });
        const m3uRadio = container.querySelector<HTMLButtonElement>('[data-folia-file-option="format:m3u"]');
        const jsonRadio = container.querySelector<HTMLButtonElement>('[data-folia-file-option="format:json"]');
        expect(m3uRadio?.getAttribute('aria-checked')).toBe('true');
        expect(m3uRadio?.getAttribute('aria-disabled')).toBe('false');
        expect(jsonRadio?.getAttribute('aria-checked')).toBe('false');

        // Unmount and re-mount with mixed tracks (m3u skips some) -> defaults to json, m3u enabled
        act(() => {
            root.unmount();
        });
        root = createRoot(container);
        mocks.describeFoliaPlaylistExports.mockReturnValue({
            json: { content: '{}', exportedCount: 5, skippedCount: 0 },
            m3u: { content: '#EXTM3U', exportedCount: 2, skippedCount: 3 },
        });
        act(() => {
            root.render(React.createElement(FoliaPlaylistExportDialog, {
                playlist: samplePlaylist,
                name: 'Mixed',
                localSongs: [],
                isDaylight: false,
                onClose: vi.fn(),
            }));
        });
        expect(container.querySelector('[data-folia-file-option="format:json"]')?.getAttribute('aria-checked')).toBe('true');
        expect(container.querySelector('[data-folia-file-option="format:m3u"]')?.getAttribute('aria-disabled')).toBe('false');

        // Unmount and re-mount with 0 local tracks -> defaults to json and disables m3u
        act(() => {
            root.unmount();
        });
        root = createRoot(container);
        mocks.describeFoliaPlaylistExports.mockReturnValue({
            json: { content: '{}', exportedCount: 4, skippedCount: 0 },
            m3u: { content: '#EXTM3U', exportedCount: 0, skippedCount: 4 },
        });
        act(() => {
            root.render(React.createElement(FoliaPlaylistExportDialog, {
                playlist: samplePlaylist,
                name: 'Online Only',
                localSongs: [],
                isDaylight: false,
                onClose: vi.fn(),
            }));
        });
        const disabledM3u = container.querySelector<HTMLButtonElement>('[data-folia-file-option="format:m3u"]');
        expect(disabledM3u?.getAttribute('aria-disabled')).toBe('true');
        if (disabledM3u) click(disabledM3u);
        expect(container.querySelector('[data-folia-file-option="format:json"]')?.getAttribute('aria-checked')).toBe('true');
    });

    it('switches RadioGroup format via click and arrow keys', () => {
        act(() => {
            root.render(React.createElement(FoliaPlaylistExportDialog, {
                playlist: samplePlaylist,
                name: 'All Local',
                localSongs: [],
                isDaylight: false,
                onClose: vi.fn(),
            }));
        });

        const jsonRadio = container.querySelector<HTMLButtonElement>('[data-folia-file-option="format:json"]');
        const m3uRadio = container.querySelector<HTMLButtonElement>('[data-folia-file-option="format:m3u"]');
        if (!jsonRadio || !m3uRadio) throw new Error('expected both format radios');

        // Click to switch from m3u to json
        click(jsonRadio);
        expect(jsonRadio.getAttribute('aria-checked')).toBe('true');

        // ArrowDown cycles to m3u
        act(() => {
            jsonRadio.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        });
        expect(m3uRadio.getAttribute('aria-checked')).toBe('true');

        // ArrowUp cycles back to json
        act(() => {
            m3uRadio.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        });
        expect(jsonRadio.getAttribute('aria-checked')).toBe('true');
    });

    it('reports status messages and closes on saved (with and without skippedCount), failed, and thrown export outcomes', async () => {
        const onClose = vi.fn();
        mocks.describeFoliaPlaylistExports.mockReturnValue({
            json: { content: '{}', exportedCount: 4, skippedCount: 1 },
            m3u: { content: '#EXTM3U', exportedCount: 2, skippedCount: 2 },
        });

        const mountExport = () => {
            act(() => {
                root.render(React.createElement(FoliaPlaylistExportDialog, {
                    playlist: samplePlaylist,
                    name: 'Road Trip',
                    localSongs: [],
                    isDaylight: false,
                    onClose,
                }));
            });
            const confirm = container.querySelector<HTMLButtonElement>('[data-folia-file-action="confirm"]');
            if (!confirm) throw new Error('expected confirm button');
            return confirm;
        };

        // Saved without skippedCount (JSON)
        let confirm = mountExport();
        mocks.downloadFoliaPlaylistJson.mockResolvedValueOnce({ content: '{}', exportedCount: 4, skippedCount: 0, status: 'saved' });
        await act(async () => {
            confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'success',
            text: i18n.t('localMusic.playlistExportSuccess', { name: 'Road Trip' }),
            note: undefined,
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        // Saved with skippedCount > 0 (JSON)
        onClose.mockClear();
        mocks.downloadFoliaPlaylistJson.mockResolvedValueOnce({ content: '{}', exportedCount: 3, skippedCount: 2, status: 'saved' });
        await act(async () => {
            confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'success',
            text: i18n.t('localMusic.playlistExportSuccess', { name: 'Road Trip' }),
            note: i18n.t('foliaPlaylistFile.exportSkippedNote', { count: 2 }),
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        // Saved with skippedCount > 0 (M3U)
        onClose.mockClear();
        const m3uRadio = container.querySelector<HTMLButtonElement>('[data-folia-file-option="format:m3u"]');
        if (!m3uRadio) throw new Error('expected m3u radio');
        click(m3uRadio);
        mocks.downloadFoliaPlaylistM3u.mockResolvedValueOnce({ content: '#EXTM3U', exportedCount: 2, skippedCount: 1, status: 'saved' });
        await act(async () => {
            confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'success',
            text: i18n.t('localMusic.playlistExportSuccess', { name: 'Road Trip' }),
            note: i18n.t('localMusic.playlistExportSkipped', { count: 1 }),
        });

        // Failed status
        onClose.mockClear();
        mocks.downloadFoliaPlaylistM3u.mockResolvedValueOnce({ content: '#EXTM3U', exportedCount: 0, skippedCount: 0, status: 'failed' });
        await act(async () => {
            confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'error',
            text: i18n.t('foliaPlaylistFile.exportFailed'),
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        // Thrown exception
        onClose.mockClear();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        mocks.downloadFoliaPlaylistM3u.mockRejectedValueOnce(new Error('disk full'));
        confirm = mountExport();
        await act(async () => {
            confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'error',
            text: i18n.t('foliaPlaylistFile.exportFailed'),
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('FoliaPlaylistImportDialog', () => {
    let container: HTMLDivElement;
    let root: Root;

    const click = (el: Element) => {
        act(() => {
            el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };

    const setInputValue = (input: HTMLInputElement, value: string) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        act(() => {
            setter?.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };

    const existingPlaylists: FoliaPlaylistSummary[] = [
        { id: 'fav-1', name: 'Favorites', isFavorite: true, entryCount: 10, createdAt: 1, updatedAt: 1 },
        { id: 'pl-a', name: 'Alpha', isFavorite: false, entryCount: 3, createdAt: 2, updatedAt: 2 },
        { id: 'pl-b', name: 'Beta', isFavorite: false, entryCount: 4, createdAt: 3, updatedAt: 3 },
    ];

    const makeJsonReading = (overrides: Partial<Extract<PlaylistFileReading, { format: 'json' }>['preview']> = {}): PlaylistFileReading => ({
        format: 'json',
        preview: {
            name: 'Imported Mix',
            favorite: false,
            total: 4,
            entries: [{} as never, {} as never, {} as never],
            sources: [
                { key: 'local', count: 2 },
                { key: 'netease', sourceId: 'netease', count: 1, unavailable: 'source-off' },
                { key: 'qq', sourceId: 'qq', count: 1, unavailable: 'source-missing' },
                { key: 'navidrome', count: 1, unavailable: 'navidrome-unconfigured' },
            ],
            local: { matched: 1, unmatched: 1, unmatchedTitles: ['Lost Song'] },
            unavailableCount: 2,
            duplicateCount: 1,
            invalidCount: 1,
            mismatchedIdCount: 1,
            ...overrides,
        } as Extract<PlaylistFileReading, { format: 'json' }>['preview'],
    });

    beforeEach(() => {
        mocks.readPlaylistFile.mockReset();
        mocks.importPlaylistFileReading.mockReset();
        mocks.countImportableSongs.mockReset().mockImplementation((reading) => {
            if (reading.format === 'json') return reading.preview.entries.length;
            if (reading.format === 'm3u') return reading.matchedSongs.length;
            return 0;
        });
        useStatusMessageStore.setState({ message: null, held: false });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        useStatusMessageStore.setState({ message: null, held: false });
        vi.restoreAllMocks();
    });

    it('renders JSON and M3U async reading previews with sources, unavailable hints, and skip notes', async () => {
        mocks.readPlaylistFile.mockResolvedValueOnce(makeJsonReading());
        act(() => {
            root.render(React.createElement(FoliaPlaylistImportDialog, {
                file: sampleFile('mix.folia-playlist.json'),
                playlists: existingPlaylists,
                localSongs: [],
                isDaylight: false,
                onDone: vi.fn(),
            }));
        });
        await flushMicrotasks();

        expect(container.querySelector('[data-folia-file-format="json"]')).not.toBeNull();
        expect(container.textContent).toContain(i18n.t('foliaPlaylist.sourceOff'));
        expect(container.textContent).toContain(i18n.t('foliaPlaylist.sourceMissing'));
        expect(container.textContent).toContain(i18n.t('foliaPlaylist.navidromeUnconfigured'));
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.unavailableNote', { count: 2 }));
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.localUnmatchedNamed', { count: 1, titles: 'Lost Song' }));
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.duplicateNote', { count: 1 }));
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.invalidNote', { count: 1 }));
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.mismatchedIdNote', { count: 1 }));

        // M3U preview
        act(() => {
            root.unmount();
        });
        root = createRoot(container);
        mocks.readPlaylistFile.mockResolvedValueOnce({
            format: 'm3u',
            name: 'Car M3U',
            total: 5,
            matchedSongs: [{ id: 'l1' } as LocalSong, { id: 'l2' } as LocalSong],
            skippedCount: 3,
        });
        act(() => {
            root.render(React.createElement(FoliaPlaylistImportDialog, {
                file: sampleFile('car.m3u8'),
                playlists: existingPlaylists,
                localSongs: [],
                isDaylight: false,
                onDone: vi.fn(),
            }));
        });
        await flushMicrotasks();

        expect(container.querySelector('[data-folia-file-format="m3u"]')).not.toBeNull();
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.m3uSummary', { total: 5, count: 2 }));
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.m3uSkipped', { count: 3 }));
    });

    it('renders all 7 PlaylistFileReadError variants with nothingWritten notice and close-only footer', async () => {
        const errorCases: Array<[PlaylistFileReadError, string]> = [
            ['not-json', 'foliaPlaylistFile.errorNotJson'],
            ['not-folia-playlist', 'foliaPlaylistFile.errorNotFoliaPlaylist'],
            ['newer-version', 'foliaPlaylistFile.errorNewerVersion'],
            ['damaged', 'foliaPlaylistFile.errorDamaged'],
            ['too-large', 'foliaPlaylistFile.errorTooLarge'],
            ['unknown-format', 'foliaPlaylistFile.errorUnknownFormat'],
            ['unreadable', 'foliaPlaylistFile.errorUnreadable'],
        ];

        for (const [errorCode, translationKey] of errorCases) {
            const onDone = vi.fn<(outcome: FoliaImportOutcome) => void>();
            mocks.readPlaylistFile.mockResolvedValueOnce({ format: 'error', error: errorCode });
            act(() => {
                root.render(React.createElement(FoliaPlaylistImportDialog, {
                    file: sampleFile(`${errorCode}.json`),
                    playlists: existingPlaylists,
                    localSongs: [],
                    isDaylight: false,
                    onDone,
                }));
            });
            await flushMicrotasks();

            const errorEl = container.querySelector(`[data-folia-file-error="${errorCode}"]`);
            expect(errorEl?.textContent).toBe(i18n.t(translationKey, { max: FOLIA_PLAYLIST_FILE_MAX_ENTRIES }));
            expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.nothingWritten'));
            expect(container.querySelector('[data-folia-file-action="confirm"]')).toBeNull();

            const closeBtn = container.querySelector<HTMLButtonElement>('[data-folia-file-action="cancel"]');
            expect(closeBtn?.textContent).toBe(i18n.t('foliaPlaylistFile.close'));
            if (closeBtn) click(closeBtn);
            expect(onDone).toHaveBeenCalledWith({ playlistName: null, count: 0 });
            expect(mocks.importPlaylistFileReading).not.toHaveBeenCalled();

            act(() => {
                root.unmount();
            });
            root = createRoot(container);
        }
    });

    it('defaults favorite playlists to merge with locked name input and resets merge choice when renaming hits another playlist', async () => {
        // Favorite playlist -> merge mode & disabled name input
        mocks.readPlaylistFile.mockResolvedValueOnce(makeJsonReading({ favorite: true, name: 'My Favorites' }));
        act(() => {
            root.render(React.createElement(FoliaPlaylistImportDialog, {
                file: sampleFile('fav.folia-playlist.json'),
                playlists: existingPlaylists,
                localSongs: [],
                isDaylight: false,
                onDone: vi.fn(),
            }));
        });
        await flushMicrotasks();

        const favInput = container.querySelector<HTMLInputElement>('input[type="text"]');
        expect(favInput?.disabled).toBe(true);
        expect(container.querySelector('[data-folia-file-option="target:merge"]')?.getAttribute('aria-checked')).toBe('true');

        // Regular playlist: rename to Alpha -> merge option appears -> pick merge -> rename to Beta -> resets to 'new'
        act(() => {
            root.unmount();
        });
        root = createRoot(container);
        mocks.readPlaylistFile.mockResolvedValueOnce(makeJsonReading({ favorite: false, name: 'Fresh Name' }));
        act(() => {
            root.render(React.createElement(FoliaPlaylistImportDialog, {
                file: sampleFile('regular.folia-playlist.json'),
                playlists: existingPlaylists,
                localSongs: [],
                isDaylight: false,
                onDone: vi.fn(),
            }));
        });
        await flushMicrotasks();

        const input = container.querySelector<HTMLInputElement>('input[type="text"]');
        if (!input) throw new Error('expected name input');
        expect(container.querySelector('[data-folia-file-option="target:merge"]')).toBeNull();

        setInputValue(input, 'Alpha');
        const mergeOptionA = container.querySelector<HTMLButtonElement>('[data-folia-file-option="target:merge"]');
        expect(mergeOptionA).not.toBeNull();
        expect(container.querySelector('[data-folia-file-option="target:new"]')?.getAttribute('aria-checked')).toBe('true');

        if (mergeOptionA) click(mergeOptionA);
        expect(container.querySelector('[data-folia-file-option="target:merge"]')?.getAttribute('aria-checked')).toBe('true');

        // Renaming to Beta hits a different mergeTargetId -> seenMergeTargetId resets choice to 'new'
        setInputValue(input, 'Beta');
        expect(container.querySelector('[data-folia-file-option="target:new"]')?.getAttribute('aria-checked')).toBe('true');
        expect(container.querySelector('[data-folia-file-option="target:merge"]')?.getAttribute('aria-checked')).toBe('false');
    });

    it('enforces empty-name/zero-importable disabled state, Enter vs IME Enter submit, and concurrent target deletion failure', async () => {
        const onDone = vi.fn<(outcome: FoliaImportOutcome) => void>();
        mocks.readPlaylistFile.mockResolvedValueOnce(makeJsonReading({ name: 'Alpha' }));
        act(() => {
            root.render(React.createElement(FoliaPlaylistImportDialog, {
                file: sampleFile('alpha.folia-playlist.json'),
                playlists: existingPlaylists,
                localSongs: [],
                isDaylight: false,
                onDone,
            }));
        });
        await flushMicrotasks();

        const input = container.querySelector<HTMLInputElement>('input[type="text"]');
        const confirmBtn = container.querySelector<HTMLButtonElement>('[data-folia-file-action="confirm"]');
        if (!input || !confirmBtn) throw new Error('expected input and confirm button');

        // Empty name disables confirm
        setInputValue(input, '   ');
        expect(confirmBtn.disabled).toBe(true);

        // Restore name -> confirm enabled; IME composing Enter does not submit
        setInputValue(input, 'Alpha');
        expect(confirmBtn.disabled).toBe(false);
        const composingEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
        Object.defineProperty(composingEvent, 'isComposing', { value: true });
        act(() => {
            input.dispatchEvent(composingEvent);
        });
        expect(mocks.importPlaylistFileReading).not.toHaveBeenCalled();

        // Select merge into Alpha, then press Enter while target playlist was concurrently deleted (returns playlist: null)
        const mergeRadio = container.querySelector<HTMLButtonElement>('[data-folia-file-option="target:merge"]');
        if (mergeRadio) click(mergeRadio);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        mocks.importPlaylistFileReading.mockResolvedValueOnce({
            playlist: null,
            result: { added: 0, skipped: 0 },
        });
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            await Promise.resolve();
        });
        expect(mocks.importPlaylistFileReading).toHaveBeenCalledWith(
            expect.objectContaining({ format: 'json' }),
            { name: 'Alpha', mergeInto: 'pl-a' },
        );
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'error',
            text: i18n.t('status.playlistUpdateFailed'),
        });
        expect(onDone).toHaveBeenCalledWith({ playlistName: null, count: 0 });

        // Zero importable songs disables confirm and displays nothingToImport alert
        act(() => {
            root.unmount();
        });
        root = createRoot(container);
        mocks.readPlaylistFile.mockResolvedValueOnce(makeJsonReading({ entries: [] }));
        act(() => {
            root.render(React.createElement(FoliaPlaylistImportDialog, {
                file: sampleFile('empty.folia-playlist.json'),
                playlists: existingPlaylists,
                localSongs: [],
                isDaylight: false,
                onDone: vi.fn(),
            }));
        });
        await flushMicrotasks();

        const emptyConfirm = container.querySelector<HTMLButtonElement>('[data-folia-file-action="confirm"]');
        expect(emptyConfirm?.disabled).toBe(true);
        expect(container.textContent).toContain(i18n.t('foliaPlaylistFile.nothingToImport'));
    });
});
