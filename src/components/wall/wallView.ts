// src/components/wall/wallView.ts

import type { Bounds } from './layout';

// Viewport <-> world conversions for the fixed-world wall. The pure geometry here talks about the
// world point under the seam line (the "view centre"); the DOM camera is a translation plus scale.

export type WallView = {
    /** Viewport size in screen px. */
    width: number;
    height: number;
    scale: number;
    /** Screen x of the seam's base line; the viewport's horizontal middle when omitted. */
    lineX?: number;
};

export type WallViewCenter = { x: number; y: number };

/** Same shape as the wall's DOM camera: `screen = camera + world * scale`. */
export type WallViewCamera = { x: number; y: number; scale: number };

export const getViewLineX = (view: WallView) => view.lineX ?? view.width / 2;

export type WorldBackingRect = {
    left: number;
    top: number;
    width: number;
    height: number;
};

const WORLD_BACKING_STEP = 2048;
const WORLD_BACKING_MARGIN = 1024;
const WORLD_BACKING_HYSTERESIS = 256;

/**
 * Snaps a world translation coordinate to keep Chromium's tiled compositor raster grid aligned.
 * On integer DPR displays (1x, 2x Tab S8U, 3x phones), whole CSS pixels keep both CSS-space and
 * device-space fractional offsets fixed at 0; snapping to 0.5 CSS px at DPR 2 alternated Chromium
 * PictureLayerImpl's raster translation every frame and caused full-wall re-rasterization (~1,900
 * RasterTasks per swipe). Fractional DPR displays keep device-pixel snapping.
 */
export const snapWorldTranslation = (value: number, devicePixelRatio = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1): number => {
    if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 1 || Number.isInteger(devicePixelRatio)) {
        return Math.round(value);
    }
    return Math.round(value * devicePixelRatio) / devicePixelRatio;
};

/**
 * The world layer's CSS transform for a camera, snapped so Chromium's tiled layer moves without
 * re-rasterizing on every frame. The world deliberately omits `will-change: transform` (wall.css)
 * to avoid 1x native raster-scale bloat on zoomed-out walls, pairing `translate3d` with a backing
 * plane (`.lattice-world-backing`) so all posters merge into one tiled GPU layer.
 */
export const formatWorldTransform = (x: number, y: number, scale: number, devicePixelRatio = window.devicePixelRatio || 1) => (
    `translate3d(${snapWorldTranslation(x, devicePixelRatio)}px, ${snapWorldTranslation(y, devicePixelRatio)}px, 0) scale(${scale})`
);

/**
 * 2D snapped world transform retained for non-composited flat callers.
 */
export const formatFlatWorldTransform = (x: number, y: number, scale: number, devicePixelRatio = window.devicePixelRatio || 1) => (
    `translate(${snapWorldTranslation(x, devicePixelRatio)}px, ${snapWorldTranslation(y, devicePixelRatio)}px) scale(${scale})`
);

export type WorldBackingClamp = {
    minX?: number;
    maxX?: number;
    minY?: number;
    maxY?: number;
};

/**
 * Computes a coarsely quantized world-space bounding rect covering `rects`, preserving `previous`
 * while every rect stays safely inside its padded interior. Keeping the backing plane stable across
 * ~2,000px of panning lets Blink's `PaintArtifactCompositor` merge sparse posters into one tiled
 * `.lattice-world` layer without invalidating tiles on routine reculls. An optional `clamp` keeps
 * split-wall halves (Bravais left/right or top/bottom) strictly on their own side of the seam so
 * their composited layers never overlap across the viewport.
 */
