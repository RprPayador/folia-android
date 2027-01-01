// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import TextInputDialog from '../../../src/components/shared/TextInputDialog';
import { ConsoleLogPanel } from '../../../src/components/shared/ConsoleLogPanel';
import { Menu } from '../../../src/components/modal/settings/kit/Menu';
import BravaisSeamFormView from '../../../src/library/suites/bravais/BravaisSeamFormView';
import BravaisSeamFilterField from '../../../src/library/suites/bravais/BravaisSeamFilterField';
import DevLibraryRendererSwitch from '../../../src/library/app/DevLibraryRendererSwitch';
import { FoliumParamFields, type FoliumParamFieldToken } from '../../../src/mods/params/FoliumParamFields';
import { clearConsoleLog, recordMainProcessLines } from '../../../src/utils/consoleLogBuffer';
import en from '../../../src/i18n/locales/en';
import zhCN from '../../../src/i18n/locales/zh-CN';
import indonesian from '../../../src/i18n/locales/in';
import viLocale from '../../../src/i18n/locales/vi';

// test/unit/components/formsSwitchesFocusContrastA11y.test.ts
// Regression tests for WCAG 2.2 form labels, switch ARIA semantics, 24x24px target sizes,
// focus ring restoration, and remote sheet unselected tab contrast.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'en', resolvedLanguage: 'en' },
        }),
    };
});

const readRepoFile = (relPath: string) => readFileSync(resolve(process.cwd(), relPath), 'utf8');

const PARAM_TOKEN: FoliumParamFieldToken = {
    label: 'label-cls',
    readonlyLabel: 'ro-cls',
    input: 'input-cls',
    toggleOn: 'on-cls',
    toggleOff: 'off-cls',
    dotOn: 'dot-on-cls',
    dotOff: 'dot-off-cls',
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const render = async (element: React.ReactElement) => {
    if (!root) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    }
    await act(async () => {
        root!.render(element);
    });
};

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
    await act(async () => {
        root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    document.body.replaceChildren();
    clearConsoleLog();
});

const srgbChannel = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

const relativeLuminance = (rgb: [number, number, number]) => (
    0.2126 * srgbChannel(rgb[0]) + 0.7152 * srgbChannel(rgb[1]) + 0.0722 * srgbChannel(rgb[2])
);

const blendOver = (fg: [number, number, number], alpha: number, bg: [number, number, number]): [number, number, number] => [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
];

