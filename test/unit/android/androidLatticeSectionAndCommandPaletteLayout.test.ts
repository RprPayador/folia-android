// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type * as FramerMotion from 'framer-motion';

// test/unit/android/androidLatticeSectionAndCommandPaletteLayout.test.ts
// Verifies Android safe-area and dvh layout contracts for Lattice explore wall section pill /
// dropdown list and CommandPalette (standard & capsule frames) without regressing desktop rules.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof ReactI18next>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN' },
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal<typeof FramerMotion>();
    const makeMock = (tag: 'div' | 'span') => React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(
        function MockMotion(props, ref) {
            const { children, ...rest } = props;
            const domProps: React.HTMLAttributes<HTMLElement> & Record<string, unknown> = {};
            for (const [key, value] of Object.entries(rest)) {
                if (
                    key === 'initial'
                    || key === 'animate'
                    || key === 'exit'
                    || key === 'transition'
                    || key === 'variants'
                    || key === 'custom'
                    || key === 'onAnimationComplete'
                ) {
                    continue;
                }
                domProps[key] = value;
            }
            return React.createElement(tag, { ...domProps, ref }, children);
        },
    );
    return {
        ...actual,
        useIsPresent: () => true,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            ...actual.motion,
            div: makeMock('div'),
            span: makeMock('span'),
        },
    };
});

import LatticeSectionFinder from '../../../src/components/app/lattice/LatticeSectionFinder';
import CommandPaletteCapsuleFrame from '../../../src/components/command-palette/CommandPaletteCapsuleFrame';
import PinnedCommandRow from '../../../src/components/command-palette/PinnedCommandRow';
import SleepTimerControl from '../../../src/components/command-palette/SleepTimerControl';
import { sleepTimerCommand } from '../../../src/components/command-palette/commands/sleepTimerCommand';
import { getCommandDescription } from '../../../src/components/command-palette/commandText';
import type { CommandPaletteCommand, CommandPaletteContext } from '../../../src/components/command-palette/types';
import type { Theme } from '../../../src/types';
import type { WallSection } from '../../../src/components/app/lattice/wallLayout';
import type { CapsuleFrame } from '../../../src/components/command-palette/capsuleFrame';

const androidCss = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
const commandPaletteSource = readFileSync(resolve(process.cwd(), 'src/components/command-palette/CommandPalette.tsx'), 'utf8');

const SAMPLE_SECTIONS: WallSection[] = [
    { key: 'sec-1', heading: '推荐歌单', kind: 'playlist', items: [], start: 0, count: 6 } as unknown as WallSection,
    { key: 'sec-2', heading: '新碟上架', kind: 'album', items: [], start: 6, count: 6 } as unknown as WallSection,
];

const SAMPLE_CAPSULE_FRAME: CapsuleFrame = {
    left: 24,
    width: 342,
    height: 56,
    bottomGap: 20,
    viewportWidth: 390,
    openPointer: null,
};

