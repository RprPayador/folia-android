import { useEffect, useState } from 'react';

// src/components/wall/useWallChromeIdle.ts
// 墙面悬浮控件（返回、工具 / 定位、展开卡里的播放条）的空闲时钟：没有任何指针、按键、滚轮动作过 idleMs 之后
// 报告空闲，控件据此隐去；任何一次按下、移动、按键或滚轮都会把它叫醒并重新计时。
// 隐不隐由样式决定（只有 Android 壳下才隐去，见 android.css），桌面端照旧常驻。
// 所有挂载中的控件共享同一套被动 window 监听与单定时器调度：连续拖动 / 缩放期间每次 pointermove 只写一个
// 时间戳，不反复 clearTimeout / setTimeout，也不向已经清醒的组件派发 React setState。

/** 空闲多久算空闲（毫秒）。 */
export const WALL_CHROME_IDLE_MS = 3500;

type IdleSubscriber = {
    idleMs: number;
    idle: boolean;
    onChange: (idle: boolean) => void;
};

const subscribers = new Set<IdleSubscriber>();
let lastActivityAt = 0;
let sharedTimer: number | null = null;
let listenersAttached = false;

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const scheduleCheck = () => {
    if (sharedTimer !== null) {
        window.clearTimeout(sharedTimer);
        sharedTimer = null;
    }
    if (subscribers.size === 0) return;
    const now = nowMs();
    let nextDelay = Number.POSITIVE_INFINITY;
    for (const sub of subscribers) {
        if (sub.idle) continue;
        const remaining = sub.idleMs - (now - lastActivityAt);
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

const attachListeners = () => {
    if (listenersAttached) return;
    listenersAttached = true;
    lastActivityAt = nowMs();
    // 触屏的 pointermove 在拖动墙面时一直在发，也算活动；鼠标的移动同样算。
    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('pointermove', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity);
    window.addEventListener('wheel', handleActivity, { passive: true });
};

const detachListenersIfUnused = () => {
    if (!listenersAttached || subscribers.size > 0) return;
    listenersAttached = false;
    if (sharedTimer !== null) {
        window.clearTimeout(sharedTimer);
        sharedTimer = null;
    }
    window.removeEventListener('pointerdown', handleActivity);
    window.removeEventListener('pointermove', handleActivity);
    window.removeEventListener('keydown', handleActivity);
    window.removeEventListener('wheel', handleActivity);
};

/**
 * @param enabled 为 false 时不计时（面板开着、控件正被操作时）。
 * @param idleMs 空闲阈值。
 * @returns 此刻是否空闲。
 */
export function useWallChromeIdle(enabled = true, idleMs = WALL_CHROME_IDLE_MS): boolean {
    const [isIdle, setIsIdle] = useState(false);

    useEffect(() => {
        if (!enabled) {
            setIsIdle(false);
            return undefined;
        }
        const subscriber: IdleSubscriber = {
            idleMs,
            idle: false,
            onChange: setIsIdle,
        };
        subscribers.add(subscriber);
        attachListeners();
        lastActivityAt = nowMs();
        scheduleCheck();
        return () => {
            subscribers.delete(subscriber);
            detachListenersIfUnused();
        };
    }, [enabled, idleMs]);

    return isIdle;
}
