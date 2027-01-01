import { useEffect, useRef } from 'react';
import {
    ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT,
    getAndroidNativePlugin,
    isAndroidRuntime,
    type AndroidGestureExclusionRect,
} from '../platform/runtime';

// Collects visible edge-interactive Android controls and reports throttled, deduplicated gesture exclusion rects to native.

export const ANDROID_GESTURE_EXCLUSION_THROTTLE_MS = 100;

interface ExclusionTargetRule {
    selector: string;
    priority: number;
    expandToClosestSelector?: string;
}

const EXCLUSION_TARGET_RULES: readonly ExclusionTargetRule[] = [
    {
        selector: '.android-scrubber',
        priority: 100,
        expandToClosestSelector: '.android-scrubber-root',
    },
    {
        selector: '[data-android-gesture-exclusion="slider"]',
        priority: 80,
    },
    {
        selector: '[data-android-gesture-exclusion="surface"]',
        priority: 60,
    },
    {
        selector: '.android-carousel-row',
        priority: 50,
    },
    {
        selector: '.android-landscape-actions-strip',
        priority: 50,
    },
    {
        selector: '.lattice-field',
        priority: 20,
    },
    {
        selector: '.lattice-radio',
        priority: 20,
    },
];

const EXCLUSION_TARGET_SELECTOR = EXCLUSION_TARGET_RULES
    .map(rule => rule.selector)
    .join(', ');

const EXCLUSION_TRACKED_SELECTOR = [
    EXCLUSION_TARGET_SELECTOR,
    '[aria-modal="true"]',
].join(', ');

const EXCLUSION_MOTION_RELEVANT_SELECTOR = [
    EXCLUSION_TARGET_SELECTOR,
    '.android-scrubber-root',
    '[aria-modal="true"]',
].join(', ');

const EXCLUSION_TRANSITION_PROPERTIES = new Set([
    'all',
    'transform',
    'opacity',
    'visibility',
    'translate',
    'scale',
    'left',
    'right',
    'top',
    'bottom',
    'width',
    'height',
    'inset',
    'margin',
    'padding',
]);

/** Extracts normalized non-custom CSS declarations from an inline style attribute string. */
const extractNonCustomStyleDeclarations = (rawStyle: string | null | undefined): string => {
    if (!rawStyle) {
        return '';
    }
    const declarations: string[] = [];
    for (const chunk of rawStyle.split(';')) {
        const colonIndex = chunk.indexOf(':');
        if (colonIndex === -1) continue;
        const prop = chunk.slice(0, colonIndex).trim().toLowerCase();
        if (!prop || prop.startsWith('--')) continue;
        const value = chunk.slice(colonIndex + 1).trim();
        declarations.push(`${prop}:${value}`);
    }
    return declarations.join(';');
};

/** Returns true if an inline style mutation changed any non-custom CSS property. */
const hasNonCustomStyleChange = (
    oldValue: string | null | undefined,
    currentValue: string | null,
): boolean => {
    const nextNonCustom = extractNonCustomStyleDeclarations(currentValue);
    if (oldValue === undefined) {
        return nextNonCustom !== '';
    }
    return extractNonCustomStyleDeclarations(oldValue) !== nextNonCustom;
};

/** Checks whether requestAnimationFrame can safely frame-align layout reads in the current runtime. */
const canScheduleAnimationFrame = (): boolean => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        return false;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return false;
    }
    return typeof navigator === 'undefined' || !/\bjsdom\b/i.test(navigator.userAgent);
};

/** Checks whether a CSS transition property can affect exclusion rect geometry or visibility. */
const isTransitionPropertyRelevant = (event: Event): boolean => {
    const rawPropertyName = 'propertyName' in event && typeof event.propertyName === 'string'
        ? event.propertyName.trim().toLowerCase()
        : '';
    if (rawPropertyName === '') {
        return true;
    }
    if (EXCLUSION_TRANSITION_PROPERTIES.has(rawPropertyName)) {
        return true;
    }
    return (
        rawPropertyName.startsWith('margin-')
        || rawPropertyName.startsWith('padding-')
        || rawPropertyName.startsWith('inset-')
    );
};

/** Checks whether a CSS motion event target is an exclusion target/modal or contains one in its subtree. */
const isMotionEventTargetRelevant = (target: EventTarget | null): boolean => {
    if (typeof Element === 'undefined' || !(target instanceof Element)) {
        return false;
    }
    return (
        target.matches(EXCLUSION_MOTION_RELEVANT_SELECTOR)
        || target.querySelector(EXCLUSION_MOTION_RELEVANT_SELECTOR) !== null
    );
};