describe('Android Lattice section pill & dropdown safe-area / dvh layout contract', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeAll(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    });

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        document.documentElement.setAttribute('data-android-app', 'true');
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        host.remove();
        document.documentElement.removeAttribute('data-android-app');
    });

    it('restores selector specificity for .lattice-back.lattice-sections-pill with width auto and left past .lattice-refresh', () => {
        const refreshMatch = androidCss.match(
            /html\[data-android-app='true'\]\s+\.lattice-refresh\s*\{[^}]*left:\s*calc\(var\(--folia-safe-left\)\s*\+\s*(\d+)px\);/s,
        );
        expect(refreshMatch).not.toBeNull();
        const refreshLeft = Number(refreshMatch?.[1] ?? 0);
        const refreshRightEdge = refreshLeft + 48;

        const pillMatch = androidCss.match(
            /html\[data-android-app='true'\]\s+\.lattice-back\.lattice-sections-pill\s*\{([^}]*)\}/s,
        );
        expect(pillMatch).not.toBeNull();
        const pillRule = pillMatch?.[1] ?? '';

        const pillLeftMatch = pillRule.match(/left:\s*calc\(var\(--folia-safe-left,\s*0px\)\s*\+\s*(\d+)px\);/);
        expect(pillLeftMatch).not.toBeNull();
        expect(Number(pillLeftMatch?.[1] ?? 0)).toBeGreaterThan(refreshRightEdge);
        expect(pillRule).toContain('display: flex;');
        expect(pillRule).toContain('width: auto;');
        expect(pillRule).toContain('height: 48px;');
        expect(pillRule).toContain('--folia-safe-left');
        expect(pillRule).toContain('--folia-safe-right');
    });

    it('positions .lattice-sections-list below top buttons with --folia-safe-top and constrains max-height with dvh', () => {
        const listMatch = androidCss.match(
            /html\[data-android-app='true'\]\s+\.lattice-sections-list\s*\{([^}]*)\}/s,
        );
        expect(listMatch).not.toBeNull();
        const listRule = listMatch?.[1] ?? '';

        const topMatch = listRule.match(/top:\s*calc\(var\(--folia-safe-top,\s*0px\)\s*\+\s*(\d+)px\);/);
        expect(topMatch).not.toBeNull();
        // Top bar buttons occupy [safe-top + 14px, safe-top + 62px].
        expect(Number(topMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(72);
        expect(listRule).toContain('left: calc(var(--folia-safe-left, 0px) + 132px);');
        expect(listRule).toContain('max-height: min(62dvh, calc(100dvh - var(--folia-safe-top, 0px) - var(--folia-safe-bottom, 0px) - 88px), 520px);');
        expect(listRule).toContain('backdrop-filter: none;');

        expect(androidCss).toMatch(
            /@media\s*\(max-width:\s*640px\)\s*\{\s*html\[data-android-app='true'\]\s+\.lattice-sections-list\s*\{[^}]*left:\s*calc\(var\(--folia-safe-left,\s*0px\)\s*\+\s*16px\);[^}]*width:\s*calc\(100vw\s*-\s*var\(--folia-safe-left,\s*0px\)\s*-\s*var\(--folia-safe-right,\s*0px\)\s*-\s*32px\);/s,
        );
    });

    it('renders LatticeSectionFinder pill and opens dropdown menu with expected classes', async () => {
        await act(async () => {
            root.render(React.createElement(LatticeSectionFinder, {
                sections: SAMPLE_SECTIONS,
                current: 0,
                onChoose: vi.fn(),
            }));
        });

        const pill = host.querySelector<HTMLButtonElement>('button.lattice-back.lattice-sections-pill');
        expect(pill).not.toBeNull();
        expect(pill?.querySelector('.lattice-sections-name')?.textContent).toBe('1/2 · 推荐歌单');

        await act(async () => {
            pill?.click();
        });

        const list = host.querySelector<HTMLDivElement>('.lattice-sections-list');
        expect(list).not.toBeNull();
        expect(list?.querySelectorAll('button[role="menuitem"]')).toHaveLength(2);
    });
});

