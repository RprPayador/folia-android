import { expect, type Locator } from '@playwright/test';

// test/helpers/targetSizeGeometry.ts
// Real-browser WCAG 2.2 SC 2.5.8 hit-target geometry measurement and unoccluded hit-testing helpers.

export type HitBoxRect = {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
};

export type EffectiveHitBoxMeasurement = HitBoxRect & {
    ownRect: HitBoxRect;
    clippedByAncestor: boolean;
};

export type MinimumTargetSizeOptions = {
    minWidth?: number;
    minHeight?: number;
    /** Sub-pixel rounding tolerance in CSS pixels (default: 0.5). */
    tolerance?: number;
    label?: string;
};

export type UnoccludedHitTargetOptions = {
    /** Distance in CSS pixels moved inward from each edge when sampling boundary safety points (default: 2). */
    edgeInset?: number;
    /** Minimum hit-box size check before hit-testing; omit or set false to skip size check. */
    minSize?: MinimumTargetSizeOptions | false;
    label?: string;
};

type SamplePointResult = {
    name: string;
    x: number;
    y: number;
    hitOk: boolean;
    hitDescription: string;
};

/**
 * Measures the effective clickable hit box of an element in real Chromium, combining its own
 * `getBoundingClientRect()` with pointer-active `::before`/`::after` pseudo-element geometry
 * (including `transform` offsets) and intersecting against any clipping ancestor (`overflow`).
 */
