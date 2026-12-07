import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { calcGeneratorDuration, cubicBezier, spring } from 'framer-motion';
import type { QueueInstance, WallRect } from '../../wall/layout';
import { WALL_REFLOW_SPRING } from '../../wall/wallReflowMotion';
import { ENTRANCE_LIFT } from './tileMotion';

// src/components/app/lattice/useLatticeReflowDriver.ts
// Batched imperative rAF spring driver for Lattice poster reflow (x, y, width, height).
// Replaces per-poster Framer Motion `<motion.article>` instances (~60-150 VisualElements and
// 9 MotionValues each) with one analytical WALL_REFLOW_SPRING loop writing directly to registered
// DOM nodes, skipping width/height mutations for posters that only translate.

const SPRING_STIFFNESS = WALL_REFLOW_SPRING.stiffness;
const SPRING_DAMPING = WALL_REFLOW_SPRING.damping;
const SPRING_ALPHA = SPRING_DAMPING / 2;
const SPRING_OMEGA_D = Math.sqrt(Math.max(1e-6, SPRING_STIFFNESS - SPRING_ALPHA * SPRING_ALPHA));
const SPRING_REST_DELTA = 0.5;
const SPRING_REST_SPEED = 2;
const MAX_FRAME_DT_MS = 50;
const SETTLE_FALLBACK_MS = 1000;

export type ReflowAxisState = {
    value: number;
    velocity: number;
    done: boolean;
};

/**
 * Exact closed-form step of the mass-1 underdamped harmonic oscillator matching
 * `WALL_REFLOW_SPRING = { stiffness: 300, damping: 34 }` with Framer Motion's settle thresholds.
 * Preserves C¹ velocity continuity across mid-flight target interruptions with zero overshoot.
 */
export const stepLatticeReflowAxis = (
    value: number,
    velocity: number,
    target: number,
    dtSec: number,
): ReflowAxisState => {
    const u0 = value - target;
    if (Math.abs(u0) <= SPRING_REST_DELTA && Math.abs(velocity) <= SPRING_REST_SPEED) {
        return { value: target, velocity: 0, done: true };
    }
    if (dtSec <= 0) {
        return { value, velocity, done: false };
    }
    const decay = Math.exp(-SPRING_ALPHA * dtSec);
    const angle = SPRING_OMEGA_D * dtSec;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const u = decay * (u0 * cos + ((velocity + SPRING_ALPHA * u0) / SPRING_OMEGA_D) * sin);
    const v = decay * (velocity * cos - ((SPRING_ALPHA * velocity + SPRING_STIFFNESS * u0) / SPRING_OMEGA_D) * sin);
    if (Math.abs(u) <= SPRING_REST_DELTA && Math.abs(v) <= SPRING_REST_SPEED) {
        return { value: target, velocity: 0, done: true };
    }
    return { value: target + u, velocity: v, done: false };
};

type PosterTrack = {
    x: number;
    vx: number;
    tx: number;
    y: number;
    vy: number;
    ty: number;
    width: number;
    vw: number;
    tw: number;
    height: number;
    vh: number;
    th: number;
    sizeChanging: boolean;
    lastTime: number | null;
};

const stepTrack = (track: PosterTrack, now: number): boolean => {
    const dtMs = track.lastTime === null ? 1000 / 60 : Math.min(MAX_FRAME_DT_MS, Math.max(0, now - track.lastTime));
    track.lastTime = now;
    const dtSec = dtMs / 1000;
    const rx = stepLatticeReflowAxis(track.x, track.vx, track.tx, dtSec);
    const ry = stepLatticeReflowAxis(track.y, track.vy, track.ty, dtSec);
    track.x = rx.value;
    track.vx = rx.velocity;
    track.y = ry.value;
    track.vy = ry.velocity;

    let done = rx.done && ry.done;
    if (track.sizeChanging) {
        const rw = stepLatticeReflowAxis(track.width, track.vw, track.tw, dtSec);
        const rh = stepLatticeReflowAxis(track.height, track.vh, track.th, dtSec);
        track.width = rw.value;
        track.vw = rw.velocity;
        track.height = rh.value;
        track.vh = rh.velocity;
        done = done && rw.done && rh.done;
    }
    return done;
};

// Resting posters sit at `left/top` with `transform: none` so Blink creates zero per-poster
// TransformPaintPropertyNodes during wall pan/Layerize. While a reflow track is active, position
// animates via relative `translate(dx, dy)` offset from the target `left/top` (zero layout) and
// clears `transform` back to '' the frame it settles.
const writePosterNodeStyle = (
    node: HTMLElement,
    x: number,
    y: number,
    targetX: number,
    targetY: number,
    width: number,
    height: number,
    writeSize: boolean,
    settled: boolean,
) => {
    if (settled) {
        node.style.left = `${targetX}px`;
        node.style.top = `${targetY}px`;
        if (node.style.transform) node.style.transform = '';
    } else {
        const dx = x - targetX;
        const dy = y - targetY;
        node.style.transform = Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01
            ? ''
            : `translate(${dx}px, ${dy}px)`;
    }
    if (writeSize) {
        node.style.width = `${width}px`;
        node.style.height = `${height}px`;
    }
};

