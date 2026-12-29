import { useEffect } from 'react';
import { getElectronMethod } from '../platform/runtime';

// Syncs active desktop playback to Electron's prevent-display-sleep blocker.
export function useElectronDisplaySleepBlocker(enabled: boolean, isPlaying: boolean) {
    useEffect(() => {
        const setActive = getElectronMethod('setPlaybackDisplaySleepBlockingActive');
        if (!setActive) return;

        void setActive(enabled && isPlaying);
        return () => {
            void setActive(false);
        };
    }, [enabled, isPlaying]);
}
