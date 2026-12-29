import { useEffect, useMemo, useState, type RefObject } from 'react';
import {
    computeHexViewportRadii,
    DEFAULT_HEX_CLIP_BUFFER,
    DEFAULT_HEX_RENDER_BUFFER_FACTOR,
    type HexLayoutMetrics,
    type HexViewportRadii,
    type HexViewportSize,
} from './hexViewportInteraction';

// Tracks hex grid container dimensions with SSR protection, ResizeObserver fallback, and derived viewport radii.
export interface UseHexContainerSizeOptions<TLayout extends HexLayoutMetrics> {
    containerRef: RefObject<HTMLDivElement | null>;
    resolveLayout: (width: number) => TLayout;
    minWidth?: number;
    minHeight?: number;
    clipBuffer?: number;
    renderBufferFactor?: number;
}

export interface UseHexContainerSizeResult<TLayout extends HexLayoutMetrics> extends HexViewportRadii {
    containerSize: HexViewportSize;
    layoutConfig: TLayout;
}

export const useHexContainerSize = <TLayout extends HexLayoutMetrics>({
    containerRef,
    resolveLayout,
    minWidth = 0,
    minHeight = 0,
    clipBuffer = DEFAULT_HEX_CLIP_BUFFER,
    renderBufferFactor = DEFAULT_HEX_RENDER_BUFFER_FACTOR,
}: UseHexContainerSizeOptions<TLayout>): UseHexContainerSizeResult<TLayout> => {
    const [containerSize, setContainerSize] = useState<HexViewportSize>(() => {
        if (typeof window === 'undefined') {
            return { width: minWidth, height: minHeight };
        }
        return {
            width: Math.max(minWidth, window.innerWidth),
            height: Math.max(minHeight, window.innerHeight),
        };
    });

    useEffect(() => {
        const element = containerRef.current;
        if (!element) return;

        const updateContainerSize = () => {
            const nextWidth = Math.max(minWidth, element.clientWidth);
            const nextHeight = Math.max(minHeight, element.clientHeight);

            setContainerSize((prev) => (
                prev.width === nextWidth && prev.height === nextHeight
                    ? prev
                    : { width: nextWidth, height: nextHeight }
            ));
        };

        updateContainerSize();

        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', updateContainerSize);
            return () => window.removeEventListener('resize', updateContainerSize);
        }

        const observer = new ResizeObserver(() => {
            updateContainerSize();
        });
        observer.observe(element);

        return () => observer.disconnect();
    }, [containerRef, minHeight, minWidth]);

    const layoutConfig = useMemo(
        () => resolveLayout(containerSize.width),
        [containerSize.width, resolveLayout],
    );

    const { clipRadius, renderRadius, renderRing } = useMemo(
        () => computeHexViewportRadii({
            containerSize,
            cardWidth: layoutConfig.cardWidth,
            cardHeight: layoutConfig.cardHeight,
            spacingX: layoutConfig.spacingX,
            spacingY: layoutConfig.spacingY,
            clipBuffer,
            renderBufferFactor,
        }),
        [
            clipBuffer,
            containerSize,
            layoutConfig.cardHeight,
            layoutConfig.cardWidth,
            layoutConfig.spacingX,
            layoutConfig.spacingY,
            renderBufferFactor,
        ],
    );

    return {
        containerSize,
        layoutConfig,
        clipRadius,
        renderRadius,
        renderRing,
    };
};