export async function measureEffectiveHitBox(locator: Locator): Promise<EffectiveHitBoxMeasurement> {
    return locator.evaluate((element): EffectiveHitBoxMeasurement => {
        const own = element.getBoundingClientRect();
        const ownRect: HitBoxRect = {
            left: own.left,
            top: own.top,
            right: own.right,
            bottom: own.bottom,
            width: own.width,
            height: own.height,
        };

        let left = own.left;
        let top = own.top;
        let right = own.right;
        let bottom = own.bottom;

        const elStyle = getComputedStyle(element);
        const borderLeft = parseFloat(elStyle.borderLeftWidth) || 0;
        const borderTop = parseFloat(elStyle.borderTopWidth) || 0;
        const borderRight = parseFloat(elStyle.borderRightWidth) || 0;
        const borderBottom = parseFloat(elStyle.borderBottomWidth) || 0;

        const padLeft = own.left + borderLeft;
        const padTop = own.top + borderTop;
        const padRight = own.right - borderRight;
        const padBottom = own.bottom - borderBottom;

        const parsePx = (value: string): number | null => {
            if (!value || value === 'auto' || value === 'none') return null;
            const parsed = parseFloat(value);
            return Number.isFinite(parsed) ? parsed : null;
        };

        for (const pseudo of ['::before', '::after'] as const) {
            const style = getComputedStyle(element, pseudo);
            if (
                !style.content
                || style.content === 'none'
                || style.display === 'none'
                || style.visibility === 'hidden'
                || style.pointerEvents === 'none'
            ) {
                continue;
            }

            const width = parsePx(style.width);
            const height = parsePx(style.height);
            if (width === null || height === null || width <= 0 || height <= 0) {
                continue;
            }

            let pLeft: number;
            let pTop: number;
            let pRight: number;
            let pBottom: number;

            if (style.position === 'absolute' || style.position === 'fixed') {
                const originLeft = style.position === 'fixed' ? 0 : padLeft;
                const originTop = style.position === 'fixed' ? 0 : padTop;
                const originRight = style.position === 'fixed' ? window.innerWidth : padRight;
                const originBottom = style.position === 'fixed' ? window.innerHeight : padBottom;

                const leftPx = parsePx(style.left);
                const rightPx = parsePx(style.right);
                const topPx = parsePx(style.top);
                const bottomPx = parsePx(style.bottom);

                if (leftPx !== null && rightPx !== null) {
                    pLeft = originLeft + leftPx;
                    pRight = originRight - rightPx;
                } else if (leftPx !== null) {
                    pLeft = originLeft + leftPx;
                    pRight = pLeft + width;
                } else if (rightPx !== null) {
                    pRight = originRight - rightPx;
                    pLeft = pRight - width;
                } else {
                    pLeft = padLeft;
                    pRight = pLeft + width;
                }

                if (topPx !== null && bottomPx !== null) {
                    pTop = originTop + topPx;
                    pBottom = originBottom - bottomPx;
                } else if (topPx !== null) {
                    pTop = originTop + topPx;
                    pBottom = pTop + height;
                } else if (bottomPx !== null) {
                    pBottom = originBottom - bottomPx;
                    pTop = pBottom - height;
                } else {
                    pTop = padTop;
                    pBottom = pTop + height;
                }

                // When width/height is larger than left..right (e.g. min-width / max(100%, 24px)),
                // respect the resolved box dimensions.
                if (pRight - pLeft < width) {
                    pRight = pLeft + width;
                }
                if (pBottom - pTop < height) {
                    pBottom = pTop + height;
                }
            } else {
                pLeft = own.left;
                pTop = own.top;
                pRight = pLeft + width;
                pBottom = pTop + height;
            }

            if (style.transform && style.transform !== 'none') {
                const matrix = new DOMMatrix(style.transform);
                pLeft += matrix.m41;
                pRight += matrix.m41;
                pTop += matrix.m42;
                pBottom += matrix.m42;
            }

            left = Math.min(left, pLeft);
            top = Math.min(top, pTop);
            right = Math.max(right, pRight);
            bottom = Math.max(bottom, pBottom);
        }

        const unclippedLeft = left;
        const unclippedTop = top;
        const unclippedRight = right;
        const unclippedBottom = bottom;

        // Intersect with any clipping ancestor (`overflow: hidden | clip | scroll | auto`),
        // respecting CSS containing-block rules so `position: fixed` elements are not clipped
        // by non-containing-block ancestors above them.
        const isFixedContainingBlock = (style: CSSStyleDeclaration): boolean => (
            (style.transform !== 'none' && style.transform !== '')
            || (style.filter !== 'none' && style.filter !== '')
            || (style.perspective !== 'none' && style.perspective !== '')
            || style.backdropFilter !== 'none'
            || style.contain.includes('paint')
            || style.contain.includes('layout')
        );

        let isFixedChain = elStyle.position === 'fixed';
        let ancestor = element.parentElement;
        while (ancestor && ancestor !== document.documentElement) {
            const ancestorStyle = getComputedStyle(ancestor);
            if (isFixedChain && !isFixedContainingBlock(ancestorStyle)) {
                ancestor = ancestor.parentElement;
                continue;
            }
            if (ancestorStyle.display !== 'contents') {
                const clipsX = ancestorStyle.overflowX === 'hidden'
                    || ancestorStyle.overflowX === 'clip'
                    || ancestorStyle.overflowX === 'scroll'
                    || ancestorStyle.overflowX === 'auto';
                const clipsY = ancestorStyle.overflowY === 'hidden'
                    || ancestorStyle.overflowY === 'clip'
                    || ancestorStyle.overflowY === 'scroll'
                    || ancestorStyle.overflowY === 'auto';
                if (clipsX || clipsY) {
                    const aRect = ancestor.getBoundingClientRect();
                    if (clipsX) {
                        left = Math.max(left, aRect.left);
                        right = Math.min(right, aRect.right);
                    }
                    if (clipsY) {
                        top = Math.max(top, aRect.top);
                        bottom = Math.min(bottom, aRect.bottom);
                    }
                }
            }
            if (ancestorStyle.position === 'fixed') {
                isFixedChain = true;
            } else if (isFixedChain && isFixedContainingBlock(ancestorStyle)) {
                isFixedChain = false;
            }
            ancestor = ancestor.parentElement;
        }

        // Also clamp to viewport bounds.
        left = Math.max(left, 0);
        top = Math.max(top, 0);
        right = Math.min(right, window.innerWidth);
        bottom = Math.min(bottom, window.innerHeight);

        const clippedByAncestor = (
            left > unclippedLeft + 0.5
            || top > unclippedTop + 0.5
            || right < unclippedRight - 0.5
            || bottom < unclippedBottom - 0.5
        );

        return {
            left,
            top,
            right,
            bottom,
            width: Math.max(0, right - left),
            height: Math.max(0, bottom - top),
            ownRect,
            clippedByAncestor,
        };
    });
}