const isElementHiddenAttribute = (element: Element): boolean => {
    if (element.hasAttribute('hidden')) {
        return true;
    }
    return typeof HTMLElement !== 'undefined' && element instanceof HTMLElement && Boolean(element.hidden);
};

const isElementInert = (element: Element): boolean => {
    if (element.hasAttribute('inert')) {
        return true;
    }
    return typeof HTMLElement !== 'undefined' && element instanceof HTMLElement && element.inert;
};

const isElementDisabled = (element: Element): boolean => {
    if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') {
        return true;
    }
    return (
        (typeof HTMLInputElement !== 'undefined' && element instanceof HTMLInputElement && element.disabled)
        || (typeof HTMLButtonElement !== 'undefined' && element instanceof HTMLButtonElement && element.disabled)
        || (typeof HTMLSelectElement !== 'undefined' && element instanceof HTMLSelectElement && element.disabled)
        || (typeof HTMLTextAreaElement !== 'undefined' && element instanceof HTMLTextAreaElement && element.disabled)
        || (typeof HTMLFieldSetElement !== 'undefined' && element instanceof HTMLFieldSetElement && element.disabled)
    );
};

const isNodeSelfHiddenByStyle = (style: CSSStyleDeclaration): boolean => {
    if (
        style.display === 'none'
        || style.visibility === 'hidden'
        || style.visibility === 'collapse'
    ) {
        return true;
    }
    const rawOpacity = style.opacity.trim();
    if (rawOpacity !== '') {
        const opacity = Number(rawOpacity);
        if (Number.isFinite(opacity) && opacity <= 0) {
            return true;
        }
    }
    return false;
};

/** Checks that the element and its ancestors are visible and interactive, memoizing ancestor results per pass. */
const isElementVisible = (
    element: Element,
    visibilityCache?: Map<Element, boolean>,
): boolean => {
    const canReadComputedStyle = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function';
    const cachedSelf = visibilityCache?.get(element);
    if (cachedSelf === false) {
        return false;
    }
    if (
        isElementHiddenAttribute(element)
        || isElementInert(element)
        || element.getAttribute('aria-hidden') === 'true'
    ) {
        visibilityCache?.set(element, false);
        return false;
    }
    if (canReadComputedStyle) {
        const selfStyle = window.getComputedStyle(element);
        if (selfStyle.pointerEvents === 'none') {
            return false;
        }
        if (cachedSelf === true) {
            return true;
        }
        if (isNodeSelfHiddenByStyle(selfStyle)) {
            visibilityCache?.set(element, false);
            return false;
        }
    } else if (cachedSelf === true) {
        return true;
    }

    const visited: Element[] = [element];
    let visible = true;
    for (let current: Element | null = element.parentElement; current !== null; current = current.parentElement) {
        const cached = visibilityCache?.get(current);
        if (cached !== undefined) {
            visible = cached;
            break;
        }
        if (
            isElementHiddenAttribute(current)
            || isElementInert(current)
            || current.getAttribute('aria-hidden') === 'true'
        ) {
            visible = false;
            visibilityCache?.set(current, false);
            break;
        }
        if (canReadComputedStyle) {
            const style = window.getComputedStyle(current);
            if (isNodeSelfHiddenByStyle(style)) {
                visible = false;
                visibilityCache?.set(current, false);
                break;
            }
        }
        visited.push(current);
    }
    if (visibilityCache) {
        for (const node of visited) {
            visibilityCache.set(node, visible);
        }
    }
    return visible;
};

/** Scopes exclusion target queries to the topmost active modal overlay when one is open. */
const resolveExclusionQueryRoot = (
    rootDocument: Document,
    visibilityCache: Map<Element, boolean>,
): ParentNode => {
    const modalNodes = rootDocument.querySelectorAll('[aria-modal="true"]');
    let activeModal: Element | null = null;
    for (const modal of Array.from(modalNodes)) {
        if (isElementVisible(modal, visibilityCache)) {
            activeModal = modal;
        }
    }
    return activeModal ?? rootDocument;
};

/**
 * Collects visible CSS-pixel bounding rectangles for edge-interactive Android widgets
 * in descending priority order (scrubber > modal sliders > 2D color surfaces > horizontal strips/carousels > poster/radio walls).
 */