// Pre-sampled opening-wave spring curve (`stiffness: 360, damping: 24`) shared across all posters
// so WAAPI opening-wave animations reproduce Framer Motion's exact spring drop without JS rAF work.
const ENTRANCE_FADE_MS = 240;
const entranceFadeEase = cubicBezier(0, 0, 0.58, 1);
let cachedEntranceCurve: { durationMs: number; samples: { progress: number; opacity: number }[] } | null = null;
const getEntranceSpringCurve = () => {
    if (cachedEntranceCurve) return cachedEntranceCurve;
    const generator = spring({ stiffness: 360, damping: 24, keyframes: [0, 1] });
    const durationMs = Math.max(120, calcGeneratorDuration(generator, 1));
    const steps = 28;
    const samples: { progress: number; opacity: number }[] = [];
    for (let i = 0; i <= steps; i += 1) {
        const tMs = (durationMs * i) / steps;
        const progress = i === steps ? 1 : generator.next(tMs).value;
        const opacity = tMs >= ENTRANCE_FADE_MS ? 1 : entranceFadeEase(tMs / ENTRANCE_FADE_MS);
        samples.push({ progress, opacity });
    }
    cachedEntranceCurve = { durationMs, samples };
    return cachedEntranceCurve;
};

/** Builds single-track relative WAAPI keyframes matching the opening-wave spring landing (y - 90 -> 0, scale 0.88 -> 1, 240ms ease-out fade). */
export const buildLatticeEntranceKeyframes = (): { keyframes: Keyframe[]; durationMs: number } => {
    const { durationMs, samples } = getEntranceSpringCurve();
    const keyframes: Keyframe[] = samples.map(({ progress, opacity }, index) => {
        if (index === samples.length - 1) {
            return { transform: 'translateY(0px) scale(1)', opacity: 1 };
        }
        const offsetY = -ENTRANCE_LIFT * (1 - progress);
        const currentScale = 0.88 + 0.12 * progress;
        return {
            transform: `translateY(${offsetY}px) scale(${currentScale})`,
            opacity,
        };
    });
    return { keyframes, durationMs };
};

export type LatticeReflowDriverResult = {
    nodesRef: React.RefObject<Map<string, HTMLElement>>;
    registerPosterNode: (instanceId: string, node: HTMLElement | null) => void;
    /** Returns the live in-flight rect when a poster is mid-reflow, or null when settled. */
    getLiveRect: (instanceId: string) => WallRect | null;
    /** The expanded `instanceId` whose expansion spring has settled, or null while growing. */
    settledExpandedId: string | null;
};

