import type { HexGridCoord } from './hexViewport';

// Pure geometry, wheel-panning, and arrow-key spatial navigation helpers shared by hex grid views.
export interface HexViewportSize {
    width: number;
    height: number;
}

export interface HexLayoutMetrics {
    cardWidth: number;
    cardHeight: number;
    spacingX: number;
    spacingY: number;
}

export interface HexViewportRadiiOptions extends HexLayoutMetrics {
    containerSize: HexViewportSize;
    clipBuffer?: number;
    renderBufferFactor?: number;
}

export interface HexViewportRadii {
    clipRadius: number;
    renderRadius: number;
    renderRing: number;
}

export interface HexDragBounds {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export interface HexWheelPoint {
    x: number;
    y: number;
}

export interface HexWheelTargetInput {
    currentTarget: HexWheelPoint;
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    shiftKey: boolean;
    containerHeight: number;
    dragBounds: HexDragBounds;
}

export type HexArrowDirection = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

export const DEFAULT_HEX_CLIP_BUFFER = 200;
export const DEFAULT_HEX_RENDER_BUFFER_FACTOR = 1.5;

const WHEEL_LINE_HEIGHT_PX = 32;
const WHEEL_DELTA_MULTIPLIER = 2.8;
const ARROW_PRIMARY_MIN_OFFSET = 50;
const ARROW_HORIZONTAL_MAX_CROSS_OFFSET = 180;
const ARROW_VERTICAL_MAX_CROSS_OFFSET = 200;

// Derives clipping radius, render radius, and cube ring count from container and card dimensions.
export const computeHexViewportRadii = ({
    containerSize,
    cardWidth,
    cardHeight,
    spacingX,
    spacingY,
    clipBuffer = DEFAULT_HEX_CLIP_BUFFER,
    renderBufferFactor = DEFAULT_HEX_RENDER_BUFFER_FACTOR,
}: HexViewportRadiiOptions): HexViewportRadii => {
    const viewportRadius = Math.sqrt((containerSize.width / 2) ** 2 + (containerSize.height / 2) ** 2);
    const cardRadius = Math.sqrt(cardWidth ** 2 + cardHeight ** 2) / 2;
    const clipRadius = viewportRadius + cardRadius + clipBuffer;
    const renderRadius = clipRadius + Math.max(spacingX, spacingY) * renderBufferFactor;
    const minSpacing = Math.max(1, Math.min(spacingX, spacingY));
    const renderRing = Math.ceil(renderRadius / minSpacing) + 1;

    return { clipRadius, renderRadius, renderRing };
};

// Computes drag translation bounds enclosing all card coordinates with viewport edge padding.
export const computeHexDragBounds = (
    baseCoords: readonly Pick<HexGridCoord, 'baseX' | 'baseY'>[],
    containerSize: HexViewportSize,
    spacingX: number,
    spacingY: number
): HexDragBounds => {
    if (baseCoords.length === 0) {
        return { left: 0, right: 0, top: 0, bottom: 0 };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < baseCoords.length; i++) {
        const coord = baseCoords[i];
        if (coord.baseX < minX) minX = coord.baseX;
        if (coord.baseX > maxX) maxX = coord.baseX;
        if (coord.baseY < minY) minY = coord.baseY;
        if (coord.baseY > maxY) maxY = coord.baseY;
    }

    const bufferX = Math.max(0, containerSize.width / 2 - 2 * spacingX);
    const bufferY = Math.max(0, containerSize.height / 2 - 2 * spacingY);

    return {
        left: -maxX - bufferX,
        right: -minX + bufferX,
        top: -maxY - bufferY,
        bottom: -minY + bufferY,
    };
};

// Computes the next clamped wheel translation target with deltaMode scaling and Shift horizontal mapping.
export const computeHexWheelTarget = ({
    currentTarget,
    deltaX,
    deltaY,
    deltaMode,
    shiftKey,
    containerHeight,
    dragBounds,
}: HexWheelTargetInput): HexWheelPoint => {
    const modeScale = deltaMode === 1
        ? WHEEL_LINE_HEIGHT_PX
        : deltaMode === 2
            ? Math.max(containerHeight, 1)
            : 1;
    const deltaScale = modeScale * WHEEL_DELTA_MULTIPLIER;
    const useShiftHorizontal = shiftKey && Math.abs(deltaX) < 1;
    const horizontalDelta = useShiftHorizontal ? deltaY : deltaX;
    const verticalDelta = useShiftHorizontal ? 0 : deltaY;

    const targetX = currentTarget.x - horizontalDelta * deltaScale;
    const targetY = currentTarget.y - verticalDelta * deltaScale;

    return {
        x: Math.max(dragBounds.left, Math.min(dragBounds.right, targetX)),
        y: Math.max(dragBounds.top, Math.min(dragBounds.bottom, targetY)),
    };
};

export const isHexArrowDirection = (key: string): key is HexArrowDirection => (
    key === 'ArrowLeft'
    || key === 'ArrowRight'
    || key === 'ArrowUp'
    || key === 'ArrowDown'
);

// Finds the nearest neighbor card index in the requested arrow direction using Euclidean distance.
export const resolveHexArrowNavigationIndex = (
    baseCoords: readonly Pick<HexGridCoord, 'baseX' | 'baseY'>[],
    focusedIndex: number,
    direction: HexArrowDirection
): number => {
    if (baseCoords.length === 0 || focusedIndex < 0 || focusedIndex >= baseCoords.length) {
        return focusedIndex;
    }

    const curr = baseCoords[focusedIndex];
    let bestNextIdx = focusedIndex;
    let minDist = Infinity;

    for (let idx = 0; idx < baseCoords.length; idx++) {
        if (idx === focusedIndex) continue;

        const coord = baseCoords[idx];
        const dx = coord.baseX - curr.baseX;
        const dy = coord.baseY - curr.baseY;

        let isMatch = false;
        if (direction === 'ArrowLeft' && dx < -ARROW_PRIMARY_MIN_OFFSET && Math.abs(dy) < ARROW_HORIZONTAL_MAX_CROSS_OFFSET) {
            isMatch = true;
        } else if (direction === 'ArrowRight' && dx > ARROW_PRIMARY_MIN_OFFSET && Math.abs(dy) < ARROW_HORIZONTAL_MAX_CROSS_OFFSET) {
            isMatch = true;
        } else if (direction === 'ArrowUp' && dy < -ARROW_PRIMARY_MIN_OFFSET && Math.abs(dx) < ARROW_VERTICAL_MAX_CROSS_OFFSET) {
            isMatch = true;
        } else if (direction === 'ArrowDown' && dy > ARROW_PRIMARY_MIN_OFFSET && Math.abs(dx) < ARROW_VERTICAL_MAX_CROSS_OFFSET) {
            isMatch = true;
        }

        if (isMatch) {
            const dist = dx * dx + dy * dy;
            if (dist < minDist) {
                minDist = dist;
                bestNextIdx = idx;
            }
        }
    }

    return bestNextIdx;
};
