// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IconButton } from '../../../src/components/shared/IconButton';
import { TemperaRangeControl } from '../../../src/components/visualizer/tempera/TemperaSettingsControls';
import { TextField } from '../../../src/components/modal/settings/kit/TextField';
import { Row } from '../../../src/components/modal/settings/kit/Row';
import en from '../../../src/i18n/locales/en';
import zhCN from '../../../src/i18n/locales/zh-CN';
import ind from '../../../src/i18n/locales/in';
import viLocale from '../../../src/i18n/locales/vi';

// test/unit/components/iconButtonAndFormLabels.test.ts
// Verifies IconButton semantics, form label wiring, and required i18n accessibility keys across all 4 locales.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
        }
    });
});
