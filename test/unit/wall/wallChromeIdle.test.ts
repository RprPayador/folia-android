// @vitest-environment jsdom
import { act, createElement, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWallChromeIdle, WALL_CHROME_IDLE_MS } from '@/components/wall/useWallChromeIdle';
import WallBackButton from '@/components/wall/WallBackButton';
import { AndroidTouchLibraryReturnButton } from '@/components/android/AndroidTouchLibraryReturnButton';
import * as platformRuntime from '@/platform/runtime';

// test/unit/wall/wallChromeIdle.test.ts
// Verifies shared idle activity tracking does not churn timers or re-render subscribers on pointermove,
// and covers focusin wake-up, pauseOnFocusWithin focus retention, and Android-gated inert behavior.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

describe('useWallChromeIdle', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('shares one timer across multiple subscribers and does not churn timers during continuous pointermove', () => {
        const states = { a: false, b: false };
        let rendersA = 0;
        let rendersB = 0;

        const ConsumerA = () => {
            rendersA += 1;
            states.a = useWallChromeIdle(true, 1000);
            return null;
        };
        const ConsumerB = () => {
            rendersB += 1;
            states.b = useWallChromeIdle(true, 1000);
            return null;
        };

        act(() => root.render(createElement('div', null, createElement(ConsumerA), createElement(ConsumerB))));
        const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
        const initialRendersA = rendersA;
        const initialRendersB = rendersB;

        // 50 pointermoves over 800ms while awake must allocate zero timers and trigger zero re-renders.
        for (let i = 0; i < 50; i++) {
            vi.advanceTimersByTime(16);
            act(() => {
                window.dispatchEvent(new Event('pointermove'));
            });
        }
        expect(setTimeoutSpy).toHaveBeenCalledTimes(0);
        expect(rendersA).toBe(initialRendersA);
        expect(rendersB).toBe(initialRendersB);
        expect(states).toEqual({ a: false, b: false });

        // Advancing past idleMs after the last pointermove marks both subscribers idle.
        act(() => {
            vi.advanceTimersByTime(1100);
        });
        expect(states).toEqual({ a: true, b: true });

        // One pointermove wakes both back up immediately.
        act(() => {
            window.dispatchEvent(new Event('pointermove'));
        });
        expect(states).toEqual({ a: false, b: false });
    });

    it('wakes idle subscribers on focusin, pauses while focus stays inside bound container, and resumes after blur', () => {
        let idleState = false;

        const FocusAwareConsumer = () => {
            const boxRef = useRef<HTMLDivElement>(null);
            idleState = useWallChromeIdle(true, 1000, { pauseOnFocusWithin: boxRef });
            return createElement(
                'div',
                { ref: boxRef, 'data-testid': 'focus-box' },
                createElement('button', { type: 'button', 'data-testid': 'inside-btn' }, 'Inside'),
            );
        };

        act(() => root.render(createElement(FocusAwareConsumer)));
        const insideBtn = container.querySelector('[data-testid="inside-btn"]') as HTMLButtonElement;

        // Goes idle after 1000ms without focus.
        act(() => {
            vi.advanceTimersByTime(1100);
        });
        expect(idleState).toBe(true);

        // focusin wakes the clock immediately.
        act(() => {
            insideBtn.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        expect(idleState).toBe(false);

        // Staying focused inside the bound container past idleMs keeps idleState === false.
        act(() => {
            vi.advanceTimersByTime(3000);
        });
        expect(idleState).toBe(false);

        // Leaving focus resumes countdown and transitions to idle after idleMs.
        act(() => {
            insideBtn.blur();
            window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
        });
        act(() => {
            vi.advanceTimersByTime(500);
        });
        expect(idleState).toBe(false);

        act(() => {
            vi.advanceTimersByTime(600);
        });
        expect(idleState).toBe(true);
    });

    it('wakes on pointerdown focus inside container without blocking idle countdown, while keydown Tab focus still pauses until blur', () => {
        let idleState = false;

        const FocusModalityConsumer = () => {
            const boxRef = useRef<HTMLDivElement>(null);
            idleState = useWallChromeIdle(true, 1000, { pauseOnFocusWithin: boxRef });
            return createElement(
                'div',
                { ref: boxRef, 'data-testid': 'modality-box' },
                createElement('button', { type: 'button', 'data-testid': 'modality-btn' }, 'Action'),
                createElement('input', { type: 'range', 'data-testid': 'modality-range', min: 0, max: 100, defaultValue: 20 }),
            );
        };

        act(() => root.render(createElement(FocusModalityConsumer)));
        const btn = container.querySelector('[data-testid="modality-btn"]') as HTMLButtonElement;
        const range = container.querySelector('[data-testid="modality-range"]') as HTMLInputElement;

        // Goes idle first.
        act(() => {
            vi.advanceTimersByTime(1100);
        });
        expect(idleState).toBe(true);

        // Pointer tap focusing button wakes HUD, then still transitions to idle after 1000ms.
        act(() => {
            window.dispatchEvent(new Event('pointerdown'));
            btn.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        expect(idleState).toBe(false);
        expect(document.activeElement).toBe(btn);

        act(() => {
            vi.advanceTimersByTime(1100);
        });
        expect(idleState).toBe(true);

        // Pointer tap focusing range input also wakes HUD without locking countdown.
        act(() => {
            window.dispatchEvent(new Event('pointerdown'));
            range.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        expect(idleState).toBe(false);
        expect(document.activeElement).toBe(range);

        act(() => {
            vi.advanceTimersByTime(1100);
        });
        expect(idleState).toBe(true);

        // Keyboard Tab focusing button pauses countdown indefinitely until blur/focusout.
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            btn.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            vi.advanceTimersByTime(3000);
        });
        expect(idleState).toBe(false);

        act(() => {
            btn.blur();
            window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
            vi.advanceTimersByTime(1100);
        });
        expect(idleState).toBe(true);
    });

    it('preserves pointer modality captured while enabled=false so focusing a button before resuming still transitions to idle', () => {
        let idleState = false;

        const ToggleableConsumer = ({ enabled }: { enabled: boolean }) => {
            const boxRef = useRef<HTMLDivElement>(null);
            idleState = useWallChromeIdle(enabled, 1000, { pauseOnFocusWithin: boxRef });
            return createElement(
                'div',
                { ref: boxRef, 'data-testid': 'suspended-box' },
                createElement('button', { type: 'button', 'data-testid': 'resume-btn' }, 'Play'),
            );
        };

        act(() => root.render(createElement(ToggleableConsumer, { enabled: false })));
        const btn = container.querySelector('[data-testid="resume-btn"]') as HTMLButtonElement;

        // While suspended (enabled=false), pointer tap focuses button and then re-enables idle tracking.
        act(() => {
            btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            btn.focus();
            btn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        expect(document.activeElement).toBe(btn);
        expect(idleState).toBe(false);

        act(() => root.render(createElement(ToggleableConsumer, { enabled: true })));
        expect(document.activeElement).toBe(btn);
        expect(idleState).toBe(false);

        act(() => {
            vi.advanceTimersByTime(1100);
        });
        expect(document.activeElement).toBe(btn);
        expect(idleState).toBe(true);
    });

    it('preserves keyboard modality captured while enabled=false so focusing a button before resuming keeps countdown paused until blur', () => {
        let idleState = false;

        const ToggleableConsumer = ({ enabled }: { enabled: boolean }) => {
            const boxRef = useRef<HTMLDivElement>(null);
            idleState = useWallChromeIdle(enabled, 1000, { pauseOnFocusWithin: boxRef });
            return createElement(
                'div',
                { ref: boxRef, 'data-testid': 'suspended-kbd-box' },
                createElement('button', { type: 'button', 'data-testid': 'resume-kbd-btn' }, 'Play'),
            );
        };

        act(() => root.render(createElement(ToggleableConsumer, { enabled: false })));
        const btn = container.querySelector('[data-testid="resume-kbd-btn"]') as HTMLButtonElement;

        // While suspended (enabled=false), keyboard activation focuses button and then re-enables idle tracking.
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            btn.focus();
            btn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        act(() => root.render(createElement(ToggleableConsumer, { enabled: true })));
        expect(document.activeElement).toBe(btn);

        act(() => {
            vi.advanceTimersByTime(3000);
        });
        expect(idleState).toBe(false);

        act(() => {
            btn.blur();
            window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
            vi.advanceTimersByTime(1100);
        });
        expect(idleState).toBe(true);
    });

    it('captures pointer modality in capture phase even when a child pointerdown handler calls stopPropagation()', () => {
        let idleState = false;
        const onChildPointerDown = vi.fn((event: Event) => {
            event.stopPropagation();
        });

        const StopPropConsumer = () => {
            const boxRef = useRef<HTMLDivElement>(null);
            idleState = useWallChromeIdle(true, 1000, { pauseOnFocusWithin: boxRef });
            return createElement(
                'div',
                { ref: boxRef, 'data-testid': 'stop-prop-box' },
                createElement('button', { type: 'button', 'data-testid': 'stop-prop-btn' }, 'Tap'),
            );
        };

        act(() => root.render(createElement(StopPropConsumer)));
        const btn = container.querySelector('[data-testid="stop-prop-btn"]') as HTMLButtonElement;
        btn.addEventListener('pointerdown', onChildPointerDown);

        const bubbleSpy = vi.fn();
        window.addEventListener('pointerdown', bubbleSpy);

        act(() => {
            btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            btn.focus();
            btn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        expect(onChildPointerDown).toHaveBeenCalledTimes(1);
        expect(bubbleSpy).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(btn);
        expect(idleState).toBe(false);

        act(() => {
            vi.advanceTimersByTime(1100);
        });
        expect(idleState).toBe(true);

        window.removeEventListener('pointerdown', bubbleSpy);
        btn.removeEventListener('pointerdown', onChildPointerDown);
    });

    it('applies inert and aria-hidden on WallBackButton after idle only on Android, never on desktop', () => {
        // Desktop mode: isAndroidRuntime() === false -> never sets inert even after idle.
        vi.spyOn(platformRuntime, 'isAndroidRuntime').mockReturnValue(false);
        act(() => root.render(createElement(WallBackButton, { label: 'Back', onBack: vi.fn() })));
        const desktopBtn = container.querySelector('button.lattice-back') as HTMLButtonElement;

        act(() => {
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
        });
        expect(desktopBtn.className).toContain('is-idle');
        expect(desktopBtn.hasAttribute('inert')).toBe(false);
        expect(desktopBtn.getAttribute('aria-hidden')).toBeNull();

        // Android mode: isAndroidRuntime() === true -> pauses while focused, sets inert + aria-hidden after blur + idle.
        act(() => root.unmount());
        root = createRoot(container);
        vi.spyOn(platformRuntime, 'isAndroidRuntime').mockReturnValue(true);
        act(() => root.render(createElement(WallBackButton, { label: 'Back', onBack: vi.fn() })));
        const androidBtn = container.querySelector('button.lattice-back') as HTMLButtonElement;

        act(() => {
            androidBtn.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 1000);
        });
        expect(androidBtn.className).not.toContain('is-idle');
        expect(androidBtn.hasAttribute('inert')).toBe(false);

        act(() => {
            androidBtn.blur();
            window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
        });
        expect(androidBtn.className).toContain('is-idle');
        expect(androidBtn.hasAttribute('inert')).toBe(true);
        expect(androidBtn.getAttribute('aria-hidden')).toBe('true');
    });

    it('keeps AndroidTouchLibraryReturnButton awake while focused and applies inert when idle', () => {
        act(() => root.render(createElement(AndroidTouchLibraryReturnButton, { onReturn: vi.fn(), idleMs: 1200 })));
        const btn = container.querySelector('[data-testid="android-touch-library-return"]') as HTMLButtonElement;

        act(() => {
            btn.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            vi.advanceTimersByTime(2500);
        });
        expect(btn.getAttribute('data-idle')).toBe('false');
        expect(btn.hasAttribute('inert')).toBe(false);
        expect(btn.tabIndex).toBe(0);

        act(() => {
            btn.blur();
            window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
            vi.advanceTimersByTime(1300);
        });
        expect(btn.getAttribute('data-idle')).toBe('true');
        expect(btn.hasAttribute('inert')).toBe(true);
        expect(btn.tabIndex).toBe(-1);
        expect(btn.getAttribute('aria-hidden')).toBe('true');
    });
});
