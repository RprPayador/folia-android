import { useEffect, useRef } from 'react';
import { effectiveKeyCode, hasBlockingWindow, isTextEntryTarget } from '../../../../utils/keyboardTargets';

// src/library/suites/grid/home/useGrid3DTabKeys.ts
// 网格首页的 Alt+[ / Alt+]：在顶部胶囊的内容页签（含扩展入口）之间循环。无修饰键 Tab / Shift+Tab 留给浏览器原生焦点导航，
// 焦点在页签栏时支持左右方向键与 Home / End。输入框里不抢，上层窗口打开时让路；长按不连发。

type Grid3DTabKeys = {
    isActive: boolean;
    /** Alt+] / Alt+[：下一个 / 上一个页签。 */
    onCycleTab: (delta: 1 | -1) => void;
};

export const useGrid3DTabKeys = (handlers: Grid3DTabKeys) => {
    const latest = useRef(handlers);
    latest.current = handlers;

    useEffect(() => {
        if (!handlers.isActive) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const code = effectiveKeyCode(event);
            const delta: 1 | -1 | null = code === 'BracketLeft' ? -1 : code === 'BracketRight' ? 1 : null;
            if (!delta) return;
            if (isTextEntryTarget(event.target) || hasBlockingWindow()) return;
            event.preventDefault();
            if (event.repeat) return;
            latest.current.onCycleTab(delta);
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [handlers.isActive]);
};
