// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_BACKGROUND_EVENT,
    ANDROID_SLEEP_TIMER_EXPIRED_EVENT,
    type AndroidPluginListenerHandle,
    type AndroidSetSleepTimerOptions,
    type AndroidSleepTimerExpiredEvent,
    type FoliaAndroidNativePlugin,
} from '../../../src/platform/runtime';
import { useSleepTimer } from '../../../src/hooks/useSleepTimer';
import { useSleepTimerStore } from '../../../src/stores/useSleepTimerStore';

// test/unit/hooks/useSleepTimer.test.ts
// 验证睡眠定时 Hook 的 Android 原生桥接同步、重设覆盖、取消、防重触发、恢复兜底与 Electron/Web 兼容性。

type SleepTimerExpiredListener = (event: AndroidSleepTimerExpiredEvent) => void;

type MockNativePlugin = {
    setSleepTimer: ReturnType<typeof vi.fn<(options: AndroidSetSleepTimerOptions) => Promise<void>>>;
    cancelSleepTimer: ReturnType<typeof vi.fn<() => Promise<void>>>;
    addListener: ReturnType<typeof vi.fn<(eventName: string, listener: SleepTimerExpiredListener) => Promise<AndroidPluginListenerHandle>>>;
    emitSleepTimerExpired: (event: AndroidSleepTimerExpiredEvent) => void;
    removeMock: ReturnType<typeof vi.fn<() => Promise<void>>>;
};

const { getAndroidNativePluginMock } = vi.hoisted(() => ({
    getAndroidNativePluginMock: vi.fn<() => FoliaAndroidNativePlugin | null>(() => null),
}));

vi.mock('../../../src/platform/runtime', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        getAndroidNativePlugin: () => getAndroidNativePluginMock(),
    };
});

const createMockNativePlugin = (): MockNativePlugin => {
    const listeners = new Set<SleepTimerExpiredListener>();
    const removeMock = vi.fn(async () => {
        listeners.clear();
    });
    return {
        setSleepTimer: vi.fn(async () => undefined),
        cancelSleepTimer: vi.fn(async () => undefined),
        addListener: vi.fn(async (_eventName: string, listener: SleepTimerExpiredListener) => {
            listeners.add(listener);
            return {
                remove: async () => {
                    listeners.delete(listener);
                    await removeMock();
                },
            };
        }),
        emitSleepTimerExpired: (event: AndroidSleepTimerExpiredEvent) => {
            for (const listener of Array.from(listeners)) {
                listener(event);
            }
        },
        removeMock,
    };
};

type HarnessProps = {
    enabled: boolean;
    hours: number;
    minutes: number;
    onExpireFallback: () => void;
    getActiveAudioElement?: () => HTMLAudioElement | null;
};

const SleepTimerHarness: React.FC<HarnessProps> = (props) => {
    useSleepTimer(props);
    return null;
};

