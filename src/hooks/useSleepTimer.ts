import { useEffect, useRef } from 'react';
import {
    ANDROID_BACKGROUND_EVENT,
    ANDROID_SLEEP_TIMER_EXPIRED_EVENT,
    getAndroidNativePlugin,
    getElectronMethod,
    type AndroidPluginListenerHandle,
    type AndroidSleepTimerExpiredEvent,
} from '../platform/runtime';
import { runSleepTimerExpiryAction } from './sleepTimerExpiry';
import { useSleepTimerStore } from '../stores/useSleepTimerStore';

// src/hooks/useSleepTimer.ts

type UseSleepTimerState = {
    enabled: boolean;
    hours: number;
    minutes: number;
    onExpireFallback: () => void;
    getActiveAudioElement?: () => HTMLAudioElement | null;
};

const TICK_MS = 1000;
let sleepTimerTokenSeq = 0;

const createSleepTimerToken = (activationId: number, deadlineMs: number): string => {
    sleepTimerTokenSeq += 1;
    return `sleep-${activationId}-${deadlineMs}-${sleepTimerTokenSeq}`;
};

const cancelNativeSleepTimer = (reason: string) => {
    const plugin = getAndroidNativePlugin();
    if (!plugin || typeof plugin.cancelSleepTimer !== 'function') return;
    void plugin.cancelSleepTimer().catch((error: unknown) => {
        console.warn(`[SleepTimer] Failed to cancel native sleep timer (${reason})`, error);
    });
};

export const useSleepTimer = ({
    enabled,
    hours,
    minutes,
    onExpireFallback,
    getActiveAudioElement,
}: UseSleepTimerState) => {
    const onExpireFallbackRef = useRef(onExpireFallback);
    const getActiveAudioElementRef = useRef(getActiveAudioElement);
    const activeTokenRef = useRef<string | null>(null);
    const activationId = useSleepTimerStore(state => state.sleepTimerActivationId);

    useEffect(() => {
        onExpireFallbackRef.current = onExpireFallback;
    }, [onExpireFallback]);

    useEffect(() => {
        getActiveAudioElementRef.current = getActiveAudioElement;
    }, [getActiveAudioElement]);

    useEffect(() => {
        if (!enabled || (hours === 0 && minutes === 0)) {
            activeTokenRef.current = null;
            useSleepTimerStore.setState({ sleepTimerDeadlineMs: null });
            cancelNativeSleepTimer('disabled');
            return;
        }

        const totalMs = (hours * 3600 + minutes * 60) * 1000;
        const deadline = Date.now() + totalMs;
        const token = createSleepTimerToken(activationId, deadline);
        activeTokenRef.current = token;
        useSleepTimerStore.setState({ sleepTimerDeadlineMs: deadline });

        let disposed = false;
        let expired = false;
        let pluginListenerHandle: AndroidPluginListenerHandle | null = null;
        let timer = 0;

        const triggerExpiryOnce = (source: 'interval' | 'visibility' | 'android-background' | 'timeupdate' | 'native') => {
            if (disposed || expired || activeTokenRef.current !== token) return;
            expired = true;
            activeTokenRef.current = null;
            window.clearInterval(timer);
            useSleepTimerStore.setState({ sleepTimerEnabled: false, sleepTimerDeadlineMs: null });
            if (source !== 'native') {
                cancelNativeSleepTimer(`expired:${source}`);
            }

            void runSleepTimerExpiryAction({
                quitApp: getElectronMethod('quitApp') ?? undefined,
                onFallback: () => onExpireFallbackRef.current(),
            });
        };

        const checkDeadlineExpired = (source: 'interval' | 'visibility' | 'android-background' | 'timeupdate') => {
            if (Date.now() >= deadline) {
                triggerExpiryOnce(source);
            }
        };

        timer = window.setInterval(() => {
            checkDeadlineExpired('interval');
        }, TICK_MS);

        const onVisibilityChange = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                checkDeadlineExpired('visibility');
            }
        };
        const onAndroidBackgroundEvent = () => {
            checkDeadlineExpired('android-background');
        };
        const onAudioTimeUpdate = () => {
            checkDeadlineExpired('timeupdate');
        };
        const handleNativeExpiredPayload = (payload: AndroidSleepTimerExpiredEvent | null | undefined) => {
            if (!payload || typeof payload.token !== 'string' || payload.token !== token) return;
            triggerExpiryOnce('native');
        };
        const onBrowserNativeExpired = (event: Event) => {
            handleNativeExpiredPayload((event as CustomEvent<AndroidSleepTimerExpiredEvent | undefined>).detail);
        };

        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibilityChange);
            document.addEventListener('timeupdate', onAudioTimeUpdate, true);
        }
        window.addEventListener(ANDROID_BACKGROUND_EVENT, onAndroidBackgroundEvent);
        window.addEventListener(ANDROID_SLEEP_TIMER_EXPIRED_EVENT, onBrowserNativeExpired);

        const activeAudioElement = getActiveAudioElementRef.current?.() ?? null;
        if (activeAudioElement && !activeAudioElement.isConnected) {
            activeAudioElement.addEventListener('timeupdate', onAudioTimeUpdate);
        }

        const plugin = getAndroidNativePlugin();
        if (plugin && typeof plugin.addListener === 'function') {
            try {
                const registration = plugin.addListener('sleepTimerExpired', handleNativeExpiredPayload);
                void Promise.resolve(registration)
                    .then(handle => {
                        if (disposed) {
                            void Promise.resolve(handle.remove()).catch((error: unknown) => {
                                console.warn('[SleepTimer] Failed to remove disposed native listener', error);
                            });
                            return;
                        }
                        pluginListenerHandle = handle;
                    })
                    .catch((error: unknown) => {
                        console.warn('[SleepTimer] Failed to attach native sleepTimerExpired listener', error);
                    });
            } catch (error: unknown) {
                console.warn('[SleepTimer] Failed to register native sleepTimerExpired listener', error);
            }
        }
        if (plugin && typeof plugin.setSleepTimer === 'function') {
            void plugin.setSleepTimer({ deadlineMs: deadline, token }).catch((error: unknown) => {
                console.warn('[SleepTimer] Failed to schedule native sleep timer', error);
            });
        }

        return () => {
            disposed = true;
            if (activeTokenRef.current === token) {
                activeTokenRef.current = null;
            }
            window.clearInterval(timer);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisibilityChange);
                document.removeEventListener('timeupdate', onAudioTimeUpdate, true);
            }
            window.removeEventListener(ANDROID_BACKGROUND_EVENT, onAndroidBackgroundEvent);
            window.removeEventListener(ANDROID_SLEEP_TIMER_EXPIRED_EVENT, onBrowserNativeExpired);
            if (activeAudioElement && !activeAudioElement.isConnected) {
                activeAudioElement.removeEventListener('timeupdate', onAudioTimeUpdate);
            }
            if (pluginListenerHandle) {
                const handleToRemove = pluginListenerHandle;
                pluginListenerHandle = null;
                void Promise.resolve(handleToRemove.remove()).catch((error: unknown) => {
                    console.warn('[SleepTimer] Failed to remove native sleepTimerExpired listener', error);
                });
            }
            if (!expired) {
                cancelNativeSleepTimer('cleanup');
            }
            useSleepTimerStore.setState({ sleepTimerDeadlineMs: null });
        };
    }, [activationId, enabled, hours, minutes]);
};
