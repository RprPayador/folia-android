import { expect, type Page } from '@playwright/test';

// test/ui/android/helpers/dialogSafeAreaAudit.ts
// Shared deterministic safe-area inset injection, bounding-box boundary checks, >= 44px touch hitbox
// assertions, document.elementFromPoint hit-testing, and zero-horizontal-overflow audits for
// Android modals, sheets, and side panels without any fixed waitForTimeout calls.

export interface SafeInsetSpec {
    top?: number;
    right?: number;
    bottom?: number;
    left?: number;
}

export interface SafeInsetNormalized {
    top: number;
    right: number;
    bottom: number;
    left: number;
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

export interface DialogSafeAreaAuditOptions {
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

export interface DialogSafeAreaAuditResult {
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

    await page.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => {
            requestAnimationFrame(() => resolve());
        });
    }));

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

    await page.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => {
            requestAnimationFrame(() => resolve());
        });
    }));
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
    options: DialogSafeAreaAuditOptions,
): Promise<DialogSafeAreaAuditResult> {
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
    }): DialogSafeAreaAuditResult => {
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
    options: DialogSafeAreaAuditOptions,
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
