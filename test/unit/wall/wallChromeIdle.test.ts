// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWallChromeIdle } from '@/components/wall/useWallChromeIdle';

// test/unit/wall/wallChromeIdle.test.ts
// Verifies shared idle activity tracking does not churn timers or re-render subscribers on pointermove.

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
});
