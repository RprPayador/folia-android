import { expect, type Page } from '@playwright/test';
import { ANDROID_VIEWPORTS } from './androidFixtures';

// test/ui/android/helpers/dialogSafeAreaAudit.ts
// Shared zero-waitForTimeout safe-area inset injection, bounding-box clearance,
// >= 44px touch-target, document.elementFromPoint hit-testing, and horizontal overflow audit helper
// for Android modals, sheets, and side panels.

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

export type SafeInsetSpec = SafeAreaInsetInput;
export type SafeInsetNormalized = SafeAreaInsets;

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

export interface DialogHitTargetSpec {
    /** CSS selector relative to `document` (or scoped inside `panelSelector` when `withinPanel` is true). */
    selector: string;
    /** Human-readable label shown in assertion failure messages. */
    label: string;
    /** Minimum touch target width in CSS pixels (default 44). Pass 0 to skip width check. */
    minWidth?: number;
    /** Minimum touch target height in CSS pixels (default 44). Pass 0 to skip height check. */
    minHeight?: number;
    /** Whether to scope selector under `panelSelector` (default true). */
    withinPanel?: boolean;
    /** Whether to verify `document.elementFromPoint` hits this target (default true). */
    checkHitTest?: boolean;
    /** Whether to probe multiple inset points (center + inset corners) instead of center only (default false). */
    multiPointHitTest?: boolean;
    /** Whether to scroll the element into view before measuring/hit-testing (default false). */
    scrollIntoView?: boolean;
}

export interface DialogPanelSafeAreaAuditOptions {
    /** Diagnostic name of the dialog/panel under test. */
    name: string;
    /** CSS selector matching the dialog or side panel root element. */
    panelSelector: string;
    /** Optional CSS selector matching a fixed footer inside the panel. */
    footerSelector?: string;
    /** Interactive controls to verify for safe-area non-occlusion, >= 44px hitbox, and hit-testing. */
    targets?: readonly DialogHitTargetSpec[];
    /** Whether to assert panel and document horizontal zero-overflow (default true). */
    checkHorizontalOverflow?: boolean;
    /** Sub-pixel rounding tolerance in px for boundary comparisons (default 1). */
    tolerancePx?: number;
}

