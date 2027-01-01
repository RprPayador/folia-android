// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SleepTimerControl from '@/components/command-palette/SleepTimerControl';
import type { Theme } from '@/types';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (_key: string, fallback?: string) => fallback ?? _key,
            i18n: { language: 'en' },
        }),
    };
});

// test/unit/command-palette/sleepTimerLiveStatus.test.ts
// Verifies SleepTimerControl isolates visual per-second countdown text from discrete LiveStatus announcements.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockTheme = {
    id: 'test-theme',
    name: 'Test',
    accentColor: '#3b82f6',
    secondaryColor: '#a1a1aa',
    backgroundColor: '#18181b',
} as unknown as Theme;

describe('SleepTimerControl LiveStatus', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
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
        vi.restoreAllMocks();
    });

    const renderControl = (overrides: Partial<React.ComponentProps<typeof SleepTimerControl>> = {}) => {
        act(() => {
            root.render(
                React.createElement(SleepTimerControl, {
                    isDaylight: false,
                    theme: mockTheme,
                    enabled: false,
                    hours: 0,
                    minutes: 30,
                    deadlineMs: null,
                    queryFeedback: null,
                    onEnabledChange: vi.fn(),
                    onHoursChange: vi.fn(),
                    onMinutesChange: vi.fn(),
                    onSelectPreset: vi.fn(),
                    ...overrides,
                }),
            );
        });
    };

    it('keeps visual sleep-timer-hint free of aria-live and suppresses static announcement on initial mount', () => {
        renderControl({ enabled: false, hours: 0, minutes: 30, deadlineMs: null });

        const hint = container.querySelector('[data-testid="sleep-timer-hint"]');
        expect(hint).not.toBeNull();
        expect(hint?.getAttribute('aria-live')).toBeNull();
        expect(hint?.getAttribute('data-hint-state')).toBe('idle');
        expect(hint?.textContent).toBe('Turn it on to start the timer');

        const polite = container.querySelector('[data-testid="sleep-timer-live-polite"]');
        const assertive = container.querySelector('[data-testid="sleep-timer-live-assertive"]');
        expect(polite).not.toBeNull();
        expect(assertive).not.toBeNull();
        expect(polite?.getAttribute('role')).toBe('status');
        expect(polite?.getAttribute('aria-live')).toBe('polite');
        expect(polite?.className).toContain('sr-only');
        expect(polite?.textContent).toBe('');
        expect(assertive?.getAttribute('role')).toBe('alert');
        expect(assertive?.getAttribute('aria-live')).toBe('assertive');
        expect(assertive?.className).toContain('sr-only');
        expect(assertive?.textContent).toBe('');
    });

    it('announces once when enabled and does not mutate LiveStatus across 5+ seconds of visual countdown ticks', () => {
        renderControl({ enabled: false, hours: 0, minutes: 30, deadlineMs: null });

        const startMs = Date.now();
        const deadlineMs = startMs + 30 * 60 * 1000;
        renderControl({ enabled: true, hours: 0, minutes: 30, deadlineMs });

        const hint = container.querySelector('[data-testid="sleep-timer-hint"]');
        const polite = container.querySelector('[data-testid="sleep-timer-live-polite"]');
        expect(hint?.getAttribute('data-hint-state')).toBe('countdown');
        expect(hint?.textContent).toBe('Pausing playback in 0:30:00');
        expect(polite?.textContent).toBe('Pausing playback in 0:30:00');
        const initialPoliteChild = polite?.firstElementChild;
        expect(initialPoliteChild).not.toBeNull();

        for (let seconds = 1; seconds <= 5; seconds += 1) {
            act(() => {
                vi.advanceTimersByTime(1000);
            });
            const expectedSecond = String(60 - seconds).padStart(2, '0');
            expect(hint?.textContent).toBe(`Pausing playback in 0:29:${expectedSecond}`);
            expect(hint?.getAttribute('data-hint-state')).toBe('countdown');
            expect(polite?.textContent).toBe('Pausing playback in 0:30:00');
            expect(polite?.firstElementChild).toBe(initialPoliteChild);
        }
    });

    it('announces discrete transitions for preset change, zero duration, disable, and assertive queryFeedback errors', () => {
        renderControl({ enabled: false, hours: 0, minutes: 15, deadlineMs: null });

        const polite = container.querySelector('[data-testid="sleep-timer-live-polite"]');
        const assertive = container.querySelector('[data-testid="sleep-timer-live-assertive"]');
        const hint = container.querySelector('[data-testid="sleep-timer-hint"]');

        // Switching to a 45-minute preset announces once on the polite channel.
        const firstDeadline = Date.now() + 45 * 60 * 1000;
        renderControl({ enabled: true, hours: 0, minutes: 45, deadlineMs: firstDeadline });
        expect(polite?.textContent).toBe('Pausing playback in 0:45:00');
        expect(assertive?.textContent).toBe('');

        // Entering zero duration announces the zero-duration hint.
        renderControl({ enabled: true, hours: 0, minutes: 0, deadlineMs: null });
        expect(polite?.textContent).toBe('Choose a duration greater than zero');
        expect(assertive?.textContent).toBe('');

        // Toggling off announces the disabled hint.
        renderControl({ enabled: false, hours: 0, minutes: 45, deadlineMs: null });
        expect(polite?.textContent).toBe('Turn it on to start the timer');
        expect(assertive?.textContent).toBe('');

        // Query feedback error switches to the assertive alert live region.
        renderControl({
            enabled: false,
            hours: 0,
            minutes: 45,
            deadlineMs: null,
            queryFeedback: { isError: true, text: 'Unknown option --foo' },
        });
        expect(hint?.getAttribute('data-hint-state')).toBe('error');
        expect(polite?.textContent).toBe('');
        expect(assertive?.getAttribute('role')).toBe('alert');
        expect(assertive?.getAttribute('aria-live')).toBe('assertive');
        expect(assertive?.textContent).toBe('Unknown option --foo');
    });
});
