import { isCapacitorNativeAndroid } from './environment';
import type {
    AndroidFoldOcclusionType,
    AndroidFoldOrientation,
    AndroidFoldPosture,
    AndroidFoldPostureState,
} from './nativePlugin';

// Android viewport classification, orientation guard, foldable posture layout, and adaptive tablet/phone grid geometry helpers.

export const ANDROID_FOLD_MIN_SPLIT_WIDTH_PX = 320;
export const ANDROID_FOLD_MIN_TABLETOP_HEIGHT_PX = 220;
export const ANDROID_FOLD_MIN_HINGE_GAP_PX = 16;

export const DEFAULT_ANDROID_FOLD_POSTURE: AndroidFoldPostureState = {
    posture: 'flat',
    orientation: 'none',
    isSeparating: false,
    occlusionType: 'none',
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
};

export interface AndroidFoldLayout {
    posture: AndroidFoldPosture;
    isBookSplitEligible: boolean;
    isTabletopEligible: boolean;
    leftPaneWidth: number;
    rightPaneWidth: number;
    hingeGapWidth: number;
    topStageHeight: number;
    bottomControlHeight: number;
    hingeGapHeight: number;
}

const parseCssPx = (raw: string | null | undefined): number => {
    if (!raw) return 0;
    const parsed = Number.parseFloat(raw.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.round(parsed);
};

const parseFoldPosture = (raw: unknown): AndroidFoldPosture => {
    if (raw === 'tabletop' || raw === 'book' || raw === 'flat') return raw;
    return 'flat';
};

const parseFoldOrientation = (raw: unknown): AndroidFoldOrientation => {
    if (raw === 'horizontal' || raw === 'vertical' || raw === 'none') return raw;
    return 'none';
};

const parseFoldOcclusionType = (raw: unknown): AndroidFoldOcclusionType => (
    raw === 'full' ? 'full' : 'none'
);

const sanitizeNonNegativeInt = (raw: unknown): number => {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
    return Math.round(raw);
};

/** Normalizes a partial or event-delivered foldable posture payload into a clean snapshot. */
export const normalizeAndroidFoldPosture = (
    raw?: Partial<AndroidFoldPostureState> | null,
): AndroidFoldPostureState => {
    if (!raw) return DEFAULT_ANDROID_FOLD_POSTURE;
    const posture = parseFoldPosture(raw.posture);
    if (posture === 'flat') {
        return DEFAULT_ANDROID_FOLD_POSTURE;
    }
    const orientation = parseFoldOrientation(raw.orientation);
    const left = sanitizeNonNegativeInt(raw.left);
    const top = sanitizeNonNegativeInt(raw.top);
    const right = Math.max(left, sanitizeNonNegativeInt(raw.right));
    const bottom = Math.max(top, sanitizeNonNegativeInt(raw.bottom));
    const width = raw.width !== undefined ? sanitizeNonNegativeInt(raw.width) : Math.max(0, right - left);
    const height = raw.height !== undefined ? sanitizeNonNegativeInt(raw.height) : Math.max(0, bottom - top);
    return {
        posture,
        orientation: orientation === 'none'
            ? (posture === 'book' ? 'vertical' : 'horizontal')
            : orientation,
        isSeparating: Boolean(raw.isSeparating),
        occlusionType: parseFoldOcclusionType(raw.occlusionType),
        left,
        top,
        right,
        bottom,
        width,
        height,
    };
};

/** Reads the latest native-synced foldable posture attributes and CSS variables from documentElement. */
export const readAndroidFoldPostureFromDocument = (
    doc: Document | null | undefined = typeof document === 'undefined' ? null : document,
): AndroidFoldPostureState => {
    const root = doc?.documentElement;
    if (!root) return DEFAULT_ANDROID_FOLD_POSTURE;
    const posture = parseFoldPosture(root.getAttribute('data-android-fold-posture'));
    if (posture === 'flat') {
        return DEFAULT_ANDROID_FOLD_POSTURE;
    }
    const orientation = parseFoldOrientation(root.getAttribute('data-android-fold-orientation'));
    const isSeparating = root.getAttribute('data-android-fold-separating') === 'true';
    const readVar = (name: string): number => {
        const inlineValue = root.style.getPropertyValue(name);
        if (inlineValue) return parseCssPx(inlineValue);
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            return parseCssPx(window.getComputedStyle(root).getPropertyValue(name));
        }
        return 0;
    };
    const left = readVar('--android-fold-left');
    const top = readVar('--android-fold-top');
    const right = Math.max(left, readVar('--android-fold-right'));
    const bottom = Math.max(top, readVar('--android-fold-bottom'));
    const width = readVar('--android-fold-width') || Math.max(0, right - left);
    const height = readVar('--android-fold-height') || Math.max(0, bottom - top);
    return normalizeAndroidFoldPosture({
        posture,
        orientation,
        isSeparating,
        left,
        top,
        right,
        bottom,
        width,
        height,
    });
};

