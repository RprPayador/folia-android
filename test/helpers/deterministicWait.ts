import { expect, type Locator, type Page } from '@playwright/test';

// test/helpers/deterministicWait.ts
// Shared zero-waitForTimeout deterministic waiting primitives for Playwright E2E and component specs.

/**
 * Waits for `frames` consecutive browser animation frames to flush layout, CSS transitions,
 * IntersectionObserver deliveries, and rAF-driven effects.
 */
export async function waitForAnimationFrames(page: Page, frames = 2): Promise<void> {
    const count = Math.max(1, Math.floor(frames));
    await page.evaluate(
        (remaining: number) => new Promise<void>(resolve => {
            const step = (left: number) => {
                if (left <= 0) {
                    resolve();
                    return;
                }
                requestAnimationFrame(() => step(left - 1));
            };
            step(remaining);
        }),
        count,
    );
}

export interface StableValueOptions {
    /** Consecutive matching samples required before considering the value settled (default: 3). */
    consecutiveMatches?: number;
    /** Animation frames waited between consecutive samples (default: 2). */
    framesBetweenSamples?: number;
    /** Overall polling timeout in ms (default: 10_000). */
    timeout?: number;
    /** Custom equality comparator (defaults to `JSON.stringify` comparison). */
    isEqual?: (previous: unknown, current: unknown) => boolean;
}

/**
 * Polls `read()` across animation frames until consecutive samples stabilize (no `waitForTimeout`).
 * Useful for spring physics, scroll inertia, and layout/panel opening transitions.
 */
export async function waitForStableValue<T>(
    page: Page,
    read: () => Promise<T>,
    options: StableValueOptions = {},
): Promise<T> {
    const requiredMatches = Math.max(1, options.consecutiveMatches ?? 3);
    const framesBetweenSamples = Math.max(1, options.framesBetweenSamples ?? 2);
    const timeout = options.timeout ?? 10_000;
    const isEqual = options.isEqual ?? ((a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b));

    let previous: T = await read();
    let stableCount = 0;

    await expect.poll(async () => {
        await waitForAnimationFrames(page, framesBetweenSamples);
        const current = await read();
        if (isEqual(previous, current)) {
            stableCount += 1;
        } else {
            stableCount = 0;
            previous = current;
        }
        return stableCount >= requiredMatches;
    }, { timeout, intervals: [16, 32, 50] }).toBe(true);

    return previous;
}

/**
 * Waits until an element's CSS transform (`m41`, `m42`) stops changing across consecutive frames.
 */
export async function waitForTransformRest(
    page: Page,
    selector: string,
    options: StableValueOptions = {},
): Promise<[number, number]> {
    const read = () => page.evaluate((sel: string) => {
        const layer = document.querySelector(sel);
        if (!layer) return null;
        const matrix = new DOMMatrix(getComputedStyle(layer).transform);
        return [Math.round(matrix.m41), Math.round(matrix.m42)] as [number, number];
    }, selector);

    const settled = await waitForStableValue(page, read, {
        consecutiveMatches: options.consecutiveMatches ?? 4,
        framesBetweenSamples: options.framesBetweenSamples ?? 2,
        timeout: options.timeout ?? 10_000,
        isEqual: (a, b) => a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b),
    });

    if (!settled) {
        throw new Error(`Element "${selector}" did not produce a transform matrix before timeout`);
    }
    return settled;
}

/**
 * Waits until a locator's bounding box (`x`, `y`, `width`, `height`) stops moving across frames.
 */
export async function waitForLocatorBoxStable(
    page: Page,
    locator: Locator,
    options: StableValueOptions = {},
): Promise<{ x: number; y: number; width: number; height: number }> {
    const read = async () => {
        const box = await locator.boundingBox();
        if (!box) return null;
        return {
            x: Math.round(box.x * 2) / 2,
            y: Math.round(box.y * 2) / 2,
            width: Math.round(box.width * 2) / 2,
            height: Math.round(box.height * 2) / 2,
        };
    };

    const settled = await waitForStableValue(page, read, {
        consecutiveMatches: options.consecutiveMatches ?? 3,
        framesBetweenSamples: options.framesBetweenSamples ?? 2,
        timeout: options.timeout ?? 10_000,
        isEqual: (a, b) => a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b),
    });

    if (!settled) {
        throw new Error('Locator boundingBox remained null while waiting for layout stabilization');
    }
    return settled;
}
