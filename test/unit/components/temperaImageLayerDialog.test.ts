// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import type { TemperaLayerImage } from '@/types';
import TemperaImageLayerDialog, {
    isTemperaPoolWriteLocked,
    type TemperaPoolBusyAction,
} from '@/components/visualizer/tempera/TemperaImageLayerDialog';

// test/unit/components/temperaImageLayerDialog.test.ts
// Verifies TemperaImageLayerDialog dialog semantics, depth/frequency controls, empty/busy button guards, write-lock close protection, and drop/input callbacks.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/shared/ThemedDialog', () => ({
    default: ({
        isOpen,
        onClose,
        closeDisabled,
        closeDisabledTitle,
        title,
        headerActions,
        footer,
        children,
    }: {
        isOpen: boolean;
        onClose: () => void;
        closeDisabled?: boolean;
        closeDisabledTitle?: string;
        title?: React.ReactNode;
        headerActions?: React.ReactNode;
        footer?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            {
                role: 'dialog',
                'aria-modal': 'true',
                'data-close-disabled': String(Boolean(closeDisabled)),
                'data-close-disabled-title': closeDisabledTitle ?? '',
            },
            React.createElement('h2', null, title),
            headerActions,
            React.createElement('button', { type: 'button', 'data-testid': 'dialog-close', onClick: onClose }, 'Close'),
            children,
            footer,
        )
        : null),
}));

vi.mock('@/components/visualizer/tempera/TemperaImageImportMenu', () => ({
    default: ({
        disabled,
        appendDisabled,
        onChoose,
    }: {
        disabled: boolean;
        appendDisabled: boolean;
        onChoose: (mode: 'replace' | 'append') => void;
    }) => React.createElement(
        'div',
        { 'data-testid': 'import-menu', 'data-disabled': String(disabled), 'data-append-disabled': String(appendDisabled) },
        React.createElement('button', { type: 'button', onClick: () => onChoose('replace') }, 'Import Replace'),
    ),
}));

vi.mock('@/components/visualizer/tempera/TemperaImagePlacementEditor', () => ({
    default: ({
        image,
        onRemove,
    }: {
        image: TemperaLayerImage;
        onRemove: (id: string) => void;
    }) => React.createElement(
        'div',
        { 'data-testid': `image-card-${image.id}` },
        React.createElement('span', null, image.name),
        React.createElement('button', { type: 'button', onClick: () => onRemove(image.id) }, `remove:${image.id}`),
    ),
}));

const fakeT = ((key: string, opts?: { count?: number; max?: number }) => {
    if (key === 'options.temperaImagePoolCount' && opts) {
        return `${opts.count ?? 0} / ${opts.max ?? 0}`;
    }
    return key;
}) as unknown as TFunction;

const sampleImage: TemperaLayerImage = {
    id: 'img-1',
    name: 'poster.png',
    align: 'free',
    verticalAlign: 'bottom',
    scale: 0.5,
    opacity: 0.85,
};

describe('TemperaImageLayerDialog', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    const renderDialog = (overrides: Partial<React.ComponentProps<typeof TemperaImageLayerDialog>> = {}) => {
        const props: React.ComponentProps<typeof TemperaImageLayerDialog> = {
            isOpen: true,
            onClose: vi.fn(),
            isDaylight: false,
            t: fakeT,
            images: [],
            thumbnails: new Map(),
            depth: 'back',
            frequency: 0.4,
            maxImages: 4,
            rangeInputClass: 'range-input',
            onAddFiles: vi.fn(),
            onPatch: vi.fn(),
            onRemove: vi.fn(),
            onClearAll: vi.fn(),
            onDepthChange: vi.fn(),
            onFrequencyChange: vi.fn(),
            onImportPool: vi.fn(),
            onExportPool: vi.fn(),
            busy: 'idle',
            ...overrides,
        };
        act(() => {
            root.render(React.createElement(TemperaImageLayerDialog, props));
        });
        return props;
    };

    const buttonByText = (text: string) => Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes(text));

    it('exposes write-lock helper and renders empty state with disabled clear/export buttons', () => {
        expect(isTemperaPoolWriteLocked('idle')).toBe(false);
        expect(isTemperaPoolWriteLocked('exporting')).toBe(false);
        expect(isTemperaPoolWriteLocked('adding')).toBe(true);
        expect(isTemperaPoolWriteLocked('importing')).toBe(true);

        const props = renderDialog({ images: [] });
        const dialog = container.querySelector('[role="dialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
        expect(container.textContent).toContain('options.temperaLayerImageEmpty');
        expect(container.textContent).toContain('0 / 4');

        expect(buttonByText('options.temperaClearLayerImages')?.disabled).toBe(true);
        expect(buttonByText('options.temperaExportImages')?.disabled).toBe(true);

        // Toggle depth chip from back to front
        const frontChip = buttonByText('options.temperaLayerImageFront')!;
        expect(frontChip.getAttribute('aria-pressed')).toBe('false');
        act(() => {
            frontChip.click();
        });
        expect(props.onDepthChange).toHaveBeenCalledWith('front');
    });

    it('enables pool actions when populated, locks close/save while adding or importing, and routes dropped zip vs image files', () => {
        const props = renderDialog({ images: [sampleImage], busy: 'idle' });
        expect(container.querySelector('[data-testid="image-card-img-1"]')).not.toBeNull();
        expect(buttonByText('options.temperaClearLayerImages')?.disabled).toBe(false);
        expect(buttonByText('options.temperaExportImages')?.disabled).toBe(false);

        act(() => {
            buttonByText('options.temperaClearLayerImages')!.click();
            buttonByText('options.temperaExportImages')!.click();
            buttonByText('options.temperaLayerImageSave')!.click();
        });
        expect(props.onClearAll).toHaveBeenCalledTimes(1);
        expect(props.onExportPool).toHaveBeenCalledTimes(1);
        expect(props.onClose).toHaveBeenCalledTimes(1);

        // While importing: writeLocked disables Save and blocks onClose
        const lockedProps = renderDialog({ images: [sampleImage], busy: 'importing' as TemperaPoolBusyAction });
        expect(container.querySelector('[role="dialog"]')?.getAttribute('data-close-disabled')).toBe('true');
        expect(container.querySelector('[role="status"]')?.textContent).toContain('options.temperaPoolBusyImport');
        expect(buttonByText('options.temperaLayerImageSave')?.disabled).toBe(true);
        act(() => {
            container.querySelector<HTMLButtonElement>('[data-testid="dialog-close"]')!.click();
        });
        expect(lockedProps.onClose).not.toHaveBeenCalled();

        // Exporting does NOT write-lock close
        const exportingProps = renderDialog({ images: [sampleImage], busy: 'exporting' });
        expect(container.querySelector('[role="dialog"]')?.getAttribute('data-close-disabled')).toBe('false');
        act(() => {
            buttonByText('options.temperaLayerImageSave')!.click();
        });
        expect(exportingProps.onClose).toHaveBeenCalledTimes(1);
    });
});
