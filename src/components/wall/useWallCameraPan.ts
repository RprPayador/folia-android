// src/components/wall/useWallCameraPan.ts

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import {
    stepWallCameraSpring,
    type WallCameraSpringState,
    type WallCameraVelocity,
} from './wallPanMotion';

// Centres the viewport on a world rect without routing per-frame movement through React state.
// Uses an analytical critically damped spring in world-centre + scale space so flights are
// frame-rate independent and inherit live camera velocity smoothly across interruptions.

export type LatticeCamera = { x: number; y: number; scale: number };

export type WallRect = { x: number; y: number; width: number; height: number };

export type WallCameraVelocityRef = RefObject<WallCameraVelocity & { updatedAt: number }>;

const VELOCITY_INHERIT_WINDOW_MS = 80;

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
    cameraRef: RefObject<LatticeCamera>;
    viewportRef: RefObject<{ width: number; height: number }>;
    /** Default resting scale restored by `panTo` unless an explicit `targetScale` is passed. */
    defaultScaleRef?: RefObject<number>;
    reducedMotion: boolean | null;
    applyCamera: (camera: LatticeCamera, updateBounds?: boolean) => void;
    /**
     * Publishes cull bounds covering where the camera is headed. Called once when a pan starts,
     * never per frame: an interrupted pan never reaches onComplete, so waiting for the animation
     * to settle before re-culling loses the race against held arrow keys.
     * When `replace` is true (instant camera jumps such as initial focus), replaces bounds directly
     * rather than merging the old origin with the destination.
     */
    reserveBounds: (camera: LatticeCamera, replace?: boolean) => void;
    /** Optional deferred post-landing cull trim so the arrival frame does not hitch on unmounts. */
    settleBounds?: (camera: LatticeCamera) => void;
    /** Optional shared live velocity ref so interrupted flights/flings curve continuously into `panTo`. */
    velocityRef?: WallCameraVelocityRef;
};

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export const useWallCameraPan = ({
    cameraRef,
    viewportRef,
    defaultScaleRef,
    reducedMotion,
    applyCamera,
    reserveBounds,
    settleBounds,
    velocityRef,
}: WallCameraPanOptions) => {
    const animationRef = useRef<{ stop: () => void } | null>(null);

    const clearVelocity = useCallback(() => {
        if (velocityRef) {
            velocityRef.current = { vx: 0, vy: 0, vScale: 0, updatedAt: 0 };
        }
    }, [velocityRef]);

    const stopPan = useCallback(() => {
        animationRef.current?.stop();
        animationRef.current = null;
        clearVelocity();
    }, [clearVelocity]);

    // `instant` skips the flight: entering the wall centres on the playing song before the first
    // paint, where a spring pan from the default camera would only look like a stray drift.
    const panTo = useCallback((rect: WallRect, instant = false, targetScale?: number) => {
        const now = nowMs();
        const inherited = velocityRef && (now - velocityRef.current.updatedAt) <= VELOCITY_INHERIT_WINDOW_MS
            ? { ...velocityRef.current }
            : { vx: 0, vy: 0, vScale: 0 };

        animationRef.current?.stop();
        animationRef.current = null;

        const from = cameraRef.current;
        const viewport = viewportRef.current;
        const resolvedScale = targetScale ?? defaultScaleRef?.current ?? from.scale;
        const target = computeWallPanTarget(rect, viewport, resolvedScale);
        reserveBounds(target, instant);

        const alreadyThere = Math.abs(target.x - from.x) < 0.25
            && Math.abs(target.y - from.y) < 0.25
            && Math.abs(target.scale - from.scale) < 1e-4;
        if (reducedMotion || instant || alreadyThere) {
            clearVelocity();
            if (instant) {
                applyCamera(target, false);
            } else if (settleBounds) {
                applyCamera(target, false);
                settleBounds(target);
            } else {
                applyCamera(target, true);
            }
            return;
        }

        const safeFromScale = from.scale > 0 ? from.scale : 1;
        const safeTargetScale = target.scale > 0 ? target.scale : 1;
        const fromCx = (viewport.width / 2 - from.x) / safeFromScale;
        const fromCy = (viewport.height / 2 - from.y) / safeFromScale;
        const targetCx = (viewport.width / 2 - target.x) / safeTargetScale;
        const targetCy = (viewport.height / 2 - target.y) / safeTargetScale;

        // Convert live screen velocity (vx, vy, vScale) to world-centre velocity via x = W/2 - cx * scale.
        let state: WallCameraSpringState = {
            cx: fromCx,
            cy: fromCy,
            scale: safeFromScale,
            vcx: (-inherited.vx - fromCx * inherited.vScale) / safeFromScale,
            vcy: (-inherited.vy - fromCy * inherited.vScale) / safeFromScale,
            vScale: inherited.vScale,
        };
        const targetState = { cx: targetCx, cy: targetCy, scale: safeTargetScale };

        let frameId: number | null = null;
        let lastTime: number | null = null;
        let stopped = false;

        const handle = {
            stop: () => {
                if (stopped) return;
                stopped = true;
                if (frameId !== null) {
                    cancelAnimationFrame(frameId);
                    frameId = null;
                }
            },
        };
        animationRef.current = handle;

        const tick = (frameNow: number) => {
            if (stopped || animationRef.current !== handle) return;
            frameId = null;
            // First frame steps by one nominal vsync (16.67ms) rather than wall-clock time since click,
            // so a synchronous mount commit never teleports the spring past its smooth acceleration.
            const dtMs = lastTime === null ? 1000 / 60 : frameNow - lastTime;
            lastTime = frameNow;
            const currentViewport = viewportRef.current;
            const stepResult = stepWallCameraSpring(state, targetState, dtMs);
            state = stepResult.state;

            if (stepResult.done) {
                animationRef.current = null;
                stopped = true;
                clearVelocity();
                const finalTarget = computeWallPanTarget(rect, currentViewport, safeTargetScale);
                if (settleBounds) {
                    applyCamera(finalTarget, false);
                    settleBounds(finalTarget);
                } else {
                    applyCamera(finalTarget, true);
                }
                return;
            }

            if (velocityRef) {
                velocityRef.current = {
                    vx: -state.vcx * state.scale - state.cx * state.vScale,
                    vy: -state.vcy * state.scale - state.cy * state.vScale,
                    vScale: state.vScale,
                    updatedAt: frameNow,
                };
            }
            applyCamera({
                x: currentViewport.width / 2 - state.cx * state.scale,
                y: currentViewport.height / 2 - state.cy * state.scale,
                scale: state.scale,
            });
            frameId = requestAnimationFrame(tick);
        };

        frameId = requestAnimationFrame(tick);
    }, [applyCamera, cameraRef, clearVelocity, defaultScaleRef, reducedMotion, reserveBounds, settleBounds, velocityRef, viewportRef]);

    useEffect(() => () => {
        animationRef.current?.stop();
        animationRef.current = null;
    }, []);

    return { panTo, stopPan, animationRef };
};
