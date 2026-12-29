import { describe, expect, it } from 'vitest';
import {
    computeHexDragBounds,
    computeHexViewportRadii,
    computeHexWheelTarget,
    isHexArrowDirection,
    resolveHexArrowNavigationIndex,
} from '../../../src/library/suites/grid/shared/hexViewportInteraction';

// Unit tests for pure hex grid viewport radii, drag bounds, wheel panning, and arrow navigation.
describe('hexViewportInteraction', () => {
    describe('computeHexViewportRadii', () => {
        it('derives clipRadius, renderRadius, and renderRing with default buffer factors', () => {
            const radii = computeHexViewportRadii({
                containerSize: { width: 1200, height: 800 },
                cardWidth: 220,
                cardHeight: 330,
                spacingX: 250,
                spacingY: 320,
            });

            const expectedClip = Math.hypot(600, 400) + Math.hypot(220, 330) / 2 + 200;
            const expectedRender = expectedClip + 320 * 1.5;
            const expectedRing = Math.ceil(expectedRender / 250) + 1;

            expect(radii.clipRadius).toBeCloseTo(expectedClip, 6);
            expect(radii.renderRadius).toBeCloseTo(expectedRender, 6);
            expect(radii.renderRing).toBe(expectedRing);
        });

        it('respects custom clipBuffer and renderBufferFactor', () => {
            const radii = computeHexViewportRadii({
                containerSize: { width: 1000, height: 600 },
                cardWidth: 200,
                cardHeight: 300,
                spacingX: 240,
                spacingY: 300,
                clipBuffer: 150,
                renderBufferFactor: 0.75,
            });

            const expectedClip = Math.hypot(500, 300) + Math.hypot(200, 300) / 2 + 150;
            const expectedRender = expectedClip + 300 * 0.75;
            expect(radii.clipRadius).toBeCloseTo(expectedClip, 6);
            expect(radii.renderRadius).toBeCloseTo(expectedRender, 6);
            expect(radii.renderRing).toBe(Math.ceil(expectedRender / 240) + 1);
        });
    });

    describe('computeHexDragBounds', () => {
        it('returns zero bounds for an empty coordinate list', () => {
            expect(computeHexDragBounds([], { width: 1200, height: 800 }, 250, 320)).toEqual({
                left: 0,
                right: 0,
                top: 0,
                bottom: 0,
            });
        });

        it('encloses coordinate extents with viewport edge padding when container is wide enough', () => {
            const coords = [
                { baseX: -250, baseY: -320 },
                { baseX: 0, baseY: 0 },
                { baseX: 500, baseY: 320 },
            ];
            // bufferX = max(0, 1400/2 - 500) = 200, bufferY = max(0, 1600/2 - 640) = 160
            expect(computeHexDragBounds(coords, { width: 1400, height: 1600 }, 250, 320)).toEqual({
                left: -700,
                right: 450,
                top: -480,
                bottom: 480,
            });
        });

        it('clamps edge padding to zero when container is smaller than four card spacings', () => {
            const coords = [
                { baseX: -100, baseY: -120 },
                { baseX: 300, baseY: 240 },
            ];
            expect(computeHexDragBounds(coords, { width: 800, height: 600 }, 250, 320)).toEqual({
                left: -300,
                right: 100,
                top: -240,
                bottom: 120,
            });
        });
    });

    describe('computeHexWheelTarget', () => {
        const dragBounds = { left: -1000, right: 1000, top: -1000, bottom: 1000 };

        it('scales pixel, line, and page deltaMode inputs', () => {
            const pixelTarget = computeHexWheelTarget({
                currentTarget: { x: 0, y: 0 },
                deltaX: 10,
                deltaY: 20,
                deltaMode: 0,
                shiftKey: false,
                containerHeight: 800,
                dragBounds,
            });
            expect(pixelTarget.x).toBeCloseTo(-28, 6);
            expect(pixelTarget.y).toBeCloseTo(-56, 6);

            const lineTarget = computeHexWheelTarget({
                currentTarget: { x: 0, y: 0 },
                deltaX: 0,
                deltaY: 2,
                deltaMode: 1,
                shiftKey: false,
                containerHeight: 800,
                dragBounds,
            });
            expect(lineTarget.y).toBeCloseTo(-2 * 32 * 2.8, 6);

            const pageTarget = computeHexWheelTarget({
                currentTarget: { x: 0, y: 0 },
                deltaX: 0,
                deltaY: 0.25,
                deltaMode: 2,
                shiftKey: false,
                containerHeight: 800,
                dragBounds,
            });
            expect(pageTarget.y).toBeCloseTo(-0.25 * 800 * 2.8, 6);
        });

        it('maps vertical wheel delta to horizontal panning when Shift is held without horizontal delta', () => {
            const shifted = computeHexWheelTarget({
                currentTarget: { x: 100, y: 50 },
                deltaX: 0,
                deltaY: 100,
                deltaMode: 0,
                shiftKey: true,
                containerHeight: 800,
                dragBounds,
            });
            expect(shifted.x).toBeCloseTo(100 - 280, 6);
            expect(shifted.y).toBe(50);

            const nativeHorizontal = computeHexWheelTarget({
                currentTarget: { x: 100, y: 50 },
                deltaX: 50,
                deltaY: 100,
                deltaMode: 0,
                shiftKey: true,
                containerHeight: 800,
                dragBounds,
            });
            expect(nativeHorizontal.x).toBeCloseTo(100 - 140, 6);
            expect(nativeHorizontal.y).toBeCloseTo(50 - 280, 6);
        });

        it('clamps resulting coordinates inside dragBounds', () => {
            const clamped = computeHexWheelTarget({
                currentTarget: { x: 900, y: -900 },
                deltaX: -500,
                deltaY: 500,
                deltaMode: 0,
                shiftKey: false,
                containerHeight: 800,
                dragBounds,
            });
            expect(clamped).toEqual({ x: 1000, y: -1000 });
        });
    });

    describe('resolveHexArrowNavigationIndex', () => {
        const coords = [
            { baseX: 0, baseY: 0 },
            { baseX: 250, baseY: 0 },
            { baseX: -250, baseY: 0 },
            { baseX: 125, baseY: -300 },
            { baseX: -125, baseY: 300 },
            { baseX: 500, baseY: 0 },
            { baseX: 300, baseY: 220 },
        ];

        it('identifies valid arrow direction keys', () => {
            expect(isHexArrowDirection('ArrowLeft')).toBe(true);
            expect(isHexArrowDirection('ArrowRight')).toBe(true);
            expect(isHexArrowDirection('ArrowUp')).toBe(true);
            expect(isHexArrowDirection('ArrowDown')).toBe(true);
            expect(isHexArrowDirection('Enter')).toBe(false);
        });

        it('selects the nearest neighbor in each of the four directions', () => {
            expect(resolveHexArrowNavigationIndex(coords, 0, 'ArrowRight')).toBe(1);
            expect(resolveHexArrowNavigationIndex(coords, 0, 'ArrowLeft')).toBe(2);
            expect(resolveHexArrowNavigationIndex(coords, 0, 'ArrowUp')).toBe(3);
            expect(resolveHexArrowNavigationIndex(coords, 0, 'ArrowDown')).toBe(4);
        });

        it('keeps the current index when no candidate meets directional thresholds or list is empty', () => {
            expect(resolveHexArrowNavigationIndex(coords, 2, 'ArrowLeft')).toBe(2);
            expect(resolveHexArrowNavigationIndex([], 0, 'ArrowRight')).toBe(0);
            expect(resolveHexArrowNavigationIndex(coords, -1, 'ArrowRight')).toBe(-1);
            expect(resolveHexArrowNavigationIndex(coords, 99, 'ArrowRight')).toBe(99);
        });
    });
});
