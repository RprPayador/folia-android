// src/components/wall/useWallPointerPan.ts

import { useCallback, useEffect, useRef, type MutableRefObject, type PointerEvent, type MouseEvent, type RefObject } from 'react';
import type { Bounds } from './layout';
import type { LatticeCamera, WallCameraVelocityRef } from './useWallCameraPan';
import {
    createWallVelocityTracker,
    createWallWheelClassifier,
    stepWallInertia,
    stepWallWheel,
    stepWallWheelZoom,
    wallWheelDelta,
    WALL_PAN_INERTIA,
    WALL_WHEEL_SMOOTHING,
    WALL_WHEEL_ZOOM_SMOOTHING,
} from './wallPanMotion';

// Drag, pinch-zoom and wheel panning. Camera writes bypass React state; only the cull bounds are published.
// 鼠标滚轮平滑、触控板直接跟手（判别与参数见 wallPanMotion.ts）；惯性与滚轮缩放均由帧率无关解析 rAF 驱动，
// 共享同一根 animationRef，所以 panTo / bravais 的补间、按下拖动、双指捏合、键盘输入一开始就会把前一段停在原地。

const DRAG_THRESHOLD_PX = 7;
const DEFAULT_CULL_EDGE_MARGIN_PX = 160;
// 两下 wheel 之间隔得比这短就算同一次手势（触控板 / 惯性约 16ms 一下；停手再滚是新手势，按光标下面的东西重新算）。
const WHEEL_LATCH_MS = 160;
// 锁定期间光标挪开超过这么多才算换了目标（墙在光标下滑动时浏览器补发的 pointermove 坐标不变）。
const LATCH_MOVE_PX = 4;
const MIN_PINCH_DISTANCE_PX = 12;
const PINCH_INERTIA_COOLDOWN_MS = 140;
const WHEEL_ZOOM_SENSITIVITY = 0.0025;
// When zooming out continuously, project reserved cull bounds ahead of the live scale so incoming
// posters mount and rasterize offscreen well before fast pinch-out or wheel-out reveals them.
const ZOOM_OUT_RESERVE_FACTOR = 0.52;
const DEFAULT_MAX_RESERVED_VIEWPORTS = 3;
const INTERACTIVE_CONTROL_SELECTOR = 'button, input, select, textarea, a, [contenteditable="true"], [role="slider"]';

export type WallZoomBounds = {
    minScale: number;
    maxScale: number;
};

/** Clamps a wall camera scale to the configured zoom range. */
export const clampWallScale = (scale: number, bounds: WallZoomBounds): number => (
    Math.min(bounds.maxScale, Math.max(bounds.minScale, scale))
);

/**
 * Projects a zoom-out camera slightly ahead of `camera.scale` (clamped to `bounds.minScale`) while
 * keeping the viewport centre fixed, so culling reserves the incoming outer ring before it enters view.
 */
export const computeZoomOutReserveCamera = (
    camera: LatticeCamera,
    viewport: { width: number; height: number },
    bounds: WallZoomBounds,
    lookaheadFactor: number = ZOOM_OUT_RESERVE_FACTOR,
): LatticeCamera => {
    const safeScale = camera.scale > 0 ? camera.scale : 1;
    const reserveScale = clampWallScale(safeScale * lookaheadFactor, bounds);
    if (reserveScale >= safeScale) return camera;
    const cx = (viewport.width / 2 - camera.x) / safeScale;
    const cy = (viewport.height / 2 - camera.y) / safeScale;
    return {
        x: viewport.width / 2 - cx * reserveScale,
        y: viewport.height / 2 - cy * reserveScale,
        scale: reserveScale,
    };
};

/**
 * Expands `current` cull bounds to cover `destination` unless `destination` already sits within
 * `safeOverscan`. Caps the union against the larger of `current` and `destination` so zooming in
 * from a wide view (e.g. Locate from minScale) keeps visible edge posters mounted on frame 0 while
 * long-distance flights still drop the far origin.
 */
export const mergeWallReservedBounds = (
    current: Bounds,
    destination: Bounds,
    safeOverscan: number,
    maxReservedViewports: number = DEFAULT_MAX_RESERVED_VIEWPORTS,
): Bounds => {
    const covered = destination.left >= current.left - safeOverscan
        && destination.right <= current.right + safeOverscan
        && destination.top >= current.top - safeOverscan
        && destination.bottom <= current.bottom + safeOverscan;
    if (covered) return current;

    const merged: Bounds = {
        left: Math.min(current.left, destination.left),
        right: Math.max(current.right, destination.right),
        top: Math.min(current.top, destination.top),
        bottom: Math.max(current.bottom, destination.bottom),
    };
    const mergedArea = (merged.right - merged.left) * (merged.bottom - merged.top);
    const currentArea = (current.right - current.left) * (current.bottom - current.top);
    const destinationArea = (destination.right - destination.left)
        * (destination.bottom - destination.top);
    return mergedArea > Math.max(currentArea, destinationArea) * maxReservedViewports
        ? destination
        : merged;
};

