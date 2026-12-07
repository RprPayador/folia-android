// src/components/wall/useWallCameraPan.ts

import { animate } from 'framer-motion';
import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from 'react';

// Centres the viewport on a world rect without routing per-frame movement through React state.

export type LatticeCamera = { x: number; y: number; scale: number };

export type WallRect = { x: number; y: number; width: number; height: number };

/** Computes the camera transform that centres `rect` in `viewport` at `scale`. */
export const computeWallPanTarget = (
    rect: WallRect,
    viewport: { width: number; height: number },
    scale: number,
): LatticeCamera => ({
    x: viewport.width / 2 - (rect.x + rect.width / 2) * scale,
    y: viewport.height / 2 - (rect.y + rect.height / 2) * scale,
    scale,
});

/**
 * Interpolates between two wall cameras in world-centre + scale space so simultaneous
 * panning and zoom-reset moves straight to the target centre without curved drift.
 */
export const interpolateWallCamera = (
    from: LatticeCamera,
    target: LatticeCamera,
    viewport: { width: number; height: number },
    progress: number,
): LatticeCamera => {
    if (Math.abs(target.scale - from.scale) < 1e-6) {
        return {
            x: from.x + (target.x - from.x) * progress,
            y: from.y + (target.y - from.y) * progress,
            scale: target.scale,
        };
    }
    const safeFromScale = from.scale > 0 ? from.scale : 1;
    const safeTargetScale = target.scale > 0 ? target.scale : 1;
    const fromCx = (viewport.width / 2 - from.x) / safeFromScale;
    const fromCy = (viewport.height / 2 - from.y) / safeFromScale;
    const targetCx = (viewport.width / 2 - target.x) / safeTargetScale;
    const targetCy = (viewport.height / 2 - target.y) / safeTargetScale;
    const scale = safeFromScale + (safeTargetScale - safeFromScale) * progress;
    const cx = fromCx + (targetCx - fromCx) * progress;
    const cy = fromCy + (targetCy - fromCy) * progress;
    return {
        x: viewport.width / 2 - cx * scale,
        y: viewport.height / 2 - cy * scale,
        scale,
    };
};

type WallCameraPanOptions = {
    cameraRef: MutableRefObject<LatticeCamera>;
    viewportRef: MutableRefObject<{ width: number; height: number }>;
    /** Default resting scale restored by `panTo` unless an explicit `targetScale` is passed. */
    defaultScaleRef?: RefObject<number>;
    reducedMotion: boolean | null;
    applyCamera: (camera: LatticeCamera, updateBounds?: boolean) => void;
    /**
     * Publishes cull bounds covering where the camera is headed. Called once when a pan starts,
     * never per frame: an interrupted pan never reaches onComplete, so waiting for the animation
     * to settle before re-culling loses the race against held arrow keys.
     */
    reserveBounds: (camera: LatticeCamera) => void;
};

export const useWallCameraPan = ({
    cameraRef,
    viewportRef,
    defaultScaleRef,
    reducedMotion,
    applyCamera,
    reserveBounds,
}: WallCameraPanOptions) => {
    const animationRef = useRef<{ stop: () => void } | null>(null);

    const stopPan = useCallback(() => {
        animationRef.current?.stop();
        animationRef.current = null;
    }, []);

    // `instant` skips the flight: entering the wall centres on the playing song before the first
    // paint, where a 0.4s pan from the default camera would only look like a stray drift.
    const panTo = useCallback((rect: WallRect, instant = false, targetScale?: number) => {
        animationRef.current?.stop();
        const from = cameraRef.current;
        const viewport = viewportRef.current;
        const resolvedScale = targetScale ?? defaultScaleRef?.current ?? from.scale;
        const target = computeWallPanTarget(rect, viewport, resolvedScale);
        reserveBounds(target);
        const alreadyThere = Math.abs(target.x - from.x) < 0.25
            && Math.abs(target.y - from.y) < 0.25
            && Math.abs(target.scale - from.scale) < 1e-4;
        if (reducedMotion || instant || alreadyThere) {
            animationRef.current = null;
            applyCamera(target, true);
            return;
        }
        animationRef.current = animate(0, 1, {
            duration: 0.42,
            ease: [0.22, 1, 0.36, 1],
            onUpdate: progress => applyCamera(interpolateWallCamera(from, target, viewport, progress)),
            onComplete: () => {
                animationRef.current = null;
                applyCamera(target, true);
            },
        });
    }, [applyCamera, cameraRef, defaultScaleRef, reducedMotion, reserveBounds, viewportRef]);

    useEffect(() => () => animationRef.current?.stop(), []);

    return { panTo, stopPan, animationRef };
};