const contrastRatio = (a: [number, number, number], b: [number, number, number]) => {
    const l1 = relativeLuminance(a);
    const l2 = relativeLuminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

describe('Form labels & ARIA switch semantics (WCAG 4.1.2, 1.3.1, 3.3.2)', () => {
    it('associates TextInputDialog input with a programmatic label and descriptionId', async () => {
        await render(React.createElement(TextInputDialog, {
            isOpen: true,
            title: 'Create Playlist',
            description: 'Tracks will be copied to the new playlist.',
            placeholder: 'Enter playlist name',
            onClose: () => {},
            onConfirm: () => {},
        }));

        const input = document.querySelector<HTMLInputElement>('input[type="text"]');
        expect(input).not.toBeNull();
        expect(input?.id).toBeTruthy();

        const label = document.querySelector<HTMLLabelElement>(`label[for="${input!.id}"]`);
        expect(label).not.toBeNull();
        expect(label?.textContent).toBe('Enter playlist name');
        expect(label?.className).toContain('sr-only');

        const describedBy = input?.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        const descParagraph = document.getElementById(describedBy!);
        expect(descParagraph?.textContent).toBe('Tracks will be copied to the new playlist.');
    });

    it('renders visible label when TextInputDialog inputLabel prop is provided', async () => {
        await render(React.createElement(TextInputDialog, {
            isOpen: true,
            title: 'Rename',
            inputLabel: 'Playlist name',
            onClose: () => {},
            onConfirm: () => {},
        }));

        const input = document.querySelector<HTMLInputElement>('input[type="text"]');
        const label = document.querySelector<HTMLLabelElement>(`label[for="${input!.id}"]`);
        expect(label?.textContent).toBe('Playlist name');
        expect(label?.className).not.toContain('sr-only');
    });

    it('wires aria-labelledby, aria-invalid, and aria-describedby on BravaisSeamFormView rename & create inputs', async () => {
        await render(React.createElement(BravaisSeamFormView, {
            form: {
                formId: 'f1',
                state: { kind: 'rename', initial: 'Old Name', error: 'Name is required' },
                labels: {
                    title: 'Rename this playlist',
                    placeholder: 'Enter name',
                    submit: 'Save',
                    cancel: 'Cancel',
                },
                pending: false,
                onSubmit: () => {},
                onCancel: () => {},
            },
        }));

        const renameInput = document.querySelector<HTMLInputElement>('input[name="bravais-rename"]');
        expect(renameInput).not.toBeNull();
        const labelledBy = renameInput?.getAttribute('aria-labelledby');
        expect(labelledBy).toBeTruthy();
        expect(document.getElementById(labelledBy!)?.textContent).toBe('Rename this playlist');
        expect(renameInput?.getAttribute('aria-invalid')).toBe('true');
        const errorId = renameInput?.getAttribute('aria-describedby');
        expect(errorId).toBeTruthy();
        expect(document.getElementById(errorId!)?.textContent).toBe('Name is required');

        await render(React.createElement(BravaisSeamFormView, {
            form: {
                formId: 'f2',
                state: { kind: 'pick-playlist', scope: { kind: 'collection' }, creating: true, error: null },
                labels: {
                    title: 'Add to playlist',
                    createLabel: 'New playlist',
                    placeholder: 'Playlist name',
                    submit: 'Create',
                    cancel: 'Cancel',
                },
                pending: false,
                playlists: [],
                onSubmit: () => {},
                onCancel: () => {},
                onStartCreate: () => {},
            },
        }));

        const createInput = document.querySelector<HTMLInputElement>('input[name="bravais-create-playlist"]');
        expect(createInput).not.toBeNull();
        expect(createInput?.getAttribute('aria-label')).toBe('Playlist name');
        expect(createInput?.getAttribute('aria-invalid')).toBeNull();
    });

    it('provides localized renameCollectionTitle key across all 4 locales and binds it in GridView', () => {
        expect(en.localMusic.renameCollectionTitle).toBeTruthy();
        expect(zhCN.localMusic.renameCollectionTitle).toBeTruthy();
        expect(indonesian.localMusic.renameCollectionTitle).toBeTruthy();
        expect(viLocale.localMusic.renameCollectionTitle).toBeTruthy();

        const gridViewSrc = readRepoFile('src/library/suites/grid/collection/GridView.tsx');
        expect(gridViewSrc).toContain("aria-label={t('localMusic.renameCollectionTitle')}");
    });

    it('exposes role="switch", aria-checked, aria-labelledby, and hides visual-only dot/state text in FoliumParamFields', async () => {
        const onChange = vi.fn();
        await render(React.createElement(FoliumParamFields, {
            params: [
                { key: 'glow', type: 'boolean', label: { en: 'Glow Effect', 'zh-CN': '辉光效果' }, defaultValue: false },
            ],
            values: { glow: true },
            token: PARAM_TOKEN,
            onChange,
        }));

        const sw = document.querySelector<HTMLButtonElement>('button[role="switch"]');
        expect(sw).not.toBeNull();
        expect(sw?.getAttribute('aria-checked')).toBe('true');
        const labelId = sw?.getAttribute('aria-labelledby');
        expect(labelId).toBeTruthy();
        expect(document.getElementById(labelId!)?.textContent).toBe('Glow Effect');
        expect(sw?.closest('label')).toBeNull();

        const hiddenSpans = sw?.querySelectorAll('span[aria-hidden="true"]');
        expect(hiddenSpans?.length).toBe(2);

        await act(async () => {
            sw!.click();
        });
        expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ key: 'glow' }), false);
    });
});

