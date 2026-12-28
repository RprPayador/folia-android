import { useEffect, useRef, useState, type RefObject } from 'react';

// src/components/wall/useWallChromeIdle.ts
// 墙面悬浮控件（返回、工具 / 定位、展开卡里的播放条）的空闲时钟：没有任何指针、按键、滚轮或焦点动作过 idleMs 之后
// 报告空闲，控件据此隐去；任何一次按下、移动、按键、滚轮或 focusin 都会把它叫醒并重新计时。
// 若调用方通过 pauseOnFocusWithin 传入受监控容器引用，当焦点停留在容器内部时暂停空闲倒计时。
// 隐不隐由样式决定（只有 Android 壳下才隐去，见 android.css），桌面端照旧常驻。
// 所有挂载中的控件共享同一套被动 window 监听与单定时器调度：连续拖动 / 缩放期间每次 pointermove 只写一个
// 时间戳，不反复 clearTimeout / setTimeout，也不向已经清醒的组件派发 React setState。

/** 空闲多久算空闲（毫秒）。 */
export const WALL_CHROME_IDLE_MS = 3500;

export type WallChromeIdleFocusTarget =
    | RefObject<HTMLElement | null>
    | ReadonlyArray<RefObject<HTMLElement | null>>;

export type UseWallChromeIdleOptions = {
    /** 焦点停留在任一目标容器内部时暂停空闲倒计时并维持清醒。 */
    pauseOnFocusWithin?: WallChromeIdleFocusTarget;
};

type IdleSubscriber = {
    idleMs: number;
    idle: boolean;
    resumedAt: number;
    isPaused?: (activeNode: Node | null) => boolean;
    onChange: (idle: boolean) => void;
};

type InputModality = 'keyboard' | 'pointer' | 'unknown';

const subscribers = new Set<IdleSubscriber>();
let lastActivityAt = 0;
let sharedTimer: number | null = null;
let listenersAttached = false;
let modalityMountCount = 0;
let lastInputModality: InputModality = 'unknown';

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const isTargetRefList = (
    targets: WallChromeIdleFocusTarget,
): targets is ReadonlyArray<RefObject<HTMLElement | null>> => Array.isArray(targets);

const nodeInsideTargets = (node: Node | null, targets?: WallChromeIdleFocusTarget): boolean => {
    if (!node || !targets) return false;
    if (isTargetRefList(targets)) {
        return targets.some(ref => Boolean(ref.current?.contains(node)));
    }
    return Boolean(targets.current?.contains(node));
};

const matchesFocusVisible = (node: Node): boolean => {
    if (!(node instanceof Element) || typeof node.matches !== 'function') {
        return false;
    }
    try {
        return node.matches(':focus-visible');
    } catch {
        return false;
    }
};

const isTextEntryElement = (node: Node): boolean => {
    if (node instanceof HTMLTextAreaElement) return true;
    if (node instanceof HTMLElement && node.isContentEditable) return true;
    if (node instanceof HTMLInputElement) {
        const type = (node.type || 'text').toLowerCase();
        return (
            type === 'text'
            || type === 'search'
            || type === 'email'
            || type === 'url'
            || type === 'tel'
            || type === 'password'
            || type === 'number'
        );
    }
    return false;
};

const shouldPauseForFocusedNode = (node: Node | null, targets?: WallChromeIdleFocusTarget): boolean => {
    if (!node || !nodeInsideTargets(node, targets)) return false;
    if (lastInputModality === 'pointer') {
        return isTextEntryElement(node) && matchesFocusVisible(node);
    }
    return true;
};

const getActiveNode = (): Node | null => (
    typeof document !== 'undefined' && document.activeElement instanceof Node
        ? document.activeElement
        : null
);

const scheduleCheck = (activeOverride?: Node | null) => {
    if (sharedTimer !== null) {
        window.clearTimeout(sharedTimer);
        sharedTimer = null;
    }
    if (subscribers.size === 0) return;
    const now = nowMs();
    const activeNode = activeOverride !== undefined ? activeOverride : getActiveNode();
    let nextDelay = Number.POSITIVE_INFINITY;
    for (const sub of subscribers) {
        if (sub.idle) continue;
        if (sub.isPaused?.(activeNode)) continue;
        const baseline = Math.max(lastActivityAt, sub.resumedAt);
        const remaining = sub.idleMs - (now - baseline);
        if (remaining <= 0) {
            sub.idle = true;
            sub.onChange(true);
        } else if (remaining < nextDelay) {
            nextDelay = remaining;
        }
    }
    if (Number.isFinite(nextDelay)) {
        sharedTimer = window.setTimeout(() => {
            sharedTimer = null;
            scheduleCheck();
        }, Math.max(16, Math.ceil(nextDelay)));
    }
};