export const resolveWorldBackingRect = (
    rects: readonly { x: number; y: number; width: number; height: number }[],
    previous: WorldBackingRect | null = null,
    clamp?: WorldBackingClamp,
): WorldBackingRect | null => {
    if (rects.length === 0) return null;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const rect of rects) {
        if (rect.x < minX) minX = rect.x;
        if (rect.y < minY) minY = rect.y;
        const right = rect.x + rect.width;
        const bottom = rect.y + rect.height;
        if (right > maxX) maxX = right;
        if (bottom > maxY) maxY = bottom;
    }
    const clampMinX = clamp?.minX;
    const clampMaxX = clamp?.maxX;
    const clampMinY = clamp?.minY;
    const clampMaxY = clamp?.maxY;
    if (previous) {
        const prevRight = previous.left + previous.width;
        const prevBottom = previous.top + previous.height;
        const leftOk = clampMinX !== undefined
            ? (previous.left === clampMinX && minX >= previous.left)
            : minX >= previous.left + WORLD_BACKING_HYSTERESIS;
        const rightOk = clampMaxX !== undefined
            ? (prevRight === clampMaxX && maxX <= prevRight)
            : maxX <= prevRight - WORLD_BACKING_HYSTERESIS;
        const topOk = clampMinY !== undefined
            ? (previous.top === clampMinY && minY >= previous.top)
            : minY >= previous.top + WORLD_BACKING_HYSTERESIS;
        const bottomOk = clampMaxY !== undefined
            ? (prevBottom === clampMaxY && maxY <= prevBottom)
            : maxY <= prevBottom - WORLD_BACKING_HYSTERESIS;
        const spanW = Math.max(WORLD_BACKING_STEP, maxX - minX + WORLD_BACKING_MARGIN * 2);
        const spanH = Math.max(WORLD_BACKING_STEP, maxY - minY + WORLD_BACKING_MARGIN * 2);
        const notOversized = previous.width <= spanW * 2 && previous.height <= spanH * 2;
        if (leftOk && rightOk && topOk && bottomOk && notOversized) return previous;
    }
    let left = Math.floor((minX - WORLD_BACKING_MARGIN) / WORLD_BACKING_STEP) * WORLD_BACKING_STEP;
    let top = Math.floor((minY - WORLD_BACKING_MARGIN) / WORLD_BACKING_STEP) * WORLD_BACKING_STEP;
    let right = Math.ceil((maxX + WORLD_BACKING_MARGIN) / WORLD_BACKING_STEP) * WORLD_BACKING_STEP;
    let bottom = Math.ceil((maxY + WORLD_BACKING_MARGIN) / WORLD_BACKING_STEP) * WORLD_BACKING_STEP;
    if (clampMinX !== undefined) left = Math.max(left, clampMinX);
    if (clampMaxX !== undefined) right = Math.min(right, clampMaxX);
    if (clampMinY !== undefined) top = Math.max(top, clampMinY);
    if (clampMaxY !== undefined) bottom = Math.min(bottom, clampMaxY);
    if (right <= left || bottom <= top) {
        return {
            left: minX,
            top: minY,
            width: Math.max(1, maxX - minX),
            height: Math.max(1, maxY - minY),
        };
    }
    return {
        left,
        top,
        width: clampMinX !== undefined || clampMaxX !== undefined ? right - left : Math.max(WORLD_BACKING_STEP, right - left),
        height: clampMinY !== undefined || clampMaxY !== undefined ? bottom - top : Math.max(WORLD_BACKING_STEP, bottom - top),
    };
};

export const viewCenterFromCamera = (camera: WallViewCamera, view: WallView): WallViewCenter => ({
    x: (getViewLineX(view) - camera.x) / camera.scale,
    y: (view.height / 2 - camera.y) / camera.scale,
});

export const cameraFromViewCenter = (center: WallViewCenter, view: WallView): WallViewCamera => ({
    x: getViewLineX(view) - center.x * view.scale,
    y: view.height / 2 - center.y * view.scale,
    scale: view.scale,
});

/**
 * World rect on screen around a view centre. An open seam pushes the two halves apart, so the
 * horizontal span is widened by the seam width on both sides (as the prototype's culling does);
 * a seam between two block rows (`seamHeight`) widens the vertical span the same way.
 */
export const getViewWorldBounds = (
    center: WallViewCenter,
    view: WallView,
    { seamWidth = 0, seamHeight = 0, overscan = 0 }: { seamWidth?: number; seamHeight?: number; overscan?: number } = {},
): Bounds => {
    const lineX = getViewLineX(view);
    return {
        left: center.x - (lineX + seamWidth) / view.scale - overscan,
        right: center.x + (view.width - lineX + seamWidth) / view.scale + overscan,
        top: center.y - (view.height / 2 + seamHeight) / view.scale - overscan,
        bottom: center.y + (view.height / 2 + seamHeight) / view.scale + overscan,
    };
};
