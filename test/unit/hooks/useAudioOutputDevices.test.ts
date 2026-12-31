// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioOutputDeviceOption, AudioOutputDevicesErrorKey } from '../../../src/hooks/useAudioOutputDevices';

// test/unit/hooks/useAudioOutputDevices.test.ts
// 覆盖 useAudioOutputDevices 的按需枚举、模块级缓存复用、并发防重入、devicechange 延迟订阅与退订（防 crbug 377749384）、权限探测流 finally 释放、能力检测与 localStorage 容错。

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

const createDeferred = <T>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

type HookResult = {
    devices: AudioOutputDeviceOption[];
    ensureLoaded: () => void;
    errorKey: AudioOutputDevicesErrorKey | null;
    hasLoaded: boolean;
    isLoading: boolean;
    isSupported: boolean;
    refresh: () => Promise<void>;
    selectedDeviceLabel: string;
    setErrorKey: React.Dispatch<React.SetStateAction<AudioOutputDevicesErrorKey | null>>;
};

const makeDevice = (kind: MediaDeviceKind, deviceId: string, label: string): MediaDeviceInfo => ({
    kind,
    deviceId,
    label,
    groupId: 'group-1',
    toJSON: () => ({ kind, deviceId, label, groupId: 'group-1' }),
});

const SELECTED_DEVICE_LABEL_STORAGE_KEY = 'audio_output_device_label';

const originalSetSinkIdDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'setSinkId');
const originalMediaDevicesDesc = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

const restoreDescriptors = () => {
    if (originalSetSinkIdDesc) {
        Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', originalSetSinkIdDesc);
    } else {
        Reflect.deleteProperty(HTMLMediaElement.prototype, 'setSinkId');
    }

    if (originalMediaDevicesDesc) {
        Object.defineProperty(navigator, 'mediaDevices', originalMediaDevicesDesc);
    } else {
        Reflect.deleteProperty(navigator, 'mediaDevices');
    }

    if (originalLocalStorageDesc) {
        Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
    }
};

type MockMediaDevices = {
    enumerateDevices?: ReturnType<typeof vi.fn<() => Promise<MediaDeviceInfo[]>>>;
    getUserMedia?: ReturnType<typeof vi.fn<(constraints?: MediaStreamConstraints) => Promise<MediaStream>>>;
    addEventListener: ReturnType<typeof vi.fn<(type: string, listener: EventListener) => void>>;
    removeEventListener: ReturnType<typeof vi.fn<(type: string, listener: EventListener) => void>>;
    emitDeviceChange: () => void;
};

const installAudioEnvironment = (options: {
    hasSetSinkId?: boolean;
    hasEnumerateDevices?: boolean;
    enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
    getUserMedia?: (constraints?: MediaStreamConstraints) => Promise<MediaStream>;
} = {}): MockMediaDevices => {
    const {
        hasSetSinkId = true,
        hasEnumerateDevices = true,
        enumerateDevices = async () => [],
        getUserMedia,
    } = options;

    if (hasSetSinkId) {
        Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
            configurable: true,
            writable: true,
            value: vi.fn(async () => undefined),
        });
    } else {
        Reflect.deleteProperty(HTMLMediaElement.prototype, 'setSinkId');
    }

    const listeners = new Set<EventListener>();
    const addEventListener = vi.fn((type: string, listener: EventListener) => {
        if (type === 'devicechange') {
            listeners.add(listener);
        }
    });
    const removeEventListener = vi.fn((type: string, listener: EventListener) => {
        if (type === 'devicechange') {
            listeners.delete(listener);
        }
    });

    const mediaDevices: MockMediaDevices = {
        ...(hasEnumerateDevices ? { enumerateDevices: vi.fn(enumerateDevices) } : {}),
        ...(getUserMedia ? { getUserMedia: vi.fn(getUserMedia) } : {}),
        addEventListener,
        removeEventListener,
        emitDeviceChange: () => {
            for (const listener of Array.from(listeners)) {
                listener(new Event('devicechange'));
            }
        },
    };

    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        writable: true,
        value: mediaDevices,
    });

    return mediaDevices;
};