describe('useSleepTimer', () => {
    let container: HTMLDivElement;
    let root: Root;
    let originalElectron: Window['electron'];

    const renderHarness = (props: HarnessProps) => {
        act(() => {
            root.render(React.createElement(SleepTimerHarness, props));
        });
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'));
        originalElectron = window.electron;
        Reflect.deleteProperty(window, 'electron');
        getAndroidNativePluginMock.mockReturnValue(null);
        useSleepTimerStore.setState({
            sleepTimerEnabled: false,
            sleepTimerHours: 0,
            sleepTimerMinutes: 0,
            sleepTimerDeadlineMs: null,
            sleepTimerActivationId: 0,
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        if (originalElectron !== undefined) {
            window.electron = originalElectron;
        } else {
            Reflect.deleteProperty(window, 'electron');
        }
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('syncs setSleepTimer on arm, replaces token on duration update, and cancels on disable', () => {
        const plugin = createMockNativePlugin();
        getAndroidNativePluginMock.mockReturnValue(plugin as unknown as FoliaAndroidNativePlugin);
        const onExpireFallback = vi.fn();

        useSleepTimerStore.setState({ sleepTimerEnabled: true, sleepTimerActivationId: 1 });
        renderHarness({ enabled: true, hours: 0, minutes: 10, onExpireFallback });

        expect(plugin.setSleepTimer).toHaveBeenCalledTimes(1);
        const firstCall = plugin.setSleepTimer.mock.calls[0]?.[0];
        expect(firstCall?.deadlineMs).toBe(Date.now() + 10 * 60 * 1000);
        expect(firstCall?.token).toBeTruthy();

        renderHarness({ enabled: true, hours: 0, minutes: 25, onExpireFallback });
        expect(plugin.setSleepTimer).toHaveBeenCalledTimes(2);
        const secondCall = plugin.setSleepTimer.mock.calls[1]?.[0];
        expect(secondCall?.deadlineMs).toBe(Date.now() + 25 * 60 * 1000);
        expect(secondCall?.token).not.toBe(firstCall?.token);

        renderHarness({ enabled: false, hours: 0, minutes: 25, onExpireFallback });
        expect(plugin.cancelSleepTimer).toHaveBeenCalled();
        expect(useSleepTimerStore.getState().sleepTimerDeadlineMs).toBeNull();
        expect(onExpireFallback).not.toHaveBeenCalled();
    });

    it('ignores stale native tokens and executes expiry fallback strictly once across dual channels and JS polling', async () => {
        const plugin = createMockNativePlugin();
        getAndroidNativePluginMock.mockReturnValue(plugin as unknown as FoliaAndroidNativePlugin);
        const onExpireFallback = vi.fn();

        useSleepTimerStore.setState({ sleepTimerEnabled: true, sleepTimerActivationId: 2 });
        renderHarness({ enabled: true, hours: 0, minutes: 1, onExpireFallback });
        await act(async () => {
            await Promise.resolve();
        });

        const armed = plugin.setSleepTimer.mock.calls[0]?.[0];
        expect(armed).toBeDefined();
        if (!armed) return;

        // 旧 token 应被忽略，不触发误停播
        act(() => {
            plugin.emitSleepTimerExpired({
                token: 'stale-token-0',
                deadlineMs: armed.deadlineMs,
                firedAtMs: armed.deadlineMs,
            });
            window.dispatchEvent(new CustomEvent(ANDROID_SLEEP_TIMER_EXPIRED_EVENT, {
                detail: {
                    token: 'stale-token-0',
                    deadlineMs: armed.deadlineMs,
                    firedAtMs: armed.deadlineMs,
                },
            }));
        });
        expect(onExpireFallback).not.toHaveBeenCalled();
        expect(useSleepTimerStore.getState().sleepTimerEnabled).toBe(true);

        // 原生双通道与前端轮询临界点同时到达，仅应执行一次
        act(() => {
            vi.setSystemTime(armed.deadlineMs);
            plugin.emitSleepTimerExpired({
                token: armed.token,
                deadlineMs: armed.deadlineMs,
                firedAtMs: armed.deadlineMs,
                seq: 1,
            });
            window.dispatchEvent(new CustomEvent(ANDROID_SLEEP_TIMER_EXPIRED_EVENT, {
                detail: {
                    token: armed.token,
                    deadlineMs: armed.deadlineMs,
                    firedAtMs: armed.deadlineMs,
                    seq: 1,
                },
            }));
            vi.advanceTimersByTime(2000);
        });

        expect(onExpireFallback).toHaveBeenCalledTimes(1);
        expect(useSleepTimerStore.getState().sleepTimerEnabled).toBe(false);
        expect(useSleepTimerStore.getState().sleepTimerDeadlineMs).toBeNull();
    });

    it('recovers missed expiry via visibilitychange, ANDROID_BACKGROUND_EVENT, and audio timeupdate', () => {
        const onExpireFallback = vi.fn();

        // 1. visibilitychange 恢复核对
        useSleepTimerStore.setState({ sleepTimerEnabled: true, sleepTimerActivationId: 3 });
        renderHarness({ enabled: true, hours: 0, minutes: 1, onExpireFallback });
        const deadline1 = useSleepTimerStore.getState().sleepTimerDeadlineMs ?? 0;

        act(() => {
            vi.setSystemTime(deadline1 + 5000);
            Object.defineProperty(document, 'visibilityState', {
                configurable: true,
                get: () => 'visible',
            });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(onExpireFallback).toHaveBeenCalledTimes(1);
        expect(useSleepTimerStore.getState().sleepTimerEnabled).toBe(false);

        // 2. ANDROID_BACKGROUND_EVENT 恢复核对
        useSleepTimerStore.setState({ sleepTimerEnabled: true, sleepTimerActivationId: 4 });
        renderHarness({ enabled: true, hours: 0, minutes: 1, onExpireFallback });
        const deadline2 = useSleepTimerStore.getState().sleepTimerDeadlineMs ?? 0;

        act(() => {
            vi.setSystemTime(deadline2 + 5000);
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: false } }));
        });
        expect(onExpireFallback).toHaveBeenCalledTimes(2);
        expect(useSleepTimerStore.getState().sleepTimerEnabled).toBe(false);

        // 3. 活跃音频 timeupdate 恢复核对
        const detachedAudio = document.createElement('audio');
        useSleepTimerStore.setState({ sleepTimerEnabled: true, sleepTimerActivationId: 5 });
        renderHarness({
            enabled: true,
            hours: 0,
            minutes: 1,
            onExpireFallback,
            getActiveAudioElement: () => detachedAudio,
        });
        const deadline3 = useSleepTimerStore.getState().sleepTimerDeadlineMs ?? 0;

        act(() => {
            vi.setSystemTime(deadline3 + 5000);
            detachedAudio.dispatchEvent(new Event('timeupdate'));
        });
        expect(onExpireFallback).toHaveBeenCalledTimes(3);
        expect(useSleepTimerStore.getState().sleepTimerEnabled).toBe(false);
    });

    it('preserves desktop Electron quitApp expiry behavior and Web fallback behavior', async () => {
        const quitApp = vi.fn(async () => true);
        const onExpireFallback = vi.fn();
        window.electron = { quitApp } as unknown as Window['electron'];

        useSleepTimerStore.setState({ sleepTimerEnabled: true, sleepTimerActivationId: 6 });
        renderHarness({ enabled: true, hours: 0, minutes: 1, onExpireFallback });

        await act(async () => {
            vi.advanceTimersByTime(60_000);
            await Promise.resolve();
        });

        expect(quitApp).toHaveBeenCalledTimes(1);
        expect(onExpireFallback).not.toHaveBeenCalled();
        expect(useSleepTimerStore.getState().sleepTimerEnabled).toBe(false);
    });
});