export const collectAndroidGestureExclusionRects = (
    rootDocument: Document | null | undefined = typeof document !== 'undefined' ? document : null,
    viewportWidth: number = typeof window !== 'undefined' ? window.innerWidth : 0,
    viewportHeight: number = typeof window !== 'undefined' ? window.innerHeight : 0,
): AndroidGestureExclusionRect[] => {
    if (!rootDocument || viewportWidth <= 0 || viewportHeight <= 0) {
        return [];
    }

    const visibilityCache = new Map<Element, boolean>();
    const queryRoot = resolveExclusionQueryRoot(rootDocument, visibilityCache);
    const seenNodes = new Set<Element>();
    const rects: AndroidGestureExclusionRect[] = [];
    for (const rule of EXCLUSION_TARGET_RULES) {
        const nodes = queryRoot.querySelectorAll(rule.selector);
        for (const node of Array.from(nodes)) {
            if (seenNodes.has(node)) continue;
            seenNodes.add(node);
            if (isElementDisabled(node) || !isElementVisible(node, visibilityCache)) continue;
            const box = node.getBoundingClientRect();
            if (box.width <= 0 || box.height <= 0) continue;

            let left = box.left;
            let right = box.right;
            if (rule.expandToClosestSelector) {
                const container = node.closest(rule.expandToClosestSelector);
                if (container) {
                    const containerBox = container.getBoundingClientRect();
                    if (containerBox.width > 0 && containerBox.height > 0) {
                        left = Math.min(left, containerBox.left);
                        right = Math.max(right, containerBox.right);
                    }
                }
            }

            const clampedLeft = Math.max(0, Math.min(viewportWidth, Math.round(left)));
            const clampedTop = Math.max(0, Math.min(viewportHeight, Math.round(box.top)));
            const clampedRight = Math.max(0, Math.min(viewportWidth, Math.round(right)));
            const clampedBottom = Math.max(0, Math.min(viewportHeight, Math.round(box.bottom)));

            if (clampedRight <= clampedLeft || clampedBottom <= clampedTop) {
                continue;
            }

            rects.push({
                left: clampedLeft,
                top: clampedTop,
                right: clampedRight,
                bottom: clampedBottom,
                priority: rule.priority,
            });
        }
    }

    return rects;
};

/** Produces a deterministic signature string for deduplicating gesture exclusion rect payloads. */
export const serializeGestureExclusionRects = (
    rects: readonly AndroidGestureExclusionRect[],
): string => rects
    .map(rect => `${rect.left},${rect.top},${rect.right},${rect.bottom},${rect.priority ?? 0}`)
    .join('|');

/**
 * Observes visible edge-interactive Android controls (`.android-scrubber`, modal sliders/surfaces,
 * `.android-carousel-row`, `.android-landscape-actions-strip`, `.lattice-field`, `.lattice-radio`)
 * and syncs their CSS bounding rects to native Android with throttling and deduplication.
 * Clears rects automatically on unmount.
 */