describe('Android CommandPalette standard & capsule safe-area / dvh layout contract', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeAll(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    });

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        document.documentElement.setAttribute('data-android-app', 'true');
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        host.remove();
        document.documentElement.removeAttribute('data-android-app');
    });

    it('marks standard CommandPalette overlay with data-palette-frame="standard" while keeping desktop Tailwind classes', () => {
        expect(commandPaletteSource).toContain('data-palette-frame="standard"');
        expect(commandPaletteSource).toContain('px-4 pt-[18vh]');
        expect(commandPaletteSource).toContain('h-[min(496px,50vh)]');
    });

    it('defines Android safe-area and dvh overrides for standard and capsule CommandPalette frames in android.css', () => {
        const standardFrameMatch = androidCss.match(
            /html\[data-android-app='true'\]\s+\[data-palette-frame='standard'\]\s*\{([^}]*)\}/s,
        );
        expect(standardFrameMatch).not.toBeNull();
        const standardFrameRule = standardFrameMatch?.[1] ?? '';
        expect(standardFrameRule).toContain('--folia-safe-top');
        expect(standardFrameRule).toContain('--folia-safe-right');
        expect(standardFrameRule).toContain('--folia-safe-bottom');
        expect(standardFrameRule).toContain('--folia-safe-left');
        expect(standardFrameRule).toContain('6dvh');

        const standardBodyMatch = androidCss.match(
            /html\[data-android-app='true'\]\s+\[data-palette-frame='standard'\]\s+\[data-testid='command-palette-body'\]\s*\{([^}]*)\}/s,
        );
        expect(standardBodyMatch).not.toBeNull();
        const standardBodyRule = standardBodyMatch?.[1] ?? '';
        expect(standardBodyRule).toContain('50dvh');
        expect(standardBodyRule).toContain('100dvh');
        expect(standardBodyRule).toContain('--folia-safe-top');
        expect(standardBodyRule).toContain('--folia-safe-bottom');

        const capsuleFrameMatch = androidCss.match(
            /html\[data-android-app='true'\]\s+\[data-palette-frame='capsule'\]\s*\{([^}]*)\}/s,
        );
        expect(capsuleFrameMatch).not.toBeNull();
        const capsuleFrameRule = capsuleFrameMatch?.[1] ?? '';
        expect(capsuleFrameRule).toContain('--folia-safe-top');
        expect(capsuleFrameRule).toContain('--folia-safe-right');
        expect(capsuleFrameRule).toContain('--folia-safe-bottom');
        expect(capsuleFrameRule).toContain('--folia-safe-left');
        expect(capsuleFrameRule).toContain('--capsule-bottom-gap');
    });

    it('renders CommandPaletteCapsuleFrame with safe-area padding classes and --capsule-bottom-gap variable', async () => {
        const dialogRef = React.createRef<HTMLDivElement>();
        await act(async () => {
            root.render(React.createElement(CommandPaletteCapsuleFrame, {
                frame: SAMPLE_CAPSULE_FRAME,
                exitFrame: SAMPLE_CAPSULE_FRAME,
                isOpen: true,
                hasClearBackdrop: false,
                backdropStyle: { backgroundColor: 'rgba(0,0,0,0.48)' },
                onClose: vi.fn(),
                pinnedRow: React.createElement('div', { 'data-testid': 'command-palette-pinned-row' }, 'Pinned'),
                panel: React.createElement('div', { 'data-testid': 'command-palette-panel' }, 'Panel'),
                onOpened: vi.fn(),
                dialogLabel: 'Command palette',
                dialogRef,
            }));
        });

        const overlay = host.querySelector<HTMLElement>('[data-palette-frame="capsule"]');
        expect(overlay).not.toBeNull();
        expect(overlay?.style.getPropertyValue('--capsule-bottom-gap')).toBe('20px');
        expect(overlay?.className).toContain('--folia-safe-top');
        expect(overlay?.className).toContain('--folia-safe-right');
        expect(overlay?.className).toContain('--folia-safe-bottom');
        expect(overlay?.className).toContain('--folia-safe-left');
    });

    it('defines WebView 110 rgba fallback surfaces, color-mix progressive enhancement, and >=44px touch rules in android.css', () => {
        expect(androidCss).toContain("html[data-android-app='true'] [data-folia-keyboard-window='true'] [data-testid='command-palette-panel'],");
        expect(androidCss).toContain('background-color: rgba(18, 18, 22, 0.97);');
        expect(androidCss).toContain('background-color: rgba(245, 243, 239, 0.98);');
        expect(androidCss).toContain("html[data-android-app='true'] [data-folia-keyboard-window='true'] [data-palette-action='clear-active'],");
        expect(androidCss).toContain("html[data-android-app='true'] [data-folia-keyboard-window='true'] [data-palette-action='back-to-search']");
        expect(androidCss).toContain('min-width: 44px;');
        expect(androidCss).toContain('min-height: 44px;');
        expect(androidCss).toContain('touch-action: manipulation;');
    });

    it('dynamically sizes PinnedCommandRow to 2 columns on Android when only 2 commands are pinned and preserves 3 slots on desktop', async () => {
        const mockTheme = {
            accentColor: '#e11d48',
            secondaryColor: '#a1a1aa',
            backgroundColor: '#09090b',
        } as unknown as Theme;
        const makeCmd = (id: string, title: string): CommandPaletteCommand => ({
            id,
            group: 'playback',
            title,
            description: title,
            keywords: [id],
            execute: () => true,
        });
        const twoPinned: Array<CommandPaletteCommand | null> = [
            makeCmd('playback-prev', 'Previous track'),
            makeCmd('playback-next', 'Next track'),
            null,
        ];

        const win = window as Window & { Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string } };
        const prevCapacitor = win.Capacitor;
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        try {
            await act(async () => {
                root.render(React.createElement(PinnedCommandRow, {
                    commands: twoPinned,
                    isDaylight: false,
                    isExecuting: false,
                    theme: mockTheme,
                    surfaceClassName: 'bg-zinc-950/95 text-white',
                    borderColor: 'rgba(255,255,255,0.12)',
                    onExecute: vi.fn(),
                }));
            });

            const androidRow = host.querySelector<HTMLElement>('[data-testid="command-palette-pinned-row"]');
            expect(androidRow?.getAttribute('data-pinned-columns')).toBe('2');
            expect(androidRow?.className).toContain('grid-cols-2');
            expect(androidRow?.querySelectorAll('button')).toHaveLength(2);
            expect(androidRow?.querySelectorAll('div[aria-hidden="true"]')).toHaveLength(0);

            // Desktop: preserves positional 3-column grid with empty slot placeholder.
            win.Capacitor = undefined;
            document.documentElement.removeAttribute('data-android-app');
            Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
            await act(async () => {
                root.render(React.createElement(PinnedCommandRow, {
                    commands: twoPinned,
                    isDaylight: false,
                    isExecuting: false,
                    theme: mockTheme,
                    surfaceClassName: 'bg-zinc-950/70 text-white',
                    borderColor: 'rgba(255,255,255,0.12)',
                    onExecute: vi.fn(),
                }));
            });

            const desktopRow = host.querySelector<HTMLElement>('[data-testid="command-palette-pinned-row"]');
            expect(desktopRow?.getAttribute('data-pinned-columns')).toBe('3');
            expect(desktopRow?.className).toContain('grid-cols-3');
            expect(desktopRow?.querySelectorAll('button')).toHaveLength(2);
            expect(desktopRow?.querySelectorAll('div[aria-hidden="true"]')).toHaveLength(1);
        } finally {
            win.Capacitor = prevCapacitor;
        }
    });

    it('renders SleepTimerControl with 44px presets, toggle hitbox, high-contrast daylight error, and non-overflowing flex layout', async () => {
        const mockTheme = {
            accentColor: '#e11d48',
            secondaryColor: '#a1a1aa',
            backgroundColor: '#f5f5f4',
        } as unknown as Theme;
        const onSelectPreset = vi.fn();

        await act(async () => {
            root.render(React.createElement(SleepTimerControl, {
                isDaylight: true,
                theme: mockTheme,
                enabled: false,
                hours: 0,
                minutes: 15,
                deadlineMs: null,
                queryFeedback: { isError: true, text: 'Unknown option --foo' },
                onEnabledChange: vi.fn(),
                onHoursChange: vi.fn(),
                onMinutesChange: vi.fn(),
                onSelectPreset,
            }));
        });

        const container = host.querySelector<HTMLElement>('[data-testid="sleep-timer-control"]');
        expect(container?.className).not.toContain('h-full');
        expect(container?.className).toContain('flex-1');

        const hint = host.querySelector<HTMLElement>('[data-testid="sleep-timer-hint"]');
        expect(hint?.className).toContain('text-red-700');
        expect(hint?.className).not.toContain('text-red-400');

        const toggleHitbox = host.querySelector<HTMLElement>('[data-testid="sleep-timer-toggle-hitbox"]');
        expect(toggleHitbox?.tagName).toBe('LABEL');
        expect(toggleHitbox?.className).toContain('min-h-[44px]');

        const presetButtons = host.querySelectorAll<HTMLButtonElement>('[data-sleep-timer-preset]');
        expect(presetButtons).toHaveLength(4);
        await act(async () => {
            presetButtons[1]?.click();
        });
        expect(onSelectPreset).toHaveBeenCalledWith(30);
    });

    it('uses Android-specific sleep timer description and compact narrow placeholder', () => {
        const win = window as Window & { Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string } };
        const prevCapacitor = win.Capacitor;
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        try {
            const identityT = (_key: string, options: { defaultValue: string }) => options.defaultValue;
            const androidDesc = getCommandDescription(sleepTimerCommand, identityT);
            expect(androidDesc).not.toContain('desktop');

            Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
            const mockContext = {
                shared: {
                    t: (_key: string, fallback?: string) => fallback ?? '',
                },
            } as unknown as CommandPaletteContext;
            const compactPlaceholder = sleepTimerCommand.placeholder?.(mockContext);
            expect(compactPlaceholder).toBe('Min / --on');

            win.Capacitor = undefined;
            document.documentElement.removeAttribute('data-android-app');
            const desktopDesc = getCommandDescription(sleepTimerCommand, identityT);
            expect(desktopDesc).toContain('desktop');
        } finally {
            win.Capacitor = prevCapacitor;
        }
    });
});
