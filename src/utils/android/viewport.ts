import { isCapacitorNativeAndroid } from './environment';

// Android viewport classification, orientation guard, and adaptive tablet/phone grid geometry helpers.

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
const ANDROID_QUEUE_SHEET_CHROME_PX = 96;

/**
 * Computes the virtualized play-queue list height inside the 78vh Android player sheet so short
 * landscape viewports (e.g. 360dp tall) and bottom gesture safe areas do not clip the list while
 * very small heights still keep at least one visible row.
 */
export const computeAndroidQueueListHeight = (
    viewportHeight: number,
    queueLength: number,
    rowHeight = 62,
    safeBottomPx = 0,
): number => {
    if (queueLength <= 0) return 0;
    const safeRowHeight = Math.max(1, rowHeight);
    const safeViewportHeight = Math.max(1, viewportHeight);
    const safeBottom = Number.isFinite(safeBottomPx) ? Math.max(0, Math.ceil(safeBottomPx)) : 0;
    const maxSheetHeight = Math.floor(safeViewportHeight * ANDROID_QUEUE_SHEET_MAX_VH);
    const availableHeight = Math.max(safeRowHeight, maxSheetHeight - ANDROID_QUEUE_SHEET_CHROME_PX - safeBottom);
    const preferredHeight = Math.max(safeRowHeight, Math.round(safeViewportHeight * 0.56));
    return Math.min(queueLength * safeRowHeight, Math.min(availableHeight, preferredHeight));
};

/** Responsive grid column counts tuned for Tab S8 Ultra and phones. */
export const resolveAndroidGridColumns = (width: number, height: number, hasDetailPane: boolean): number => {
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