export const useAndroidGestureExclusion = (
    syncTriggerKey: string,
    throttleMs: number = ANDROID_GESTURE_EXCLUSION_THROTTLE_MS,
): void => {
    const lastSignatureRef = useRef<string | null>(null);

    useEffect(() => {
        if (!isAndroidRuntime() || typeof window === 'undefined' || typeof document === 'undefined') {
            return undefined;
        }
        const plugin = getAndroidNativePlugin();
        if (!plugin || typeof plugin.setGestureExclusionRects !== 'function') {
            return undefined;
        }

        let disposed = false;
        let pendingTimer: ReturnType<typeof setTimeout> | null = null;
        let pendingRaf: number | null = null;
        let lastRunAt = 0;
        let targetsDirty = false;

        const resizeObserver = typeof ResizeObserver === 'function'
            ? new ResizeObserver(() => scheduleSync())
            : null;

        const observedTargets = new Set<Element>();
        const observedModals = new Set<Element>();
        const refreshObservedTargets = () => {
            const nextTargets = new Set<Element>();
            const nextModals = new Set<Element>();
            const nodes = document.querySelectorAll(EXCLUSION_TRACKED_SELECTOR);
            for (const node of Array.from(nodes)) {
                if (node.getAttribute('aria-modal') === 'true') {
                    nextModals.add(node);
                }
                if (node.matches(EXCLUSION_TARGET_SELECTOR)) {
                    nextTargets.add(node);
                }
            }
            for (const prev of Array.from(observedTargets)) {
                if (!nextTargets.has(prev)) {
                    resizeObserver?.unobserve(prev);
                    observedTargets.delete(prev);
                }
            }
            for (const next of Array.from(nextTargets)) {
                if (!observedTargets.has(next)) {
                    resizeObserver?.observe(next);
                    observedTargets.add(next);
                }
            }
            observedModals.clear();
            for (const modal of Array.from(nextModals)) {
                observedModals.add(modal);
            }
        };

        const syncNow = () => {
            if (disposed) return;
            lastRunAt = Date.now();
            if (targetsDirty) {
                targetsDirty = false;
                refreshObservedTargets();
            }
            const rects = collectAndroidGestureExclusionRects(
                document,
                window.innerWidth,
                window.innerHeight,
            );
            const signature = serializeGestureExclusionRects(rects);
            if (lastSignatureRef.current === signature) {
                return;
            }
            lastSignatureRef.current = signature;
            void plugin.setGestureExclusionRects?.({ rects }).catch(() => {
                // Allow retry on the next layout or interaction change if bridge call failed.
                if (lastSignatureRef.current === signature) {
                    lastSignatureRef.current = null;
                }
            });
        };

        const runFrameAlignedSync = () => {
            if (disposed) return;
            if (!canScheduleAnimationFrame()) {
                syncNow();
                return;
            }
            if (pendingRaf !== null) return;
            pendingRaf = window.requestAnimationFrame(() => {
                pendingRaf = null;
                syncNow();
            });
        };

        const scheduleSync = () => {
            if (disposed) return;
            const elapsed = Date.now() - lastRunAt;
            if (elapsed >= throttleMs && pendingTimer === null) {
                runFrameAlignedSync();
                return;
            }
            if (pendingTimer !== null) return;
            const waitMs = Math.max(0, throttleMs - elapsed);
            pendingTimer = setTimeout(() => {
                pendingTimer = null;
                runFrameAlignedSync();
            }, waitMs);
        };

        const isTrackedOrAncestor = (element: Element): boolean => {
            if (observedTargets.has(element) || observedModals.has(element)) {
                return true;
            }
            for (const target of observedTargets) {
                if (element.contains(target)) return true;
            }
            for (const modal of observedModals) {
                if (element.contains(modal)) return true;
            }
            return false;
        };

        const nodeContainsRelevantElement = (node: Node): boolean => {
            if (typeof Element === 'undefined' || !(node instanceof Element)) {
                return false;
            }
            if (observedTargets.has(node) || observedModals.has(node)) {
                return true;
            }
            return (
                node.matches(EXCLUSION_MOTION_RELEVANT_SELECTOR)
                || node.querySelector(EXCLUSION_MOTION_RELEVANT_SELECTOR) !== null
            );
        };

        const mutationObserver = typeof MutationObserver === 'function'
            ? new MutationObserver(records => {
                let needsSync = false;
                let needsTargetRefresh = false;

                for (const record of records) {
                    if (record.type === 'attributes') {
                        if (typeof Element === 'undefined' || !(record.target instanceof Element)) {
                            continue;
                        }
                        const target = record.target;
                        const attr = record.attributeName;
                        if (attr === 'style') {
                            if (
                                (isTrackedOrAncestor(target) || target.matches('.android-scrubber-root'))
                                && hasNonCustomStyleChange(record.oldValue, target.getAttribute('style'))
                            ) {
                                needsSync = true;
                            }
                            continue;
                        }
                        if (attr === 'class') {
                            if (target.matches(EXCLUSION_MOTION_RELEVANT_SELECTOR) || observedTargets.has(target)) {
                                needsTargetRefresh = true;
                                needsSync = true;
                            } else if (isTrackedOrAncestor(target)) {
                                needsSync = true;
                            }
                            continue;
                        }
                        if (attr === 'data-android-gesture-exclusion') {
                            if (target.matches(EXCLUSION_TARGET_SELECTOR) || observedTargets.has(target)) {
                                needsTargetRefresh = true;
                                needsSync = true;
                            }
                            continue;
                        }
                        if (attr === 'aria-modal') {
                            if (target.getAttribute('aria-modal') === 'true' || observedModals.has(target)) {
                                needsTargetRefresh = true;
                                needsSync = true;
                            }
                            continue;
                        }
                        if (
                            attr === 'hidden'
                            || attr === 'inert'
                            || attr === 'aria-hidden'
                            || attr === 'disabled'
                            || attr === 'aria-disabled'
                        ) {
                            if (isTrackedOrAncestor(target) || target.matches(EXCLUSION_MOTION_RELEVANT_SELECTOR)) {
                                needsSync = true;
                            }
                        }
                        continue;
                    }

                    if (record.type === 'childList') {
                        let hasRelevantChild = false;
                        for (const added of Array.from(record.addedNodes)) {
                            if (nodeContainsRelevantElement(added)) {
                                hasRelevantChild = true;
                                break;
                            }
                        }
                        if (!hasRelevantChild) {
                            for (const removed of Array.from(record.removedNodes)) {
                                if (nodeContainsRelevantElement(removed)) {
                                    hasRelevantChild = true;
                                    break;
                                }
                            }
                        }
                        if (hasRelevantChild) {
                            needsTargetRefresh = true;
                            needsSync = true;
                        } else if (
                            typeof Element !== 'undefined'
                            && record.target instanceof Element
                            && isTrackedOrAncestor(record.target)
                        ) {
                            needsSync = true;
                        }
                    }
                }

                if (needsTargetRefresh) {
                    targetsDirty = true;
                }
                if (needsSync) {
                    scheduleSync();
                }
            })
            : null;
        if (mutationObserver) {
            mutationObserver.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeOldValue: true,
                attributeFilter: [
                    'class',
                    'style',
                    'hidden',
                    'inert',
                    'aria-hidden',
                    'aria-modal',
                    'data-android-gesture-exclusion',
                    'disabled',
                    'aria-disabled',
                ],
            });
        }

        const onLayoutEvent = () => scheduleSync();
        const onTransitionMotionEvent = (event: Event) => {
            if (!isTransitionPropertyRelevant(event) || !isMotionEventTargetRelevant(event.target)) {
                return;
            }
            scheduleSync();
        };
        const onAnimationMotionEvent = (event: Event) => {
            if (!isMotionEventTargetRelevant(event.target)) {
                return;
            }
            scheduleSync();
        };
        const onGestureExclusionResync = () => {
            lastSignatureRef.current = null;
            scheduleSync();
        };
        window.addEventListener('resize', onLayoutEvent, { passive: true });
        window.addEventListener('orientationchange', onLayoutEvent, { passive: true });
        window.addEventListener('scroll', onLayoutEvent, { passive: true, capture: true });
        window.addEventListener('transitionend', onTransitionMotionEvent, { passive: true, capture: true });
        window.addEventListener('transitioncancel', onTransitionMotionEvent, { passive: true, capture: true });
        window.addEventListener('animationend', onAnimationMotionEvent, { passive: true, capture: true });
        window.addEventListener('animationcancel', onAnimationMotionEvent, { passive: true, capture: true });
        window.addEventListener(ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT, onGestureExclusionResync, { passive: true });
        const visualViewport = window.visualViewport;
        visualViewport?.addEventListener('resize', onLayoutEvent, { passive: true });

        refreshObservedTargets();
        syncNow();

        return () => {
            disposed = true;
            if (pendingTimer !== null) {
                clearTimeout(pendingTimer);
                pendingTimer = null;
            }
            if (pendingRaf !== null && typeof window.cancelAnimationFrame === 'function') {
                window.cancelAnimationFrame(pendingRaf);
                pendingRaf = null;
            }
            resizeObserver?.disconnect();
            mutationObserver?.disconnect();
            window.removeEventListener('resize', onLayoutEvent);
            window.removeEventListener('orientationchange', onLayoutEvent);
            window.removeEventListener('scroll', onLayoutEvent, true);
            window.removeEventListener('transitionend', onTransitionMotionEvent, true);
            window.removeEventListener('transitioncancel', onTransitionMotionEvent, true);
            window.removeEventListener('animationend', onAnimationMotionEvent, true);
            window.removeEventListener('animationcancel', onAnimationMotionEvent, true);
            window.removeEventListener(ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT, onGestureExclusionResync);
            visualViewport?.removeEventListener('resize', onLayoutEvent);
        };
    }, [syncTriggerKey, throttleMs]);

    // Clear native exclusion rects when the Android bridge host unmounts.
    useEffect(() => {
        if (!isAndroidRuntime()) return undefined;
        return () => {
            const plugin = getAndroidNativePlugin();
            if (!plugin || typeof plugin.setGestureExclusionRects !== 'function') return;
            if (lastSignatureRef.current !== '') {
                lastSignatureRef.current = '';
                void plugin.setGestureExclusionRects({ rects: [] }).catch(() => undefined);
            }
        };
    }, []);
};