/**
 * Derives book-mode vertical split eligibility (both halves >= 320px) and tabletop horizontal
 * split eligibility (top stage and bottom controls >= 220px) from viewport size and fold geometry.
 */
export const resolveAndroidFoldLayout = (
    viewportWidth: number,
    viewportHeight: number,
    fold?: AndroidFoldPostureState | null,
): AndroidFoldLayout => {
    const safeWidth = Math.max(1, Math.round(Number.isFinite(viewportWidth) ? viewportWidth : 1));
    const safeHeight = Math.max(1, Math.round(Number.isFinite(viewportHeight) ? viewportHeight : 1));
    const normalized = normalizeAndroidFoldPosture(fold);

    if (normalized.posture === 'book' && normalized.orientation === 'vertical') {
        const leftPaneWidth = Math.max(0, Math.min(safeWidth, normalized.left));
        const rightEdge = Math.max(leftPaneWidth, Math.min(safeWidth, normalized.right));
        const rightPaneWidth = Math.max(0, safeWidth - rightEdge);
        const hingeWidth = Math.max(normalized.width, rightEdge - leftPaneWidth);
        const isBookSplitEligible = (
            leftPaneWidth >= ANDROID_FOLD_MIN_SPLIT_WIDTH_PX
            && rightPaneWidth >= ANDROID_FOLD_MIN_SPLIT_WIDTH_PX
        );
        return {
            posture: 'book',
            isBookSplitEligible,
            isTabletopEligible: false,
            leftPaneWidth,
            rightPaneWidth,
            hingeGapWidth: isBookSplitEligible ? Math.max(hingeWidth, ANDROID_FOLD_MIN_HINGE_GAP_PX) : 0,
            topStageHeight: 0,
            bottomControlHeight: 0,
            hingeGapHeight: 0,
        };
    }

    if (normalized.posture === 'tabletop' && normalized.orientation === 'horizontal') {
        const topStageHeight = Math.max(0, Math.min(safeHeight, normalized.top));
        const bottomEdge = Math.max(topStageHeight, Math.min(safeHeight, normalized.bottom));
        const bottomControlHeight = Math.max(0, safeHeight - bottomEdge);
        const hingeHeight = Math.max(normalized.height, bottomEdge - topStageHeight);
        const isTabletopEligible = (
            topStageHeight >= ANDROID_FOLD_MIN_TABLETOP_HEIGHT_PX
            && bottomControlHeight >= ANDROID_FOLD_MIN_TABLETOP_HEIGHT_PX
        );
        return {
            posture: 'tabletop',
            isBookSplitEligible: false,
            isTabletopEligible,
            leftPaneWidth: 0,
            rightPaneWidth: 0,
            hingeGapWidth: 0,
            topStageHeight,
            bottomControlHeight,
            hingeGapHeight: isTabletopEligible ? Math.max(hingeHeight, ANDROID_FOLD_MIN_HINGE_GAP_PX) : 0,
        };
    }

    return {
        posture: 'flat',
        isBookSplitEligible: false,
        isTabletopEligible: false,
        leftPaneWidth: 0,
        rightPaneWidth: 0,
        hingeGapWidth: 0,
        topStageHeight: 0,
        bottomControlHeight: 0,
        hingeGapHeight: 0,
    };
};

export type AndroidViewportProfile =
    | 'tablet-landscape'
    | 'tablet-portrait'
    | 'phone-landscape'
    | 'phone-portrait';

