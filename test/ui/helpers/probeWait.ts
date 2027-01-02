import { type Page } from '@playwright/test';

// test/ui/helpers/probeWait.ts
// 性能与渲染计数探针共用的确定性等待辅助：用浏览器 rAF 采样窗口与相机/状态稳定条件替代固定延时。

export interface LatticeCameraSettleOptions {
    targetScale?: number;
    scaleTolerance?: number;
    stableFrames?: number;
    timeoutMs?: number;
}

/** 等待浏览器执行指定数量的 requestAnimationFrame 帧。 */
export async function waitBrowserAnimationFrames(page: Page, frames = 2): Promise<void> {
    const count = Math.max(1, Math.floor(frames));
    await page.evaluate(async (total) => {
        for (let i = 0; i < total; i += 1) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
    }, count);
}

/** 在浏览器主线程通过 rAF 推进一个真实采样或静置观测窗口，避免使用 Playwright 固定延时。 */
export async function waitBrowserSampleWindow(page: Page, durationMs: number): Promise<void> {
    if (durationMs <= 0) return;
    await page.evaluate(async (targetMs) => {
        const start = performance.now();
        while (performance.now() - start < targetMs) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
    }, durationMs);
}

/** 等待 Lattice 相机 transform 落定到目标缩放并在连续若干帧内保持静止。 */
export async function waitForLatticeCameraSettled(
    page: Page,
    options: LatticeCameraSettleOptions = {},
): Promise<void> {
    const {
        targetScale,
        scaleTolerance = 0.015,
        stableFrames = 6,
        timeoutMs = 8_000,
    } = options;

    await page.evaluate(async ({ expectedScale, tolerance, requiredStableFrames, maxWaitMs }) => {
        const parseTransform = (raw: string): { x: number; y: number; scale: number } | null => {
            const mat = raw.match(/matrix\(([-\d.]+),\s*[-\d.]+,\s*[-\d.]+,\s*[-\d.]+,\s*([-\d.]+),\s*([-\d.]+)\)/);
            if (mat) {
                return { scale: Number(mat[1]), x: Number(mat[2]), y: Number(mat[3]) };
            }
            const t3d = raw.match(/translate(?:3d)?\(([-\d.]+)px,\s*([-\d.]+)px(?:,\s*[^)]+)?\)\s*scale\(([-\d.]+)\)/);
            if (t3d) {
                return { x: Number(t3d[1]), y: Number(t3d[2]), scale: Number(t3d[3]) };
            }
            return null;
        };

        const start = performance.now();
        let prev: { x: number; y: number; scale: number } | null = null;
        let stableCount = 0;

        while (performance.now() - start < maxWaitMs) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            const el = document.querySelector<HTMLElement>('.lattice-world');
            if (!el) {
                prev = null;
                stableCount = 0;
                continue;
            }
            const raw = el.style.transform || getComputedStyle(el).transform;
            const current = parseTransform(raw);
            if (!current) {
                prev = null;
                stableCount = 0;
                continue;
            }
            const scaleMatched = expectedScale === null
                || Math.abs(current.scale - expectedScale) <= tolerance;
            if (
                scaleMatched
                && prev
                && Math.abs(current.x - prev.x) < 0.5
                && Math.abs(current.y - prev.y) < 0.5
                && Math.abs(current.scale - prev.scale) < 0.005
            ) {
                stableCount += 1;
                if (stableCount >= requiredStableFrames) {
                    return;
                }
            } else {
                stableCount = 0;
            }
            prev = current;
        }

        throw new Error(`Lattice camera did not settle within ${maxWaitMs}ms`);
    }, {
        expectedScale: targetScale ?? null,
        tolerance: scaleTolerance,
        requiredStableFrames: stableFrames,
        maxWaitMs: timeoutMs,
    });
}
