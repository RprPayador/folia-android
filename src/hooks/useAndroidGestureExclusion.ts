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

const EXCLUSION_MOTION_RELEVANT_SELECTOR = [
    ...EXCLUSION_TARGET_RULES.map(rule => rule.selector),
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

/** Checks that the element and its ancestors are visible and interactive. */
const isElementVisible = (element: Element): boolean => {
    const canReadComputedStyle = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function';
    for (let current: Element | null = element; current !== null; current = current.parentElement) {
        if (
            isElementHiddenAttribute(current)
            || isElementInert(current)
            || current.getAttribute('aria-hidden') === 'true'
        ) {
            return false;
        }
        if (!canReadComputedStyle) {
            continue;
        }
        const style = window.getComputedStyle(current);
        if (
            style.display === 'none'
            || style.visibility === 'hidden'
            || style.visibility === 'collapse'
        ) {
            return false;
        }
        if (current === element && style.pointerEvents === 'none') {
            return false;
        }
        const rawOpacity = style.opacity.trim();
        if (rawOpacity !== '') {
            const opacity = Number(rawOpacity);
            if (Number.isFinite(opacity) && opacity <= 0) {
                return false;
            }
        }
    }
    return true;
};

/** Scopes exclusion target queries to the topmost active modal overlay when one is open. */
const resolveExclusionQueryRoot = (rootDocument: Document): ParentNode => {
    const modalNodes = rootDocument.querySelectorAll('[aria-modal="true"]');
    let activeModal: Element | null = null;
    for (const modal of Array.from(modalNodes)) {
        if (isElementVisible(modal)) {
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

    const queryRoot = resolveExclusionQueryRoot(rootDocument);
    const seenNodes = new Set<Element>();
    const rects: AndroidGestureExclusionRect[] = [];
    for (const rule of EXCLUSION_TARGET_RULES) {
        const nodes = queryRoot.querySelectorAll(rule.selector);
        for (const node of Array.from(nodes)) {
            if (seenNodes.has(node)) continue;
            seenNodes.add(node);
            if (isElementDisabled(node) || !isElementVisible(node)) continue;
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
        let lastRunAt = 0;

        const syncNow = () => {
            if (disposed) return;
            lastRunAt = Date.now();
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

        const scheduleSync = () => {
            if (disposed) return;
            const elapsed = Date.now() - lastRunAt;
            if (elapsed >= throttleMs && pendingTimer === null) {
                syncNow();
                return;
            }
            if (pendingTimer !== null) return;
            const waitMs = Math.max(0, throttleMs - elapsed);
            pendingTimer = setTimeout(() => {
                pendingTimer = null;
                syncNow();
            }, waitMs);
        };

        const resizeObserver = typeof ResizeObserver === 'function'
            ? new ResizeObserver(() => scheduleSync())
            : null;

        const observedTargets = new Set<Element>();
        const refreshObservedTargets = () => {
            if (!resizeObserver) return;
            const nextTargets = new Set<Element>();
            for (const rule of EXCLUSION_TARGET_RULES) {
                const nodes = document.querySelectorAll(rule.selector);
                for (const node of Array.from(nodes)) {
                    nextTargets.add(node);
                }
            }
            for (const prev of Array.from(observedTargets)) {
                if (!nextTargets.has(prev)) {
                    resizeObserver.unobserve(prev);
                    observedTargets.delete(prev);
                }
            }
            for (const next of Array.from(nextTargets)) {
                if (!observedTargets.has(next)) {
                    resizeObserver.observe(next);
                    observedTargets.add(next);
                }
            }
        };

        const mutationObserver = typeof MutationObserver === 'function'
            ? new MutationObserver(() => {
                refreshObservedTargets();
                scheduleSync();
            })
            : null;
        if (mutationObserver) {
            mutationObserver.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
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
