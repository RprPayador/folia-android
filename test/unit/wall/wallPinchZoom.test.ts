import { describe, expect, it } from 'vitest';
import { clampWallScale, computeAnchoredZoomCamera, type WallZoomBounds } from '@/components/wall/useWallPointerPan';
import { computeWallPanTarget, interpolateWallCamera } from '@/components/wall/useWallCameraPan';

// test/unit/wall/wallPinchZoom.test.ts
// Verifies midpoint-anchored pinch/wheel zoom clamping and smooth scale-resetting pan interpolation.

const ZOOM_BOUNDS: WallZoomBounds = { minScale: 0.38, maxScale: 1.6 };

describe('wall pinch zoom geometry', () => {
    it('clamps scale within the configured min/max range', () => {
        expect(clampWallScale(0.1, ZOOM_BOUNDS)).toBe(0.38);
        expect(clampWallScale(0.76, ZOOM_BOUNDS)).toBe(0.76);
        expect(clampWallScale(4.2, ZOOM_BOUNDS)).toBe(1.6);
    });

    it('keeps the world point under the pinch midpoint pinned during zoom and simultaneous pan', () => {
        const startCamera = { x: 120, y: -80, scale: 0.76 };
        const startAnchor = { x: 640, y: 420 };
        const nextAnchor = { x: 700, y: 450 };
        const worldBefore = {
            x: (startAnchor.x - startCamera.x) / startCamera.scale,
            y: (startAnchor.y - startCamera.y) / startCamera.scale,
        };

        const zoomed = computeAnchoredZoomCamera(startCamera, startAnchor, nextAnchor, 1.25, ZOOM_BOUNDS);
        expect(zoomed.scale).toBeCloseTo(1.25, 6);
        expect(zoomed.x + worldBefore.x * zoomed.scale).toBeCloseTo(nextAnchor.x, 6);
        expect(zoomed.y + worldBefore.y * zoomed.scale).toBeCloseTo(nextAnchor.y, 6);
    });

    it('still pins the midpoint accurately when scale clamps at min or max', () => {
        const startCamera = { x: -200, y: 50, scale: 0.76 };
        const anchor = { x: 500, y: 300 };
        const worldBefore = {
            x: (anchor.x - startCamera.x) / startCamera.scale,
            y: (anchor.y - startCamera.y) / startCamera.scale,
        };

        const clampedOut = computeAnchoredZoomCamera(startCamera, anchor, anchor, 0.12, ZOOM_BOUNDS);
        expect(clampedOut.scale).toBe(ZOOM_BOUNDS.minScale);
        expect(clampedOut.x + worldBefore.x * clampedOut.scale).toBeCloseTo(anchor.x, 6);
        expect(clampedOut.y + worldBefore.y * clampedOut.scale).toBeCloseTo(anchor.y, 6);

        const clampedIn = computeAnchoredZoomCamera(startCamera, anchor, anchor, 3.5, ZOOM_BOUNDS);
        expect(clampedIn.scale).toBe(ZOOM_BOUNDS.maxScale);
        expect(clampedIn.x + worldBefore.x * clampedIn.scale).toBeCloseTo(anchor.x, 6);
        expect(clampedIn.y + worldBefore.y * clampedIn.scale).toBeCloseTo(anchor.y, 6);
    });
});

describe('wall camera pan with scale reset', () => {
    it('centres target rect at default scale and interpolates world centre linearly without drift', () => {
        const viewport = { width: 1480, height: 924 };
        const rect = { x: 400, y: 200, width: 672, height: 672 };
        const defaultScale = 0.76;
        const from = { x: -500, y: -300, scale: 1.4 };
        const target = computeWallPanTarget(rect, viewport, defaultScale);

        expect(target.scale).toBe(defaultScale);
        const start = interpolateWallCamera(from, target, viewport, 0);
        const mid = interpolateWallCamera(from, target, viewport, 0.5);
        const end = interpolateWallCamera(from, target, viewport, 1);

        expect(start.x).toBeCloseTo(from.x, 6);
        expect(start.y).toBeCloseTo(from.y, 6);
        expect(start.scale).toBeCloseTo(from.scale, 6);

        expect(end.x).toBeCloseTo(target.x, 6);
        expect(end.y).toBeCloseTo(target.y, 6);
        expect(end.scale).toBeCloseTo(defaultScale, 6);

        const fromCenterX = (viewport.width / 2 - from.x) / from.scale;
        const targetCenterX = rect.x + rect.width / 2;
        const midCenterX = (viewport.width / 2 - mid.x) / mid.scale;
        expect(mid.scale).toBeCloseTo((from.scale + defaultScale) / 2, 6);
        expect(midCenterX).toBeCloseTo((fromCenterX + targetCenterX) / 2, 6);
    });
});
