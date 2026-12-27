import { useEffect, useState } from 'react';
import {
    ANDROID_FOLD_POSTURE_CHANGED_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    type AndroidFoldPostureState,
} from '../../utils/android/nativePlugin';
import {
    classifyAndroidViewport,
    normalizeAndroidFoldPosture,
    readAndroidFoldPostureFromDocument,
    resolveAndroidScreenOrientation,
    type AndroidViewportProfile,
} from '../../utils/android/viewport';

// Tracks viewport size, tablet/phone orientation profile, and foldable posture for responsive Android layouts.

export interface AndroidViewportState {
    width: number;
    height: number;
    profile: AndroidViewportProfile;
    isTablet: boolean;
    isLandscape: boolean;
    fold: AndroidFoldPostureState;
}

const isSameFoldState = (a: AndroidFoldPostureState, b: AndroidFoldPostureState): boolean => (
    a.posture === b.posture
    && a.orientation === b.orientation
    && a.isSeparating === b.isSeparating
    && a.occlusionType === b.occlusionType
    && a.left === b.left
    && a.top === b.top
    && a.right === b.right
    && a.bottom === b.bottom
    && a.width === b.width
    && a.height === b.height
);

const readViewport = (foldOverride?: AndroidFoldPostureState | null): AndroidViewportState => {
    const width = typeof window === 'undefined' ? 1280 : window.innerWidth;
    const height = typeof window === 'undefined' ? 800 : window.innerHeight;
    const orientation = resolveAndroidScreenOrientation(width, height);
    const profile = classifyAndroidViewport(width, height, orientation);
    const fold = foldOverride ? normalizeAndroidFoldPosture(foldOverride) : readAndroidFoldPostureFromDocument();
    return {
        width,
        height,
        profile,
        isTablet: profile === 'tablet-landscape' || profile === 'tablet-portrait',
        isLandscape: profile === 'tablet-landscape' || profile === 'phone-landscape',
        fold,
    };
};

export const useAndroidViewport = (): AndroidViewportState => {
    const [viewport, setViewport] = useState<AndroidViewportState>(() => readViewport());

    useEffect(() => {
        let rafId: number | null = null;
        let pendingFold: AndroidFoldPostureState | null = null;
        const schedule = () => {
            if (rafId !== null) return;
            rafId = window.requestAnimationFrame(() => {
                rafId = null;
                const foldToApply = pendingFold;
                pendingFold = null;
                const next = readViewport(foldToApply);
                setViewport(prev => (
                    prev.width === next.width
                    && prev.height === next.height
                    && prev.profile === next.profile
                    && isSameFoldState(prev.fold, next.fold)
                        ? prev
                        : next
                ));
            });
        };

        const handleFoldPostureChanged = (event: Event) => {
            const detail = (event as CustomEvent<Partial<AndroidFoldPostureState> | undefined>).detail;
            pendingFold = detail && typeof detail === 'object'
                ? normalizeAndroidFoldPosture(detail)
                : null;
            schedule();
        };

        const screenOrientation = (window as { screen?: { orientation?: EventTarget } }).screen?.orientation;
        window.addEventListener('resize', schedule);
        window.addEventListener('orientationchange', schedule);
        window.addEventListener(ANDROID_INSETS_CHANGED_EVENT, schedule);
        window.addEventListener(ANDROID_FOLD_POSTURE_CHANGED_EVENT, handleFoldPostureChanged);
        if (screenOrientation && typeof screenOrientation.addEventListener === 'function') {
            screenOrientation.addEventListener('change', schedule);
        }
        return () => {
            if (rafId !== null) window.cancelAnimationFrame(rafId);
            window.removeEventListener('resize', schedule);
            window.removeEventListener('orientationchange', schedule);
            window.removeEventListener(ANDROID_INSETS_CHANGED_EVENT, schedule);
            window.removeEventListener(ANDROID_FOLD_POSTURE_CHANGED_EVENT, handleFoldPostureChanged);
            if (screenOrientation && typeof screenOrientation.removeEventListener === 'function') {
                screenOrientation.removeEventListener('change', schedule);
            }
        };
    }, []);

    return viewport;
};
