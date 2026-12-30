// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Plus } from 'lucide-react';
import { motionValue } from 'framer-motion';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Button, ColorPicker, Row, Segmented, Tabs, Toggle } from '../../../src/components/modal/settings/kit';
import GlobalLyricOffsetModal from '../../../src/components/modal/settings/GlobalLyricOffsetModal';
import ImportConfirmDialog from '../../../src/components/modal/settings/ImportConfirmDialog';
import PlayerControlLayoutEditor from '../../../src/components/modal/settings/pages/player/PlayerControlLayoutEditor';
import SettingsSearchField from '../../../src/components/modal/settings/navigation/SettingsSearchField';
import Sheet, { SheetButton } from '../../../src/components/shared/Sheet';
import StudioWindow from '../../../src/components/shared/StudioWindow';
import AndroidCookieLoginDialog from '../../../src/components/android/AndroidCookieLoginDialog';
import { StatusToast } from '../../../src/components/app/dialogs/StatusToast';

// test/unit/android/androidSettingsAndToast.test.ts
// Verifies Android 44px settings touch-target markup, compact landscape Sheet/StudioWindow
// adaptations, bottom-avoiding StatusToast CSS & animation contracts, silent AI fallback,
// and AndroidCookieLoginDialog portal layering.

const read = (relativePath: string): string => readFileSync(path.resolve(__dirname, '../../..', relativePath), 'utf8');

let host: HTMLElement | null = null;
let root: Root | null = null;

const setAndroidRuntime = (enabled: boolean) => {
    const win = window as Window & { Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string } };
    if (enabled) {
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        document.documentElement.setAttribute('data-android-app', 'true');
    } else {
        delete win.Capacitor;
        document.documentElement.removeAttribute('data-android-app');
    }
};

const stubMatchMedia = (matcher: (query: string) => boolean) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: matcher(query),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
    }));
};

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
    HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});