describe('Target size (24x24px) & non-nested filter field contracts (WCAG 2.5.8)', () => {
    it('labels ConsoleLogPanel search input and sets min-h-[24px] on log row buttons', async () => {
        recordMainProcessLines([{ at: Date.now(), level: 'info', text: '[Test] sample log line' }]);
        await render(React.createElement(ConsoleLogPanel, { isDaylight: false }));

        const searchInput = document.querySelector<HTMLInputElement>('input[type="search"]');
        expect(searchInput).not.toBeNull();
        expect(searchInput?.id).toBeTruthy();
        const searchLabel = document.querySelector<HTMLLabelElement>(`label[for="${searchInput!.id}"]`);
        expect(searchLabel).not.toBeNull();
        expect(searchLabel?.textContent?.trim()).toBe("Search this session's log");

        const logRow = document.querySelector<HTMLButtonElement>('button[aria-pressed]');
        expect(logRow).not.toBeNull();
        expect(logRow?.className).toContain('min-h-[24px]');
        expect(logRow?.className).toContain('py-1');
    });

    it('renders BravaisSeamFilterField outer wrapper as non-interactive div and keeps 24px clear button', async () => {
        await render(React.createElement(BravaisSeamFilterField, {
            variant: 'home',
            filter: {
                query: 'jazz',
                placeholder: 'Filter current view',
                clearLabel: 'Clear filter',
                matchLabel: '3 matches',
                setQuery: () => {},
            },
        }));

        const filterLine = document.querySelector('.bravais-seam-filter-line');
        expect(filterLine?.tagName).toBe('DIV');
        const clearBtn = document.querySelector<HTMLButtonElement>('.bravais-seam-filter-clear');
        expect(clearBtn).not.toBeNull();
        expect(clearBtn?.closest('label')).toBeNull();

        const collectionCss = readRepoFile('src/library/suites/bravais/bravaisCollection.css');
        expect(collectionCss).not.toMatch(/\.bravais-seam-filter-field\.is-home\s+\.bravais-seam-filter-clear\s*\{[^}]*width:\s*20px;/s);
    });

    it('enforces 24x24px target sizes in bravaisHome.css, scratchpad/comments.css, and DevLibraryRendererSwitch', async () => {
        const homeCss = readRepoFile('src/library/suites/bravais/bravaisHome.css');
        expect(homeCss).toMatch(/\.bravais-search-history-remove\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*min-width:\s*24px;[^}]*min-height:\s*24px;/s);

        const commentsCss = readRepoFile('src/components/app/scratchpad/comments.css');
        expect(commentsCss).toMatch(/\.scratchpad-comments-tag\s+button\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/s);

        await render(React.createElement(DevLibraryRendererSwitch, { sessionKey: 'test-session' }));
        const switchButtons = document.querySelectorAll<HTMLButtonElement>('[data-testid="dev-library-renderer-switch"] button');
        expect(switchButtons.length).toBeGreaterThan(0);
        for (const button of Array.from(switchButtons)) {
            expect(button.className).toContain('min-h-[24px]');
        }
    });
});