export type AndroidScreenOrientation = 'portrait' | 'landscape';

/**
 * Resolves physical screen orientation on full-screen native Android so soft-keyboard height
 * reductions do not flip portrait screens into landscape layouts. Returns `null` outside native
 * Android or in multi-window / freeform windows so callers fall back to viewport aspect ratio.
 */
export const resolveAndroidScreenOrientation = (
    viewportWidth?: number,
    viewportHeight?: number,
): AndroidScreenOrientation | null => {
    if (typeof window === 'undefined' || !isCapacitorNativeAndroid()) return null;

    if (
        typeof document !== 'undefined'
        && document.documentElement.getAttribute('data-android-multi-window') === 'true'
    ) {
        return null;
    }

    const screenObj = (window as { screen?: Partial<Screen> }).screen;
    const orientationObj = screenObj?.orientation as { type?: unknown } | undefined;
    let detected: AndroidScreenOrientation | null = null;
    const orientationType = orientationObj?.type;
    if (typeof orientationType === 'string') {
        if (orientationType.startsWith('landscape')) detected = 'landscape';
        else if (orientationType.startsWith('portrait')) detected = 'portrait';
    }
    if (!detected && typeof window.matchMedia === 'function') {
        detected = window.matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait';
    }
    if (!detected) return null;

    const screenWidth = typeof screenObj?.width === 'number' ? screenObj.width : 0;
    const screenHeight = typeof screenObj?.height === 'number' ? screenObj.height : 0;
    if (
        typeof viewportWidth === 'number'
        && viewportWidth > 0
        && screenWidth > 0
        && screenHeight > 0
    ) {
        const dpr = typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0
            ? window.devicePixelRatio
            : 1;
        const maxViewport = Math.max(viewportWidth, viewportHeight ?? viewportWidth);
        const maxScreen = Math.max(screenWidth, screenHeight);
        const scale = dpr > 1 && maxScreen > maxViewport * 1.5 ? dpr : 1;
        const normScreenWidth = screenWidth / scale;
        const normScreenHeight = screenHeight / scale;
        const expectedFullWidth = detected === 'landscape'
            ? Math.max(normScreenWidth, normScreenHeight)
            : Math.min(normScreenWidth, normScreenHeight);
        // Narrow multi-window / freeform windows should classify by their own aspect ratio.
        if (expectedFullWidth > 0 && viewportWidth < expectedFullWidth * 0.8) {
            return null;
        }
    }

    return detected;
};

/**
 * Classifies viewport dimensions for Samsung Galaxy Tab S8 Ultra (1480x924 / 924x1480 dp)
 * and common Android phones in both portrait and landscape orientations.
 */
export const classifyAndroidViewport = (
    width: number,
    height: number,
    orientation?: AndroidScreenOrientation | null,
): AndroidViewportProfile => {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    const resolvedOrientation = orientation ?? resolveAndroidScreenOrientation(safeWidth, safeHeight);
    const isLandscape = resolvedOrientation
        ? resolvedOrientation === 'landscape'
        : safeWidth > safeHeight;
    // When portrait is locked by screen orientation, IME height reduction only shrinks height,
    // so width remains the physical shortest edge for tablet vs phone classification.
    const shortest = resolvedOrientation === 'portrait'
        ? safeWidth
        : Math.min(safeWidth, safeHeight);
    const isTablet = shortest >= 600;
    if (isTablet) {
        return isLandscape ? 'tablet-landscape' : 'tablet-portrait';
    }
    return isLandscape ? 'phone-landscape' : 'phone-portrait';
};

const ANDROID_QUEUE_SHEET_MAX_VH = 0.78;
const ANDROID_QUEUE_SHEET_COMPACT_LANDSCAPE_MAX_VH = 0.88;
const ANDROID_QUEUE_SHEET_COMPACT_LANDSCAPE_MARGIN_PX = 16;
const ANDROID_QUEUE_SHEET_CHROME_PX = 96;

/**
 * Computes the virtualized play-queue list height inside the Android player sheet (78vh default,
 * 88dvh in compact landscape) so short viewports and bottom gesture safe areas do not clip the list
 * while very small heights still keep at least one visible row.
 */
