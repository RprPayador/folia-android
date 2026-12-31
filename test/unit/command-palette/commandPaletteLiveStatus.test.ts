// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from '@/components/command-palette/CommandPalette';
import type { CommandPaletteCommand, CommandPaletteContext, CommandPaletteMatch } from '@/components/command-palette/types';
import type { Theme } from '@/types';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({
            t: (key: string, options?: Record<string, unknown> | string) => {
                if (key === 'commandPalette.empty') return 'No matching command';
                if (key === 'commandPalette.resultCount') {
                    const count = typeof options === 'object' && options !== null ? String(options.n ?? '') : '';
                    return `${count} matching commands`;
                }
                if (key === 'commandPalette.showAllCommands') return 'Show all commands';
                if (key === 'commandPalette.close') return 'Close command palette';
                if (key === 'commandPalette.dialogLabel') return 'Command palette';
                if (key === 'commandPalette.inputLabel') return 'Command palette';
                if (key === 'commandPalette.resultsLabel') return 'Command results';
                return typeof options === 'string' ? options : key;
            },
            i18n: { language: 'en' },
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal();
    const MotionDiv = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & {
        initial?: unknown;
        animate?: unknown;
        exit?: unknown;
        transition?: unknown;
        onAnimationComplete?: () => void;
    }>(({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, onAnimationComplete: _onAnimationComplete, ...props }, ref) => (
        React.createElement('div', { ...props, ref }, children)
    ));
    return {
        ...(actual as Record<string, unknown>),
        AnimatePresence: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            div: MotionDiv,
        },
    };
});

// test/unit/command-palette/commandPaletteLiveStatus.test.ts
// Verifies WCAG 2.2 SC 4.1.3 debounced polite LiveStatus announcements in CommandPalette.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockTheme: Theme = {
    id: 'test-theme',
    name: 'Test',
    accentColor: '#3b82f6',
    bgGradient: '',
    textColor: '#ffffff',
} as unknown as Theme;

const mockContext: CommandPaletteContext = {
    scope: { view: 'player', filter: null, grid: null, directory: null, artist: null, chrome: null },
} as unknown as CommandPaletteContext;

const makeCommand = (id: string, title: string): CommandPaletteCommand => ({
    id,
    group: 'playback',
    title,
    description: `${title} description`,
    keywords: [id],
    execute: vi.fn(async () => true),
});

const makeMatch = (id: string, title: string): CommandPaletteMatch => ({
    command: makeCommand(id, title),
    input: '',
    score: 100,
});

