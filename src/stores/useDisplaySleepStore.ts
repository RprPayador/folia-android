import { create } from 'zustand';
import i18n from '../i18n/config';
import { getElectronBridge, isElectronRuntime } from '../platform/runtime';
import { getStoredBoolean, setStoredBoolean } from './storagePrimitives';
import { setStatusMessage } from './useStatusMessageStore';

// Platform-agnostic display-sleep prevention preference shared by Electron and Android playback bridges.

export const PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY = 'prevent_display_sleep_during_playback';

export type DisplaySleepState = {
    preventDisplaySleepDuringPlayback: boolean;
    /** Updates the persisted display-sleep preference without emitting IPC or toast notifications. */
    setPreventDisplaySleepDuringPlayback: (enable: boolean) => void;
    /** User-initiated toggle: persists locally, syncs to Electron IPC when on desktop, and announces status. */
    handleTogglePreventDisplaySleepDuringPlayback: (enable: boolean) => void;
};

export const useDisplaySleepStore = create<DisplaySleepState>((set) => ({
    preventDisplaySleepDuringPlayback: getStoredBoolean(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY, false),
    setPreventDisplaySleepDuringPlayback: (enable) => {
        setStoredBoolean(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY, enable);
        set({ preventDisplaySleepDuringPlayback: enable });
    },
    handleTogglePreventDisplaySleepDuringPlayback: (enable) => {
        setStoredBoolean(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY, enable);
        set({ preventDisplaySleepDuringPlayback: enable });
        if (isElectronRuntime()) {
            const electron = getElectronBridge();
            if (electron) {
                void electron.saveSettings('PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK', enable);
            }
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'preventDisplaySleepOn' : 'preventDisplaySleepOff')),
        });
    },
}));
