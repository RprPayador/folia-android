import { useEffect, useState } from 'react';

// src/components/wall/useWallChromeIdle.ts
// 墙面悬浮控件（返回、工具 / 定位、展开卡里的播放条）的空闲时钟：没有任何指针、按键、滚轮动作过 idleMs 之后
// 报告空闲，控件据此隐去；任何一次按下、移动、按键或滚轮都会把它叫醒并重新计时。
// 隐不隐由样式决定（只有 Android 壳下才隐去，见 android.css），桌面端照旧常驻。

/** 空闲多久算空闲（毫秒）。 */
export const WALL_CHROME_IDLE_MS = 3500;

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
        let timer = window.setTimeout(() => setIsIdle(true), idleMs);
        const wake = () => {
            setIsIdle(current => (current ? false : current));
            window.clearTimeout(timer);
            timer = window.setTimeout(() => setIsIdle(true), idleMs);
        };
        // 触屏的 pointermove 在拖动墙面时一直在发，也算活动；鼠标的移动同样算。
        window.addEventListener('pointerdown', wake, { passive: true });
        window.addEventListener('pointermove', wake, { passive: true });
        window.addEventListener('keydown', wake);
        window.addEventListener('wheel', wake, { passive: true });
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener('pointerdown', wake);
            window.removeEventListener('pointermove', wake);
            window.removeEventListener('keydown', wake);
            window.removeEventListener('wheel', wake);
        };
    }, [enabled, idleMs]);

    return isIdle;
}