afterEach(async () => {
    await act(async () => {
        root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    setAndroidRuntime(false);
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('Android settings 44px touch-target markup and CSS contracts', () => {
    it('adds semantic classes on Row info button, Toggle, Tabs, and Button without breaking desktop classes', async () => {
        setAndroidRuntime(false);
        await render(
            React.createElement(
                'div',
                { className: 'st-window' },
                React.createElement(
                    Row,
                    { label: 'Option', note: 'Longer details' },
                    React.createElement(Toggle, { checked: true, onChange: () => {} }),
                    React.createElement(Button, { onClick: () => {}, icon: Plus, tip: 'Add' }),
                    React.createElement(Button, { onClick: () => {} }, 'Action'),
                ),
                React.createElement(Tabs, {
                    contents: true,
                    tabs: [
                        { id: 'one', label: 'One' },
                        { id: 'two', label: 'Two' },
                    ],
                    activeId: 'one',
                    onSelect: () => {},
                    action: React.createElement('button', { type: 'button' }, 'Reset'),
                }),
            ),
        );

        expect(host?.querySelector('.st-info-btn')).not.toBeNull();
        const rowLabelCol = host?.querySelector<HTMLElement>('.st-row-label');
        expect(rowLabelCol?.dataset.hasNote).toBe('true');
        const titleLine = rowLabelCol?.firstElementChild as HTMLElement | null;
        expect(titleLine?.className).not.toContain('flex ');
        const infoBtn = host?.querySelector<HTMLButtonElement>('.st-info-btn');
        expect(infoBtn?.className).toContain('inline-grid');
        expect(infoBtn?.className).toContain('align-middle');
        expect(infoBtn?.className).toContain('h-[18px]');
        expect(infoBtn?.className).toContain('w-[18px]');
        expect(infoBtn?.getAttribute('aria-expanded')).toBe('false');
        const toggle = host?.querySelector<HTMLButtonElement>('button[role="switch"]');
        expect(toggle?.className).toContain('st-toggle');
        expect(toggle?.querySelector('.st-toggle-track')).not.toBeNull();

        const buttons = host?.querySelectorAll('.st-btn');
        expect(buttons?.length).toBe(2);
        expect(host?.querySelectorAll('.st-icon-btn').length).toBe(1);

        expect(host?.querySelector('.st-tabs-strip')).not.toBeNull();
        expect(host?.querySelectorAll('.st-tab-btn').length).toBe(2);
        expect(host?.querySelector('.st-tabs-action')).not.toBeNull();
    });

    it('renders SettingsSearchField as a label with 44px input and 44px clear button on Android only', async () => {
        const onQueryChange = vi.fn();
        setAndroidRuntime(true);
        await render(
            React.createElement(SettingsSearchField, {
                query: 'theme',
                onQueryChange,
                onSubmitQuery: () => {},
            }),
        );

        const label = host?.querySelector('label');
        const input = host?.querySelector<HTMLInputElement>('input[type="search"]');
        const clearBtn = host?.querySelector<HTMLButtonElement>('button[type="button"]');
        expect(label).not.toBeNull();
        expect(label?.className).toContain('h-11');
        expect(input?.className).toContain('h-full');
        expect(clearBtn?.className).toContain('h-11');
        expect(clearBtn?.className).toContain('w-11');
        expect(clearBtn?.className).toContain('-mr-3');

        await act(async () => {
            clearBtn?.click();
        });
        expect(onQueryChange).toHaveBeenCalledWith('');

        // Desktop remains compact (h-8, no h-full/h-11 overrides).
        setAndroidRuntime(false);
        await render(
            React.createElement(SettingsSearchField, {
                query: 'theme',
                onQueryChange,
                onSubmitQuery: () => {},
            }),
        );
        expect(host?.querySelector('label')?.className).toContain('h-8');
        expect(host?.querySelector('input[type="search"]')?.className).not.toContain('h-full');
        expect(host?.querySelector('button[type="button"]')?.className).not.toContain('h-11');
    });

    it('keeps android.css touch-target and bottom-toast rules scoped to html[data-android-app="true"]', () => {
        const css = read('src/components/android/android.css');
        expect(css).not.toContain(":not([aria-label='Details'])");
        expect(css).not.toContain("html[data-android-stage='fullscreen'] .status-toast");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-row .st-row-label[data-has-note='true']");
        expect(css).toContain('padding-right: 13px;');
        expect(css).toContain("html[data-android-app='true'] .st-window .st-row .st-info-btn");
        expect(css).toContain('margin: -13px -13px -13px -7px;');
        expect(css).toContain("html[data-android-app='true'] .st-window .st-toggle");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-tab-btn");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-segmented-option");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-color-hue");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-swatch-grid");
        expect(css).toContain("html[data-android-app='true'] .st-window [data-control-remove]");
        expect(css).toContain(":not([role='switch']):not([role='checkbox'])");
        expect(css).toContain(':not([data-control-remove]):not([data-control-tile]):not([data-control-slot])');
        expect(css).toContain('min-width: 44px;');
        expect(css).toContain("html[data-android-app='true'] .status-toast-portal");
        expect(css).toContain("html[data-android-app='true'] .status-toast-button");
        expect(css).toContain('min-height: 44px;');
    });

    it('renders PlayerControlLayoutEditor with 44px tiles, 10px gap, overflow-x-auto, and decoupled remove dot on Android only', async () => {
        setAndroidRuntime(true);
        await render(React.createElement(PlayerControlLayoutEditor));

        const editor = host?.querySelector<HTMLElement>('[data-testid="player-control-layout-editor"]');
        expect(editor).not.toBeNull();
        const firstTile = editor?.querySelector<HTMLButtonElement>('[data-control-tile]');
        const firstSlot = editor?.querySelector<HTMLButtonElement>('[data-control-slot]');
        const firstRemove = editor?.querySelector<HTMLButtonElement>('[data-control-remove]');
        const tilesList = editor?.querySelector<HTMLElement>('[role="list"]');

        expect(firstTile?.style.width).toBe('44px');
        expect(firstTile?.style.height).toBe('44px');
        expect(firstSlot?.style.width).toBe('44px');
        expect(firstSlot?.style.height).toBe('44px');
        expect(tilesList?.style.gap).toBe('10px');
        expect(tilesList?.closest('.overflow-x-auto')).not.toBeNull();
        expect(firstRemove?.querySelector('.st-control-remove-dot')).not.toBeNull();
        expect(firstRemove?.className).toContain('h-4');
        expect(firstRemove?.className).toContain('w-4');

        // Desktop keeps compact 36px tiles and 4px gap without horizontal scroll wrapper.
        setAndroidRuntime(false);
        await render(React.createElement(PlayerControlLayoutEditor));
        const desktopTile = host?.querySelector<HTMLButtonElement>('[data-control-tile]');
        const desktopList = host?.querySelector<HTMLElement>('[role="list"]');
        expect(desktopTile?.style.width).toBe('36px');
        expect(desktopList?.style.gap).toBe('4px');
        expect(desktopList?.closest('.overflow-x-auto')).toBeNull();
    });

    it('adds semantic touch-target classes on Segmented and ColorPicker without breaking desktop classes', async () => {
        setAndroidRuntime(false);
        await render(
            React.createElement(
                'div',
                { className: 'st-window' },
                React.createElement(Segmented, {
                    value: 'a',
                    options: [
                        { value: 'a', label: 'Alpha' },
                        { value: 'b', label: 'Beta' },
                    ],
                    onChange: () => {},
                }),
                React.createElement(ColorPicker, {
                    value: '#3366ff',
                    onChange: () => {},
                    swatches: ['#3366ff', '#ff5500'],
                    swatchesLabel: 'Recommended',
                }),
            ),
        );

        expect(host?.querySelector('.st-segmented')).not.toBeNull();
        expect(host?.querySelectorAll('.st-segmented-option').length).toBe(2);
        expect(host?.querySelector('.st-color-hue .st-color-hue-track')).not.toBeNull();
        expect(host?.querySelector('.st-swatch-grid')).not.toBeNull();
        expect(host?.querySelectorAll('.st-swatch .st-swatch-dot').length).toBe(2);
    });

    it('decouples ImportConfirmDialog checkbox 44px touch target from 20px visual box on Android while keeping desktop compact', async () => {
        const plan = {
            groups: ['visualizer' as const],
            changes: [
                { group: 'visualizer' as const, key: 'visualizerOpacity', from: 0.5, to: 0.9 },
                { group: 'visualizer' as const, key: 'smartBeat', from: false, to: true },
            ],
            unchanged: [],
        };

        setAndroidRuntime(true);
        await render(React.createElement(ImportConfirmDialog, {
            isOpen: true,
            plan,
            isDaylight: false,
            onCancel: () => {},
            onConfirm: () => {},
        }));

        const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
        const checkboxes = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]') ?? []);
        expect(checkboxes.length).toBe(3);

        for (const checkbox of checkboxes) {
            expect(checkbox.className).toContain('h-11');
            expect(checkbox.className).toContain('w-11');
            expect(checkbox.className).toContain('-m-3');
            expect(checkbox.className).toContain('bg-transparent');
            const visualBox = checkbox.querySelector<HTMLSpanElement>('[data-checkbox-box="true"]');
            expect(visualBox).not.toBeNull();
            expect(visualBox?.className).toContain('h-5');
            expect(visualBox?.className).toContain('w-5');
            expect(visualBox?.className).toContain('rounded-md');
        }

        // Toggling one row switches group checkbox to mixed state.
        await act(async () => {
            checkboxes[1]?.click();
        });
        expect(checkboxes[1]?.getAttribute('aria-checked')).toBe('false');
        expect(checkboxes[0]?.getAttribute('aria-checked')).toBe('mixed');

        // Desktop keeps compact 20px outer button with the same inner 20px visual box.
        setAndroidRuntime(false);
        await render(React.createElement(ImportConfirmDialog, {
            isOpen: true,
            plan,
            isDaylight: false,
            onCancel: () => {},
            onConfirm: () => {},
        }));
        const desktopCheckboxes = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[role="checkbox"]'));
        expect(desktopCheckboxes.length).toBe(3);
        for (const checkbox of desktopCheckboxes) {
            expect(checkbox.className).toContain('h-5');
            expect(checkbox.className).toContain('w-5');
            expect(checkbox.className).not.toContain('h-11');
            expect(checkbox.querySelector('[data-checkbox-box="true"]')?.className).toContain('h-5 w-5');
        }
    });
});

describe('Android Sheet and StudioWindow compact landscape adaptations', () => {
    it('enlarges Sheet close button and SheetButton to 44px on Android and relaxes side min-height on short viewports', async () => {
        setAndroidRuntime(true);
        stubMatchMedia(query => query === '(max-height: 500px)');

        await render(
            React.createElement(
                Sheet,
                {
                    isOpen: true,
                    onClose: () => {},
                    size: 'side',
                    title: 'Compact Sheet',
                    footer: React.createElement(SheetButton, { variant: 'primary' }, 'Confirm'),
                    children: 'Body',
                },
            ),
        );

        const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
        const closeBtn = dialog?.querySelector<HTMLButtonElement>('header button');
        const confirmBtn = dialog?.querySelector<HTMLButtonElement>('footer button');
        expect(dialog?.className).toContain('min-h-0');
        expect(dialog?.className).not.toContain('min-h-[min(420px,100%)]');
        expect(closeBtn?.className).toContain('h-11');
        expect(closeBtn?.className).toContain('w-11');
        expect(confirmBtn?.className).toContain('min-h-11');

        // Desktop stays 32px (h-8).
        setAndroidRuntime(false);
        await render(
            React.createElement(
                Sheet,
                {
                    isOpen: true,
                    onClose: () => {},
                    size: 'side',
                    title: 'Desktop Sheet',
                    footer: React.createElement(SheetButton, { variant: 'primary' }, 'Confirm'),
                    children: 'Body',
                },
            ),
        );
        const desktopDialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
        expect(desktopDialog?.className).toContain('min-h-[min(420px,100%)]');
        expect(desktopDialog?.querySelector('header button')?.className).toContain('h-8');
        expect(desktopDialog?.querySelector('footer button')?.className).toContain('h-8');
    });

    it('switches StudioWindow to two-column compact landscape layout on 844x390 Android viewports', async () => {
        setAndroidRuntime(true);
        stubMatchMedia(query => query === '(min-width: 768px) and (max-height: 500px)');

        await render(
            React.createElement(StudioWindow, {
                title: 'Studio',
                onBack: () => {},
                backLabel: 'Back',
                stage: React.createElement('div', { 'data-testid': 'stage-preview' }, 'Preview'),
                isDaylight: false,
                children: React.createElement('div', null, 'Controls'),
            }),
        );

        const body = host?.querySelector<HTMLElement>('[data-android-compact-landscape="true"]');
        expect(body).not.toBeNull();
        expect(body?.className).toContain('grid');
        expect(body?.className).toContain('overflow-hidden');
    });

    it('renders GlobalLyricOffsetModal in compact landscape mode on Android short viewports while preserving midline contract', async () => {
        setAndroidRuntime(true);
        stubMatchMedia(query => query === '(max-height: 500px)');

        await render(
            React.createElement(GlobalLyricOffsetModal, {
                isOpen: true,
                isDaylight: false,
                lyrics: null,
                lyricCurrentTime: motionValue(0),
                onClose: () => {},
            }),
        );

        const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
        const compactRow = dialog?.querySelector<HTMLElement>('[data-compact-landscape="true"]');
        expect(compactRow).not.toBeNull();
        const infoColumn = compactRow?.children[1] as HTMLElement | undefined;
        expect(infoColumn?.className).toContain('min-w-[152px]');
        expect(infoColumn?.className).toContain('max-w-[46%]');
        expect(infoColumn?.className).not.toContain('w-[144px]');
        const hintEl = infoColumn?.children[1] as HTMLElement | undefined;
        expect(hintEl?.className).toContain('line-clamp-2');
        expect(hintEl?.className).toContain('break-words');
        expect(hintEl?.className).not.toContain('truncate');
        const ruler = dialog?.querySelector<HTMLElement>('[role="slider"]');
        expect(ruler?.className).toContain('h-[56px]');
        expect(ruler?.querySelector('div.pointer-events-none.absolute.left-1\\/2.top-0.h-10 > div.flex-1')).not.toBeNull();

        const stepLabels = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('.st-sheet-body button.st-btn') ?? [])
            .map(button => button.textContent?.trim() ?? '');
        expect(stepLabels).toContain('-50');
        expect(stepLabels).toContain('-10');
        expect(stepLabels).toContain('-1');
        expect(stepLabels).toContain('+1');
        expect(stepLabels).toContain('+10');
        expect(stepLabels).toContain('+50');
        expect(stepLabels.length).toBe(7);

        // Desktop stays in standard stacked layout (h-[68px] ruler, no compact landscape row).
        setAndroidRuntime(false);
        await render(
            React.createElement(GlobalLyricOffsetModal, {
                isOpen: true,
                isDaylight: false,
                lyrics: null,
                lyricCurrentTime: motionValue(0),
                onClose: () => {},
            }),
        );
        const desktopDialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
        expect(desktopDialog?.querySelector('[data-compact-landscape="true"]')).toBeNull();
        expect(desktopDialog?.querySelector('[data-narrow-stepper="true"]')).toBeNull();
        expect(desktopDialog?.querySelector<HTMLElement>('[role="slider"]')?.className).toContain('h-[68px]');
    });

    it('groups GlobalLyricOffsetModal steppers symmetrically into negative/positive pairs above centered reset on narrow portrait', async () => {
        setAndroidRuntime(true);
        stubMatchMedia(query => query === '(max-width: 420px)');

        await render(
            React.createElement(GlobalLyricOffsetModal, {
                isOpen: true,
                isDaylight: false,
                lyrics: null,
                lyricCurrentTime: motionValue(0),
                onClose: () => {},
            }),
        );

        const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
        expect(dialog?.querySelector('[data-compact-landscape="true"]')).toBeNull();
        const narrowStepper = dialog?.querySelector<HTMLElement>('[data-narrow-stepper="true"]');
        expect(narrowStepper).not.toBeNull();

        const negativeGroup = narrowStepper?.querySelector<HTMLElement>('[data-stepper-group="negative"]');
        const positiveGroup = narrowStepper?.querySelector<HTMLElement>('[data-stepper-group="positive"]');
        const resetGroup = narrowStepper?.querySelector<HTMLElement>('[data-stepper-group="reset"]');

        expect(negativeGroup?.className).toContain('flex-nowrap');
        expect(positiveGroup?.className).toContain('flex-nowrap');
        expect(Array.from(negativeGroup?.querySelectorAll('button.st-btn') ?? []).map(b => b.textContent?.trim()))
            .toEqual(['-50', '-10', '-1']);
        expect(Array.from(positiveGroup?.querySelectorAll('button.st-btn') ?? []).map(b => b.textContent?.trim()))
            .toEqual(['+1', '+10', '+50']);
        expect(resetGroup?.querySelectorAll('button.st-btn').length).toBe(1);
        expect(dialog?.querySelectorAll('.st-sheet-body button.st-btn').length).toBe(7);
    });
});

