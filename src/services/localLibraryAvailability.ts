// src/services/localLibraryAvailability.ts
// Centralizes the secure-context and Android SAF native bridge requirements for local-library access.

import { isAndroidRuntime, isElectronRuntime } from '../platform/runtime';
import { hasAndroidLocalLibraryBridge } from '../utils/androidRuntime';

export interface LocalLibraryAvailability {
    supported: boolean;
    reason: 'insecure-http' | 'file-system-api-unavailable' | 'android-bridge-unavailable' | null;
    mode?: 'desktop' | 'android-saf';
}

export const getLocalLibraryAvailability = (): LocalLibraryAvailability => {
    if (typeof window === 'undefined') return { supported: false, reason: 'file-system-api-unavailable' };
    if (hasAndroidLocalLibraryBridge()) return { supported: true, reason: null, mode: 'android-saf' };
    if (isElectronRuntime()) return { supported: true, reason: null, mode: 'desktop' };
    const currentLocation = window.location;
    if (!currentLocation) {
        return isAndroidRuntime()
            ? { supported: false, reason: 'android-bridge-unavailable' }
            : { supported: false, reason: 'file-system-api-unavailable' };
    }
    const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(currentLocation.hostname);
    if (!(currentLocation.protocol === 'https:' || isLocalhost) || !window.isSecureContext) {
        return isAndroidRuntime()
            ? { supported: false, reason: 'android-bridge-unavailable' }
            : { supported: false, reason: 'insecure-http' };
    }
    if (!('showDirectoryPicker' in window) || typeof navigator.storage?.getDirectory !== 'function') {
        return isAndroidRuntime()
            ? { supported: false, reason: 'android-bridge-unavailable' }
            : { supported: false, reason: 'file-system-api-unavailable' };
    }
    return { supported: true, reason: null, mode: 'desktop' };
};
