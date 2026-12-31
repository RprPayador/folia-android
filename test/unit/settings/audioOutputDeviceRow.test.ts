// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsOptionDef } from '../../../src/components/modal/settings/kit/options';

// test/unit/settings/audioOutputDeviceRow.test.ts
// 覆盖 AudioOutputDeviceRow 的 onOpen 按需加载、refresh 刷新、空 deviceId 过滤、占位项、selectAudioOutput 成功/失败路径与状态提示优先级。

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

type CapturedRowProps = {
    hint?: string;
    disabled?: boolean;
};

type CapturedButtonProps = {
    tip?: string;
    onClick?: () => void;
    disabled?: boolean;
};

type CapturedSelectOption = {
    value: string;
    label: string;
};

type CapturedSelectProps = {
    value: string;
    options: CapturedSelectOption[];
    onChange?: (next: string) => void;
    onOpen?: () => void;
    disabled?: boolean;
};

const captured = vi.hoisted(() => ({
    row: null as CapturedRowProps | null,
    button: null as CapturedButtonProps | null,
    select: null as CapturedSelectProps | null,
    audioOutputDeviceId: '',
}));

vi.mock('lucide-react', () => ({
    RefreshCw: () => null,
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../../src/stores/useAudioSettingsStore', () => ({
    useAudioSettingsStore: <T,>(selector: (state: { audioOutputDeviceId: string }) => T): T => (
        selector({ audioOutputDeviceId: captured.audioOutputDeviceId })
    ),
}));

vi.mock('../../../src/components/modal/settings/kit', async () => {
    const { createElement } = await import('react');
    return {
        Row: ({ hint, disabled, children }: CapturedRowProps & { children?: React.ReactNode }) => {
            captured.row = { hint, disabled };
            return createElement('div', { 'data-testid': 'audio-output-row', 'data-hint': hint ?? '' }, children);
        },
        Button: ({ tip, onClick, disabled }: CapturedButtonProps) => {
            captured.button = { tip, onClick, disabled };
            return createElement('button', { type: 'button', 'data-testid': 'refresh-btn', disabled, onClick }, tip ?? '');
        },
        Select: ({ value, options, onChange, onOpen, disabled }: CapturedSelectProps) => {
            captured.select = { value, options, onChange, onOpen, disabled };
            return createElement('div', { 'data-testid': 'device-select', 'data-value': value });
        },
    };
});

const makeDevice = (kind: MediaDeviceKind, deviceId: string, label: string): MediaDeviceInfo => ({
    kind,
    deviceId,
    label,
    groupId: 'group-1',
    toJSON: () => ({ kind, deviceId, label, groupId: 'group-1' }),
});

const sampleOption: SettingsOptionDef = {
    id: 'audio-output-device',
    labelKey: 'options.audioOutputDevice',
    group: { id: 'playback', titleKey: 'settings.playback' },
};

const originalSetSinkIdDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'setSinkId');
const originalMediaDevicesDesc = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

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
};

const installEnvironment = (options: {
    hasSetSinkId?: boolean;
    hasEnumerateDevices?: boolean;
    enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
    selectAudioOutput?: (opts?: { deviceId?: string }) => Promise<{ deviceId: string; label?: string }>;
} = {}) => {
    const {
        hasSetSinkId = true,
        hasEnumerateDevices = true,
        enumerateDevices = async () => [],
        selectAudioOutput,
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

    const enumerateDevicesMock = hasEnumerateDevices ? vi.fn(enumerateDevices) : undefined;
    const selectAudioOutputMock = selectAudioOutput ? vi.fn(selectAudioOutput) : undefined;

    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        writable: true,
        value: {
            ...(enumerateDevicesMock ? { enumerateDevices: enumerateDevicesMock } : {}),
            ...(selectAudioOutputMock ? { selectAudioOutput: selectAudioOutputMock } : {}),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        },
    });

    return { enumerateDevicesMock, selectAudioOutputMock };
};