export interface DialogPanelSafeAreaAuditResult {
    ok: boolean;
    failures: string[];
    panelRect: {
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

/** Standard safe-area inset matrix covering baseline zero insets and realistic Android system bars / cutouts. */
export const STANDARD_MODAL_SAFE_INSETS: readonly SafeInsetSpec[] = [
    { top: 0, right: 0, bottom: 0, left: 0 },
    { top: 24, right: 0, bottom: 48, left: 0 },
    { top: 28, right: 16, bottom: 56, left: 24 },
];

const normalizeInsets = (insets: SafeInsetSpec): SafeInsetNormalized => ({
    top: insets.top ?? 0,
    right: insets.right ?? 0,
    bottom: insets.bottom ?? 0,
    left: insets.left ?? 0,
});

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
    const insets = normalizeInsets(input);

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
 * Deterministically injects `--android-safe-*` CSS variables (and mirrors `--folia-safe-*` when
 * `android.css` is not active), dispatches `folia-android-insets-changed`, and waits for CSS
 * variable readiness plus two animation frames without `waitForTimeout`.
 */
export async function applySafeInsetsDeterministic(
    page: Page,
    insets: SafeInsetSpec,
): Promise<SafeInsetNormalized> {
    const normalized = normalizeInsets(insets);

    await page.evaluate((next: SafeInsetNormalized) => {
        const root = document.documentElement;
        root.style.setProperty('--android-safe-top', `${next.top}px`);
        root.style.setProperty('--android-safe-right', `${next.right}px`);
        root.style.setProperty('--android-safe-bottom', `${next.bottom}px`);
        root.style.setProperty('--android-safe-left', `${next.left}px`);

        // When running outside the Android web bundle (e.g. component probes without android.css),
        // mirror the values onto --folia-safe-* so shared modals resolve the same safe insets.
        const computed = getComputedStyle(root);
        const foliaBottom = Number.parseFloat(computed.getPropertyValue('--folia-safe-bottom'));
        if (!Number.isFinite(foliaBottom) || (next.bottom > 0 && Math.abs(foliaBottom - next.bottom) > 1)) {
            root.style.setProperty('--folia-safe-top', `${next.top}px`);
            root.style.setProperty('--folia-safe-right', `${next.right}px`);
            root.style.setProperty('--folia-safe-bottom', `${next.bottom}px`);
            root.style.setProperty('--folia-safe-left', `${next.left}px`);
        }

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
    }, normalized);

    await expect.poll(async () => page.evaluate((expected: SafeInsetNormalized) => {
        const root = document.documentElement;
        return root.style.getPropertyValue('--android-safe-top') === `${expected.top}px`
            && root.style.getPropertyValue('--android-safe-right') === `${expected.right}px`
            && root.style.getPropertyValue('--android-safe-bottom') === `${expected.bottom}px`
            && root.style.getPropertyValue('--android-safe-left') === `${expected.left}px`;
    }, normalized), { timeout: 5_000 }).toBe(true);

    await waitForTwoAnimationFrames(page);
    return normalized;
}

/**
 * Waits until the target dialog/panel is visible, has non-zero geometry, and its entrance CSS/WAAPI
 * animations have settled before performing geometry and hit-test measurements.
 */
export async function waitForDialogSettled(page: Page, panelSelector: string): Promise<void> {
    const panel = page.locator(panelSelector).first();
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    await expect.poll(async () => page.evaluate((selector: string) => {
        const el = document.querySelector<HTMLElement>(selector);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 40) return false;
        const style = getComputedStyle(el);
        const opacity = Number.parseFloat(style.opacity);
        if (Number.isFinite(opacity) && opacity < 0.95) return false;
        const activeAnimations = typeof el.getAnimations === 'function'
            ? el.getAnimations().filter(anim => anim.playState === 'running')
            : [];
        return activeAnimations.length === 0;
    }, panelSelector), { timeout: 10_000 }).toBe(true);

    await waitForTwoAnimationFrames(page);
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

/**
 * Audits a visible dialog/sheet/panel against the active safe-area insets:
 * - Panel & optional footer stay within `[safeLeft, innerWidth - safeRight]` and `[safeTop, innerHeight - safeBottom]`
 * - Target controls meet >= 44px touch target requirements and stay inside safe-area bounds
 * - `document.elementFromPoint` hits each target control (not occluded)
 * - Horizontal scrollWidth does not exceed clientWidth / innerWidth
 */
export async function auditDialogSafeArea(
    page: Page,
    insets: SafeInsetSpec,
    options: DialogPanelSafeAreaAuditOptions,
): Promise<DialogPanelSafeAreaAuditResult> {
    const normalized = normalizeInsets(insets);
    const tolerance = options.tolerancePx ?? 1;
    const checkOverflow = options.checkHorizontalOverflow !== false;

    const result = await page.evaluate((payload: {
        insets: SafeInsetNormalized;
        panelSelector: string;
        footerSelector: string | null;
        targets: readonly DialogHitTargetSpec[];
        checkOverflow: boolean;
        tolerance: number;
    }): DialogPanelSafeAreaAuditResult => {
        const failures: string[] = [];
        const panel = document.querySelector<HTMLElement>(payload.panelSelector);
        if (!panel) {
            return {
                ok: false,
                failures: [`missing panel selector "${payload.panelSelector}"`],
                panelRect: null,
            };
        }

        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const minLeft = payload.insets.left - payload.tolerance;
        const maxRight = vw - payload.insets.right + payload.tolerance;
        const minTop = payload.insets.top - payload.tolerance;
        const maxBottom = vh - payload.insets.bottom + payload.tolerance;

        const rectOf = (el: HTMLElement) => {
            const r = el.getBoundingClientRect();
            return {
                top: Math.round(r.top * 10) / 10,
                right: Math.round(r.right * 10) / 10,
                bottom: Math.round(r.bottom * 10) / 10,
                left: Math.round(r.left * 10) / 10,
                width: Math.round(r.width * 10) / 10,
                height: Math.round(r.height * 10) / 10,
            };
        };

        const checkBounds = (label: string, r: ReturnType<typeof rectOf>) => {
            if (r.width <= 0 || r.height <= 0) {
                failures.push(`${label} has empty rect (${r.width}x${r.height})`);
                return;
            }
            if (r.left < minLeft) {
                failures.push(`${label} left=${r.left} intrudes safeLeft=${payload.insets.left}`);
            }
            if (r.right > maxRight) {
                failures.push(`${label} right=${r.right} exceeds vw(${vw})-safeRight(${payload.insets.right})=${vw - payload.insets.right}`);
            }
            if (r.top < minTop) {
                failures.push(`${label} top=${r.top} intrudes safeTop=${payload.insets.top}`);
            }
            if (r.bottom > maxBottom) {
                failures.push(`${label} bottom=${r.bottom} intrudes vh(${vh})-safeBottom(${payload.insets.bottom})=${vh - payload.insets.bottom}`);
            }
        };

        const panelRect = rectOf(panel);
        checkBounds('panel', panelRect);

        if (payload.footerSelector) {
            const footer = panel.querySelector<HTMLElement>(payload.footerSelector)
                ?? document.querySelector<HTMLElement>(payload.footerSelector);
            if (!footer) {
                failures.push(`missing footer selector "${payload.footerSelector}"`);
            } else {
                checkBounds('footer', rectOf(footer));
            }
        }

        if (payload.checkOverflow) {
            if (panel.scrollWidth > panel.clientWidth + payload.tolerance) {
                failures.push(`panel horizontal overflow: scrollWidth=${panel.scrollWidth} > clientWidth=${panel.clientWidth}`);
            }
            if (document.documentElement.scrollWidth > vw + payload.tolerance) {
                failures.push(`document horizontal overflow: scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${vw}`);
            }
        }

        for (const target of payload.targets) {
            const scope: ParentNode = target.withinPanel === false ? document : panel;
            const el = scope.querySelector<HTMLElement>(target.selector);
            if (!el) {
                failures.push(`missing target "${target.label}" (${target.selector})`);
                continue;
            }
            if (target.scrollIntoView) {
                el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            const r = rectOf(el);
            checkBounds(`target[${target.label}]`, r);

            const minW = target.minWidth ?? 44;
            const minH = target.minHeight ?? 44;
            if (minW > 0 && r.width + payload.tolerance < minW) {
                failures.push(`target[${target.label}] width=${r.width} < ${minW}px`);
            }
            if (minH > 0 && r.height + payload.tolerance < minH) {
                failures.push(`target[${target.label}] height=${r.height} < ${minH}px`);
            }

            if (target.checkHitTest !== false) {
                const points: Array<[number, number]> = target.multiPointHitTest
                    ? [
                        [r.left + Math.min(8, r.width * 0.25), r.top + r.height * 0.5],
                        [r.left + r.width * 0.5, r.top + r.height * 0.5],
                        [r.right - Math.min(8, r.width * 0.25), r.top + r.height * 0.5],
                    ]
                    : [[r.left + r.width * 0.5, r.top + r.height * 0.5]];

                for (const [x, y] of points) {
                    const hit = document.elementFromPoint(x, y);
                    if (!hit || (hit !== el && !el.contains(hit))) {
                        const hitDesc = hit
                            ? `${hit.tagName.toLowerCase()}${hit.getAttribute('data-testid') ? `[data-testid="${hit.getAttribute('data-testid')}"]` : ''}`
                            : 'null';
                        failures.push(`target[${target.label}] elementFromPoint(${Math.round(x)}, ${Math.round(y)}) hit ${hitDesc}`);
                    }
                }
            }
        }

        return {
            ok: failures.length === 0,
            failures,
            panelRect,
        };
    }, {
        insets: normalized,
        panelSelector: options.panelSelector,
        footerSelector: options.footerSelector ?? null,
        targets: options.targets ?? [],
        checkOverflow,
        tolerance,
    });

    const viewport = page.viewportSize();
    const vpLabel = viewport ? `${viewport.width}x${viewport.height}` : 'unknown';
    expect(
        result.ok,
        `[${options.name}] safe-area audit failed at ${vpLabel} insets=${JSON.stringify(normalized)}: ${result.failures.join('; ')}`,
    ).toBe(true);

    return result;
}

/**
 * Waits for the dialog to settle, then runs `auditDialogSafeArea` across every inset combination
 * in `insetMatrix`, finally restoring zero safe insets when `resetAfter` is true.
 */
export async function auditDialogAcrossSafeInsets(
    page: Page,
    options: DialogPanelSafeAreaAuditOptions,
    insetMatrix: readonly SafeInsetSpec[] = STANDARD_MODAL_SAFE_INSETS,
    resetAfter = true,
): Promise<void> {
    await waitForDialogSettled(page, options.panelSelector);
    for (const insets of insetMatrix) {
        await applySafeInsetsDeterministic(page, insets);
        await auditDialogSafeArea(page, insets, options);
    }
    if (resetAfter) {
        await applySafeInsetsDeterministic(page, { top: 0, right: 0, bottom: 0, left: 0 });
    }
}

/**
 * Installs an init script (call AFTER `setupAndroidSession`) that seeds `localStorage.library_suite`
 * so Android enters the requested library suite (`grid` or `bravais`).
 */
export async function seedLibrarySuite(page: Page, suite: 'grid' | 'bravais'): Promise<void> {
    await page.addInitScript((targetSuite: string) => {
        localStorage.setItem('library_suite', targetSuite);
    }, suite);
}

/**
 * Installs an init script (call AFTER `setupAndroidSession`) that augments the mocked
 * `window.Capacitor.Plugins.FoliaAndroid` bridge with Android SAF local-library methods whose
 * `checkLocalDirectoryPermission` reports a revoked/unreadable grant.
 */
export async function installRevokedAndroidSafBridge(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const cap = (window as unknown as {
            Capacitor?: { Plugins?: { FoliaAndroid?: Record<string, unknown> } };
        }).Capacitor;
        const plugin = cap?.Plugins?.FoliaAndroid;
        if (!plugin) return;
        plugin.pickLocalDirectory = () => Promise.resolve({ cancelled: true });
        plugin.scanLocalDirectory = () => Promise.resolve({ files: [] });
        plugin.checkLocalDirectoryPermission = () => Promise.resolve({
            granted: false,
            readable: false,
        });
        plugin.releaseLocalDirectory = () => Promise.resolve();
    });
}

/**
 * Seeds an unreachable Android SAF local root into the already-initialized `KineticPlayerDB.local_music`
 * store (call AFTER `waitForAndroidHome(page)` so Dexie has created the schema) and returns once the
 * IndexedDB transaction commits. Reloading the page afterwards triggers `loadLocalFolderAccessCheck()`
 * and opens `LocalFolderAccessPrompt` through the real startup gate.
 */
export async function seedUnreachableAndroidLocalFolder(
    page: Page,
    options: { rootFolderName?: string; treeUri?: string; songCount?: number } = {},
): Promise<void> {
    const rootFolderName = options.rootFolderName ?? 'AndroidFLAC';
    const treeUri = options.treeUri ?? 'content://com.android.externalstorage.documents/tree/primary%3AMusic%2FAndroidFLAC';
    const songCount = options.songCount ?? 3;

    await page.evaluate(async (payload: { rootFolderName: string; treeUri: string; songCount: number }) => {
        await new Promise<void>((resolve, reject) => {
            const openReq = indexedDB.open('KineticPlayerDB');
            openReq.onerror = () => reject(openReq.error ?? new Error('Failed to open KineticPlayerDB'));
            openReq.onsuccess = () => {
                const db = openReq.result;
                if (!db.objectStoreNames.contains('local_music')) {
                    db.close();
                    reject(new Error('KineticPlayerDB.local_music store not initialized'));
                    return;
                }
                const tx = db.transaction('local_music', 'readwrite');
                const store = tx.objectStore('local_music');
                for (let index = 0; index < payload.songCount; index += 1) {
                    store.put({
                        id: `local_saf_seed_${index + 1}`,
                        name: `Lost Folder Track ${index + 1}`,
                        artist: 'Folia Android Test',
                        album: 'SAF Recovery Album',
                        duration: 210,
                        filePath: `${payload.rootFolderName}/track_${index + 1}.flac`,
                        folderName: payload.rootFolderName,
                        androidTreeUri: payload.treeUri,
                        androidDocumentUri: `${payload.treeUri}/document/track_${index + 1}.flac`,
                        addedAt: 1730000000000 + index,
                        importedMetadata: {
                            title: `Lost Folder Track ${index + 1}`,
                            titleSource: 'embedded',
                            artistNames: ['Folia Android Test'],
                            albumName: 'SAF Recovery Album',
                        },
                    });
                }
                tx.oncomplete = () => {
                    db.close();
                    resolve();
                };
                tx.onerror = () => {
                    const err = tx.error ?? new Error('Failed to seed local_music');
                    db.close();
                    reject(err);
                };
            };
        });
    }, { rootFolderName, treeUri, songCount });
}