describe('Android bottom StatusToast, silent theme fallback, and Cookie login portal', () => {
    it('renders StatusToast with action buttons and portal class in AppDialogs', async () => {
        setAndroidRuntime(true);
        const onAction = vi.fn();
        await render(
            React.createElement(StatusToast, {
                toast: {
                    toastKey: 'k1',
                    type: 'info',
                    text: 'Updated',
                    isDaylight: false,
                    actionLabel: 'Undo',
                    onAction,
                },
            }),
        );

        const toast = host?.querySelector('.status-toast');
        const button = host?.querySelector<HTMLButtonElement>('.status-toast-button');
        expect(toast?.className).toContain('has-buttons');
        expect(button?.textContent).toBe('Undo');
        await act(async () => {
            button?.click();
        });
        expect(onAction).toHaveBeenCalledTimes(1);

        expect(read('src/components/app/dialogs/AppDialogs.tsx')).toContain('status-toast-portal');
        expect(read('src/components/app/dialogs/StatusToast.tsx')).toContain('const enterY = isAndroid ? 18 : -18;');
        expect(read('src/components/app/dialogs/StatusToast.tsx')).toContain('const exitY = isAndroid ? 10 : -10;');
    });

    it('silently falls back theme generation source on SettingsModal mount while keeping manual feedback', () => {
        const modal = read('src/components/modal/SettingsModal.tsx');
        const controller = read('src/hooks/useThemeController.ts');
        const appearance = read('src/components/modal/settings/pages/AppearancePage.tsx');

        expect(modal).toContain("onChangeThemeGenerationSource('cover', { silent: true })");
        expect(controller).toContain('options?: { silent?: boolean }');
        expect(controller).toContain('if (options?.silent)');
        expect(appearance).toContain('onChange={themeControls.onChangeThemeGenerationSource}');
    });

    it('portals AndroidCookieLoginDialog directly to document.body above the z-[210] toast layer', async () => {
        setAndroidRuntime(true);
        const account = {
            providers: {},
            saveCookie: vi.fn(),
        } as unknown as React.ComponentProps<typeof AndroidCookieLoginDialog>['account'];

        await render(
            React.createElement(AndroidCookieLoginDialog, {
                isOpen: true,
                providerId: 'netease',
                account,
                isDaylight: false,
                onClose: () => {},
            }),
        );

        expect(host?.querySelector('[data-testid="android-cookie-login-dialog"]')).toBeNull();
        const portalDialog = document.body.querySelector<HTMLElement>('[data-testid="android-cookie-login-dialog"]');
        expect(portalDialog).not.toBeNull();
        expect(portalDialog?.parentElement).toBe(document.body);
        expect(portalDialog?.className).toContain('z-[260]');
    });
});