export const computeAndroidQueueListHeight = (
    viewportHeight: number,
    queueLength: number,
    rowHeight = 62,
    safeBottomPx = 0,
    isCompactLandscape = false,
): number => {
    if (queueLength <= 0) return 0;
    const safeRowHeight = Math.max(1, rowHeight);
    const safeViewportHeight = Math.max(1, viewportHeight);
    const safeBottom = Number.isFinite(safeBottomPx) ? Math.max(0, Math.ceil(safeBottomPx)) : 0;
    const maxSheetHeight = isCompactLandscape
        ? Math.min(
            Math.floor(safeViewportHeight * ANDROID_QUEUE_SHEET_COMPACT_LANDSCAPE_MAX_VH),
            Math.max(0, safeViewportHeight - ANDROID_QUEUE_SHEET_COMPACT_LANDSCAPE_MARGIN_PX),
        )
        : Math.floor(safeViewportHeight * ANDROID_QUEUE_SHEET_MAX_VH);
    const availableHeight = Math.max(safeRowHeight, maxSheetHeight - ANDROID_QUEUE_SHEET_CHROME_PX - safeBottom);
    const preferredHeight = isCompactLandscape
        ? availableHeight
        : Math.max(safeRowHeight, Math.round(safeViewportHeight * 0.56));
    return Math.min(queueLength * safeRowHeight, Math.min(availableHeight, preferredHeight));
};

/** Responsive grid column counts tuned for Tab S8 Ultra, phones, and book-mode foldable hinge avoidance. */
export const resolveAndroidGridColumns = (
    width: number,
    height: number,
    hasDetailPane: boolean,
    fold?: AndroidFoldPostureState | null,
    hasLeftRail = true,
): number => {
    const foldLayout = resolveAndroidFoldLayout(width, height, fold);
    if (foldLayout.isBookSplitEligible) {
        if (hasDetailPane) {
            const leftAvailable = hasLeftRail
                ? Math.max(0, foldLayout.leftPaneWidth - 216)
                : foldLayout.leftPaneWidth;
            if (leftAvailable < 320) return 1;
            if (leftAvailable >= 560) return 3;
            return 2;
        }
        // Prefer an even column count in unopened book posture so the grid gutter aligns near the
        // center vertical fold instead of bisecting a middle card across the physical crease.
        const baseColumns = width >= 1320 ? 6 : width >= 820 ? 4 : 2;
        return baseColumns % 2 === 0 ? baseColumns : Math.max(2, baseColumns - 1);
    }

    const profile = classifyAndroidViewport(width, height);
    if (profile === 'tablet-landscape') {
        if (hasDetailPane) return width >= 1320 ? 4 : 3;
        return width >= 1320 ? 6 : 5;
    }
    if (profile === 'tablet-portrait') {
        return width >= 820 ? 4 : 3;
    }
    if (profile === 'phone-landscape') {
        return width >= 760 ? 4 : 3;
    }
    return width >= 460 ? 3 : 2;
};

/**
 * Computes the fixed row height (including vertical row gap) for a virtualized Android collection
 * grid row so square artwork, 2-line title, and 1-line subtitle never clip or overlap across
 * column changes (e.g. 6 <-> 4 when opening/closing the tablet landscape split detail pane).
 */
export const computeAndroidCollectionRowHeight = (
    containerWidth: number,
    columns: number,
    isWideViewport: boolean,
): number => {
    const safeColumns = Math.max(1, Math.round(columns));
    const horizontalPadding = isWideViewport ? 28 : 16;
    const gap = isWideViewport ? 20 : 16;
    const innerWidth = Math.max(160, containerWidth - horizontalPadding * 2);
    const cardWidth = Math.max(88, (innerWidth - gap * (safeColumns - 1)) / safeColumns);
    // Card has p-2.5 (10px * 2) + 1px border each side = 22px around the square cover box.
    const coverHeight = Math.max(64, cardWidth - 22);
    // Title (mt-2.5 + 2 lines) + subtitle (mt-1 + 1 line) + card vertical padding/border (22px).
    const metaHeight = isWideViewport ? 102 : 94;
    return Math.ceil(coverHeight + metaHeight + gap);
};
