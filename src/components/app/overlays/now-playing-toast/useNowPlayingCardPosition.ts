import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type KeyboardEvent, type RefObject } from 'react';
import { useMotionValue, type MotionValue } from 'framer-motion';
import { useStageSettingsStore } from '../../../../stores/useStageSettingsStore';
import { cardPositionBounds, clampCardPoint, relativeCardPosition, resolveCardPoint, type CardViewport, type NowPlayingCardPosition } from '../../../../utils/nowPlayingCardPosition';
import { useNowPlayingCardLayoutStore } from './nowPlayingCardLayoutStore';

const BUTTON_NUDGE_STEP_PX = 16;
const BUTTON_NUDGE_COARSE_STEP_PX = 48;

export type NowPlayingCardBoundary = {
    up: boolean;
    down: boolean;
    left: boolean;
    right: boolean;
};

const computeBoundary = (point: NowPlayingCardPosition, vp: CardViewport): NowPlayingCardBoundary => {
    const bounds = cardPositionBounds(vp);
    return {
        left: point.x <= bounds.left + 0.5,
        right: point.x >= bounds.right - 0.5,
        up: point.y <= bounds.top + 0.5,
        down: point.y >= bounds.bottom - 0.5,
    };
};

// Pointer-frequency positions stay in MotionValues; only Save writes the settings store.
export const useNowPlayingCardPosition = (
    frame: RefObject<HTMLDivElement | null>,
    size: { width: number; height: number },
    bottom: MotionValue<number>,
    visible: boolean,
    invalidate: () => void,
    /** A position from elsewhere (an OBS source has no copy of the settings store); undefined reads the store. */
    savedOverride?: NowPlayingCardPosition | null,
) => {
    const stored = useStageSettingsStore(state => state.stageTrackPillPosition);
    const saved = savedOverride === undefined ? stored : savedOverride;
    const positioning = useNowPlayingCardLayoutStore(state => state.isPositioning);
    const left = useMotionValue(24);
    const top = useMotionValue(0);
    const draft = useRef<NowPlayingCardPosition | null>(saved);
    const dragging = useRef<{ id: number; dx: number; dy: number } | null>(null);
    const [discreteState, setDiscreteState] = useState<{
        point: NowPlayingCardPosition;
        atBoundary: NowPlayingCardBoundary;
        announcementSeq: number;
    }>({
        point: { x: 24, y: 0 },
        atBoundary: { up: false, down: false, left: false, right: false },
        announcementSeq: 0,
    });
    const viewport = (): CardViewport => ({
        width: window.innerWidth, height: window.innerHeight,
        cardWidth: frame.current?.offsetWidth ?? size.width,
        cardHeight: frame.current?.offsetHeight ?? size.height,
    });
    const syncDiscrete = (point: NowPlayingCardPosition, vp: CardViewport, announce: boolean) => {
        const atBoundary = computeBoundary(point, vp);
        const rounded = { x: Math.round(point.x), y: Math.round(point.y) };
        setDiscreteState(prev => ({
            point: rounded,
            atBoundary,
            announcementSeq: announce ? prev.announcementSeq + 1 : prev.announcementSeq,
        }));
    };
    const move = (point: NowPlayingCardPosition) => {
        const vp = viewport();
        const clamped = clampCardPoint(point, vp);
        left.set(clamped.x);
        top.set(clamped.y);
        invalidate();
        return { clamped, vp };
    };
    const apply = () => {
        const { clamped, vp } = move(resolveCardPoint(positioning ? draft.current : saved, viewport(), bottom.get()));
        if (positioning) syncDiscrete(clamped, vp, false);
    };

    useLayoutEffect(() => {
        draft.current = saved;
        dragging.current = null;
        if (!positioning) {
            setDiscreteState(prev => (prev.announcementSeq === 0 ? prev : { ...prev, announcementSeq: 0 }));
        }
    }, [positioning, saved]);
    useLayoutEffect(() => {
        if (positioning && visible) frame.current?.querySelector('button')?.focus({ preventScroll: true });
    }, [positioning, visible]);
    useLayoutEffect(() => {
        if (!visible) return;
        apply();
        const unsubscribe = bottom.on('change', () => {
            if (!(positioning ? draft.current : saved)) apply();
        });
        window.addEventListener('resize', apply);
        return () => { unsubscribe(); window.removeEventListener('resize', apply); };
    }, [positioning, saved, visible, size.width, size.height]);
    useEffect(() => {
        if (!positioning) return;
        const escape = (event: globalThis.KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            useNowPlayingCardLayoutStore.getState().finishPositioning();
        };
        window.addEventListener('keydown', escape, true);
        return () => window.removeEventListener('keydown', escape, true);
    }, [positioning]);

    const finish = () => useNowPlayingCardLayoutStore.getState().finishPositioning();
    const save = () => {
        useStageSettingsStore.getState().handleSetStageTrackPillPosition(draft.current);
        finish();
    };
    const reset = () => {
        draft.current = null;
        const { clamped, vp } = move(resolveCardPoint(null, viewport(), bottom.get()));
        syncDiscrete(clamped, vp, true);
    };
    const update = (point: NowPlayingCardPosition, announce = false) => {
        const { clamped, vp } = move(point);
        draft.current = relativeCardPosition(clamped, vp);
        if (announce) syncDiscrete(clamped, vp, true);
    };
    /** Single-pointer or keyboard discrete nudge by (dx, dy) in pixels. */
    const nudge = (dx: number, dy: number, coarse = false) => {
        if (!positioning) return;
        const scale = coarse ? BUTTON_NUDGE_COARSE_STEP_PX : BUTTON_NUDGE_STEP_PX;
        update({ x: left.get() + dx * scale, y: top.get() + dy * scale }, true);
    };
    const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
        if (!positioning || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        dragging.current = { id: event.pointerId, dx: event.clientX - left.get(), dy: event.clientY - top.get() };
    };
    const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
        const drag = dragging.current;
        if (!positioning || !drag || drag.id !== event.pointerId) return;
        event.preventDefault();
        update({ x: event.clientX - drag.dx, y: event.clientY - drag.dy }, false);
    };
    const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
        if (dragging.current?.id !== event.pointerId) return;
        dragging.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        syncDiscrete({ x: left.get(), y: top.get() }, viewport(), true);
    };
    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
        if (!positioning) return;
        if (event.key === ' ' || event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        const step = event.shiftKey ? 10 : 1;
        const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
        if (!delta) return;
        event.preventDefault();
        event.stopPropagation();
        update({ x: left.get() + delta[0], y: top.get() + delta[1] }, true);
    };

    return {
        positioning, save, cancel: finish, reset, nudge,
        currentPoint: discreteState.point,
        atBoundary: discreteState.atBoundary,
        announcementSeq: discreteState.announcementSeq,
        style: saved !== null || positioning ? { left, top } : { left: 24, bottom },
        handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onLostPointerCapture: () => { dragging.current = null; }, onKeyDown },
    };
};