describe('CommandPalette LiveStatus', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('ResizeObserver', class ResizeObserver {
            observe() { /* no-op for jsdom */ }
            unobserve() { /* no-op for jsdom */ }
            disconnect() { /* no-op for jsdom */ }
        });
        if (!Element.prototype.scrollIntoView) {
            Element.prototype.scrollIntoView = vi.fn();
        }
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const renderPalette = (overrides: Partial<React.ComponentProps<typeof CommandPalette>> = {}) => {
        const defaultMatches = [makeMatch('play', 'Play'), makeMatch('pause', 'Pause')];
        act(() => {
            root.render(
                React.createElement(CommandPalette, {
                    activeIndex: 0,
                    activePreview: null,
                    activeCommand: null,
                    availableCommands: defaultMatches.map(item => item.command),
                    context: mockContext,
                    isDaylight: false,
                    isComposing: false,
                    isExecuting: false,
                    isOpen: true,
                    matches: defaultMatches,
                    pinnedCommands: [],
                    query: '',
                    theme: mockTheme,
                    onActiveCommandChange: vi.fn(),
                    onActiveIndexChange: vi.fn(),
                    onClose: vi.fn(),
                    onCompositionEnd: vi.fn(),
                    onCompositionStart: vi.fn(),
                    onExecuteActive: vi.fn(async () => true),
                    onExecuteMatch: vi.fn(async () => true),
                    onExecutePinnedCommand: vi.fn(async () => true),
                    onQueryChange: vi.fn(),
                    onQueryCommit: vi.fn(),
                    ...overrides,
                }),
            );
        });
    };

    it('pre-mounts an empty visually hidden polite atomic live region on initial open with empty query', () => {
        renderPalette({ query: '' });

        const region = container.querySelector('[data-testid="command-palette-live-status"]');
        expect(region).not.toBeNull();
        expect(region!.getAttribute('role')).toBe('status');
        expect(region!.getAttribute('aria-live')).toBe('polite');
        expect(region!.getAttribute('aria-atomic')).toBe('true');
        expect(region!.className).toContain('sr-only');
        expect(region!.textContent).toBe('');

        act(() => {
            vi.advanceTimersByTime(500);
        });
        expect(region!.textContent).toBe('');
    });

    it('debounces rapid queries and announces matching command count once settled', () => {
        const twoMatches = [makeMatch('play', 'Play'), makeMatch('pause', 'Pause')];
        const oneMatch = [makeMatch('play', 'Play')];

        renderPalette({ query: 'p', matches: twoMatches });
        const region = container.querySelector('[data-testid="command-palette-live-status"]')!;
        expect(region.textContent).toBe('');

        act(() => {
            vi.advanceTimersByTime(150);
        });
        expect(region.textContent).toBe('');

        renderPalette({ query: 'pl', matches: oneMatch });
        act(() => {
            vi.advanceTimersByTime(200);
        });
        expect(region.textContent).toBe('');

        act(() => {
            vi.advanceTimersByTime(100);
        });
        expect(region.textContent).toBe('1 matching commands');
    });

    it('announces empty state and refreshes the inner node on consecutive zero-result queries', () => {
        renderPalette({ query: 'zzz', matches: [] });

        act(() => {
            vi.advanceTimersByTime(300);
        });

        const region = container.querySelector('[data-testid="command-palette-live-status"]')!;
        const firstChild = region.firstElementChild;
        expect(firstChild).not.toBeNull();
        expect(firstChild!.textContent).toBe('No matching command');

        renderPalette({ query: 'yyy', matches: [] });
        act(() => {
            vi.advanceTimersByTime(300);
        });

        const secondChild = region.firstElementChild;
        expect(secondChild).not.toBeNull();
        expect(secondChild!.textContent).toBe('No matching command');
        expect(secondChild).not.toBe(firstChild);
    });

    it('cancels pending timers and clears live status when clearing query, opening all commands, entering a surface, or closing', async () => {
        const oneMatch = [makeMatch('play', 'Play')];
        renderPalette({ query: 'pl', matches: oneMatch });

        act(() => {
            vi.advanceTimersByTime(300);
        });
        const region = container.querySelector('[data-testid="command-palette-live-status"]')!;
        expect(region.textContent).toBe('1 matching commands');

        // Clearing query immediately clears live status.
        renderPalette({ query: '', matches: oneMatch });
        expect(region.textContent).toBe('');

        // Entering all-commands subview cancels pending timer and clears live status.
        renderPalette({ query: 'pl', matches: oneMatch });
        act(() => {
            vi.advanceTimersByTime(150);
        });
        const allCommandsButton = container.querySelector<HTMLButtonElement>('button[aria-label="Show all commands"]')!;
        act(() => {
            allCommandsButton.click();
        });
        act(() => {
            vi.advanceTimersByTime(400);
        });
        expect(region.textContent).toBe('');

        // Close all-commands view, then enter a surfaceBody -> clears live status.
        act(() => {
            allCommandsButton.click();
        });
        act(() => {
            vi.advanceTimersByTime(300);
        });
        expect(region.textContent).toBe('1 matching commands');

        const surfaceCommand: CommandPaletteCommand = {
            ...makeCommand('surface-cmd', 'Surface Command'),
            surface: {
                load: async () => ({ default: () => React.createElement('div', null, 'Surface') }),
            },
        };
        await act(async () => {
            renderPalette({ query: 'pl', matches: oneMatch, activeCommand: surfaceCommand });
            await Promise.resolve();
        });
        expect(region.textContent).toBe('');

        // Closing palette cancels pending timer and clears live status.
        renderPalette({ query: 'pl', matches: oneMatch, activeCommand: null, isOpen: true });
        act(() => {
            vi.advanceTimersByTime(150);
        });
        renderPalette({ query: 'pl', matches: oneMatch, activeCommand: null, isOpen: false });
        act(() => {
            vi.advanceTimersByTime(400);
        });
        // Reopening with empty query starts clean with no stale announcement.
        renderPalette({ query: '', matches: oneMatch, activeCommand: null, isOpen: true });
        const reopenedRegion = container.querySelector('[data-testid="command-palette-live-status"]')!;
        expect(reopenedRegion.textContent).toBe('');
    });

    it('suppresses announcements during IME composition until composition ends', () => {
        const oneMatch = [makeMatch('play', 'Play')];
        renderPalette({ query: 'bo', matches: oneMatch, isComposing: true });

        act(() => {
            vi.advanceTimersByTime(500);
        });
        const region = container.querySelector('[data-testid="command-palette-live-status"]')!;
        expect(region.textContent).toBe('');

        renderPalette({ query: '播放', matches: oneMatch, isComposing: false });
        act(() => {
            vi.advanceTimersByTime(300);
        });
        expect(region.textContent).toBe('1 matching commands');
    });
});
