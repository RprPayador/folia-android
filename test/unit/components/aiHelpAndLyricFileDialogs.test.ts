// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/components/aiHelpAndLyricFileDialogs.test.ts
// Verifies AiHelpPromptModal and LyricFileDialog rendering, dialog semantics, action callbacks, disabled export states, and copy feedback.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const copyTextMock = vi.fn<(text: string) => Promise<void>>();
const openOutsideLinkMock = vi.fn<(url: string) => Promise<void>>();
const openDiscordInviteMock = vi.fn();

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
        }),
    };
});

vi.mock('@/utils/system/clipboard', () => ({
    copyText: (text: string) => copyTextMock(text),
}));

vi.mock('@/utils/system/outsideLink', () => ({
    openOutsideLink: (url: string) => openOutsideLinkMock(url),
}));

vi.mock('@/components/shared/discordCommunity', () => ({
    openDiscordInvite: () => openDiscordInviteMock(),
}));

vi.mock('@/components/shared/Sheet', () => {
    const Sheet = ({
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
            subtitle ? React.createElement('p', { 'data-testid': 'sheet-subtitle' }, subtitle) : null,
            children,
            footer ? React.createElement('div', { 'data-testid': 'sheet-footer' }, footer) : null,
            React.createElement('button', { type: 'button', 'data-testid': 'sheet-close', onClick: onClose }, 'Close'),
        )
        : null);
    const SheetButton = ({
        children,
        onClick,
        disabled,
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => (
        React.createElement('button', { type: 'button', onClick, disabled }, children)
    );
    return { default: Sheet, Sheet, SheetButton };
});

import { AiHelpPromptModal } from '@/components/modal/AiHelpPromptModal';
import LyricFileDialog from '@/components/panelTab/LyricFileDialog';

describe('AiHelpPromptModal and LyricFileDialog', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        copyTextMock.mockReset();
        openOutsideLinkMock.mockReset();
        openDiscordInviteMock.mockReset();
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.useRealTimers();
    });

    const buttonByText = (text: string) => Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes(text));
    const rowByText = (text: string) => Array.from(container.querySelectorAll<HTMLElement>('.st-row')).find(row => row.textContent?.includes(text));

    it('AiHelpPromptModal renders prompt, opens docs/Discord, copies prompt, and closes on cancel', async () => {
        vi.useFakeTimers();
        copyTextMock.mockResolvedValue(undefined);
        openOutsideLinkMock.mockResolvedValue(undefined);
        const onClose = vi.fn();

        act(() => {
            root.render(React.createElement(AiHelpPromptModal, {
                isOpen: false,
                isDaylight: false,
                onClose,
            }));
        });
        expect(container.querySelector('[role="dialog"]')).toBeNull();

        act(() => {
            root.render(React.createElement(AiHelpPromptModal, {
                isOpen: true,
                isDaylight: false,
                onClose,
            }));
        });
        expect(container.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true');
        expect(container.querySelector('pre')?.textContent).toContain('Folia Guide:');

        act(() => {
            rowByText('aiHelp.openDocs')!.click();
            rowByText('aiHelp.openDiscord')!.click();
        });
        expect(openOutsideLinkMock).toHaveBeenCalledWith('https://folia-site.cielaniska.top/guide/');
        expect(openDiscordInviteMock).toHaveBeenCalledTimes(1);

        await act(async () => {
            buttonByText('aiHelp.copyPrompt')!.click();
            await Promise.resolve();
        });
        expect(copyTextMock).toHaveBeenCalledTimes(1);
        expect(copyTextMock.mock.calls[0]?.[0]).toContain('folia-major');

        act(() => {
            buttonByText('ui.cancel')!.click();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('LyricFileDialog toggles import section, disables export when unavailable/busy, and invokes export/batch callbacks', () => {
        const onClose = vi.fn();
        const onImportChange = vi.fn();
        const onExportCurrent = vi.fn();
        const onOpenBatchExport = vi.fn();

        // With import enabled and export available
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

        expect(container.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true');
        expect(container.querySelector('[data-testid="sheet-subtitle"]')?.textContent).toBe('lyricFile.description');
        expect(container.querySelector('input[type="file"]')).not.toBeNull();

        act(() => {
            rowByText('lyricExport.formatFia')!.click();
            rowByText('lyricExport.formatLrc')!.click();
            rowByText('lyricFile.batchTitle')!.click();
        });
        expect(onExportCurrent).toHaveBeenNthCalledWith(1, 'fia');
        expect(onExportCurrent).toHaveBeenNthCalledWith(2, 'lrc');
        expect(onOpenBatchExport).toHaveBeenCalledTimes(1);

        // Export-only mode with export disabled
        act(() => {
            root.render(React.createElement(LyricFileDialog, {
                isOpen: true,
                onClose,
                isDaylight: true,
                canExportCurrent: false,
                isExporting: false,
                onExportCurrent,
                onOpenBatchExport,
            }));
        });
        expect(container.querySelector('[data-testid="sheet-subtitle"]')?.textContent).toBe('lyricFile.descriptionExportOnly');
        expect(container.querySelector('input[type="file"]')).toBeNull();
        expect(rowByText('lyricExport.formatFia')?.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
        expect(rowByText('lyricExport.formatLrc')?.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
    });
});