/**
 * Computes a camera that zooms from `startCamera` to `targetScale` while keeping the world point
 * under `startAnchor` pinned to `nextAnchor` (both in container-relative screen pixels).
 */
export const computeAnchoredZoomCamera = (
    startCamera: LatticeCamera,
    startAnchor: { x: number; y: number },
    nextAnchor: { x: number; y: number },
    targetScale: number,
    bounds: WallZoomBounds,
): LatticeCamera => {
    const safeStartScale = startCamera.scale > 0 ? startCamera.scale : 1;
    const scale = clampWallScale(targetScale, bounds);
    const worldX = (startAnchor.x - startCamera.x) / safeStartScale;
    const worldY = (startAnchor.y - startCamera.y) / safeStartScale;
    return {
        x: nextAnchor.x - worldX * scale,
        y: nextAnchor.y - worldY * scale,
        scale,
    };
};

type WallPointerPanOptions = {
    applyCamera: (camera: LatticeCamera, updateBounds?: boolean) => void;
    animationRef: MutableRefObject<{ stop: () => void } | null>;
    stopPan: () => void;
    containerRef: RefObject<HTMLDivElement | null>;
    reducedMotion: boolean | null;
    overscan: number;
    /** World-unit edge margin inside overscan that triggers a re-cull; defaults to 160. */
    cullEdgeMargin?: number;
    bounds: Bounds;
    cameraRef: MutableRefObject<LatticeCamera>;
    getWorldBounds: (camera: LatticeCamera, viewport: { width: number; height: number }) => Bounds;
    viewportRef: MutableRefObject<{ width: number; height: number }>;
    /** Enables two-finger pinch zoom and Ctrl/Meta + wheel zoom within these scale bounds. */
    zoom?: WallZoomBounds | null;
    /** Optional shared live velocity ref so `panTo` can inherit inertia/wheel/drag velocity smoothly. */
    velocityRef?: WallCameraVelocityRef;
    /** Optional synchronous bounds reservation called ahead of zoom-out so incoming posters mount before entering view. */
    reserveBounds?: (camera: LatticeCamera) => void;
    /** Optional deferred settle-cull callback invoked after zoom gestures rest. */
    onSettleBounds?: (camera: LatticeCamera) => void;
    /** Optional callback fired when active dragging or pinch-zooming starts or stops. */
    onInteractionChange?: (interacting: boolean) => void;
    /** Optional callback fired when any pointer drag, pinch, inertia coast, or wheel motion starts or stops. */
    onMotionChange?: (moving: boolean) => void;
};

const safeSetPointerCapture = (target: Element, pointerId: number) => {
    try {
        target.setPointerCapture(pointerId);
    } catch {
        // Synthetic pointer events or secondary pointers may reject capture; pinch still tracks cleanly.
    }
};

