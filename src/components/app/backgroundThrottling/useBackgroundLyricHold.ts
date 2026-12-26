import { useEffect } from 'react';
import { getElectronBridge, isAndroidRuntime } from '../../../platform/runtime';
import { ANDROID_BACKGROUND_EVENT } from '../../../utils/androidRuntime';
import { setLyricHoldReason } from './backgroundLyricHoldStore';

// src/components/app/backgroundThrottling/useBackgroundLyricHold.ts
// Holds the lyric animation while 后台节流 is in force and the window is out of sight. The main
// process says both (electron/backgroundThrottling.cjs): whether the switch is in force, and whether
// the window is minimised or hidden to the tray. A page Chromium reports hidden (covered, where it
// can tell) counts too. Losing the focus alone does not: a window still on screen keeps moving.

type BackgroundThrottlingState = { active: boolean; hidden: boolean };

const isLyricHeld = (state: BackgroundThrottlingState, visibility: DocumentVisibilityState) => (
    state.active && (state.hidden || visibility === 'hidden')
);

export const useBackgroundLyricHold = () => {
    useEffect(() => {
        const electron = getElectronBridge();
        if (!electron?.getBackgroundThrottlingState) {
            if (!isAndroidRuntime()) {
                return;
            }
            let nativeBackground = false;
            const syncAndroid = () => {
                setLyricHoldReason('background', nativeBackground || document.visibilityState === 'hidden');
            };
            const onNativeBackground = (event: Event) => {
                const detail = (event as CustomEvent<{ background?: boolean } | null>).detail;
                nativeBackground = Boolean(detail?.background);
                syncAndroid();
            };
            syncAndroid();
            document.addEventListener('visibilitychange', syncAndroid);
            window.addEventListener(ANDROID_BACKGROUND_EVENT, onNativeBackground);
            return () => {
                document.removeEventListener('visibilitychange', syncAndroid);
                window.removeEventListener(ANDROID_BACKGROUND_EVENT, onNativeBackground);
                setLyricHoldReason('background', false);
            };
        }
        let state: BackgroundThrottlingState = { active: false, hidden: false };
        let disposed = false;
        const sync = () => {
            setLyricHoldReason('background', isLyricHeld(state, document.visibilityState));
        };

        const unsubscribe = electron.onBackgroundThrottlingChanged?.((next) => {
            state = next;
            sync();
        });
        electron.getBackgroundThrottlingState()
            .then((next) => {
                if (disposed) return;
                state = next;
                sync();
            })
            .catch(error => console.warn('[BackgroundThrottling] Reading the switch failed', error));
        document.addEventListener('visibilitychange', sync);

        return () => {
            disposed = true;
            unsubscribe?.();
            document.removeEventListener('visibilitychange', sync);
            setLyricHoldReason('background', false);
        };
    }, []);
};
