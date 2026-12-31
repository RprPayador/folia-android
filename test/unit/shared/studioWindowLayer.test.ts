// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import StudioWindow from '../../../src/components/shared/StudioWindow';
import { ThemeParkHeaderActions, ThemeParkHeaderSlot } from '../../../src/components/modal/theme-park/ThemeParkHeader';
import { Tabs } from '../../../src/components/modal/settings/kit/Tabs';
import VisPlaygroundPreviewHotspots from '../../../src/components/visualizer/window/VisPlaygroundPreviewHotspots';
import type { Theme } from '../../../src/types';

// test/unit/shared/studioWindowLayer.test.ts
// The layer a work window draws over itself, and the keyboard: Escape closes the layer and not the
// window, also when the focus has fallen on the page's body, and when the layer goes the focus
// stays inside the window. Where this goes wrong nothing looks different; the next key does.

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // jsdom lays nothing out: every control counts as one that is on screen.
    HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});

describe('the layer over a work window', () => {
    let host: HTMLElement;
    let root: Root;
    /** The owner of the window: it closes the window on Escape, as the settings window does. */
    const ownerHeard = vi.fn();
    const onWindowKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') ownerHeard();
    };

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        ownerHeard.mockClear();
        window.addEventListener('keydown', onWindowKey);
    });

    afterEach(async () => {
        window.removeEventListener('keydown', onWindowKey);
        await act(async () => root.unmount());
        host.remove();
    });

    const draw = (parts: { over?: React.ReactNode; onOverClose?: () => void; column?: React.ReactNode }) => act(async () => {
        root.render(React.createElement(StudioWindow, {
            title: 'A window',
            onBack: () => {},
            backLabel: 'Back',
            stage: React.createElement('div'),
            over: parts.over,
            onOverClose: parts.onOverClose,
            isDaylight: false,
            children: parts.column ?? React.createElement('button', { id: 'opener' }, 'open'),
        }));
    });
    const layer = React.createElement('div', null, React.createElement('button', { id: 'in-layer' }, 'a font'));
    const press = (target: EventTarget, key: string) => act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    const frame = () => host.querySelector<HTMLElement>('[role="dialog"]');

    it('closes on Escape with the focus inside it, and the owner does not hear of the press', async () => {
        const onOverClose = vi.fn();
        await draw({ over: layer, onOverClose });
        const inLayer = host.querySelector<HTMLElement>('#in-layer');
        expect(document.activeElement).toBe(inLayer);
        await press(inLayer!, 'Escape');
        expect(onOverClose).toHaveBeenCalledTimes(1);
        expect(ownerHeard).not.toHaveBeenCalled();
    });

    it('closes on Escape with the focus on the body too', async () => {
        const onOverClose = vi.fn();
        await draw({ over: layer, onOverClose });
        (document.activeElement as HTMLElement).blur();
        expect(document.activeElement).toBe(document.body);
        await press(document.body, 'Escape');
        expect(onOverClose).toHaveBeenCalledTimes(1);
        expect(ownerHeard).not.toHaveBeenCalled();
    });

    it('leaves Escape to the owner when no layer is open, and to a dialog opened over the window', async () => {
        const onOverClose = vi.fn();
        await draw({ onOverClose });
        await press(document.body, 'Escape');
        expect(ownerHeard).toHaveBeenCalledTimes(1);

        await draw({ over: layer, onOverClose });
        const dialog = document.createElement('button');
        document.body.appendChild(dialog);
        await press(dialog, 'Escape');
        dialog.remove();
        expect(onOverClose).not.toHaveBeenCalled();
        expect(ownerHeard).toHaveBeenCalledTimes(2);
    });

    it('gives the focus back to what opened it, and to the window\'s frame when that is gone', async () => {
        await draw({});
        const opener = host.querySelector<HTMLElement>('#opener')!;
        opener.focus();
        await draw({ over: layer, onOverClose: () => {} });
        expect(document.activeElement).toBe(host.querySelector('#in-layer'));
        await draw({});
        expect(document.activeElement).toBe(opener);

        // The control that opened the layer is taken away while the layer is open.
        await draw({ over: layer, onOverClose: () => {} });
        await draw({ over: layer, onOverClose: () => {}, column: React.createElement('span') });
        await draw({ column: React.createElement('span') });
        expect(document.activeElement).toBe(frame());
    });
});