describe('Focus rings & remote sheet unselected tab contrast (WCAG 2.4.7, 1.4.11, 1.4.3)', () => {
    it('restores visible focus rings in PlatformColumn, scratchpad/comments.css, and RemoteQueue.css', () => {
        const platformColSrc = readRepoFile('src/components/login/window/PlatformColumn.tsx');
        expect(platformColSrc).not.toMatch(/role="listbox"[\s\S]{0,400}outline-none/);

        const commentsCss = readRepoFile('src/components/app/scratchpad/comments.css');
        expect(commentsCss).not.toMatch(/\.scratchpad-comments-tag-input\s*\{[^}]*outline:\s*none;/s);
        expect(commentsCss).not.toMatch(/\.scratchpad-comment-edit,\s*\.scratchpad-composer-input\s*\{[^}]*outline:\s*none;/s);
        expect(commentsCss).toContain('.scratchpad-comments-tag-input:focus-visible { outline: 2px solid var(--scratchpad-mark-wall); outline-offset: 1px; }');
        expect(commentsCss).toMatch(/\.scratchpad-comment-edit:focus-visible,\s*\.scratchpad-composer-input:focus-visible\s*\{\s*outline:\s*2px solid var\(--scratchpad-mark-wall\);\s*outline-offset:\s*1px;\s*\}/);

        const queueCss = readRepoFile('src/components/remote/RemoteQueue.css');
        expect(queueCss).toMatch(/\.remote-queue-search:has\(input:focus-visible\)\s*\{[^}]*box-shadow:\s*inset 0 0 0 1\.5px rgba\(var\(--remote-ink\),\s*0\.7\);/s);
        expect(queueCss).toMatch(/@supports\s+not\s+selector\(:has\(\*\)\)\s*\{\s*\.remote-queue-search:focus-within\s*\{[^}]*box-shadow:\s*inset 0 0 0 1\.5px rgba\(var\(--remote-ink\),\s*0\.7\);/s);
    });

    it('meets WCAG 2.2 AA (>= 4.5:1) contrast for unselected .remote-sheet__tab across all 10 theme/background combinations', () => {
        const sheetCss = readRepoFile('src/components/remote/RemoteSheet.css');
        const remoteCss = readRepoFile('src/components/remote/remote.css');

        const tabAlphaMatch = sheetCss.match(/\.remote-sheet__tab\s*\{[^}]*color:\s*rgba\(var\(--remote-ink\),\s*([0-9.]+)\);/s);
        const hoverAlphaMatch = sheetCss.match(/\.remote-sheet__tab:hover:not\(:disabled\)\s*\{[^}]*color:\s*rgba\(var\(--remote-ink\),\s*([0-9.]+)\);/s);
        const shadeTopMatch = remoteCss.match(/\.remote-wash-shade\s*\{[^}]*rgba\(9,\s*9,\s*13,\s*([0-9.]+)\)\s*0%/s);

        expect(tabAlphaMatch).not.toBeNull();
        expect(hoverAlphaMatch).not.toBeNull();
        expect(shadeTopMatch).not.toBeNull();

        const tabAlpha = Number(tabAlphaMatch![1]);
        const hoverAlpha = Number(hoverAlphaMatch![1]);
        const shadeTopAlpha = Number(shadeTopMatch![1]);

        expect(tabAlpha).toBeGreaterThanOrEqual(0.65);
        expect(hoverAlpha).toBeGreaterThan(tabAlpha);
        expect(shadeTopAlpha).toBeGreaterThanOrEqual(0.72);

        const white: [number, number, number] = [255, 255, 255];
        const darkInk: [number, number, number] = [17, 17, 22];
        const shadeColor: [number, number, number] = [9, 9, 13];
        const glassColor: [number, number, number] = [13, 13, 17];

        const backgrounds: { name: string; ink: [number, number, number]; bg: [number, number, number] }[] = [
            { name: 'default dark top (#18181c)', ink: white, bg: [0x18, 0x18, 0x1c] },
            { name: 'default dark bottom (#0f0f12)', ink: white, bg: [0x0f, 0x0f, 0x12] },
            { name: 'default light top (#fbfaf8)', ink: darkInk, bg: [0xfb, 0xfa, 0xf8] },
            { name: 'default light bottom (#f3f2ee)', ink: darkInk, bg: [0xf3, 0xf2, 0xee] },
            { name: 'cover dark album + top shade', ink: white, bg: blendOver(shadeColor, shadeTopAlpha, [0x0d, 0x0d, 0x10]) },
            { name: 'cover mid album + top shade', ink: white, bg: blendOver(shadeColor, shadeTopAlpha, [128, 128, 128]) },
            { name: 'cover pure white album + top shade', ink: white, bg: blendOver(shadeColor, shadeTopAlpha, [255, 255, 255]) },
            { name: 'transparent glass over black', ink: white, bg: blendOver(glassColor, 0.8, [0, 0, 0]) },
            { name: 'transparent glass over mid gray', ink: white, bg: blendOver(glassColor, 0.8, [128, 128, 128]) },
            { name: 'transparent glass over white', ink: white, bg: blendOver(glassColor, 0.8, [255, 255, 255]) },
        ];

        for (const item of backgrounds) {
            const fg = blendOver(item.ink, tabAlpha, item.bg);
            const ratio = contrastRatio(fg, item.bg);
            expect(ratio, `${item.name} contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
    });
});

describe('Composite ARIA list & menu structures (WCAG 4.1.2, 1.3.1)', () => {
    it('does not render an empty role="listbox" in BravaisSeamFormView when playlists is empty', async () => {
        await render(React.createElement(BravaisSeamFormView, {
            form: {
                formId: 'pick-empty',
                state: { kind: 'pick-playlist', scope: { kind: 'collection' }, creating: false, error: null },
                labels: {
                    title: 'Add to playlist',
                    submit: 'Add',
                    cancel: 'Cancel',
                    empty: 'No writable playlists',
                },
                playlists: [],
                pending: false,
                onSubmit: () => {},
                onCancel: () => {},
            },
        }));

        expect(document.querySelector('[role="listbox"]')).toBeNull();
        const emptyMsg = document.querySelector<HTMLParagraphElement>('.bravais-form-message');
        expect(emptyMsg).not.toBeNull();
        expect(emptyMsg?.textContent).toBe('No writable playlists');
        expect(emptyMsg?.closest('[role="listbox"]')).toBeNull();

        // When playlists are populated, renders a valid role="listbox" containing only role="option" children.
        await render(React.createElement(BravaisSeamFormView, {
            form: {
                formId: 'pick-populated',
                state: { kind: 'pick-playlist', scope: { kind: 'collection' }, creating: false, error: null },
                labels: {
                    title: 'Add to playlist',
                    submit: 'Add',
                    cancel: 'Cancel',
                    empty: 'No writable playlists',
                },
                playlists: [
                    { id: 'pl-1', name: 'Favorites' },
                    { id: 'pl-2', name: 'Late Night' },
                ],
                pending: false,
                onSubmit: () => {},
                onCancel: () => {},
            },
        }));

        const listbox = document.querySelector<HTMLElement>('[role="listbox"]');
        expect(listbox).not.toBeNull();
        const options = Array.from(listbox!.querySelectorAll<HTMLElement>('[role="option"]'));
        expect(options).toHaveLength(2);
        expect(listbox!.querySelector('.bravais-form-message')).toBeNull();
    });

    it('renders Menu notes outside role="menu" as a sibling linked via aria-describedby', async () => {
        const MenuHarness: React.FC = () => {
            const anchorRef = React.useRef<HTMLButtonElement>(null);
            return React.createElement(
                'div',
                { className: 'st-window relative' },
                React.createElement('button', { ref: anchorRef, type: 'button' }, 'Open menu'),
                React.createElement(Menu, {
                    anchorRef,
                    open: true,
                    onClose: () => {},
                    label: 'Audio quality',
                    items: [
                        { id: 'std', label: 'Standard', chosen: false, onSelect: () => {} },
                        { id: 'lossless', label: 'Lossless', chosen: true, onSelect: () => {} },
                    ],
                    notes: ['Lossless uses more bandwidth.', 'Takes effect on next track.'],
                }),
            );
        };

        await render(React.createElement(MenuHarness));

        const menu = document.querySelector<HTMLElement>('[role="menu"]');
        expect(menu).not.toBeNull();
        expect(menu!.querySelector('p')).toBeNull();

        const menuChildren = Array.from(menu!.children);
        expect(menuChildren).toHaveLength(2);
        for (const child of menuChildren) {
            expect(child.getAttribute('role')).toBe('menuitemradio');
        }

        const describedBy = menu!.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        const notesEl = document.getElementById(describedBy!);
        expect(notesEl).not.toBeNull();
        expect(menu!.contains(notesEl!)).toBe(false);
        expect(notesEl!.parentElement).toBe(menu!.parentElement);
        expect(notesEl!.textContent).toContain('Lossless uses more bandwidth.');
    });
});
