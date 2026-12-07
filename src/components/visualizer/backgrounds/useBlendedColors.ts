import { useEffect, useMemo, useRef, useState } from 'react';
import type { MotionValue } from 'framer-motion';
import { mixColors } from '../../../utils/colorMix';
import { progressSince } from '../../../services/automix/handoffProgress';

// src/components/visualizer/backgrounds/useBlendedColors.ts
// For a background that changes its colours in place rather than as a new copy (its entry has no
// `song`; a second WebGL copy on every song change would hold up the page): the colours it draws,
// blended from the ones on screen over `blendMs` (VisualizerBackgroundRenderProps), the soft focus's
// length where the host plays transitions and 0 where it changes at once. During a blend's song
// hand-off the blend plays along the hand-off instead (`blendProgress`), as long as the blend.

/** The soft focus's own ease out, near enough for colours. */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

const sameColors = (left: readonly string[], right: readonly string[]) => (
    left.length === right.length && left.every((color, index) => color === right[index])
);

const mixColorList = (from: readonly string[], to: readonly string[], t: number): readonly string[] => (
    t >= 1 ? to : to.map((color, index) => mixColors(from[index], color, t))
);

/**
 * Stateful imperative color interpolator for shader/canvas backgrounds that own their own frame
 * loop, allowing smooth ease-out or handoff-driven color blends with zero per-frame React renders.
 */
export function createColorBlender(initialColors: readonly string[]) {
    let drawn: readonly string[] = [...initialColors];
    let from: readonly string[] = drawn;
    let target: readonly string[] = drawn;
    let durationMs = 0;
    let startedAt = 0;
    let active = false;

    return {
        getDrawn: () => drawn,
        isActive: () => active,
        setTarget(nextColors: readonly string[], nextDurationMs: number, now: number) {
            if (sameColors(drawn, nextColors)) {
                from = drawn;
                target = nextColors;
                active = false;
                return { changed: false, active: false, colors: drawn };
            }
            if (nextDurationMs <= 0 || drawn.length !== nextColors.length) {
                drawn = [...nextColors];
                from = drawn;
                target = drawn;
                durationMs = 0;
                active = false;
                return { changed: true, active: false, colors: drawn };
            }
            from = drawn;
            target = [...nextColors];
            durationMs = nextDurationMs;
            startedAt = now;
            active = true;
            return { changed: false, active: true, colors: drawn };
        },
        sample(now: number) {
            if (!active) return { changed: false, active: false, colors: drawn };
            const t = durationMs <= 0 ? 1 : Math.min(1, Math.max(0, (now - startedAt) / durationMs));
            const eased = t >= 1 ? 1 : easeOut(t);
            drawn = mixColorList(from, target, eased);
            if (t >= 1) active = false;
            return { changed: true, active, colors: drawn };
        },
        sampleProgress(value: number, start: number) {
            const p = progressSince(value, start);
            drawn = mixColorList(from, target, p);
            active = p < 1;
            return { changed: true, active, colors: drawn };
        },
    };
}

export type ColorBlender = ReturnType<typeof createColorBlender>;

/**
 * Imperative variant of `useBlendedColors` for WebGL/canvas backgrounds: runs the exact same blend
 * curve and notifies `onColors` directly without triggering per-frame React state re-renders.
 */
export const useImperativeBlendedColors = (
    colors: readonly string[],
    durationMs: number,
    onColors: (next: readonly string[]) => void,
    progress?: MotionValue<number>,
) => {
    const key = colors.join('|');
    const target = useMemo(() => key.split('|'), [key]);
    const blenderRef = useRef<ColorBlender | null>(null);
    if (!blenderRef.current) {
        blenderRef.current = createColorBlender(target);
    }
    const onColorsRef = useRef(onColors);
    onColorsRef.current = onColors;

    useEffect(() => {
        const blender = blenderRef.current!;
        const start = progress?.get() ?? 1;
        if (progress && start < 1 && durationMs > 0 && blender.getDrawn().length === target.length) {
            blender.setTarget(target, durationMs, performance.now());
            const follow = (value: number) => {
                const step = blender.sampleProgress(value, start);
                onColorsRef.current(step.colors);
            };
            return progress.on('change', follow);
        }
        const res = blender.setTarget(target, durationMs, performance.now());
        if (res.changed) {
            onColorsRef.current(res.colors);
            return undefined;
        }
        if (!res.active) return undefined;
        let frame = 0;
        const step = (now: number) => {
            const next = blender.sample(now);
            if (next.changed) onColorsRef.current(next.colors);
            if (next.active) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [target, durationMs, progress]);

    return blenderRef;
};

/**
 * `colors` as drawn: a change blends from what is drawn to them over `durationMs`; with 0, at once.
 * With `progress`, along it (0..1) from where it stood when the change came, so colours that arrive
 * late in a hand-off still blend in; once it is gone, the rest of a blend runs over `durationMs`.
 */
export const useBlendedColors = (
    colors: readonly string[],
    durationMs: number,
    progress?: MotionValue<number>,
): readonly string[] => {
    const key = colors.join('|');
    // The same array while the colours stay the same, though `colors` is a new one each render.
    const target = useMemo(() => key.split('|'), [key]);
    const [drawn, setDrawn] = useState<readonly string[]>(target);
    // What is on screen now, also partway through a blend, so a new change blends on from there.
    const drawnRef = useRef<readonly string[]>(target);

    useEffect(() => {
        const from = drawnRef.current;
        const show = (next: readonly string[]) => {
            drawnRef.current = next;
            setDrawn(next);
        };
        if (sameColors(from, target)) return undefined;
        if (durationMs <= 0 || from.length !== target.length) {
            show(target);
            return undefined;
        }
        const mixed = (t: number) => (t >= 1 ? target : target.map((to, index) => mixColors(from[index], to, t)));
        const start = progress?.get() ?? 1;
        if (progress && start < 1) {
            // Evenly: the hand-off's progress brings its own curve.
            const follow = (value: number) => show(mixed(progressSince(value, start)));
            return progress.on('change', follow);
        }
        const startedAt = performance.now();
        let frame = 0;
        const step = (now: number) => {
            const t = Math.min(1, (now - startedAt) / durationMs);
            show(mixed(t >= 1 ? 1 : easeOut(t)));
            if (t < 1) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [target, durationMs, progress]);

    return durationMs <= 0 ? target : drawn;
};
