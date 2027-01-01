// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { IconButton } from '../../../src/components/shared/IconButton';
import { TemperaRangeControl } from '../../../src/components/visualizer/tempera/TemperaSettingsControls';
import { TextField } from '../../../src/components/modal/settings/kit/TextField';
import { Row } from '../../../src/components/modal/settings/kit/Row';
import { PolaroidCardActions, PolaroidCardRemoveButton } from '../../../src/library/suites/grid/shared/polaroidCardParts';
import { EntityTargetPicker } from '../../../src/components/local-library-entity/EntityTargetPicker';
import en from '../../../src/i18n/locales/en';
import zhCN from '../../../src/i18n/locales/zh-CN';
import ind from '../../../src/i18n/locales/in';
import viLocale from '../../../src/i18n/locales/vi';

// test/unit/components/iconButtonAndFormLabels.test.ts
// Verifies IconButton semantics, form label wiring, and required i18n accessibility keys across all 4 locales.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

describe('IconButton and form label accessibility', () => {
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

    it('renders IconButton with type="button", required aria-label, optional mirrorTitle, and forwarded ref', async () => {
        const buttonRef = React.createRef<HTMLButtonElement>();
        const onClick = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(
                    IconButton,
                    {
                        ref: buttonRef,
                        'aria-label': 'Close',
                        mirrorTitle: true,
                        onClick,
                    },
                    React.createElement('span', { 'aria-hidden': 'true' }, 'x'),
                ),
            );
        });

        const button = container.querySelector('button');
        expect(button).not.toBeNull();
        expect(buttonRef.current).toBe(button);
        expect(button?.getAttribute('type')).toBe('button');
        expect(button?.getAttribute('aria-label')).toBe('Close');
        expect(button?.getAttribute('title')).toBe('Close');

        await act(async () => {
            button?.click();
        });
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('wires TemperaRangeControl label htmlFor directly to its range input id', async () => {
        const onChange = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(TemperaRangeControl, {
                    label: 'Blur Amount',
                    rangeInputClass: 'w-full',
                    value: 50,
                    min: 0,
                    max: 100,
                    step: 1,
                    onChange,
                }),
            );
        });

        const label = container.querySelector('label');
        const input = container.querySelector('input[type="range"]');
        expect(label).not.toBeNull();
        expect(input).not.toBeNull();
        expect(input?.id).toBeTruthy();
        expect(label?.getAttribute('for')).toBe(input?.id);
    });

    it('supports explicit ariaLabel on TextField while preserving row aria-describedby', async () => {
        await act(async () => {
            root.render(
                React.createElement(
                    Row,
                    {
                        label: 'Web Background',
                        hint: 'Enter a URL for the background',
                    },
                    React.createElement(TextField, {
                        value: 'https://example.com',
                        onChange: vi.fn(),
                        ariaLabel: 'Background URL',
                    }),
                ),
            );
        });

        const input = container.querySelector('input');
        expect(input).not.toBeNull();
        expect(input?.getAttribute('aria-label')).toBe('Background URL');
        expect(input?.getAttribute('aria-labelledby')).toBeNull();
        expect(input?.getAttribute('aria-describedby')).toBeTruthy();
    });

    it('inherits aria-labelledby on TextField from Row when ariaLabel is omitted', async () => {
        await act(async () => {
            root.render(
                React.createElement(
                    Row,
                    {
                        label: 'Display Name',
                    },
                    React.createElement(TextField, {
                        value: 'Folia',
                        onChange: vi.fn(),
                    }),
                ),
            );
        });

        const input = container.querySelector('input');
        expect(input).not.toBeNull();
        expect(input?.getAttribute('aria-label')).toBeNull();
        expect(input?.getAttribute('aria-labelledby')).toBeTruthy();
    });

    it('defines all new accessibility i18n keys across en, zh-CN, in, and vi locales', () => {
        const locales = [
            { name: 'en', data: en },
            { name: 'zh-CN', data: zhCN },
            { name: 'in', data: ind },
            { name: 'vi', data: viLocale },
        ];

        for (const { name, data } of locales) {
            expect(data.ui.minimizeWindow, `${name}.ui.minimizeWindow`).toBeTruthy();
            expect(data.ui.close, `${name}.ui.close`).toBeTruthy();
            expect(data.ui.back, `${name}.ui.back`).toBeTruthy();
            expect(data.options.urlBackgroundUrlLabel, `${name}.options.urlBackgroundUrlLabel`).toBeTruthy();
            expect(data.localMusic.searchMetadataLabel, `${name}.localMusic.searchMetadataLabel`).toBeTruthy();
            expect(data.android.cookieDialog.cookieInputLabel, `${name}.android.cookieDialog.cookieInputLabel`).toBeTruthy();
            expect(data.android.actions.seekProgress, `${name}.android.actions.seekProgress`).toBeTruthy();
            expect(data.playlist.removeTrack, `${name}.playlist.removeTrack`).toBeTruthy();
        }
    });

    it('renders PolaroidCardRemoveButton and PolaroidCardActions add-to-queue button with aria-label, title, type="button", and aria-hidden icons', async () => {
        const onRemove = vi.fn();
        const onAddQueue = vi.fn();
        const t = ((key: string) => key) as unknown as TFunction;

        await act(async () => {
            root.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(PolaroidCardRemoveButton, {
                        show: true,
                        ariaLabel: 'Remove track',
                        onRemove,
                    }),
                    React.createElement(PolaroidCardActions, {
                        mode: 'tracks',
                        isEditMode: false,
                        isUnavailable: false,
                        onSelect: vi.fn(),
                        onAddQueue,
                        t,
                    }),
                ),
            );
        });

        const removeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Remove track"]');
        expect(removeBtn).not.toBeNull();
        expect(removeBtn?.getAttribute('type')).toBe('button');
        expect(removeBtn?.getAttribute('title')).toBe('Remove track');
        expect(removeBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        const addQueueBtn = container.querySelector<HTMLButtonElement>('button[aria-label="navidrome.addToQueue"]');
        expect(addQueueBtn).not.toBeNull();
        expect(addQueueBtn?.getAttribute('type')).toBe('button');
        expect(addQueueBtn?.getAttribute('title')).toBe('navidrome.addToQueue');
        expect(addQueueBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        await act(async () => {
            removeBtn?.click();
            addQueueBtn?.click();
        });
        expect(onRemove).toHaveBeenCalledTimes(1);
        expect(onAddQueue).toHaveBeenCalledTimes(1);
    });

    it('renders EntityTargetPicker merge direction toggle with aria-label, title, type="button", and aria-hidden icon', async () => {
        const onToggleMergeDirection = vi.fn();
        await act(async () => {
            root.render(
                React.createElement(EntityTargetPicker, {
                    currentEntity: {
                        id: 'a1',
                        kind: 'artist',
                        displayName: 'Artist A',
                        aliases: [],
                        normalizedAliases: [],
                        createdAt: 0,
                        updatedAt: 0,
                    },
                    targetEntity: {
                        id: 'a2',
                        kind: 'artist',
                        displayName: 'Artist B',
                        aliases: [],
                        normalizedAliases: [],
                        createdAt: 0,
                        updatedAt: 0,
                    },
                    suggestions: [],
                    mode: 'merge',
                    mergeIntoCurrent: false,
                    selectedSongCount: 1,
                    resultTheme: '',
                    selectedTheme: '',
                    onToggleMergeDirection,
                    onSelect: vi.fn(),
                }),
            );
        });

        const toggleBtn = container.querySelector<HTMLButtonElement>('button[aria-label="localMusic.switchMergeDirection"]');
        expect(toggleBtn).not.toBeNull();
        expect(toggleBtn?.getAttribute('type')).toBe('button');
        expect(toggleBtn?.getAttribute('title')).toBe('localMusic.switchMergeDirection');
        expect(toggleBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        await act(async () => {
            toggleBtn?.click();
        });
        expect(onToggleMergeDirection).toHaveBeenCalledTimes(1);
    });

    it('migrates GridView subscribe star, GridMapBatchPanel root actions, and WindowControls remote button to IconButton with mirrorTitle and aria-hidden icons', () => {
        const gridViewSrc = readFileSync(resolve(process.cwd(), 'src/library/suites/grid/collection/GridView.tsx'), 'utf8');
        expect(gridViewSrc).toMatch(/<IconButton[\s\S]*?aria-label=\{playlistSubscribed[\s\S]*?mirrorTitle[\s\S]*?aria-pressed=\{Boolean\(playlistSubscribed\)\}[\s\S]*?<Star[\s\S]*?aria-hidden="true"/);

        const batchPanelSrc = readFileSync(resolve(process.cwd(), 'src/library/suites/grid/directory/GridMapBatchPanel.tsx'), 'utf8');
        expect(batchPanelSrc).toMatch(/<IconButton[\s\S]*?aria-label=\{t\('home\.gridFolderRescanRoot'\)\}[\s\S]*?mirrorTitle[\s\S]*?<RefreshCw[^>]*aria-hidden="true"/);
        expect(batchPanelSrc).toMatch(/<IconButton[\s\S]*?aria-label=\{t\('home\.gridFolderRemoveRoot'\)\}[\s\S]*?mirrorTitle[\s\S]*?<X[^>]*aria-hidden="true"/);

        const windowControlsSrc = readFileSync(resolve(process.cwd(), 'src/components/WindowControls.tsx'), 'utf8');
        expect(windowControlsSrc).toMatch(/<IconButton[\s\S]*?aria-label=\{t\('ui\.remoteControl'\)\}[\s\S]*?mirrorTitle[\s\S]*?<Radio[^>]*aria-hidden="true"/);
    });
});