const safeReleasePointerCapture = (target: Element, pointerId: number) => {
    try {
        if (target.hasPointerCapture(pointerId)) {
            target.releasePointerCapture(pointerId);
        }
    } catch {
        // Ignore already-released capture.
    }
};

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export const useWallPointerPan = ({
    applyCamera,
    animationRef,
    stopPan,
    containerRef,
    reducedMotion,
    overscan,
    cullEdgeMargin = DEFAULT_CULL_EDGE_MARGIN_PX,
    bounds,
    cameraRef,
    getWorldBounds,
    viewportRef,
    zoom = null,
    velocityRef,
    reserveBounds,
    onSettleBounds,
    onInteractionChange,
    onMotionChange,
}: WallPointerPanOptions) => {
    const boundsRef = useRef(bounds);
    boundsRef.current = bounds;
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const onInteractionChangeRef = useRef(onInteractionChange);
    onInteractionChangeRef.current = onInteractionChange;
    const onMotionChangeRef = useRef(onMotionChange);
    onMotionChangeRef.current = onMotionChange;
    const interactingRef = useRef(false);
    const movingRef = useRef(false);
    const inertiaActiveRef = useRef(false);
    const wheelActiveRef = useRef(false);
    const syncMotion = useCallback(() => {
        const nextMoving = interactingRef.current || inertiaActiveRef.current || wheelActiveRef.current;
        if (movingRef.current === nextMoving) return;
        movingRef.current = nextMoving;
        onMotionChangeRef.current?.(nextMoving);
    }, []);
    const setInteracting = useCallback((next: boolean) => {
        if (interactingRef.current === next) return;
        interactingRef.current = next;
        onInteractionChangeRef.current?.(next);
        syncMotion();
    }, [syncMotion]);
    const velocityTrackerRef = useRef(createWallVelocityTracker());

    const writeVelocity = useCallback((vx: number, vy: number, vScale = 0, updatedAt = nowMs()) => {
        if (velocityRef) {
            velocityRef.current = { vx, vy, vScale, updatedAt };
        }
    }, [velocityRef]);

    const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
    const pointerRef = useRef<{
        id: number;
        start: { x: number; y: number };
        camera: { x: number; y: number };
        dragged: boolean;
    } | null>(null);
    const pinchRef = useRef<{
        ids: [number, number];
        startDistance: number;
        startAnchor: { x: number; y: number };
        startCamera: LatticeCamera;
        origin: { left: number; top: number };
    } | null>(null);
    const pinchCooldownUntilRef = useRef(0);
    // Read by the poster click handler so a drag or pinch that ends on a card does not open it.
    const didDragRef = useRef(false);

    const inertiaRef = useRef<{
        vx: number;
        vy: number;
        frame: number | null;
        lastTime: number | null;
        handle: { stop: () => void };
    } | null>(null);

    const stopInertia = useCallback(() => {
        const inertia = inertiaRef.current;
        if (!inertia) return;
        if (inertia.frame !== null) cancelAnimationFrame(inertia.frame);
        inertiaRef.current = null;
        inertiaActiveRef.current = false;
        if (animationRef.current === inertia.handle) animationRef.current = null;
        syncMotion();
    }, [animationRef, syncMotion]);

    const reserveZoomOut = useCallback((camera: LatticeCamera) => {
        const zoomBounds = zoomRef.current;
        if (!reserveBounds || !zoomBounds) return;
        const viewport = viewportRef.current;
        const projected = computeZoomOutReserveCamera(camera, viewport, zoomBounds);
        reserveBounds(projected);
        // Optimistically mirror the reserved bounds before React commits so back-to-back events in
        // the same frame do not re-trigger `applyCamera(..., true)` and narrow the cull window.
        boundsRef.current = mergeWallReservedBounds(
            boundsRef.current,
            getWorldBounds(projected, viewport),
            Math.max(0, overscan - cullEdgeMargin),
        );
    }, [cullEdgeMargin, getWorldBounds, overscan, reserveBounds, viewportRef]);

    // Republishing bounds is what triggers a re-cull, so only do it near the edge of what is culled.
    const publishCamera = useCallback((next: LatticeCamera, forceBounds = false) => {
        const prevScale = cameraRef.current.scale;
        const zoomBounds = zoomRef.current;
        const zoomingOut = Boolean(zoomBounds) && next.scale < prevScale - 1e-5;
        const viewport = viewportRef.current;
        const culled = boundsRef.current;
        const padding = Math.max(0, overscan - cullEdgeMargin);
        if (zoomingOut && reserveBounds && zoomBounds) {
            // During zoom-out all four edges expand simultaneously: test the lookahead footprint
            // against the current cull box so incoming posters mount & rasterize offscreen early.
            const projected = getWorldBounds(computeZoomOutReserveCamera(next, viewport, zoomBounds), viewport);
            const needsReserve = forceBounds
                || projected.left < culled.left - padding
                || projected.right > culled.right + padding
                || projected.top < culled.top - padding
                || projected.bottom > culled.bottom + padding;
            if (needsReserve) {
                reserveZoomOut(next);
            }
            applyCamera(next, false);
            return;
        }
        const visible = getWorldBounds(next, viewport);
        const nearCullEdge = forceBounds
            || visible.left < culled.left - padding
            || visible.right > culled.right + padding
            || visible.top < culled.top - padding
            || visible.bottom > culled.bottom + padding;
        applyCamera(next, nearCullEdge);
    }, [applyCamera, cameraRef, cullEdgeMargin, getWorldBounds, overscan, reserveBounds, reserveZoomOut, viewportRef]);

    const updateCamera = useCallback((x: number, y: number) => {
        publishCamera({ ...cameraRef.current, x, y });
    }, [cameraRef, publishCamera]);

    const interrupt = useCallback(() => {
        stopInertia();
        stopPan();
    }, [stopInertia, stopPan]);

    const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
        const zoomBounds = zoomRef.current;
        if (!zoomBounds) {
            if (event.button !== 0 || !event.isPrimary || pointerRef.current) return;
            interrupt();
            didDragRef.current = false;
            // Panning stays available while a card is open, but a drag that starts on the open card
            // belongs to its own controls - the progress bar seeks by dragging.
            // Only actual controls are excluded; the cover, title and surrounding space can pan.
            if (event.target instanceof Element && event.target.closest(INTERACTIVE_CONTROL_SELECTOR)) return;
            velocityTrackerRef.current.reset();
            velocityTrackerRef.current.push(event.clientX, event.clientY, event.timeStamp);
            pointerRef.current = {
                id: event.pointerId,
                start: { x: event.clientX, y: event.clientY },
                camera: { x: cameraRef.current.x, y: cameraRef.current.y },
                dragged: false,
            };
            return;
        }

        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const active = activePointersRef.current;
        // Ignore a third finger while a two-finger pinch is already tracked.
        if (active.size >= 2 && !active.has(event.pointerId)) return;
        // Clear any leftover drag suppression from a prior gesture that ended without a synthetic
        // click (e.g. touch swipe) before handing control presses through to buttons/sliders.
        if (active.size === 0) didDragRef.current = false;
        if (active.size === 0 && event.target instanceof Element && event.target.closest(INTERACTIVE_CONTROL_SELECTOR)) return;

        interrupt();
        active.set(event.pointerId, { x: event.clientX, y: event.clientY });

        if (active.size === 1) {
            didDragRef.current = false;
            pinchRef.current = null;
            velocityTrackerRef.current.reset();
            velocityTrackerRef.current.push(event.clientX, event.clientY, event.timeStamp);
            pointerRef.current = {
                id: event.pointerId,
                start: { x: event.clientX, y: event.clientY },
                camera: { x: cameraRef.current.x, y: cameraRef.current.y },
                dragged: false,
            };
            return;
        }

        // Second finger down: upgrade cleanly into midpoint-anchored pinch zoom.
        const entries = [...active.entries()];
        if (entries.length < 2) return;
        const [[firstId, firstPos], [secondId, secondPos]] = entries;
        pointerRef.current = null;
        velocityTrackerRef.current.reset();
        writeVelocity(0, 0, 0, 0);
        didDragRef.current = true;
        setInteracting(true);
        safeSetPointerCapture(event.currentTarget, firstId);
        safeSetPointerCapture(event.currentTarget, secondId);
        const rect = containerRef.current?.getBoundingClientRect();
        const origin = rect ? { left: rect.left, top: rect.top } : { left: 0, top: 0 };
        pinchRef.current = {
            ids: [firstId, secondId],
            startDistance: Math.max(MIN_PINCH_DISTANCE_PX, Math.hypot(secondPos.x - firstPos.x, secondPos.y - firstPos.y)),
            startAnchor: {
                x: (firstPos.x + secondPos.x) / 2 - origin.left,
                y: (firstPos.y + secondPos.y) / 2 - origin.top,
            },
            startCamera: { ...cameraRef.current },
            origin,
        };
    }, [cameraRef, containerRef, interrupt, setInteracting, writeVelocity]);

    const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
        const active = activePointersRef.current;
        if (active.has(event.pointerId)) {
            active.set(event.pointerId, { x: event.clientX, y: event.clientY });
        }

        const pinch = pinchRef.current;
        const zoomBounds = zoomRef.current;
        if (pinch && zoomBounds) {
            const firstPos = active.get(pinch.ids[0]);
            const secondPos = active.get(pinch.ids[1]);
            if (!firstPos || !secondPos) return;
            const distance = Math.max(MIN_PINCH_DISTANCE_PX, Math.hypot(secondPos.x - firstPos.x, secondPos.y - firstPos.y));
            const nextAnchor = {
                x: (firstPos.x + secondPos.x) / 2 - pinch.origin.left,
                y: (firstPos.y + secondPos.y) / 2 - pinch.origin.top,
            };
            const targetScale = pinch.startCamera.scale * (distance / pinch.startDistance);
            const nextCamera = computeAnchoredZoomCamera(
                pinch.startCamera,
                pinch.startAnchor,
                nextAnchor,
                targetScale,
                zoomBounds,
            );
            publishCamera(nextCamera);
            return;
        }

        const pointer = pointerRef.current;
        if (!pointer || pointer.id !== event.pointerId) return;
        velocityTrackerRef.current.push(event.clientX, event.clientY, event.timeStamp);
        let dx = event.clientX - pointer.start.x;
        let dy = event.clientY - pointer.start.y;
        if (!pointer.dragged) {
            const dist = Math.hypot(dx, dy);
            if (dist <= DRAG_THRESHOLD_PX) return;
            pointer.dragged = true;
            didDragRef.current = true;
            setInteracting(true);
            safeSetPointerCapture(event.currentTarget, event.pointerId);
            // Absorb the deadzone along the initial move direction so dragging glides from 0px instead of snapping.
            const offsetRatio = DRAG_THRESHOLD_PX / dist;
            pointer.start = {
                x: pointer.start.x + dx * offsetRatio,
                y: pointer.start.y + dy * offsetRatio,
            };
            dx = event.clientX - pointer.start.x;
            dy = event.clientY - pointer.start.y;
        }
        updateCamera(pointer.camera.x + dx, pointer.camera.y + dy);
    }, [publishCamera, setInteracting, updateCamera]);

    // Continue along the filtered release velocity using exact frame-rate-independent exponential decay.
    const onPointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
        const active = activePointersRef.current;
        active.delete(event.pointerId);
        safeReleasePointerCapture(event.currentTarget, event.pointerId);

        const pinch = pinchRef.current;
        if (pinch && pinch.ids.includes(event.pointerId)) {
            pinchRef.current = null;
            pinchCooldownUntilRef.current = event.timeStamp + PINCH_INERTIA_COOLDOWN_MS;
            // Smoothly hand over to single-finger pan if the other finger is still resting on the wall;
            // avoid forcing a synchronous shrink-cull mid-handoff (only re-cull if near edge, or settle on final lift).
            const remaining = active.entries().next().value;
            if (remaining) {
                const [remainingId, remainingPos] = remaining;
                velocityTrackerRef.current.reset();
                velocityTrackerRef.current.push(remainingPos.x, remainingPos.y, event.timeStamp);
                pointerRef.current = {
                    id: remainingId,
                    start: { x: remainingPos.x, y: remainingPos.y },
                    camera: { x: cameraRef.current.x, y: cameraRef.current.y },
                    dragged: true,
                };
                publishCamera(cameraRef.current);
            } else if (onSettleBounds) {
                setInteracting(false);
                publishCamera(cameraRef.current);
                onSettleBounds(cameraRef.current);
            } else {
                setInteracting(false);
                applyCamera(cameraRef.current, true);
            }
            return;
        }

        const pointer = pointerRef.current;
        if (!pointer || pointer.id !== event.pointerId) return;
        pointerRef.current = null;
        setInteracting(false);
        const releaseVelocity = velocityTrackerRef.current.estimate(event.timeStamp, WALL_PAN_INERTIA.staleReleaseMs);
        velocityTrackerRef.current.reset();

        if (
            !pointer.dragged
            || reducedMotion
            || event.timeStamp < pinchCooldownUntilRef.current
        ) {
            writeVelocity(0, 0, 0, 0);
            if (active.size === 0 && onSettleBounds) onSettleBounds(cameraRef.current);
            return;
        }
        const rawSpeed = Math.hypot(releaseVelocity.vx, releaseVelocity.vy);
        if (rawSpeed < WALL_PAN_INERTIA.minSpeed) {
            writeVelocity(0, 0, 0, 0);
            if (onSettleBounds) onSettleBounds(cameraRef.current);
            return;
        }
        const scaleFactor = rawSpeed > WALL_PAN_INERTIA.maxSpeed ? WALL_PAN_INERTIA.maxSpeed / rawSpeed : 1;
        stopInertia();
        const next = {
            vx: releaseVelocity.vx * scaleFactor,
            vy: releaseVelocity.vy * scaleFactor,
            frame: null as number | null,
            lastTime: null as number | null,
            handle: {
                stop: () => {
                    if (inertiaRef.current === next) stopInertia();
                },
            },
        };
        inertiaRef.current = next;
        inertiaActiveRef.current = true;
        animationRef.current = next.handle;
        syncMotion();
        writeVelocity(next.vx, next.vy, 0, nowMs());

        const tickInertia = (frameNow: number) => {
            if (inertiaRef.current !== next || animationRef.current !== next.handle) return;
            next.frame = null;
            const dtMs = next.lastTime === null ? 1000 / 60 : frameNow - next.lastTime;
            next.lastTime = frameNow;
            const { step, velocity, done } = stepWallInertia({ vx: next.vx, vy: next.vy }, dtMs);
            const from = cameraRef.current;
            const requested = { x: from.x + step.x, y: from.y + step.y };
            updateCamera(requested.x, requested.y);
            // 宿主钳制了相机（bravais 有限拼贴边界）：对应轴立刻归零，免得惯性空耗在边上。
            const actual = cameraRef.current;
            next.vx = Math.abs(actual.x - requested.x) > 0.5 ? 0 : velocity.vx;
            next.vy = Math.abs(actual.y - requested.y) > 0.5 ? 0 : velocity.vy;
            writeVelocity(next.vx, next.vy, 0, frameNow);
            if (done || (next.vx === 0 && next.vy === 0)) {
                stopInertia();
                writeVelocity(0, 0, 0, 0);
                if (onSettleBounds) onSettleBounds(cameraRef.current);
                return;
            }
            next.frame = requestAnimationFrame(tickInertia);
        };
        next.frame = requestAnimationFrame(tickInertia);
    }, [animationRef, applyCamera, cameraRef, onSettleBounds, publishCamera, reducedMotion, setInteracting, stopInertia, syncMotion, updateCamera, writeVelocity]);

    const onPointerCancel = useCallback((event: PointerEvent<HTMLDivElement>) => {
        const active = activePointersRef.current;
        const hadActive = active.delete(event.pointerId);
        const ownsPinch = Boolean(pinchRef.current?.ids.includes(event.pointerId));
        const ownsPointer = pointerRef.current?.id === event.pointerId;
        if (!hadActive && !ownsPinch && !ownsPointer) return;
        if (ownsPinch) {
            pinchRef.current = null;
            if (onSettleBounds) onSettleBounds(cameraRef.current);
            else applyCamera(cameraRef.current, true);
        }
        if (ownsPointer) {
            pointerRef.current = null;
            velocityTrackerRef.current.reset();
        }
        setInteracting(false);
        writeVelocity(0, 0, 0, 0);
        interrupt();
    }, [applyCamera, cameraRef, interrupt, onSettleBounds, setInteracting, writeVelocity]);

    const onClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
        if (!didDragRef.current || event.detail === 0) return;
        didDragRef.current = false;
        event.preventDefault();
        event.stopPropagation();
    }, []);

    // 平滑滚轮的状态：还没走完的屏幕位移、下一帧、上一帧的时刻。运行时它的 handle 就挂在 animationRef 上。
    const wheelRef = useRef<{
        pending: { x: number; y: number };
        frame: number | null;
        lastTime: number | null;
        handle: { stop: () => void };
    } | null>(null);

    // 平滑 Ctrl+wheel 缩放的状态与手势级容器 rect 缓存（避免每次 wheel 强制布局）。
    const wheelZoomRef = useRef<{
        targetLogScale: number;
        anchor: { x: number; y: number };
        worldPoint: { x: number; y: number };
        frame: number | null;
        lastTime: number | null;
        handle: { stop: () => void };
    } | null>(null);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const classify = createWallWheelClassifier();
        // 交接（翻牌到另一面墙）期间不接滚轮，正在平滑的也停下：交接要按此刻的相机量磁贴位置。
        const inHandoff = () => Boolean(container.closest('[data-wall-handoff]'));

        let wheelZoomSettleTimer: number | null = null;
        let cachedZoomRect: { left: number; top: number; cachedAt: number } | null = null;

        const clearWheelZoomSettleTimer = () => {
            if (wheelZoomSettleTimer !== null) {
                window.clearTimeout(wheelZoomSettleTimer);
                wheelZoomSettleTimer = null;
            }
        };

        const armWheelZoomSettle = () => {
            clearWheelZoomSettleTimer();
            wheelZoomSettleTimer = window.setTimeout(() => {
                wheelZoomSettleTimer = null;
                if (onSettleBounds) onSettleBounds(cameraRef.current);
                else applyCamera(cameraRef.current, true);
            }, WALL_WHEEL_ZOOM_SMOOTHING.gestureGapMs);
        };

        const stopWheelZoom = (clearSettle = true) => {
            const wz = wheelZoomRef.current;
            if (wz) {
                if (wz.frame !== null) cancelAnimationFrame(wz.frame);
                wheelZoomRef.current = null;
                if (animationRef.current === wz.handle) animationRef.current = null;
            }
            if (clearSettle) {
                clearWheelZoomSettleTimer();
            }
        };

        const stopWheel = () => {
            const wheel = wheelRef.current;
            if (!wheel) return;
            if (wheel.frame !== null) cancelAnimationFrame(wheel.frame);
            wheelRef.current = null;
            wheelActiveRef.current = false;
            if (animationRef.current === wheel.handle) animationRef.current = null;
            syncMotion();
        };

        const tick = (now: number) => {
            const wheel = wheelRef.current;
            if (!wheel) return;
            wheel.frame = null;
            if (inHandoff()) {
                stopWheel();
                writeVelocity(0, 0, 0, 0);
                return;
            }
            const dt = wheel.lastTime === null ? 1000 / 60 : now - wheel.lastTime;
            wheel.lastTime = now;
            const { step, pending } = stepWallWheel(wheel.pending, dt);
            const from = cameraRef.current;
            const requested = { x: from.x + step.x, y: from.y + step.y };
            updateCamera(requested.x, requested.y);
            // 宿主钳制了相机（bravais 有限拼贴的边界）：这个轴上剩下的位移作废，免得反向滚动要先抵掉顶在边上的那段。
            const actual = cameraRef.current;
            wheel.pending = {
                x: Math.abs(actual.x - requested.x) > 0.5 ? 0 : pending.x,
                y: Math.abs(actual.y - requested.y) > 0.5 ? 0 : pending.y,
            };
            const dtSec = Math.max(0.004, Math.min(dt, WALL_WHEEL_SMOOTHING.maxFrameMs) / 1000);
            writeVelocity((actual.x - from.x) / dtSec, (actual.y - from.y) / dtSec, 0, now);
            if (wheel.pending.x === 0 && wheel.pending.y === 0) {
                stopWheel();
                writeVelocity(0, 0, 0, 0);
                return;
            }
            wheel.frame = requestAnimationFrame(tick);
        };

        const tickWheelZoom = (now: number) => {
            const wz = wheelZoomRef.current;
            const zoomBounds = zoomRef.current;
            if (!wz || !zoomBounds) return;
            wz.frame = null;
            if (inHandoff()) {
                stopWheelZoom(true);
                writeVelocity(0, 0, 0, 0);
                return;
            }
            const dt = wz.lastTime === null ? 1000 / 60 : now - wz.lastTime;
            wz.lastTime = now;
            const from = cameraRef.current;
            const safeScale = from.scale > 0 ? from.scale : 1;
            const { logScale, done } = stepWallWheelZoom(Math.log(safeScale), wz.targetLogScale, dt);
            const nextScale = clampWallScale(Math.exp(logScale), zoomBounds);
            const nextCam: LatticeCamera = {
                x: wz.anchor.x - wz.worldPoint.x * nextScale,
                y: wz.anchor.y - wz.worldPoint.y * nextScale,
                scale: nextScale,
            };
            publishCamera(nextCam);
            const dtSec = Math.max(0.004, Math.min(dt, WALL_WHEEL_ZOOM_SMOOTHING.maxFrameMs) / 1000);
            writeVelocity((nextCam.x - from.x) / dtSec, (nextCam.y - from.y) / dtSec, (nextCam.scale - from.scale) / dtSec, now);
            if (done) {
                stopWheelZoom(false);
                writeVelocity(0, 0, 0, 0);
                armWheelZoomSettle();
                return;
            }
            wz.frame = requestAnimationFrame(tickWheelZoom);
        };

        // 一次滚动手势锁定在墙上：触控板双指平移时光标不动、墙在动，叠在墙上的东西（bravais 的海报缝）会滑到光标下面，
        // 之后的 wheel 落到它身上、不再经过墙——上一下 wheel 不久之前还在推墙，就接着算墙的（同浏览器原生滚动的锁定）。
        // 锁定时才在 window 上挂监听（平时不拦整页的 wheel）；隔 WHEEL_LATCH_MS 没有 wheel 或光标真的挪开了就解开——
        // 惯性还没停时把光标移到缝里的列表上再滚，滚的是列表，不是墙。
        let latch: { timer: number; x: number; y: number } | null = null;
        const releaseLatch = () => {
            if (!latch) return;
            window.clearTimeout(latch.timer);
            latch = null;
            window.removeEventListener('wheel', onLatchedWheel, { capture: true });
            window.removeEventListener('pointermove', onLatchMove, true);
        };
        const holdLatch = (event: WheelEvent) => {
            if (!latch) {
                latch = { timer: 0, x: event.clientX, y: event.clientY };
                window.addEventListener('wheel', onLatchedWheel, { passive: false, capture: true });
                window.addEventListener('pointermove', onLatchMove, true);
            }
            window.clearTimeout(latch.timer);
            latch.timer = window.setTimeout(releaseLatch, WHEEL_LATCH_MS);
        };
        const onLatchMove = (event: globalThis.PointerEvent) => {
            if (latch && Math.hypot(event.clientX - latch.x, event.clientY - latch.y) > LATCH_MOVE_PX) releaseLatch();
        };
        const onLatchedWheel = (event: WheelEvent) => {
            if (event.target instanceof Node && container.contains(event.target)) return;
            event.stopPropagation();
            onWheel(event);
        };
        const onWheel = (event: WheelEvent) => {
            if (event.ctrlKey || event.metaKey) {
                const zoomBounds = zoomRef.current;
                if (!zoomBounds) return;
                event.preventDefault();
                if (pinchRef.current || inHandoff()) return;
                const { dy } = wallWheelDelta(event, viewportRef.current.height);
                if (dy === 0) return;
                const now = nowMs();
                if (!cachedZoomRect || now - cachedZoomRect.cachedAt > WALL_WHEEL_ZOOM_SMOOTHING.gestureGapMs) {
                    const rect = container.getBoundingClientRect();
                    cachedZoomRect = { left: rect.left, top: rect.top, cachedAt: now };
                } else {
                    cachedZoomRect.cachedAt = now;
                }
                const anchor = { x: event.clientX - cachedZoomRect.left, y: event.clientY - cachedZoomRect.top };
                const factor = Math.min(2, Math.max(0.5, Math.exp(-dy * WHEEL_ZOOM_SENSITIVITY)));
                const isDirectPinch = Boolean(reducedMotion) || (event.deltaMode === 0 && Math.abs(dy) < WALL_WHEEL_SMOOTHING.minNotchPx);

                if (isDirectPinch) {
                    const from = cameraRef.current;
                    stopPan();
                    stopInertia();
                    stopWheel();
                    stopWheelZoom(false);
                    publishCamera(computeAnchoredZoomCamera(from, anchor, anchor, from.scale * factor, zoomBounds));
                    armWheelZoomSettle();
                    return;
                }

                // 鼠标 Ctrl+wheel 分格缩放：在对数尺度空间平滑趋近目标，同时保持光标下世界点零漂移。
                clearWheelZoomSettleTimer();
                const wz = wheelZoomRef.current;
                const from = cameraRef.current;
                const safeFromScale = from.scale > 0 ? from.scale : 1;
                if (!wz || animationRef.current !== wz.handle) {
                    stopPan();
                    stopInertia();
                    stopWheel();
                    stopWheelZoom(false);
                    const targetScale = clampWallScale(safeFromScale * factor, zoomBounds);
                    const worldPoint = {
                        x: (anchor.x - from.x) / safeFromScale,
                        y: (anchor.y - from.y) / safeFromScale,
                    };
                    if (targetScale < safeFromScale - 1e-5) {
                        reserveZoomOut({
                            x: anchor.x - worldPoint.x * targetScale,
                            y: anchor.y - worldPoint.y * targetScale,
                            scale: targetScale,
                        });
                    }
                    const next = {
                        targetLogScale: Math.log(targetScale),
                        anchor,
                        worldPoint,
                        frame: null as number | null,
                        lastTime: null as number | null,
                        handle: {
                            stop: () => {
                                if (wheelZoomRef.current === next) stopWheelZoom(true);
                            },
                        },
                    };
                    wheelZoomRef.current = next;
                    animationRef.current = next.handle;
                    // 首格立即推进一帧步长（零输入滞后），余下部分在 rAF 中平滑落定。
                    const first = stepWallWheelZoom(Math.log(safeFromScale), next.targetLogScale, 1000 / 60);
                    const firstScale = clampWallScale(Math.exp(first.logScale), zoomBounds);
                    publishCamera({
                        x: next.anchor.x - next.worldPoint.x * firstScale,
                        y: next.anchor.y - next.worldPoint.y * firstScale,
                        scale: firstScale,
                    });
                    if (first.done) {
                        stopWheelZoom(false);
                        armWheelZoomSettle();
                        return;
                    }
                    next.lastTime = null;
                    next.frame = requestAnimationFrame(tickWheelZoom);
                    return;
                }

                // 同一次平滑缩放途中再滚一格：在目标尺度上连乘叠加；若光标移动超过 1px 则以当前相机重新锚定。
                const nextTargetScale = clampWallScale(Math.exp(wz.targetLogScale) * factor, zoomBounds);
                wz.targetLogScale = Math.log(nextTargetScale);
                if (Math.hypot(anchor.x - wz.anchor.x, anchor.y - wz.anchor.y) > 1) {
                    wz.anchor = anchor;
                    wz.worldPoint = {
                        x: (anchor.x - from.x) / safeFromScale,
                        y: (anchor.y - from.y) / safeFromScale,
                    };
                }
                if (nextTargetScale < safeFromScale - 1e-5) {
                    reserveZoomOut({
                        x: wz.anchor.x - wz.worldPoint.x * nextTargetScale,
                        y: wz.anchor.y - wz.worldPoint.y * nextTargetScale,
                        scale: nextTargetScale,
                    });
                }
                if (wz.frame === null) {
                    wz.lastTime = null;
                    wz.frame = requestAnimationFrame(tickWheelZoom);
                }
                return;
            }
            event.preventDefault();
            holdLatch(event);
            if (pointerRef.current || pinchRef.current || inHandoff()) return;
            const source = classify(event);
            const { dx, dy } = wallWheelDelta(event, viewportRef.current.height);
            let wheel = wheelRef.current;
            if (source === 'trackpad' || reducedMotion) {
                // 直接跟手：把还没走完的平滑位移一并补上，当帧到位（滚动总量与输入一致）。
                const carry = wheel && animationRef.current === wheel.handle ? wheel.pending : { x: 0, y: 0 };
                const from = cameraRef.current;
                stopPan();
                stopInertia();
                stopWheel();
                stopWheelZoom(true);
                updateCamera(from.x + carry.x - dx, from.y + carry.y - dy);
                return;
            }
            // 鼠标滚轮：位移叠加到剩余里，正在平滑就接着追；否则先停掉别的相机动画（补间、惯性、缩放）再起一段。
            if (!wheel || animationRef.current !== wheel.handle) {
                stopPan();
                stopInertia();
                stopWheel();
                stopWheelZoom(true);
                const next = {
                    pending: { x: 0, y: 0 },
                    frame: null,
                    lastTime: null,
                    handle: { stop: () => { if (wheelRef.current === next) stopWheel(); } },
                };
                wheel = next;
                wheelRef.current = next;
                wheelActiveRef.current = true;
                animationRef.current = next.handle;
                syncMotion();
            }
            wheel.pending = { x: wheel.pending.x - dx, y: wheel.pending.y - dy };
            if (wheel.frame === null) wheel.frame = requestAnimationFrame(tick);
        };
        const cancel = () => {
            activePointersRef.current.clear();
            pointerRef.current = null;
            pinchRef.current = null;
            setInteracting(false);
            velocityTrackerRef.current.reset();
            stopWheelZoom(true);
            writeVelocity(0, 0, 0, 0);
            interrupt();
        };
        // 只按修饰键（按住 Shift 横向滚动时 Shift 会自动重复 keydown）不算键盘输入，不打断平滑滚动。
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') return;
            cancel();
        };
        const endOutside = (event: globalThis.PointerEvent) => {
            const active = activePointersRef.current;
            const hadActive = active.delete(event.pointerId);
            if (pinchRef.current?.ids.includes(event.pointerId)) {
                pinchRef.current = null;
                if (active.size === 0) setInteracting(false);
                if (onSettleBounds) onSettleBounds(cameraRef.current);
                else applyCamera(cameraRef.current, true);
                if (active.size === 0) pointerRef.current = null;
                return;
            }
            if (pointerRef.current?.id === event.pointerId) {
                cancel();
            } else if (hadActive && active.size === 0) {
                pointerRef.current = null;
                setInteracting(false);
            }
        };
        window.addEventListener('pointerup', endOutside);
        window.addEventListener('pointercancel', endOutside);
        container.addEventListener('wheel', onWheel, { passive: false });
        container.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('blur', cancel);
        return () => {
            container.removeEventListener('wheel', onWheel);
            releaseLatch();
            container.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('blur', cancel);
            window.removeEventListener('pointerup', endOutside);
            window.removeEventListener('pointercancel', endOutside);
            cancel();
            stopWheel();
            stopWheelZoom(true);
        };
    }, [animationRef, applyCamera, cameraRef, containerRef, interrupt, onSettleBounds, publishCamera, reducedMotion, reserveZoomOut, setInteracting, stopInertia, stopPan, syncMotion, updateCamera, viewportRef, writeVelocity]);

    return { didDragRef, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture };
};
