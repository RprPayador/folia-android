// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMotionValue } from 'framer-motion';
import { buildHexGridCoords } from '../../../src/library/suites/grid/shared/hexViewport';
import { useHexContainerSize } from '../../../src/library/suites/grid/shared/useHexContainerSize';
import { useHexViewportMotion, type UseHexViewportMotionResult } from '../../../src/library/suites/grid/shared/useHexViewportMotion';
import { useHexKeyboardNavigation } from '../../../src/library/suites/grid/shared/useHexKeyboardNavigation';

// Unit tests for composable hex grid viewport hooks: container measurement, motion/rAF, and keyboard navigation.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEST_LAYOUT = {
    cardWidth: 220,
    cardHeight: 330,
    spacingX: 250,
    spacingY: 320,
    maxDistance: 500,
    lodStart: 340,
    lodEnd: 385,
};

const TEST_CONTAINER_SIZE = { width: 1200, height: 800 };
const TEST_CARD_FRAME_OPTIONS = {
    clipRadius: 1000,
    maxDistance: TEST_LAYOUT.maxDistance,
    lodStart: TEST_LAYOUT.lodStart,
    lodEnd: TEST_LAYOUT.lodEnd,
};

const resolveTestLayout = () => TEST_LAYOUT;

describe('hexViewportHooks', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        host.remove();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe('useHexContainerSize', () => {
        it('observes container size changes, clamps min dimensions, and deduplicates unchanged updates', () => {
            let resizeCallback: ResizeObserverCallback | null = null;
            const disconnect = vi.fn();
            const observe = vi.fn();
            const OriginalResizeObserver = globalThis.ResizeObserver;

            class MockResizeObserver {
                constructor(cb: ResizeObserverCallback) {
                    resizeCallback = cb;
                }
                observe = observe;
                unobserve = vi.fn();
                disconnect = disconnect;
            }
            globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

            let renderCount = 0;
            let latestSize = { width: 0, height: 0 };
            let latestClipRadius = 0;
            let boxEl: HTMLDivElement | null = null;
            let widthValue = 80;
            let heightValue = 90;

            const Harness = () => {
                renderCount += 1;
                const containerRef = useRef<HTMLDivElement>(null);
                const state = useHexContainerSize({
                    containerRef,
                    resolveLayout: resolveTestLayout,
                    minWidth: 100,
                    minHeight: 100,
                });
                latestSize = state.containerSize;
                latestClipRadius = state.clipRadius;
                return React.createElement('div', {
                    ref: (el: HTMLDivElement | null) => {
                        containerRef.current = el;
                        boxEl = el;
                        if (el) {
                            Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => widthValue });
                            Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => heightValue });
                        }
                    },
                });
            };

            try {
                act(() => {
                    root.render(React.createElement(Harness));
                });

                expect(observe).toHaveBeenCalledWith(boxEl);
                expect(latestSize).toEqual({ width: 100, height: 100 });
                expect(latestClipRadius).toBeGreaterThan(200);

                const sizeAfterMount = latestSize;
                act(() => {
                    resizeCallback?.([], {} as ResizeObserver);
                });
                expect(latestSize).toBe(sizeAfterMount);

                const countAfterNoop = renderCount;
                act(() => {
                    resizeCallback?.([], {} as ResizeObserver);
                });
                expect(renderCount).toBe(countAfterNoop);

                widthValue = 1280;
                heightValue = 720;
                act(() => {
                    resizeCallback?.([], {} as ResizeObserver);
                });
                expect(latestSize).toEqual({ width: 1280, height: 720 });
                expect(renderCount).toBe(countAfterNoop + 1);
            } finally {
                act(() => {
                    root.unmount();
                });
                expect(disconnect).toHaveBeenCalledTimes(1);
                globalThis.ResizeObserver = OriginalResizeObserver;
            }
        });

        it('falls back to window resize events when ResizeObserver is unavailable', () => {
            const OriginalResizeObserver = globalThis.ResizeObserver;
            (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = undefined;

            let latestSize = { width: 0, height: 0 };
            let widthValue = 640;
            let heightValue = 480;

            const Harness = () => {
                const containerRef = useRef<HTMLDivElement>(null);
                const state = useHexContainerSize({
                    containerRef,
                    resolveLayout: resolveTestLayout,
                });
                latestSize = state.containerSize;
                return React.createElement('div', {
                    ref: (el: HTMLDivElement | null) => {
                        containerRef.current = el;
                        if (el) {
                            Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => widthValue });
                            Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => heightValue });
                        }
                    },
                });
            };

            try {
                act(() => {
                    root.render(React.createElement(Harness));
                });
                expect(latestSize).toEqual({ width: 640, height: 480 });

                widthValue = 1024;
                heightValue = 768;
                act(() => {
                    window.dispatchEvent(new Event('resize'));
                });
                expect(latestSize).toEqual({ width: 1024, height: 768 });
            } finally {
                globalThis.ResizeObserver = OriginalResizeObserver;
            }
        });
    });

    describe('useHexViewportMotion', () => {
        it('handles wheel exemptions, Shift horizontal panning, centerOnIndex, and cached rAF updates', () => {
            vi.useFakeTimers();
            const rafQueue: FrameRequestCallback[] = [];
            vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
                rafQueue.push(cb);
                return rafQueue.length;
            });
            vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

            const baseCoords = buildHexGridCoords(7, TEST_LAYOUT.spacingX, TEST_LAYOUT.spacingY);
            const updateRenderedIndexesForViewport = vi.fn();
            const nodes: {
                container: HTMLDivElement | null;
                scrollRegion: HTMLDivElement | null;
                card: HTMLDivElement | null;
            } = { container: null, scrollRegion: null, card: null };
            let latestMotion: UseHexViewportMotionResult | null = null;

            const Harness = ({ canWheel = true }: { canWheel?: boolean }) => {
                const containerRef = useRef<HTMLDivElement>(null);
                const focusedIndexRef = useRef(0);
                const renderedIndexesRef = useRef([0, 1, 2]);
                const dragX = useMotionValue(0);
                const dragY = useMotionValue(0);

                latestMotion = useHexViewportMotion({
                    containerRef,
                    containerSize: TEST_CONTAINER_SIZE,
                    spacingX: TEST_LAYOUT.spacingX,
                    spacingY: TEST_LAYOUT.spacingY,
                    baseCoords,
                    itemCount: baseCoords.length,
                    dragX,
                    dragY,
                    renderedIndexesRef,
                    updateRenderedIndexesForViewport,
                    cardFrameOptions: TEST_CARD_FRAME_OPTIONS,
                    focusedIndexRef,
                    canWheel,
                    syncRenderedIndexesImmediately: true,
                });

                return React.createElement(
                    'div',
                    {
                        ref: (el: HTMLDivElement | null) => {
                            containerRef.current = el;
                            nodes.container = el;
                        },
                    },
                    React.createElement('div', {
                        'data-wheel-scroll-region': '',
                        ref: (el: HTMLDivElement | null) => {
                            nodes.scrollRegion = el;
                        },
                    }),
                    React.createElement('div', {
                        ref: (el: HTMLDivElement | null) => {
                            nodes.card = el;
                            if (latestMotion) {
                                latestMotion.cardWrapperRefs.current[0] = el;
                            }
                        },
                    }),
                );
            };

            act(() => {
                root.render(React.createElement(Harness));
            });

            // syncRenderedIndexesImmediately triggers a synchronous render-index sync before rAF.
            expect(updateRenderedIndexesForViewport).toHaveBeenCalledWith(0, 0);

            // Flush initial rAF frame and verify cached DOM writes.
            act(() => {
                const cb = rafQueue.shift();
                cb?.(16);
            });
            expect(nodes.card?.style.transform).toContain('scale(1.1)');

            // Wheel with ctrlKey should be ignored.
            const ctrlWheel = new WheelEvent('wheel', { deltaY: 50, ctrlKey: true, cancelable: true, bubbles: true });
            act(() => {
                nodes.container?.dispatchEvent(ctrlWheel);
            });
            expect(ctrlWheel.defaultPrevented).toBe(false);

            // Wheel inside [data-wheel-scroll-region] should be exempted.
            const regionWheel = new WheelEvent('wheel', { deltaY: 50, cancelable: true, bubbles: true });
            act(() => {
                nodes.scrollRegion?.dispatchEvent(regionWheel);
            });
            expect(regionWheel.defaultPrevented).toBe(false);

            // Shift + vertical wheel pans horizontally and updates wheelTargetRef.
            const shiftWheel = new WheelEvent('wheel', { deltaY: 50, shiftKey: true, cancelable: true, bubbles: true });
            act(() => {
                nodes.container?.dispatchEvent(shiftWheel);
            });
            expect(shiftWheel.defaultPrevented).toBe(true);
            expect(latestMotion!.wheelTargetRef.current.x).toBeCloseTo(-140, 5);
            expect(latestMotion!.wheelTargetRef.current.y).toBe(0);

            // centerOnIndex(1, false) commits focus immediately and forces viewport index sync.
            act(() => {
                latestMotion!.centerOnIndex(1, false);
            });
            expect(latestMotion!.focusedIndex).toBe(1);
            expect(updateRenderedIndexesForViewport).toHaveBeenLastCalledWith(
                -baseCoords[1].baseX,
                -baseCoords[1].baseY,
                true,
            );

            // Disabled wheel (e.g. ArtistGridView before artist loads) does not intercept wheel.
            act(() => {
                root.render(React.createElement(Harness, { canWheel: false }));
            });
            const blockedWheel = new WheelEvent('wheel', { deltaY: 50, cancelable: true, bubbles: true });
            act(() => {
                nodes.container?.dispatchEvent(blockedWheel);
            });
            expect(blockedWheel.defaultPrevented).toBe(false);
        });
    });

    describe('useHexKeyboardNavigation', () => {
        const coords = [
            { index: 0, cube: { x: 0, y: 0, z: 0 }, baseX: 0, baseY: 0 },
            { index: 1, cube: { x: 1, y: -1, z: 0 }, baseX: 250, baseY: 0 },
        ];

        it('blocks arrows, Enter, and Escape when isActive is false', () => {
            const onNavigate = vi.fn();
            const onEnter = vi.fn();
            const onEscape = vi.fn();

            const Harness = ({ isActive }: { isActive: boolean }) => {
                useHexKeyboardNavigation({
                    isActive,
                    baseCoords: coords,
                    itemCount: coords.length,
                    focusedIndex: 0,
                    onNavigate,
                    onEnter,
                    onEscape,
                });
                return React.createElement('div');
            };

            act(() => {
                root.render(React.createElement(Harness, { isActive: false }));
            });

            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

            expect(onNavigate).not.toHaveBeenCalled();
            expect(onEnter).not.toHaveBeenCalled();
            expect(onEscape).not.toHaveBeenCalled();

            act(() => {
                root.render(React.createElement(Harness, { isActive: true }));
            });

            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

            expect(onNavigate).toHaveBeenCalledWith(1);
            expect(onEnter).toHaveBeenCalledTimes(1);
            expect(onEscape).toHaveBeenCalledTimes(1);
        });

        it('respects input/button target guards and blocking keyboard windows', () => {
            const onNavigate = vi.fn();
            const onEnter = vi.fn();
            const onEscape = vi.fn();

            const Harness = () => {
                useHexKeyboardNavigation({
                    isActive: true,
                    baseCoords: coords,
                    itemCount: coords.length,
                    focusedIndex: 0,
                    onNavigate,
                    onEnter,
                    onEscape,
                    stopEscapePropagation: true,
                });
                return React.createElement(
                    'div',
                    null,
                    React.createElement('input', { 'data-testid': 'text-input' }),
                    React.createElement('button', { type: 'button', 'data-testid': 'action-btn' }, 'Action'),
                );
            };

            act(() => {
                root.render(React.createElement(Harness));
            });

            const input = host.querySelector('input')!;
            const button = host.querySelector('button')!;

            // Input blocks arrows, Enter, and Escape.
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            expect(onNavigate).not.toHaveBeenCalled();
            expect(onEnter).not.toHaveBeenCalled();
            expect(onEscape).not.toHaveBeenCalled();

            // Button blocks arrows and Enter, but still allows Escape.
            button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            expect(onNavigate).not.toHaveBeenCalled();
            expect(onEnter).not.toHaveBeenCalled();
            expect(onEscape).toHaveBeenCalledTimes(1);

            // Blocking keyboard window suppresses Escape.
            const modal = document.createElement('div');
            modal.setAttribute('data-folia-keyboard-window', 'true');
            document.body.appendChild(modal);
            try {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                expect(onEscape).toHaveBeenCalledTimes(1);
            } finally {
                modal.remove();
            }
        });
    });
});