const handleActivity = () => {
    lastActivityAt = nowMs();
    let wokeAny = false;
    for (const sub of subscribers) {
        if (!sub.idle) continue;
        sub.idle = false;
        sub.onChange(false);
        wokeAny = true;
    }
    // 只有从空闲醒来或尚无在途定时器时才重新排队；持续拖动期间零定时器重建。
    if (wokeAny || sharedTimer === null) {
        scheduleCheck();
    }
};

const handleFocusOut = (event: FocusEvent) => {
    const leavingNode = event.target instanceof Node ? event.target : null;
    const enteringNode = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    const now = nowMs();
    let resumedAny = false;
    for (const sub of subscribers) {
        if (sub.idle || !sub.isPaused) continue;
        if (sub.isPaused(leavingNode) && !sub.isPaused(enteringNode)) {
            sub.resumedAt = now;
            resumedAny = true;
        }
    }
    if (resumedAny && sharedTimer === null) {
        scheduleCheck(enteringNode);
    }
};

const handlePointerDown = () => {
    lastInputModality = 'pointer';
    if (subscribers.size > 0) {
        handleActivity();
    }
};

const handleKeyDown = () => {
    lastInputModality = 'keyboard';
    if (subscribers.size > 0) {
        handleActivity();
    }
};

const attachModalityListeners = () => {
    if (typeof window === 'undefined') return;
    modalityMountCount += 1;
    if (modalityMountCount === 1) {
        window.addEventListener('pointerdown', handlePointerDown, { passive: true, capture: true });
        window.addEventListener('keydown', handleKeyDown, { passive: true, capture: true });
    }
};

const detachModalityListeners = () => {
    if (typeof window === 'undefined') return;
    if (modalityMountCount <= 0) return;
    modalityMountCount -= 1;
    if (modalityMountCount === 0) {
        window.removeEventListener('pointerdown', handlePointerDown, { capture: true });
        window.removeEventListener('keydown', handleKeyDown, { capture: true });
        lastInputModality = 'unknown';
    }
};

const attachListeners = () => {
    if (listenersAttached) return;
    listenersAttached = true;
    lastActivityAt = nowMs();
    // 触屏的 pointermove 在拖动墙面时一直在发，也算活动；鼠标的移动同样算。
    window.addEventListener('pointermove', handleActivity, { passive: true });
    window.addEventListener('wheel', handleActivity, { passive: true });
    window.addEventListener('focusin', handleActivity);
    window.addEventListener('focusout', handleFocusOut);
};

const detachListenersIfUnused = () => {
    if (!listenersAttached || subscribers.size > 0) return;
    listenersAttached = false;
    if (sharedTimer !== null) {
        window.clearTimeout(sharedTimer);
        sharedTimer = null;
    }
    window.removeEventListener('pointermove', handleActivity);
    window.removeEventListener('wheel', handleActivity);
    window.removeEventListener('focusin', handleActivity);
    window.removeEventListener('focusout', handleFocusOut);
};

/**
 * @param enabled 为 false 时不计时（面板开着、控件正被操作时）。
 * @param idleMs 空闲阈值。
 * @param options 可选焦点驻留暂停配置。
 * @returns 此刻是否空闲。
 */
export function useWallChromeIdle(
    enabled = true,
    idleMs = WALL_CHROME_IDLE_MS,
    options?: UseWallChromeIdleOptions,
): boolean {
    const [isIdle, setIsIdle] = useState(false);
    const pauseTargetsRef = useRef<WallChromeIdleFocusTarget | undefined>(options?.pauseOnFocusWithin);
    pauseTargetsRef.current = options?.pauseOnFocusWithin;

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        attachModalityListeners();
        return () => {
            detachModalityListeners();
        };
    }, []);

    useEffect(() => {
        if (!enabled) {
            setIsIdle(false);
            return undefined;
        }
        const now = nowMs();
        const subscriber: IdleSubscriber = {
            idleMs,
            idle: false,
            resumedAt: now,
            isPaused: activeNode => shouldPauseForFocusedNode(activeNode, pauseTargetsRef.current),
            onChange: setIsIdle,
        };
        subscribers.add(subscriber);
        attachListeners();
        lastActivityAt = now;
        scheduleCheck();
        return () => {
            subscribers.delete(subscriber);
            detachListenersIfUnused();
        };
    }, [enabled, idleMs]);

    return isIdle;
}
