import { expect, type Page } from '@playwright/test';
import { ANDROID_VIEWPORTS } from './androidFixtures';

// test/ui/android/helpers/dialogSafeAreaAudit.ts
// Shared zero-waitForTimeout safe-area inset injection, bounding-box clearance,
// >= 44px touch-target, document.elementFromPoint hit-testing, and horizontal overflow audit helper.

export interface SafeAreaInsets {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

export interface SafeAreaInsetInput {
    top?: number;
    right?: number;
    bottom?: number;
    left?: number;
}

export interface TouchTargetSpec {
    /** CSS selector relative to `document` (or scoped inside `containerSelector` if `scoped` is true). */
    selector: string;
    /** Human-readable label for assertion diagnostics. */
    label?: string;
    /** Minimum required width in CSS px (defaults to 44). */
    minWidth?: number;
    /** Minimum required height in CSS px (defaults to 44). */
    minHeight?: number;
    /** Whether to verify `document.elementFromPoint` hit-testing on this element (defaults to true). */
    hitTest?: boolean;
    /** Whether to probe multiple points (corners + center) instead of center-only (defaults to false). */
    multiPointHitTest?: boolean;
    /** Whether to also assert this element respects safe-area boundaries (defaults to true). */
    checkSafeArea?: boolean;
}

export interface DialogSafeAreaAuditOptions {
    /** Diagnostic label included in assertion messages (e.g. viewport + component name). */
    label: string;
    /** CSS selector for the dialog/panel root element to audit. */
    containerSelector: string;
    /** Active safe-area insets currently injected on `documentElement`. */
    insets: SafeAreaInsets;
    /** Optional CSS selector for a fixed footer bar whose bounds must clear bottom & horizontal safe areas. */
    footerSelector?: string;
    /** Optional list of interactive controls to validate for >= 44px touch targets and hit-testing. */
    touchTargets?: readonly TouchTargetSpec[];
    /** Optional CSS selectors for elements that must not overflow horizontally (`scrollWidth <= clientWidth + 1`). */
    overflowSelectors?: readonly string[];
    /** Whether to check horizontal overflow on `containerSelector` itself (defaults to true). */
    checkContainerOverflow?: boolean;
    /** Whether to check top/bottom/left/right safe-area clearance on `containerSelector` (defaults to true). */
    checkContainerSafeArea?: boolean;
    /** Pixel tolerance for subpixel rounding (defaults to 1.5). */
    tolerancePx?: number;
    /** Polling timeout in ms for motion/layout settling (defaults to 8000). */
    timeoutMs?: number;
}

export interface DialogSafeAreaAuditResult {
    ok: boolean;
    failures: string[];
    containerRect: {
        top: number;
        right: number;
        bottom: number;
        left: number;
        width: number;
        height: number;
    } | null;
}

export const ANDROID_AUDIT_VIEWPORTS = [
    { name: 'tabletTouch', label: 'tablet 1024x768', viewport: ANDROID_VIEWPORTS.tabletTouch },
    { name: 'phoneLandscape', label: 'phone landscape 844x390', viewport: ANDROID_VIEWPORTS.phoneLandscape },
    { name: 'phonePortrait', label: 'phone portrait 390x844', viewport: ANDROID_VIEWPORTS.phonePortrait },
] as const;

export const ANDROID_SAFE_INSET_PRESETS: Readonly<Record<'zero' | 'gestureBar' | 'threeButtonNav', SafeAreaInsets>> = {
    zero: { top: 0, right: 0, bottom: 0, left: 0 },
    gestureBar: { top: 28, right: 24, bottom: 48, left: 24 },
    threeButtonNav: { top: 32, right: 24, bottom: 56, left: 24 },
};

/** Waits deterministically for two consecutive browser animation frames without fixed timers. */
export async function waitForTwoAnimationFrames(page: Page): Promise<void> {
    await page.evaluate(
        () => new Promise<void>((resolve) => {
            window.requestAnimationFrame(() => {
                window.requestAnimationFrame(() => resolve());
            });
        }),
    );
}

/**
 * Injects `--android-safe-*` CSS variables and dispatches `folia-android-insets-changed`,
 * then waits deterministically via CSS variable readback + two `requestAnimationFrame` ticks.
 */
export async function injectSafeInsets(
    page: Page,
    input: SafeAreaInsetInput,
): Promise<SafeAreaInsets> {
    const insets: SafeAreaInsets = {
        top: input.top ?? 0,
        right: input.right ?? 0,
        bottom: input.bottom ?? 0,
        left: input.left ?? 0,
    };

    await page.evaluate((next: SafeAreaInsets) => {
        const root = document.documentElement;
        root.style.setProperty('--android-safe-top', `${next.top}px`);
        root.style.setProperty('--android-safe-right', `${next.right}px`);
        root.style.setProperty('--android-safe-bottom', `${next.bottom}px`);
        root.style.setProperty('--android-safe-left', `${next.left}px`);
        window.dispatchEvent(new CustomEvent('folia-android-insets-changed', {
            detail: {
                top: next.top,
                right: next.right,
                bottom: next.bottom,
                left: next.left,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            },
        }));
    }, insets);

    await expect.poll(async () => page.evaluate((expected: SafeAreaInsets) => {
        const style = getComputedStyle(document.documentElement);
        return (
            style.getPropertyValue('--android-safe-top').trim() === `${expected.top}px`
            && style.getPropertyValue('--android-safe-right').trim() === `${expected.right}px`
            && style.getPropertyValue('--android-safe-bottom').trim() === `${expected.bottom}px`
            && style.getPropertyValue('--android-safe-left').trim() === `${expected.left}px`
        );
    }, insets), { timeout: 5_000 }).toBe(true);

    await waitForTwoAnimationFrames(page);
    return insets;
}

/**
 * Evaluates a single snapshot of safe-area bounds, >= 44px touch targets, `elementFromPoint`
 * hit-testing, and zero horizontal overflow for a visible dialog or side panel.
 */
async function evaluateDialogAuditSnapshot(
    page: Page,
    options: Omit<DialogSafeAreaAuditOptions, 'label' | 'timeoutMs'>,
): Promise<DialogSafeAreaAuditResult> {
    return page.evaluate((cfg) => {
        const failures: string[] = [];
        const tol = cfg.tolerancePx;
        const maxBottom = window.innerHeight - cfg.insets.bottom;
        const maxRight = window.innerWidth - cfg.insets.right;
        const minTop = cfg.insets.top;
        const minLeft = cfg.insets.left;

        const checkBounds = (name: string, rect: DOMRect) => {
            if (rect.width <= 0 || rect.height <= 0) {
                failures.push(`${name}: zero-sized rect (${Math.round(rect.width)}x${Math.round(rect.height)})`);
                return;
            }
            if (rect.top < minTop - tol) {
                failures.push(`${name}: top=${Math.round(rect.top)} intrudes safeTop=${minTop}`);
            }
            if (rect.bottom > maxBottom + tol) {
                failures.push(`${name}: bottom=${Math.round(rect.bottom)} intrudes maxBottom=${maxBottom} (safeBottom=${cfg.insets.bottom})`);
            }
            if (rect.left < minLeft - tol) {
                failures.push(`${name}: left=${Math.round(rect.left)} intrudes safeLeft=${minLeft}`);
            }
            if (rect.right > maxRight + tol) {
                failures.push(`${name}: right=${Math.round(rect.right)} intrudes maxRight=${maxRight} (safeRight=${cfg.insets.right})`);
            }
        };

        const checkHit = (name: string, el: HTMLElement, rect: DOMRect, multiPoint: boolean) => {
            const insetX = Math.min(8, Math.max(2, rect.width * 0.2));
            const insetY = Math.min(6, Math.max(2, rect.height * 0.2));
            const xs = multiPoint
                ? [rect.left + insetX, rect.left + rect.width / 2, rect.right - insetX]
                : [rect.left + rect.width / 2];
            const ys = multiPoint
                ? [rect.top + insetY, rect.top + rect.height / 2, rect.bottom - insetY]
                : [rect.top + rect.height / 2];

            for (const x of xs) {
                for (const y of ys) {
                    const hit = document.elementFromPoint(x, y);
                    if (!hit || (hit !== el && !el.contains(hit))) {
                        const got = hit
                            ? (hit.getAttribute('data-testid') || `${hit.tagName.toLowerCase()}.${hit.className.toString().slice(0, 32)}`)
                            : 'null';
                        failures.push(`${name}: elementFromPoint(${Math.round(x)}, ${Math.round(y)}) hit ${got}`);
                    }
                }
            }
        };

        const container = document.querySelector<HTMLElement>(cfg.containerSelector);
        if (!container) {
            return {
                ok: false,
                failures: [`missing container: ${cfg.containerSelector}`],
                containerRect: null,
            };
        }

        const containerRect = container.getBoundingClientRect();
        if (cfg.checkContainerSafeArea) {
            checkBounds(`container(${cfg.containerSelector})`, containerRect);
        }

        if (cfg.checkContainerOverflow && container.scrollWidth > container.clientWidth + Math.ceil(tol)) {
            failures.push(
                `container(${cfg.containerSelector}): horizontal overflow scrollWidth=${container.scrollWidth} > clientWidth=${container.clientWidth}`,
            );
        }

        if (cfg.footerSelector) {
            const footer = document.querySelector<HTMLElement>(cfg.footerSelector);
            if (!footer) {
                failures.push(`missing footer: ${cfg.footerSelector}`);
            } else {
                checkBounds(`footer(${cfg.footerSelector})`, footer.getBoundingClientRect());
            }
        }

        for (const selector of cfg.overflowSelectors) {
            const el = document.querySelector<HTMLElement>(selector);
            if (!el) {
                failures.push(`missing overflow target: ${selector}`);
                continue;
            }
            if (el.scrollWidth > el.clientWidth + Math.ceil(tol)) {
                failures.push(
                    `overflow(${selector}): scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`,
                );
            }
        }

        for (const target of cfg.touchTargets) {
            const targetName = target.label ?? target.selector;
            const el = document.querySelector<HTMLElement>(target.selector);
            if (!el) {
                failures.push(`missing touch target: ${targetName}`);
                continue;
            }
            const rect = el.getBoundingClientRect();
            const minWidth = target.minWidth ?? 44;
            const minHeight = target.minHeight ?? 44;
            if (rect.width + tol < minWidth) {
                failures.push(`${targetName}: width=${rect.width.toFixed(1)} < ${minWidth}`);
            }
            if (rect.height + tol < minHeight) {
                failures.push(`${targetName}: height=${rect.height.toFixed(1)} < ${minHeight}`);
            }
            if (target.checkSafeArea !== false) {
                checkBounds(targetName, rect);
            }
            if (target.hitTest !== false) {
                checkHit(targetName, el, rect, Boolean(target.multiPointHitTest));
            }
        }

        return {
            ok: failures.length === 0,
            failures,
            containerRect: {
                top: Math.round(containerRect.top),
                right: Math.round(containerRect.right),
                bottom: Math.round(containerRect.bottom),
                left: Math.round(containerRect.left),
                width: Math.round(containerRect.width),
                height: Math.round(containerRect.height),
            },
        };
    }, {
        containerSelector: options.containerSelector,
        insets: options.insets,
        footerSelector: options.footerSelector ?? null,
        touchTargets: options.touchTargets ?? [],
        overflowSelectors: options.overflowSelectors ?? [],
        checkContainerOverflow: options.checkContainerOverflow ?? true,
        checkContainerSafeArea: options.checkContainerSafeArea ?? true,
        tolerancePx: options.tolerancePx ?? 1.5,
    });
}

/**
 * Polls deterministically until a dialog/panel passes safe-area bounds, >= 44px touch-target,
 * `elementFromPoint` hit-testing, and zero horizontal overflow checks.
 */
export async function auditDialogSafeAreaAndHitbox(
    page: Page,
    options: DialogSafeAreaAuditOptions,
): Promise<DialogSafeAreaAuditResult> {
    let latest: DialogSafeAreaAuditResult = { ok: false, failures: ['audit not executed'], containerRect: null };
    await expect.poll(async () => {
        latest = await evaluateDialogAuditSnapshot(page, options);
        return latest.failures;
    }, {
        timeout: options.timeoutMs ?? 8_000,
        message: `[${options.label}] safe-area/hitbox audit failed under insets=${JSON.stringify(options.insets)}`,
    }).toEqual([]);
    return latest;
}