/**
 * Asserts that an element's effective clickable hit box meets the WCAG 2.2 SC 2.5.8 minimum
 * target size (`24x24px` by default, with optional sub-pixel tolerance).
 */
export async function expectMinimumHitTargetSize(
    locator: Locator,
    options: MinimumTargetSizeOptions = {},
): Promise<EffectiveHitBoxMeasurement> {
    const minWidth = options.minWidth ?? 24;
    const minHeight = options.minHeight ?? 24;
    const tolerance = options.tolerance ?? 0.5;
    const label = options.label ?? 'target';

    const box = await measureEffectiveHitBox(locator);
    expect(
        box.width,
        `${label} effective hit width (${box.width.toFixed(2)}px) must be >= ${minWidth}px`,
    ).toBeGreaterThanOrEqual(minWidth - tolerance);
    expect(
        box.height,
        `${label} effective hit height (${box.height.toFixed(2)}px) must be >= ${minHeight}px`,
    ).toBeGreaterThanOrEqual(minHeight - tolerance);
    return box;
}

/**
 * Verifies that an interactive target is unoccluded and genuinely clickable at its effective
 * hit-box center and inset boundary safety points via `document.elementFromPoint`.
 */
export async function assertUnoccludedHitTarget(
    locator: Locator,
    options: UnoccludedHitTargetOptions = {},
): Promise<EffectiveHitBoxMeasurement> {
    const label = options.label ?? 'target';
    const edgeInset = options.edgeInset ?? 2;

    const box = options.minSize === false
        ? await measureEffectiveHitBox(locator)
        : await expectMinimumHitTargetSize(locator, { ...options.minSize, label });

    const points = await locator.evaluate(
        (element, { rect, inset }): SamplePointResult[] => {
            const safeInsetX = Math.min(inset, Math.max(0.5, rect.width / 4));
            const safeInsetY = Math.min(inset, Math.max(0.5, rect.height / 4));
            const cx = (rect.left + rect.right) / 2;
            const cy = (rect.top + rect.bottom) / 2;

            const samples: Array<{ name: string; x: number; y: number }> = [
                { name: 'center', x: cx, y: cy },
                { name: 'left-edge', x: rect.left + safeInsetX, y: cy },
                { name: 'right-edge', x: rect.right - safeInsetX, y: cy },
                { name: 'top-edge', x: cx, y: rect.top + safeInsetY },
                { name: 'bottom-edge', x: cx, y: rect.bottom - safeInsetY },
            ];

            return samples.map(sample => {
                const hit = document.elementFromPoint(sample.x, sample.y);
                const hitOk = Boolean(hit && (hit === element || element.contains(hit)));
                const hitDescription = hit
                    ? `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}${hit.className && typeof hit.className === 'string' ? `.${hit.className.trim().split(/\s+/).join('.')}` : ''}`
                    : 'null';
                return {
                    name: sample.name,
                    x: Math.round(sample.x * 10) / 10,
                    y: Math.round(sample.y * 10) / 10,
                    hitOk,
                    hitDescription,
                };
            });
        },
        { rect: box, inset: edgeInset },
    );

    const failures = points.filter(point => !point.hitOk);
    expect(
        failures,
        `${label} occluded or clipped at points: ${failures.map(f => `${f.name}(${f.x},${f.y})->${f.hitDescription}`).join(', ')}`,
    ).toEqual([]);

    return box;
}
