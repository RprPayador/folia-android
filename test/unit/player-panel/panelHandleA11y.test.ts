// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PanelHandle from '../../../src/components/panelTab/shell/PanelHandle';
import PanelShell from '../../../src/components/panelTab/shell/PanelShell';
import en from '../../../src/i18n/locales/en';
import zhCN from '../../../src/i18n/locales/zh-CN';
import indonesian from '../../../src/i18n/locales/in';
import viLocale from '../../../src/i18n/locales/vi';
import type { Theme } from '../../../src/types';

// test/unit/player-panel/panelHandleA11y.test.ts
// Verifies PanelHandle accessible name, aria-expanded, aria-controls pairing with PanelShell, and 4-locale i18n keys.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    const createMotionTag = (tag: 'div' | 'aside') => React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement> & {
        initial?: unknown;
        animate?: unknown;
        exit?: unknown;
        transition?: unknown;
        onUpdate?: unknown;
    }>(({ children, initial: _i, animate: _a, exit: _e, transition: _t, onUpdate: _u, style, ...rest }, ref) => {
        const resolvedStyle: Record<string, unknown> = {};
        if (style && typeof style === 'object') {
            for (const [k, v] of Object.entries(style as Record<string, unknown>)) {
                resolvedStyle[k] = v && typeof v === 'object' && 'get' in v && typeof (v as { get?: unknown }).get === 'function'
                    ? (v as { get: () => unknown }).get()
                    : v;
            }
        }
        return React.createElement(tag, { ...rest, style: resolvedStyle, ref }, children);
    });
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            div: createMotionTag('div'),
            aside: createMotionTag('aside'),
        },
    };
});

class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const sampleTheme: Theme = {
    name: 'test',
    backgroundColor: '#08080a',
    primaryColor: '#ffffff',
    accentColor: '#ff5500',
    secondaryColor: '#999999',
    fontStyle: 'sans',
    animationIntensity: 'calm',
};

describe('PanelHandle & PanelShell accessibility', () => {
    let container: HTMLDivElement;
    let root: Root;
    let originalScrollTo: typeof HTMLElement.prototype.scrollTo | undefined;

    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
        originalScrollTo = HTMLElement.prototype.scrollTo;
        HTMLElement.prototype.scrollTo = vi.fn();
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            value: vi.fn().mockReturnValue({
                matches: false,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            }),
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        if (originalScrollTo) {
            HTMLElement.prototype.scrollTo = originalScrollTo;
        } else {
            Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
        }
        vi.unstubAllGlobals();
    });

    it('exposes dynamic aria-label, title, aria-expanded, decorative icon aria-hidden, and preserves focus ring', async () => {
        const onToggle = vi.fn();

        await act(async () => {
            root.render(React.createElement(PanelHandle, {
                isOpen: false,
                onToggle,
                theme: sampleTheme,
                isDaylight: false,
                showOpenPanelCloseButton: true,
                isPanelGuideHotspotActive: false,
                hideToggleButton: false,
                isCommandPaletteOpen: false,
            }));
        });

        const button = container.querySelector<HTMLButtonElement>('[data-testid="panel-toggle"] button');
        expect(button).not.toBeNull();
        expect(button?.getAttribute('aria-label')).toBe('a11y.openPlayerPanel');
        expect(button?.getAttribute('title')).toBe('a11y.openPlayerPanel');
        expect(button?.getAttribute('aria-expanded')).toBe('false');
        expect(button?.getAttribute('aria-controls')).toBeNull();
        expect(button?.className).not.toContain('outline-none');
        const closedIcons = container.querySelectorAll('[data-testid="panel-toggle"] svg');
        expect(closedIcons.length).toBeGreaterThan(0);
        closedIcons.forEach((svg) => {
            expect(svg.getAttribute('aria-hidden')).toBe('true');
        });

        await act(async () => {
            root.render(React.createElement(PanelHandle, {
                isOpen: true,
                onToggle,
                theme: sampleTheme,
                isDaylight: false,
                showOpenPanelCloseButton: true,
                isPanelGuideHotspotActive: false,
                hideToggleButton: false,
                isCommandPaletteOpen: false,
                ariaControls: 'panel-surface-1',
            }));
        });

        const openButton = container.querySelector<HTMLButtonElement>('[data-testid="panel-toggle"] button');
        expect(openButton?.getAttribute('aria-label')).toBe('a11y.closePlayerPanel');
        expect(openButton?.getAttribute('title')).toBe('a11y.closePlayerPanel');
        expect(openButton?.getAttribute('aria-expanded')).toBe('true');
        expect(openButton?.getAttribute('aria-controls')).toBe('panel-surface-1');
        const openSvg = openButton?.querySelector('svg');
        expect(openSvg?.getAttribute('aria-hidden')).toBe('true');
    });

    it('pairs PanelHandle aria-controls with PanelShell surfaceId when open', async () => {
        const surfaceId = 'player-panel-surface-test';

        await act(async () => {
            root.render(React.createElement(PanelShell, {
                isOpen: true,
                hasHandle: true,
                isCover: false,
                tabKey: 'controls',
                surfaceId,
                theme: sampleTheme,
                isDaylight: false,
                header: React.createElement('div', null, 'header'),
                dock: React.createElement('div', null, 'dock'),
                handle: React.createElement(PanelHandle, {
                    isOpen: true,
                    onToggle: vi.fn(),
                    theme: sampleTheme,
                    isDaylight: false,
                    showOpenPanelCloseButton: true,
                    isPanelGuideHotspotActive: false,
                    hideToggleButton: false,
                    isCommandPaletteOpen: false,
                    ariaControls: surfaceId,
                }),
                children: React.createElement('div', null, 'body'),
            }));
        });

        const surface = container.querySelector<HTMLElement>('[data-testid="unified-panel-surface"]');
        const button = container.querySelector<HTMLButtonElement>('[data-testid="panel-toggle"] button');
        expect(surface).not.toBeNull();
        expect(surface?.id).toBe(surfaceId);
        expect(button?.getAttribute('aria-controls')).toBe(surfaceId);
    });

    it('defines openPlayerPanel and closePlayerPanel across all four locale files', () => {
        const locales = [en, zhCN, indonesian, viLocale];
        for (const locale of locales) {
            expect(locale.a11y.openPlayerPanel.trim().length).toBeGreaterThan(0);
            expect(locale.a11y.closePlayerPanel.trim().length).toBeGreaterThan(0);
            expect(locale.a11y.openPlayerPanel).not.toBe(locale.a11y.closePlayerPanel);
        }
    });
});