describe('Android StudioWindow responsive header, preview clearance, hotspots, and Tabs overflow fade', () => {
    let host: HTMLElement;
    let root: Root;

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
        delete (window as Window & { Capacitor?: unknown }).Capacitor;
        vi.restoreAllMocks();
    });

    it('allows StudioWindow Android narrow header actions to wrap without shrink-0 and renders ThemeParkHeader Segmented with nowrap', async () => {
        await act(async () => {
            root.render(React.createElement(StudioWindow, {
                title: 'Theme Park',
                onBack: () => {},
                backLabel: 'Back',
                isDaylight: false,
                slot: React.createElement(ThemeParkHeaderSlot, {
                    target: 'custom',
                    targetHint: 'Editing custom theme',
                    onTargetChange: () => {},
                }),
                actions: React.createElement(ThemeParkHeaderActions, {
                    target: 'custom',
                    canSave: true,
                    onReset: () => {},
                    onSave: () => {},
                }),
                children: React.createElement('div'),
            }));
        });

        const header = host.querySelector('header');
        expect(header).not.toBeNull();
        const segmented = header?.querySelector<HTMLElement>('.st-segmented');
        expect(segmented).not.toBeNull();
        expect(segmented?.className).toContain('flex-nowrap');
        expect(segmented?.className).not.toContain('flex-wrap');

        const actionsContainer = header?.lastElementChild as HTMLElement | null;
        expect(actionsContainer).not.toBeNull();
        expect(actionsContainer?.className).toContain('shrink-0');
        expect(actionsContainer?.className).toContain('flex-nowrap');
    });

    it('gives ThemeParkPreview Android dynamic title clearance without hardcoded right-[220px] and VisPlayground Android 44px pause button and >=44px hotspots', async () => {
        const previewSource = readFileSync(resolve(process.cwd(), 'src/components/modal/theme-park/ThemeParkPreview.tsx'), 'utf8');
        expect(previewSource).not.toContain('right-[220px]');
        expect(previewSource).toContain('flex items-start justify-between gap-2');
        expect(previewSource).toContain('right-16');

        const visSource = readFileSync(resolve(process.cwd(), 'src/components/visualizer/window/VisPlayground.tsx'), 'utf8');
        expect(visSource).toContain("isAndroidRuntime() ? 'h-11 w-11' : 'h-8 w-8'");
        expect(visSource).toContain('st-icon-btn');

        const theme: Theme = {
            name: 'Test',
            description: 'Test',
            primaryColor: '#ffffff',
            secondaryColor: '#a1a1aa',
            accentColor: '#3b82f6',
            backgroundColor: '#09090b',
            fontStyle: 'sans',
            animationIntensity: 'normal',
        };
        await act(async () => {
            root.render(React.createElement(VisPlaygroundPreviewHotspots, {
                activeSection: 'visualizer',
                onSectionChange: () => {},
                theme,
                labels: { background: 'Background', visualizer: 'Lyrics', subtitle: 'Subtitle' },
            }));
        });

        const buttons = Array.from(host.querySelectorAll('button'));
        expect(buttons.length).toBe(3);
        for (const button of buttons) {
            expect(button.className).toContain('min-h-[44px]');
            expect(button.className).not.toContain('rounded-[24px]');
            expect(button.className).not.toContain(' border ');
            const badge = button.querySelector<HTMLSpanElement>('[data-hotspot-badge]');
            expect(badge).not.toBeNull();
            expect(badge?.className).toContain('whitespace-nowrap');
            expect(badge?.className).toContain('truncate');
        }
    });

    it('updates Tabs overflow fade masks dynamically on scroll and resize', async () => {
        let resizeCb: ResizeObserverCallback | null = null;
        class MockResizeObserver {
            constructor(cb: ResizeObserverCallback) {
                resizeCb = cb;
            }
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);

        await act(async () => {
            root.render(React.createElement(Tabs, {
                tabs: [
                    { id: 'common', label: 'Common' },
                    { id: 'background', label: 'Background' },
                    { id: 'visualizer', label: 'Lyrics' },
                    { id: 'subtitle', label: 'Subtitle' },
                    { id: 'global', label: 'Global' },
                ],
                activeId: 'common',
                onSelect: () => {},
            }));
        });

        const strip = host.querySelector<HTMLElement>('.st-tabs-strip')!;
        expect(strip).not.toBeNull();

        let scrollLeft = 0;
        let clientWidth = 200;
        let scrollWidth = 360;
        Object.defineProperty(strip, 'scrollLeft', {
            get: () => scrollLeft,
            set: (value: number) => { scrollLeft = value; },
            configurable: true,
        });
        Object.defineProperty(strip, 'clientWidth', { get: () => clientWidth, configurable: true });
        Object.defineProperty(strip, 'scrollWidth', { get: () => scrollWidth, configurable: true });

        // Trigger resize -> right overflow visible, left hidden
        await act(async () => {
            resizeCb?.([], {} as ResizeObserver);
        });
        expect(strip.dataset.canScrollLeft).toBe('false');
        expect(strip.dataset.canScrollRight).toBe('true');
        expect(host.querySelector('[data-tabs-fade="left"]')).toBeNull();
        const rightFade = host.querySelector<HTMLElement>('[data-tabs-fade="right"]');
        expect(rightFade).not.toBeNull();
        expect(rightFade?.className).toContain('w-10');
        expect(rightFade?.className).toContain('md:w-7');
        expect(rightFade?.className).toContain('via-[var(--st-win)]/80');

        // Scroll to middle -> both left and right fades visible
        scrollLeft = 60;
        await act(async () => {
            strip.dispatchEvent(new Event('scroll'));
        });
        expect(strip.dataset.canScrollLeft).toBe('true');
        expect(strip.dataset.canScrollRight).toBe('true');
        const leftFade = host.querySelector<HTMLElement>('[data-tabs-fade="left"]');
        expect(leftFade).not.toBeNull();
        expect(leftFade?.className).toContain('w-8');
        expect(leftFade?.className).toContain('md:w-6');
        expect(host.querySelector('[data-tabs-fade="right"]')).not.toBeNull();

        // Scroll to end -> only left fade visible
        scrollLeft = 160;
        await act(async () => {
            strip.dispatchEvent(new Event('scroll'));
        });
        expect(strip.dataset.canScrollLeft).toBe('true');
        expect(strip.dataset.canScrollRight).toBe('false');
        expect(host.querySelector('[data-tabs-fade="left"]')).not.toBeNull();
        expect(host.querySelector('[data-tabs-fade="right"]')).toBeNull();

        // Expand container -> no overflow, both fades hidden
        scrollLeft = 0;
        clientWidth = 400;
        scrollWidth = 360;
        await act(async () => {
            resizeCb?.([], {} as ResizeObserver);
        });
        expect(strip.dataset.canScrollLeft).toBe('false');
        expect(strip.dataset.canScrollRight).toBe('false');
        expect(host.querySelector('[data-tabs-fade="left"]')).toBeNull();
        expect(host.querySelector('[data-tabs-fade="right"]')).toBeNull();
    });

    it('supports compact density on Tabs without changing default density and centers active overflowing tabs', async () => {
        const tabs = [
            { id: 'visualizer', label: 'Style' },
            { id: 'background', label: 'Background' },
            { id: 'common', label: 'General' },
            { id: 'subtitle', label: 'Subtitle' },
            { id: 'global', label: 'Global' },
        ];

        await act(async () => {
            root.render(React.createElement(Tabs, {
                tabs,
                activeId: 'visualizer',
                onSelect: () => {},
                action: React.createElement('button', { type: 'button' }, 'Default'),
            }));
        });

        const defaultStrip = host.querySelector<HTMLElement>('.st-tabs-strip')!;
        const defaultAction = host.querySelector<HTMLElement>('.st-tabs-action')!;
        expect(defaultStrip.dataset.density).toBe('default');
        expect(defaultStrip.className).toContain('gap-3');
        expect(defaultStrip.className).toContain('md:gap-[22px]');
        expect(defaultAction.className).toContain('pl-3');

        await act(async () => {
            root.render(React.createElement(Tabs, {
                tabs,
                activeId: 'visualizer',
                onSelect: () => {},
                density: 'compact',
                action: React.createElement('button', { type: 'button' }, 'Default'),
            }));
        });

        const compactStrip = host.querySelector<HTMLElement>('.st-tabs-strip')!;
        const compactAction = host.querySelector<HTMLElement>('.st-tabs-action')!;
        expect(compactStrip.dataset.density).toBe('compact');
        expect(compactStrip.className).toContain('gap-1.5');
        expect(compactAction.className).toContain('pl-2');

        // Simulate overflow and switch activeId to trailing tab -> strip scrolls to center it within bounds.
        let scrollLeft = 0;
        Object.defineProperty(compactStrip, 'scrollLeft', {
            get: () => scrollLeft,
            set: (value: number) => { scrollLeft = value; },
            configurable: true,
        });
        Object.defineProperty(compactStrip, 'clientWidth', { get: () => 220, configurable: true });
        Object.defineProperty(compactStrip, 'scrollWidth', { get: () => 360, configurable: true });
        const buttons = Array.from(compactStrip.querySelectorAll<HTMLButtonElement>('.st-tab-btn'));
        Object.defineProperty(buttons[4], 'offsetLeft', { get: () => 300, configurable: true });
        Object.defineProperty(buttons[4], 'offsetWidth', { get: () => 56, configurable: true });

        await act(async () => {
            root.render(React.createElement(Tabs, {
                tabs,
                activeId: 'global',
                onSelect: () => {},
                density: 'compact',
                action: React.createElement('button', { type: 'button' }, 'Default'),
            }));
        });

        expect(scrollLeft).toBe(140);
    });
});
