import { useLoginWindowStore } from '../login/loginWindowStore';
import { useSettingsModalStore } from '../../stores/useSettingsModalStore';
import { hasBlockingWindow } from '../../utils/keyboardTargets';

// src/components/shared/androidBackGuards.ts
// Guards lower-layer Android back handlers so higher-priority blocking overlays always dismiss first.

/**
 * Returns true when a blocking modal/overlay (Settings, Login window, Command Palette, or Sheet)
 * is currently open and must take precedence over wall-level Android Back handlers.
 */
export const hasBlockingAndroidBackOverlay = (): boolean => (
    useSettingsModalStore.getState().settingsModalState.isOpen
    || useLoginWindowStore.getState().isOpen
    || (typeof document !== 'undefined' && hasBlockingWindow())
);