describe('AudioOutputDeviceRow', () => {
    let container: HTMLDivElement;
    let root: Root | null;

    const mountRow = async (
        selectedDeviceId: string,
        onDeviceChange: (deviceId: string) => Promise<boolean> | boolean = async () => true,
    ) => {
        vi.resetModules();
        captured.audioOutputDeviceId = selectedDeviceId;
        const { default: AudioOutputDeviceRow } = await import('../../../src/components/modal/settings/pages/AudioOutputDeviceRow');

        root = createRoot(container);
        act(() => {
            root!.render(React.createElement(AudioOutputDeviceRow, { option: sampleOption, onDeviceChange }));
        });
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        captured.row = null;
        captured.button = null;
        captured.select = null;
        captured.audioOutputDeviceId = '';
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

    it('loads on select onOpen, refreshes on button click, filters empty deviceId, and preserves active placeholder before load', async () => {
        localStorage.setItem('audio_output_device_label', JSON.stringify({ deviceId: 'saved-dac', label: 'Saved USB DAC' }));
        const { enumerateDevicesMock } = installEnvironment({
            enumerateDevices: async () => [
                makeDevice('audiooutput', '', 'Hidden Default'),
                makeDevice('audiooutput', 'dac-1', 'Studio DAC'),
                makeDevice('audiooutput', 'dac-2', ''),
            ],
        });

        await mountRow('saved-dac');

        // Initial render does not enumerate and keeps a placeholder option for the saved non-default device.
        expect(enumerateDevicesMock).not.toHaveBeenCalled();
        expect(captured.select?.options).toEqual([
            { value: '', label: 'options.audioOutputDefault' },
            { value: 'saved-dac', label: 'Saved USB DAC' },
        ]);
        expect(captured.row?.hint).toBeUndefined();

        // Opening the select triggers ensureLoaded().
        await act(async () => {
            captured.select?.onOpen?.();
            await Promise.resolve();
        });
        expect(enumerateDevicesMock).toHaveBeenCalledTimes(1);
        expect(captured.select?.options).toEqual([
            { value: '', label: 'options.audioOutputDefault' },
            { value: 'dac-1', label: 'Studio DAC' },
            { value: 'dac-2', label: 'options.audioOutputUnnamed 2' },
            { value: 'saved-dac', label: 'Saved USB DAC' },
        ]);

        // Clicking refresh button re-enumerates.
        enumerateDevicesMock!.mockResolvedValueOnce([
            makeDevice('audiooutput', 'saved-dac', 'Live USB DAC'),
        ]);
        await act(async () => {
            captured.button?.onClick?.();
            await Promise.resolve();
        });
        expect(enumerateDevicesMock).toHaveBeenCalledTimes(2);
        expect(captured.select?.options).toEqual([
            { value: '', label: 'options.audioOutputDefault' },
            { value: 'saved-dac', label: 'Live USB DAC' },
        ]);
    });

    it('handles selectAudioOutput success, onDeviceChange false failure, rejection, and direct default switch', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const selectDeferred = createDeferred<{ deviceId: string; label?: string }>();
        const { enumerateDevicesMock, selectAudioOutputMock } = installEnvironment({
            enumerateDevices: async () => [makeDevice('audiooutput', 'dac-1', 'Studio DAC')],
            selectAudioOutput: () => selectDeferred.promise,
        });
        const onDeviceChange = vi.fn(async () => true);

        await mountRow('', onDeviceChange);

        // Selecting default ('') bypasses selectAudioOutput and calls onDeviceChange directly.
        await act(async () => {
            captured.select?.onChange?.('');
            await Promise.resolve();
        });
        expect(selectAudioOutputMock).not.toHaveBeenCalled();
        expect(onDeviceChange).toHaveBeenCalledWith('');

        // Selecting a non-default device invokes selectAudioOutput and shows audioOutputSelecting while pending.
        act(() => {
            captured.select?.onChange?.('dac-1');
        });
        expect(selectAudioOutputMock).toHaveBeenCalledWith({ deviceId: 'dac-1' });
        expect(captured.row?.hint).toBe('options.audioOutputSelecting');
        expect(captured.button?.disabled).toBe(true);
        expect(captured.select?.disabled).toBe(true);

        // Success + onDeviceChange returns true -> refreshes list and clears selecting state.
        await act(async () => {
            selectDeferred.resolve({ deviceId: 'dac-granted', label: 'Studio DAC' });
            await Promise.resolve();
        });
        expect(onDeviceChange).toHaveBeenCalledWith('dac-granted');
        expect(enumerateDevicesMock).toHaveBeenCalledTimes(1);
        expect(captured.row?.hint).toBeUndefined();
        expect(captured.select?.disabled).toBe(false);

        // Success + onDeviceChange returns false -> sets options.audioOutputSelectFailed without refresh.
        selectAudioOutputMock!.mockResolvedValueOnce({ deviceId: 'dac-rejected' });
        onDeviceChange.mockResolvedValueOnce(false);
        await act(async () => {
            captured.select?.onChange?.('dac-rejected');
            await Promise.resolve();
        });
        expect(captured.row?.hint).toBe('options.audioOutputSelectFailed');
        expect(enumerateDevicesMock).toHaveBeenCalledTimes(1);

        // selectAudioOutput throws -> logs console.error and sets options.audioOutputSelectFailed.
        selectAudioOutputMock!.mockRejectedValueOnce(new DOMException('Dismissed', 'NotAllowedError'));
        await act(async () => {
            captured.select?.onChange?.('dac-1');
            await Promise.resolve();
        });
        expect(errorSpy).toHaveBeenCalledWith(
            '[AudioOutputDeviceRow] Failed to select audio output device',
            expect.any(DOMException),
        );
        expect(captured.row?.hint).toBe('options.audioOutputSelectFailed');
        expect(captured.select?.disabled).toBe(false);
    });

    it('renders status hints with strict priority: unsupported > errorKey > selecting > loading > empty', async () => {
        // 1. Unsupported takes top priority and disables the row.
        installEnvironment({ hasSetSinkId: false, hasEnumerateDevices: true });
        await mountRow('');
        expect(captured.row?.disabled).toBe(true);
        expect(captured.row?.hint).toBe('options.audioOutputUnsupported');
        act(() => {
            root?.unmount();
        });
        root = null;

        // 2. Loading -> Empty -> Load failure (errorKey) priority.
        const enumDeferred = createDeferred<MediaDeviceInfo[]>();
        const { enumerateDevicesMock } = installEnvironment({
            enumerateDevices: () => enumDeferred.promise,
        });
        await mountRow('');
        expect(captured.row?.disabled).toBe(false);
        expect(captured.row?.hint).toBeUndefined();

        // While enumerating: audioOutputLoading and refresh button disabled.
        act(() => {
            captured.select?.onOpen?.();
        });
        expect(captured.row?.hint).toBe('options.audioOutputLoading');
        expect(captured.button?.disabled).toBe(true);

        // Loaded with only empty-deviceId entries -> listed.length === 0 -> audioOutputEmpty.
        await act(async () => {
            enumDeferred.resolve([makeDevice('audiooutput', '', 'Unidentifiable')]);
            await Promise.resolve();
        });
        expect(captured.row?.hint).toBe('options.audioOutputEmpty');
        expect(captured.button?.disabled).toBe(false);

        // Refresh fails -> errorKey ('options.audioOutputLoadFailed') overrides audioOutputEmpty.
        vi.spyOn(console, 'error').mockImplementation(() => {});
        enumerateDevicesMock!.mockRejectedValueOnce(new Error('enumeration failed'));
        await act(async () => {
            captured.button?.onClick?.();
            await Promise.resolve();
        });
        expect(captured.row?.hint).toBe('options.audioOutputLoadFailed');
    });
});
