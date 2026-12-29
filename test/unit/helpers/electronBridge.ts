// test/unit/helpers/electronBridge.ts
// Lightweight test helper for installing and restoring partial `window.electron` bridge stubs
// in unit tests without repeating ad-hoc global window casts and manual cleanup.

import type { ElectronBridge } from '@/platform/runtime';

export type ElectronBridgeStub = Partial<Record<keyof ElectronBridge, unknown>> & Record<string, unknown>;

type ElectronWindow = Window & { electron?: ElectronBridge };

const getTargetWindow = (): ElectronWindow | undefined => (
    typeof window === 'undefined' ? undefined : (window as ElectronWindow)
);

/**
 * Installs a partial `window.electron` bridge stub and returns an idempotent restore callback
 * that restores the original `window.electron` property descriptor (or removes it if absent).
 */
export const stubElectronBridge = (bridge: ElectronBridgeStub | undefined): (() => void) => {
    const target = getTargetWindow();
    if (!target) {
        return () => {};
    }

    const hadOwn = Object.prototype.hasOwnProperty.call(target, 'electron');
    const previousDescriptor = Object.getOwnPropertyDescriptor(target, 'electron');

    if (bridge === undefined) {
        delete target.electron;
    } else {
        Object.defineProperty(target, 'electron', {
            configurable: true,
            writable: true,
            enumerable: true,
            value: bridge as unknown as ElectronBridge,
        });
    }

    let restored = false;
    return () => {
        if (restored) return;
        restored = true;
        if (hadOwn && previousDescriptor) {
            Object.defineProperty(target, 'electron', previousDescriptor);
        } else {
            delete target.electron;
        }
    };
};

/** Removes `window.electron` on the current test window if present. */
export const clearElectronBridge = (): void => {
    const target = getTargetWindow();
    if (!target) return;
    delete target.electron;
};