describe('useAudioOutputDevices', () => {
    let container: HTMLDivElement;
    let root: Root | null;
    let latest: HookResult;

    const loadHookModule = async () => {
        vi.resetModules();
        const mod = await import('../../../src/hooks/useAudioOutputDevices');
        return mod.useAudioOutputDevices;
    };

    const mountHook = (
        useAudioOutputDevices: (selectedDeviceId: string) => HookResult,
        selectedDeviceId = '',
    ) => {
        const Harness: React.FC<{ deviceId: string }> = ({ deviceId }) => {
            latest = useAudioOutputDevices(deviceId);
            return null;
        };

        const render = (deviceId: string) => {
            act(() => {
                root!.render(React.createElement(Harness, { deviceId }));
            });
        };

        root = createRoot(container);
        render(selectedDeviceId);

        return {
            rerender: render,
            unmount: () => {
                act(() => {
                    root?.unmount();
                });
                root = null;
            },
        };
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        localStorage.clear();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = null;
    });

    afterEach(() => {
        if (root) {
            act(() => {
                root?.unmount();
            });
            root = null;
        }
        container.remove();
        restoreDescriptors();
        localStorage.clear();
        vi.restoreAllMocks();
    });

    it('never enumerates on mount, caches audiooutput devices across remounts, and refreshes on demand', async () => {
        const mediaDevices = installAudioEnvironment({
            enumerateDevices: async () => [
                makeDevice('audioinput', 'mic-1', 'USB Mic'),
                makeDevice('audiooutput', 'dac-1', 'USB DAC'),
                makeDevice('videoinput', 'cam-1', 'Webcam'),
                makeDevice('audiooutput', 'hp-1', 'Headphones'),
            ],
        });

        const useAudioOutputDevices = await loadHookModule();
        const firstMount = mountHook(useAudioOutputDevices, '');

        // Rule 1: never enumerate on mount.
        expect(mediaDevices.enumerateDevices).not.toHaveBeenCalled();
        expect(latest.isSupported).toBe(true);
        expect(latest.hasLoaded).toBe(false);
        expect(latest.devices).toEqual([]);

        // First ensureLoaded() enumerates once and filters only audiooutput.
        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);
        expect(latest.hasLoaded).toBe(true);
        expect(latest.devices).toEqual([
            { deviceId: 'dac-1', label: 'USB DAC' },
            { deviceId: 'hp-1', label: 'Headphones' },
        ]);

        // Unmount and remount with the same module instance -> reuses session cache without enumerating.
        firstMount.unmount();
        mountHook(useAudioOutputDevices, '');

        expect(latest.hasLoaded).toBe(true);
        expect(latest.devices).toEqual([
            { deviceId: 'dac-1', label: 'USB DAC' },
            { deviceId: 'hp-1', label: 'Headphones' },
        ]);
        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);

        // Explicit refresh() drops cache and re-enumerates.
        mediaDevices.enumerateDevices!.mockResolvedValueOnce([
            makeDevice('audiooutput', 'dac-2', 'Balanced DAC'),
        ]);
        await act(async () => {
            await latest.refresh();
        });
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(2);
        expect(latest.devices).toEqual([{ deviceId: 'dac-2', label: 'Balanced DAC' }]);
    });

    it('guards against concurrent ensureLoaded and refresh calls via isLoadingRef', async () => {
        const pendingEnum = createDeferred<MediaDeviceInfo[]>();
        const mediaDevices = installAudioEnvironment({
            enumerateDevices: () => pendingEnum.promise,
        });

        const useAudioOutputDevices = await loadHookModule();
        mountHook(useAudioOutputDevices, '');

        let refreshPromise: Promise<void> | undefined;
        act(() => {
            latest.ensureLoaded();
            latest.ensureLoaded();
            refreshPromise = latest.refresh();
        });

        expect(latest.isLoading).toBe(true);
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);

        await act(async () => {
            pendingEnum.resolve([makeDevice('audiooutput', 'dac-1', 'USB DAC')]);
            await refreshPromise;
        });

        expect(latest.isLoading).toBe(false);
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);
        expect(latest.devices).toEqual([{ deviceId: 'dac-1', label: 'USB DAC' }]);
    });

    it('subscribes to devicechange only after first load, refreshes on event, and unsubscribes on unmount', async () => {
        const mediaDevices = installAudioEnvironment({
            enumerateDevices: async () => [makeDevice('audiooutput', 'dac-1', 'USB DAC')],
        });

        const useAudioOutputDevices = await loadHookModule();
        const mounted = mountHook(useAudioOutputDevices, '');

        // Before first load (hasLoaded === false): must not bind devicechange (crbug 377749384).
        expect(mediaDevices.addEventListener).not.toHaveBeenCalled();

        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });
        expect(mediaDevices.addEventListener).toHaveBeenCalledTimes(1);
        expect(mediaDevices.addEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function));
        const registeredHandler = mediaDevices.addEventListener.mock.calls[0]?.[1];

        // Triggering devicechange clears cache and re-enumerates.
        mediaDevices.enumerateDevices!.mockResolvedValueOnce([
            makeDevice('audiooutput', 'dac-1', 'USB DAC'),
            makeDevice('audiooutput', 'bt-1', 'Bluetooth'),
        ]);
        await act(async () => {
            mediaDevices.emitDeviceChange();
            await Promise.resolve();
        });
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(2);
        expect(latest.devices).toEqual([
            { deviceId: 'dac-1', label: 'USB DAC' },
            { deviceId: 'bt-1', label: 'Bluetooth' },
        ]);

        // Unmount removes the exact same listener reference.
        mounted.unmount();
        expect(mediaDevices.removeEventListener).toHaveBeenCalledTimes(1);
        expect(mediaDevices.removeEventListener).toHaveBeenCalledWith('devicechange', registeredHandler);
    });

    it('probes audio permission when labels are empty and always stops stream tracks in finally (success and second-enum failure)', async () => {
        const stopTrack1 = vi.fn();
        const stopTrack2 = vi.fn();
        const fakeStream = {
            getTracks: () => [{ stop: stopTrack1 }, { stop: stopTrack2 }],
        } as unknown as MediaStream;

        const secondEnumDeferred = createDeferred<MediaDeviceInfo[]>();
        const mediaDevices = installAudioEnvironment({
            enumerateDevices: vi.fn()
                .mockResolvedValueOnce([makeDevice('audiooutput', 'dac-1', '')])
                .mockReturnValueOnce(secondEnumDeferred.promise),
            getUserMedia: async () => fakeStream,
        });

        const useAudioOutputDevices = await loadHookModule();
        mountHook(useAudioOutputDevices, '');

        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });

        expect(mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: true });
        expect(stopTrack1).not.toHaveBeenCalled();

        // Resolve second enumeration -> labels revealed and tracks stopped in finally.
        await act(async () => {
            secondEnumDeferred.resolve([makeDevice('audiooutput', 'dac-1', 'Revealed USB DAC')]);
            await Promise.resolve();
        });
        expect(stopTrack1).toHaveBeenCalledTimes(1);
        expect(stopTrack2).toHaveBeenCalledTimes(1);
        expect(latest.devices).toEqual([{ deviceId: 'dac-1', label: 'Revealed USB DAC' }]);
        expect(latest.isLoading).toBe(false);
        expect(latest.errorKey).toBeNull();

        // Now verify finally still stops tracks if second enumerateDevices() rejects.
        const stopTrack3 = vi.fn();
        const failingStream = { getTracks: () => [{ stop: stopTrack3 }] } as unknown as MediaStream;
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        mediaDevices.enumerateDevices!
            .mockResolvedValueOnce([makeDevice('audiooutput', 'dac-1', '   ')])
            .mockRejectedValueOnce(new Error('second enumerate failed'));
        mediaDevices.getUserMedia!.mockResolvedValueOnce(failingStream);

        await act(async () => {
            await latest.refresh();
        });

        expect(stopTrack3).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(
            '[useAudioOutputDevices] Audio permission probe failed',
            expect.any(Error),
        );
        expect(errorSpy).not.toHaveBeenCalled();
        expect(latest.devices).toEqual([{ deviceId: 'dac-1', label: '   ' }]);
        expect(latest.errorKey).toBeNull();
        expect(latest.isLoading).toBe(false);
    });

    it('falls back to initial devices on getUserMedia denial and reports errorKey on enumerateDevices failure', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const mediaDevices = installAudioEnvironment({
            enumerateDevices: vi.fn()
                .mockResolvedValueOnce([makeDevice('audiooutput', 'dac-1', '')])
                .mockRejectedValueOnce(new Error('device enumeration crashed')),
            getUserMedia: async () => {
                throw new DOMException('Permission denied', 'NotAllowedError');
            },
        });

        const useAudioOutputDevices = await loadHookModule();
        mountHook(useAudioOutputDevices, '');

        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });

        expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(
            '[useAudioOutputDevices] Audio permission probe failed',
            expect.any(DOMException),
        );
        expect(latest.devices).toEqual([{ deviceId: 'dac-1', label: '' }]);
        expect(latest.hasLoaded).toBe(true);
        expect(latest.errorKey).toBeNull();
        expect(latest.isLoading).toBe(false);

        // Next refresh fails during initial enumerateDevices -> sets options.audioOutputLoadFailed and resets isLoading.
        await act(async () => {
            await latest.refresh();
        });
        expect(errorSpy).toHaveBeenCalledWith(
            '[useAudioOutputDevices] Failed to enumerate audio output devices',
            expect.any(Error),
        );
        expect(latest.errorKey).toBe('options.audioOutputLoadFailed');
        expect(latest.isLoading).toBe(false);
    });

    it('detects unsupported environments when enumerateDevices or setSinkId is missing', async () => {
        // Case 1: missing enumerateDevices
        installAudioEnvironment({ hasSetSinkId: true, hasEnumerateDevices: false });
        let useAudioOutputDevices = await loadHookModule();
        let mounted = mountHook(useAudioOutputDevices, '');

        expect(latest.isSupported).toBe(false);
        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });
        expect(latest.errorKey).toBe('options.audioOutputUnsupported');
        mounted.unmount();

        // Case 2: missing HTMLMediaElement.prototype.setSinkId
        installAudioEnvironment({ hasSetSinkId: false, hasEnumerateDevices: true });
        useAudioOutputDevices = await loadHookModule();
        mounted = mountHook(useAudioOutputDevices, '');

        expect(latest.isSupported).toBe(false);
        await act(async () => {
            await latest.refresh();
        });
        expect(latest.errorKey).toBe('options.audioOutputUnsupported');
        mounted.unmount();
    });

    it('syncs selectedDeviceLabel with localStorage and degrades gracefully on corrupted JSON or throwing storage', async () => {
        installAudioEnvironment({
            enumerateDevices: async () => [makeDevice('audiooutput', 'dac-1', 'Studio DAC')],
        });

        // Pre-populated valid label is read without enumerating.
        localStorage.setItem(SELECTED_DEVICE_LABEL_STORAGE_KEY, JSON.stringify({ deviceId: 'dac-1', label: 'Cached DAC' }));
        const useAudioOutputDevices = await loadHookModule();
        const mounted = mountHook(useAudioOutputDevices, 'dac-1');
        expect(latest.selectedDeviceLabel).toBe('Cached DAC');

        // Loading updates remembered label and persists it.
        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });
        expect(latest.selectedDeviceLabel).toBe('Studio DAC');
        expect(JSON.parse(localStorage.getItem(SELECTED_DEVICE_LABEL_STORAGE_KEY) ?? '{}')).toEqual({
            deviceId: 'dac-1',
            label: 'Studio DAC',
        });

        // Clearing selectedDeviceId removes the storage entry.
        mounted.rerender('');
        expect(latest.selectedDeviceLabel).toBe('');
        expect(localStorage.getItem(SELECTED_DEVICE_LABEL_STORAGE_KEY)).toBeNull();
        mounted.unmount();

        // Corrupted JSON in localStorage degrades to empty string without throwing.
        localStorage.setItem(SELECTED_DEVICE_LABEL_STORAGE_KEY, '{corrupt-json');
        const useHookCorrupt = await loadHookModule();
        const corruptMount = mountHook(useHookCorrupt, 'dac-1');
        expect(latest.selectedDeviceLabel).toBe('');
        corruptMount.unmount();

        // Throwing localStorage degrades silently without crashing.
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            value: {
                getItem: () => { throw new Error('storage blocked'); },
                setItem: () => { throw new Error('quota exceeded'); },
                removeItem: () => { throw new Error('storage blocked'); },
                clear: () => {},
            },
        });
        const useHookThrowing = await loadHookModule();
        const throwingMount = mountHook(useHookThrowing, 'dac-1');
        expect(latest.selectedDeviceLabel).toBe('');
        await act(async () => {
            latest.ensureLoaded();
            await Promise.resolve();
        });
        expect(latest.selectedDeviceLabel).toBe('Studio DAC');
        throwingMount.rerender('');
        expect(latest.selectedDeviceLabel).toBe('');
        throwingMount.unmount();
    });
});
