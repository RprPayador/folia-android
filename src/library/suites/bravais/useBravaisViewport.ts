import { useEffect, useState, type RefObject } from 'react';
import type { WallView } from '../../../components/wall/wallView';
import { isAndroidRuntime } from '../../../platform/runtime';
import { getBravaisScale } from './bravaisConstants';

// src/library/suites/bravais/useBravaisViewport.ts
// stage 的视口尺寸与相机缩放：ResizeObserver 量出来，只有尺寸真的变了才写 state（离散；缩放档位按宽度断点）。
// 还没量到之前是 null：墙不画，免得用默认尺寸摆一遍再挪。

const readInitialAndroidView = (): WallView | null => {
    if (!isAndroidRuntime() || typeof window === 'undefined') return null;
    const width = Math.round(window.innerWidth);
    const height = Math.round(window.innerHeight);
    if (width <= 0 || height <= 0) return null;
    return { width, height, scale: getBravaisScale(width) };
};

export const useBravaisViewport = (rootRef: RefObject<HTMLElement | null>): WallView | null => {
    // On Android, BravaisStage fills the full viewport; seeding from window.innerWidth/innerHeight
    // avoids a frame-0 synchronous clientWidth/clientHeight forced layout (~10ms) and an extra empty mount pass.
    const [view, setView] = useState<WallView | null>(readInitialAndroidView);

    useEffect(() => {
        const root = rootRef.current;
        if (!root) return;
        const update = (width: number, height: number) => {
            if (width <= 0 || height <= 0) return;
            setView(current => (
                current && current.width === width && current.height === height
                    ? current
                    : { width, height, scale: getBravaisScale(width) }
            ));
        };
        if (!isAndroidRuntime()) {
            update(root.clientWidth, root.clientHeight);
        }
        const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width, entry.contentRect.height));
        observer.observe(root);
        return () => observer.disconnect();
    }, [rootRef]);

    return view;
};
