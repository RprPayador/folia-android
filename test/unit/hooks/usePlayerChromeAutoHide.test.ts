// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayerChromeAutoHide } from '../../../src/hooks/usePlayerChromeAutoHide';
import type { PlayerChromeVisibilityMode } from '../../../src/types/remoteControl';

// test/unit/hooks/usePlayerChromeAutoHide.test.ts
// Deterministic jsdom + fake-timer tests for src/hooks/usePlayerChromeAutoHide.ts.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = 'player_chrome_visibility_mode';

type HookSnapshot = ReturnType<typeof usePlayerChromeAutoHide>;

type HarnessProps = {
    autoHidePlayerChrome: boolean;
    initialPlayerChromeHidden: boolean;
    suppressPointerReveal?: boolean;
    setIsPlayerChromeHidden: React.Dispatch<React.SetStateAction<boolean>>;
    setAutoHidePlayerChromePreference: (enabled: boolean) => void;
    onModeChange?: (mode: PlayerChromeVisibilityMode) => void;
    onSnapshot: (snapshot: HookSnapshot) => void;
};

const HookHarness: React.FC<HarnessProps> = ({ onSnapshot, ...options }) => {
    const result = usePlayerChromeAutoHide(options);
    onSnapshot(result);
    return null;
};

describe('usePlayerChromeAutoHide', () => {
    let container: HTMLDivElement;
    let root: Root;
    let rafQueue: Map<number, FrameRequestCallback>;
    let nextRafId: number;
    let originalRaf: typeof window.requestAnimationFrame;
    let originalCancelRaf: typeof window.cancelAnimationFrame;

    const flushAnimationFrames = () => {
        const entries = Array.from(rafQueue.entries());
        rafQueue.clear();
        for (const [, cb] of entries) {
            cb(0);
        }
    };

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        rafQueue = new Map();
        nextRafId = 1;
        originalRaf = window.requestAnimationFrame;
        originalCancelRaf = window.cancelAnimationFrame;
        window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            const id = nextRafId;
            nextRafId += 1;
            rafQueue.set(id, cb);
            return id;
        }) as typeof window.requestAnimationFrame;
        window.cancelAnimationFrame = ((id: number) => {
            rafQueue.delete(id);
        }) as typeof window.cancelAnimationFrame;
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        window.requestAnimationFrame = originalRaf;
        window.cancelAnimationFrame = originalCancelRaf;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('initializes from valid localStorage mode or falls back to legacy props and writes back to localStorage', async () => {
        localStorage.setItem(STORAGE_KEY, 'always-hidden');
        const setIsPlayerChromeHidden = vi.fn();
        const setAutoHidePlayerChromePreference = vi.fn();
        const snapshotRef: { current: HookSnapshot | null } = { current: null };

        await act(async () => {
            root.render(React.createElement(HookHarness, {
                autoHidePlayerChrome: true,
                initialPlayerChromeHidden: false,
                setIsPlayerChromeHidden,
                setAutoHidePlayerChromePreference,
                onSnapshot: next => { snapshotRef.current = next; },
            }));
        });

        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('always-hidden');
        expect(localStorage.getItem(STORAGE_KEY)).toBe('always-hidden');
        // Initial preference sync updates legacy autoHidePlayerChrome to false to match always-hidden.
        expect(setAutoHidePlayerChromePreference).toHaveBeenCalledWith(false);
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(true);

        // Unmount and verify invalid stored value falls back to legacy flags.
        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        localStorage.setItem(STORAGE_KEY, 'invalid-mode');
        setAutoHidePlayerChromePreference.mockClear();

        await act(async () => {
            root.render(React.createElement(HookHarness, {
                autoHidePlayerChrome: false,
                initialPlayerChromeHidden: true,
                setIsPlayerChromeHidden,
                setAutoHidePlayerChromePreference,
                onSnapshot: next => { snapshotRef.current = next; },
            }));
        });
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('always-hidden');
        expect(localStorage.getItem(STORAGE_KEY)).toBe('always-hidden');
    });

    it('supports direct mode switching, three-way cycling, and prevents sync loops with external autoHidePlayerChrome', async () => {
        localStorage.setItem(STORAGE_KEY, 'always-hidden');
        let autoHideProp = false;
        const setIsPlayerChromeHidden = vi.fn();
        const onModeChange = vi.fn();
        const snapshotRef: { current: HookSnapshot | null } = { current: null };

        const renderWithProp = async () => {
            await act(async () => {
                root.render(React.createElement(HookHarness, {
                    autoHidePlayerChrome: autoHideProp,
                    initialPlayerChromeHidden: false,
                    setIsPlayerChromeHidden,
                    setAutoHidePlayerChromePreference,
                    onModeChange,
                    onSnapshot: next => { snapshotRef.current = next; },
                }));
            });
        };

        const setAutoHidePlayerChromePreference = vi.fn((enabled: boolean) => {
            autoHideProp = enabled;
        });

        await renderWithProp();
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('always-hidden');

        // Direct set to same mode is a no-op.
        await act(async () => {
            snapshotRef.current?.setPlayerChromeVisibilityModeTo('always-hidden');
        });
        expect(onModeChange).not.toHaveBeenCalled();

        // Cycle: always-hidden -> always-visible -> auto-hide -> always-hidden.
        await act(async () => {
            snapshotRef.current?.cyclePlayerChromeVisibilityMode();
        });
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('always-visible');
        expect(localStorage.getItem(STORAGE_KEY)).toBe('always-visible');
        expect(onModeChange).toHaveBeenLastCalledWith('always-visible');

        await act(async () => {
            snapshotRef.current?.cyclePlayerChromeVisibilityMode();
        });
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('auto-hide');
        expect(setAutoHidePlayerChromePreference).toHaveBeenLastCalledWith(true);
        // Propagate synchronized prop update back into hook; should stay auto-hide without looping.
        await renderWithProp();
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('auto-hide');

        // Switching auto-hide -> always-hidden syncs legacy preference to false; re-rendering with
        // autoHidePlayerChrome=false must keep always-hidden (anti-loop guard).
        await act(async () => {
            snapshotRef.current?.cyclePlayerChromeVisibilityMode();
        });
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('always-hidden');
        expect(setAutoHidePlayerChromePreference).toHaveBeenLastCalledWith(false);
        await renderWithProp();
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('always-hidden');

        // External change to autoHidePlayerChrome updates visibility mode cleanly.
        autoHideProp = true;
        await renderWithProp();
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('auto-hide');

        autoHideProp = false;
        await renderWithProp();
        expect(snapshotRef.current?.playerChromeVisibilityMode).toBe('always-visible');
    });

    it('forces hidden and skips pointer reveal listeners when suppressPointerReveal is true', async () => {
        localStorage.setItem(STORAGE_KEY, 'auto-hide');
        const setIsPlayerChromeHidden = vi.fn();
        const setAutoHidePlayerChromePreference = vi.fn();

        await act(async () => {
            root.render(React.createElement(HookHarness, {
                autoHidePlayerChrome: true,
                initialPlayerChromeHidden: false,
                suppressPointerReveal: true,
                setIsPlayerChromeHidden,
                setAutoHidePlayerChromePreference,
                onSnapshot: () => undefined,
            }));
        });

        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(true);
        setIsPlayerChromeHidden.mockClear();

        await act(async () => {
            window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0 }));
            window.dispatchEvent(new Event('wheel'));
            window.dispatchEvent(new Event('pointerdown'));
            flushAnimationFrames();
            vi.advanceTimersByTime(5000);
        });

        expect(setIsPlayerChromeHidden).not.toHaveBeenCalled();
    });

    it('cancels hide timer while pointer is held, repairs held state on mousemove with buttons===0, and enforces 300ms/3000ms timers', async () => {
        localStorage.setItem(STORAGE_KEY, 'auto-hide');
        const setIsPlayerChromeHidden = vi.fn();
        const setAutoHidePlayerChromePreference = vi.fn();

        await act(async () => {
            root.render(React.createElement(HookHarness, {
                autoHidePlayerChrome: true,
                initialPlayerChromeHidden: false,
                setIsPlayerChromeHidden,
                setAutoHidePlayerChromePreference,
                onSnapshot: () => undefined,
            }));
        });

        // Initial auto-hide shows chrome and schedules 3000ms hide.
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);
        await act(async () => {
            vi.advanceTimersByTime(2999);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        await act(async () => {
            vi.advanceTimersByTime(1);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(true);

        // Pointer down reveals chrome and cancels auto-hide indefinitely while held.
        await act(async () => {
            window.dispatchEvent(new Event('pointerdown'));
            vi.advanceTimersByTime(10_000);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        // Mousemove while still held (buttons: 1) does not schedule auto-hide after rAF.
        await act(async () => {
            window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1 }));
            flushAnimationFrames();
            vi.advanceTimersByTime(5000);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        // Pointer released outside window: returning mousemove with buttons===0 repairs held state
        // and resumes normal 3000ms idle hide.
        await act(async () => {
            window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0 }));
            // Second mousemove before rAF is throttled.
            window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0 }));
            expect(rafQueue.size).toBe(1);
            flushAnimationFrames();
            vi.advanceTimersByTime(2999);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        await act(async () => {
            vi.advanceTimersByTime(1);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(true);

        // Wheel wakes chrome; mouseout leaving window schedules 300ms hide.
        await act(async () => {
            window.dispatchEvent(new Event('wheel'));
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        // Mouseout staying within window does not shorten to 300ms.
        await act(async () => {
            window.dispatchEvent(new MouseEvent('mouseout', {
                relatedTarget: document.body,
                clientX: 120,
                clientY: 120,
            }));
            vi.advanceTimersByTime(350);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        // Mouseout leaving window (relatedTarget === null) hides after 300ms.
        await act(async () => {
            window.dispatchEvent(new MouseEvent('mouseout', {
                relatedTarget: null,
                clientX: 0,
                clientY: 0,
            }));
            vi.advanceTimersByTime(299);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        await act(async () => {
            vi.advanceTimersByTime(1);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(true);

        // Pointer down followed by window blur clears held state and hides after 300ms.
        await act(async () => {
            window.dispatchEvent(new Event('pointerdown'));
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(false);

        await act(async () => {
            window.dispatchEvent(new Event('blur'));
            vi.advanceTimersByTime(300);
        });
        expect(setIsPlayerChromeHidden).toHaveBeenLastCalledWith(true);
    });
});
