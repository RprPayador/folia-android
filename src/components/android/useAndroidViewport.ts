import { useEffect, useState } from 'react';
import { classifyAndroidViewport, type AndroidViewportProfile } from '../../utils/androidRuntime';

// Tracks viewport size and tablet/phone orientation profile for responsive Android layouts.

export interface AndroidViewportState {
    width: number;
    height: number;
    profile: AndroidViewportProfile;
    isTablet: boolean;
    isLandscape: boolean;
}

const readViewport = (): AndroidViewportState => {
    const width = typeof window === 'undefined' ? 1280 : window.innerWidth;
    const height = typeof window === 'undefined' ? 800 : window.innerHeight;
    const profile = classifyAndroidViewport(width, height);
    return {
        width,
        height,
        profile,
        isTablet: profile === 'tablet-landscape' || profile === 'tablet-portrait',
        isLandscape: profile === 'tablet-landscape' || profile === 'phone-landscape',
    };
};

export const useAndroidViewport = (): AndroidViewportState => {
    const [viewport, setViewport] = useState<AndroidViewportState>(readViewport);

    useEffect(() => {
        let rafId: number | null = null;
        const schedule = () => {
            if (rafId !== null) return;
            rafId = window.requestAnimationFrame(() => {
                rafId = null;
                const next = readViewport();
                setViewport(prev => (
                    prev.width === next.width && prev.height === next.height && prev.profile === next.profile
                        ? prev
                        : next
                ));
            });
        };

        window.addEventListener('resize', schedule);
        window.addEventListener('orientationchange', schedule);
        return () => {
            if (rafId !== null) window.cancelAnimationFrame(rafId);
            window.removeEventListener('resize', schedule);
            window.removeEventListener('orientationchange', schedule);
        };
    }, []);

    return viewport;
};