export function useLatticeReflowDriver({
    instances,
    layout,
    activePosterId,
    reducedMotion,
}: {
    instances: readonly QueueInstance[];
    layout: ReadonlyMap<string, WallRect>;
    activePosterId: string | null;
    reducedMotion: boolean;
}): LatticeReflowDriverResult {
    const nodesRef = useRef<Map<string, HTMLElement>>(new Map());
    const committedRectsRef = useRef<Map<string, WallRect>>(new Map());
    const tracksRef = useRef<Map<string, PosterTrack>>(new Map());
    const rafRef = useRef<number | null>(null);
    const activePosterIdRef = useRef(activePosterId);
    activePosterIdRef.current = activePosterId;
    const [settledExpandedId, setSettledExpandedId] = useState<string | null>(null);

    const registerPosterNode = useCallback((instanceId: string, node: HTMLElement | null) => {
        if (node) nodesRef.current.set(instanceId, node);
        else nodesRef.current.delete(instanceId);
    }, []);

    const getLiveRect = useCallback((instanceId: string): WallRect | null => {
        const track = tracksRef.current.get(instanceId);
        if (!track) return null;
        return { x: track.x, y: track.y, width: track.width, height: track.height };
    }, []);

    const stopLoop = useCallback(() => {
        if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
    }, []);

    const tick = useCallback((now: number) => {
        rafRef.current = null;
        const tracks = tracksRef.current;
        const nodes = nodesRef.current;
        let expandedJustSettled: string | null = null;

        for (const [instanceId, track] of [...tracks]) {
            const done = stepTrack(track, now);
            const node = nodes.get(instanceId);
            if (done) {
                if (node) writePosterNodeStyle(node, track.tx, track.ty, track.tx, track.ty, track.tw, track.th, track.sizeChanging, true);
                tracks.delete(instanceId);
                if (instanceId === activePosterIdRef.current) {
                    expandedJustSettled = instanceId;
                }
            } else if (node) {
                writePosterNodeStyle(node, track.x, track.y, track.tx, track.ty, track.width, track.height, track.sizeChanging, false);
            }
        }

        if (expandedJustSettled !== null) {
            setSettledExpandedId(prev => (prev === expandedJustSettled ? prev : expandedJustSettled));
        }
        if (tracks.size > 0) {
            rafRef.current = requestAnimationFrame(tick);
        }
    }, []);

    const scheduleTick = useCallback(() => {
        if (rafRef.current === null) {
            rafRef.current = requestAnimationFrame(tick);
        }
    }, [tick]);

    useLayoutEffect(() => {
        const now = performance.now();
        const tracks = tracksRef.current;
        const committed = committedRectsRef.current;
        const nodes = nodesRef.current;
        const mountedIds = new Set<string>();

        for (const instance of instances) {
            const id = instance.instanceId;
            mountedIds.add(id);
            const nextRect = layout.get(id) ?? instance;
            const prevRect = committed.get(id);
            const existing = tracks.get(id);

            if (!prevRect) {
                committed.set(id, { x: nextRect.x, y: nextRect.y, width: nextRect.width, height: nextRect.height });
                continue;
            }

            if (reducedMotion) {
                if (existing) {
                    tracks.delete(id);
                    const node = nodes.get(id);
                    if (node) writePosterNodeStyle(node, nextRect.x, nextRect.y, nextRect.x, nextRect.y, nextRect.width, nextRect.height, true, true);
                }
                committed.set(id, { x: nextRect.x, y: nextRect.y, width: nextRect.width, height: nextRect.height });
                continue;
            }

            const changed = prevRect.x !== nextRect.x
                || prevRect.y !== nextRect.y
                || prevRect.width !== nextRect.width
                || prevRect.height !== nextRect.height;

            if (changed) {
                let startX = prevRect.x;
                let startVx = 0;
                let startY = prevRect.y;
                let startVy = 0;
                let startW = prevRect.width;
                let startVw = 0;
                let startH = prevRect.height;
                let startVh = 0;
                if (existing) {
                    stepTrack(existing, now);
                    startX = existing.x;
                    startVx = existing.vx;
                    startY = existing.y;
                    startVy = existing.vy;
                    startW = existing.width;
                    startVw = existing.vw;
                    startH = existing.height;
                    startVh = existing.vh;
                }
                const sizeChanging = Math.abs(startW - nextRect.width) > 0.01
                    || Math.abs(startH - nextRect.height) > 0.01
                    || Math.abs(startVw) > 0.01
                    || Math.abs(startVh) > 0.01;
                tracks.set(id, {
                    x: startX,
                    vx: startVx,
                    tx: nextRect.x,
                    y: startY,
                    vy: startVy,
                    ty: nextRect.y,
                    width: startW,
                    vw: startVw,
                    tw: nextRect.width,
                    height: startH,
                    vh: startVh,
                    th: nextRect.height,
                    sizeChanging,
                    lastTime: null,
                });
                const node = nodes.get(id);
                if (node) {
                    if (typeof node.getAnimations === 'function') {
                        for (const anim of node.getAnimations()) anim.cancel();
                    }
                    writePosterNodeStyle(node, startX, startY, nextRect.x, nextRect.y, startW, startH, sizeChanging, false);
                }
                committed.set(id, { x: nextRect.x, y: nextRect.y, width: nextRect.width, height: nextRect.height });
            } else if (existing) {
                // Re-apply in-flight rect after an unrelated PosterWall render so React's target
                // inline style never flashes the destination for a frame.
                const node = nodes.get(id);
                if (node) writePosterNodeStyle(node, existing.x, existing.y, existing.tx, existing.ty, existing.width, existing.height, existing.sizeChanging, false);
            }
        }

        // Prune unmounted posters from caches.
        for (const id of [...committed.keys()]) {
            if (!mountedIds.has(id)) {
                committed.delete(id);
                tracks.delete(id);
            }
        }

        if (tracks.size > 0) {
            scheduleTick();
        } else {
            stopLoop();
        }

        if (activePosterId === null) {
            setSettledExpandedId(prev => (prev === null ? prev : null));
        } else if (reducedMotion || !tracks.has(activePosterId)) {
            setSettledExpandedId(prev => (prev === activePosterId ? prev : activePosterId));
        } else {
            setSettledExpandedId(prev => (prev === null ? prev : null));
        }
    }, [activePosterId, instances, layout, reducedMotion, scheduleTick, stopLoop]);

    // Ceiling fallback mirroring useLatticeExpansionSettled in case an external interruption
    // delays settlement while expanded stays true.
    useEffect(() => {
        if (!activePosterId || settledExpandedId === activePosterId) return;
        const timer = window.setTimeout(() => {
            if (activePosterIdRef.current === activePosterId) {
                setSettledExpandedId(activePosterId);
            }
        }, SETTLE_FALLBACK_MS);
        return () => window.clearTimeout(timer);
    }, [activePosterId, settledExpandedId]);

    useEffect(() => stopLoop, [stopLoop]);

    return { nodesRef, registerPosterNode, getLiveRect, settledExpandedId };
}
