// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getAndroidNetworkState,
    getLastAndroidNetworkRecovery,
    isAndroidDataSaverEnabled,
    isAndroidNetworkMetered,
    isNetworkDefinitelyOffline,
    recordAndroidNetworkState,
    resetAndroidNetworkStateForTests,
    subscribeAndroidNetworkState,
    subscribeNetworkRecovery,
} from '@/services/androidNetworkState';
import { getAndroidNetworkPolicy, getAndroidNetworkPolicyMode } from '@/services/androidNetworkPolicy';
import type { AndroidNetworkStateEvent } from '@/utils/androidRuntime';

// Unit tests for androidNetworkState metered/dataSaver normalization, sequence deduplication, and subscriber events.

describe('androidNetworkState', () => {
    afterEach(() => {
        resetAndroidNetworkStateForTests();
        vi.restoreAllMocks();
    });

    it('records metered and dataSaver flags, normalizes offline state, and deduplicates stale seq', () => {
        const changes: AndroidNetworkStateEvent[] = [];
        const recoveries: AndroidNetworkStateEvent[] = [];
        const unsubChange = subscribeAndroidNetworkState(state => changes.push(state));
        const unsubRecovery = subscribeNetworkRecovery(state => recoveries.push(state));

        try {
            expect(isAndroidNetworkMetered()).toBe(false);
            expect(isAndroidDataSaverEnabled()).toBe(false);

            // Initial metered cellular snapshot with Data Saver enabled.
            const accepted1 = recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'cellular',
                metered: true,
                dataSaver: true,
                reason: 'initial',
            });
            expect(accepted1).toBe(true);
            expect(getAndroidNetworkState()).toMatchObject({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'cellular',
                metered: true,
                dataSaver: true,
            });
            expect(isAndroidNetworkMetered()).toBe(true);
            expect(isAndroidDataSaverEnabled()).toBe(true);
            expect(isNetworkDefinitelyOffline()).toBe(false);
            expect(changes).toHaveLength(1);
            expect(recoveries).toHaveLength(0);

            // Duplicate / older sequence number is ignored.
            const dup = recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: false,
                dataSaver: false,
                reason: 'stale',
            });
            expect(dup).toBe(false);
            expect(changes).toHaveLength(1);

            // Switching to unmetered Wi-Fi triggers both change and recovery listeners.
            const accepted2 = recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: false,
                dataSaver: true,
                reason: 'capabilities',
            });
            expect(accepted2).toBe(true);
            expect(isAndroidNetworkMetered()).toBe(false);
            expect(isAndroidDataSaverEnabled()).toBe(true);
            expect(changes).toHaveLength(2);
            expect(recoveries).toHaveLength(1);
            expect(recoveries[0]).toMatchObject({
                transport: 'wifi',
                metered: false,
                dataSaver: true,
            });

            // Offline transition clears metered & transport while preserving dataSaver flag.
            const accepted3 = recordAndroidNetworkState({
                seq: 3,
                connected: false,
                validated: true,
                transport: 'wifi',
                metered: true,
                dataSaver: true,
                reason: 'lost',
            });
            expect(accepted3).toBe(true);
            expect(isNetworkDefinitelyOffline()).toBe(true);
            expect(isAndroidNetworkMetered()).toBe(false);
            expect(isAndroidDataSaverEnabled()).toBe(true);
            expect(getAndroidNetworkState()).toMatchObject({
                connected: false,
                validated: false,
                transport: 'none',
                metered: false,
                dataSaver: true,
            });

            // Reconnecting online triggers recovery.
            const accepted4 = recordAndroidNetworkState({
                seq: 4,
                connected: true,
                validated: true,
                transport: 'cellular',
                metered: true,
                dataSaver: false,
                reason: 'available',
            });
            expect(accepted4).toBe(true);
            expect(isAndroidNetworkMetered()).toBe(true);
            expect(isAndroidDataSaverEnabled()).toBe(false);
            expect(recoveries).toHaveLength(2);
        } finally {
            unsubChange();
            unsubRecovery();
        }
    });

    it('ignores browser offline/online events after an authoritative native metered cellular snapshot', () => {
        const changes: AndroidNetworkStateEvent[] = [];
        const recoveries: AndroidNetworkStateEvent[] = [];
        const unsubChange = subscribeAndroidNetworkState(state => changes.push(state));
        const unsubRecovery = subscribeNetworkRecovery(state => recoveries.push(state));

        try {
            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'cellular',
                metered: true,
                dataSaver: false,
                reason: 'initial',
            });

            window.dispatchEvent(new Event('offline'));
            window.dispatchEvent(new Event('online'));

            expect(getAndroidNetworkState()).toMatchObject({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'cellular',
                metered: true,
                dataSaver: false,
                reason: 'initial',
            });
            expect(isAndroidNetworkMetered()).toBe(true);
            expect(getAndroidNetworkPolicyMode()).toBe('metered');
            expect(changes).toHaveLength(1);
            expect(recoveries).toHaveLength(0);
        } finally {
            unsubChange();
            unsubRecovery();
        }
    });

    it('gates browser events on Capacitor native Android and merges read-only getNetworkState refreshes safely', async () => {
        const getNetworkState = vi.fn<() => Promise<AndroidNetworkStateEvent>>()
            .mockResolvedValueOnce({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'cellular',
                metered: true,
                dataSaver: false,
                reason: 'native-query',
            })
            .mockResolvedValueOnce({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: false,
                dataSaver: false,
                reason: 'stale-seq',
            })
            .mockRejectedValueOnce(new Error('bridge unavailable'));

        const capWindow = window as Window & { Capacitor?: unknown };
        const previousCapacitor = capWindow.Capacitor;
        capWindow.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: {
                    getNetworkState,
                },
            },
        };

        const changes: AndroidNetworkStateEvent[] = [];
        const unsub = subscribeAndroidNetworkState(state => changes.push(state));

        try {
            // Before any native snapshot arrives, browser events must not fabricate transport:'other' or metered:false.
            window.dispatchEvent(new Event('offline'));
            expect(getAndroidNetworkState()).toBeNull();
            expect(changes).toHaveLength(0);

            await vi.waitFor(() => {
                expect(getNetworkState).toHaveBeenCalledTimes(1);
                expect(getAndroidNetworkState()).toMatchObject({
                    seq: 1,
                    transport: 'cellular',
                    metered: true,
                    reason: 'native-query',
                });
            });
            expect(getAndroidNetworkPolicyMode()).toBe('metered');

            // A refresh returning the same seq must not overwrite or degrade the authoritative state.
            window.dispatchEvent(new Event('online'));
            await vi.waitFor(() => {
                expect(getNetworkState).toHaveBeenCalledTimes(2);
            });
            expect(getAndroidNetworkState()).toMatchObject({
                seq: 1,
                transport: 'cellular',
                metered: true,
            });
            expect(changes).toHaveLength(1);

            // A failing native refresh silently preserves the current snapshot.
            window.dispatchEvent(new Event('offline'));
            await vi.waitFor(() => {
                expect(getNetworkState).toHaveBeenCalledTimes(3);
            });
            expect(getAndroidNetworkState()).toMatchObject({
                seq: 1,
                transport: 'cellular',
                metered: true,
            });
            expect(getAndroidNetworkPolicyMode()).toBe('metered');
        } finally {
            unsub();
            if (previousCapacitor === undefined) {
                Reflect.deleteProperty(capWindow, 'Capacitor');
            } else {
                capWindow.Capacitor = previousCapacitor;
            }
        }
    });

    it('keeps browser offline/online fallback working on non-native runtimes before any native snapshot', () => {
        const changes: AndroidNetworkStateEvent[] = [];
        const recoveries: AndroidNetworkStateEvent[] = [];
        const unsubChange = subscribeAndroidNetworkState(state => changes.push(state));
        const unsubRecovery = subscribeNetworkRecovery(state => recoveries.push(state));

        try {
            window.dispatchEvent(new Event('offline'));
            expect(isNetworkDefinitelyOffline()).toBe(true);
            expect(getAndroidNetworkState()).toMatchObject({
                connected: false,
                transport: 'none',
                metered: false,
                reason: 'browser-offline',
            });

            window.dispatchEvent(new Event('online'));
            expect(isNetworkDefinitelyOffline()).toBe(false);
            expect(getAndroidNetworkState()).toMatchObject({
                connected: true,
                transport: 'other',
                metered: false,
                reason: 'browser-online',
            });
            expect(changes).toHaveLength(2);
            expect(recoveries).toHaveLength(1);
            expect(recoveries[0]).toMatchObject({
                connected: true,
                reason: 'browser-online',
            });
        } finally {
            unsubChange();
            unsubRecovery();
        }
    });

    it('maps native network state into unmetered, metered, and data-saver policies', () => {
        // Non-Android / uninitialized state defaults to unmetered for zero desktop regression.
        expect(getAndroidNetworkPolicyMode()).toBe('unmetered');
        expect(getAndroidNetworkPolicy()).toEqual({
            mode: 'unmetered',
            prefetchNextCount: 2,
            prefetchPrevCount: 1,
            allowRemotePrefetch: true,
            allowRemoteAutomixAnalysis: true,
            allowPlayedTrackAudioCache: true,
            allowPlayedTrackCoverCache: true,
            allowAutoAiTheme: true,
        });

        // Ordinary metered cellular network narrows prefetch window and disables heavy background downloads.
        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'cellular',
            metered: true,
            dataSaver: false,
            reason: 'cellular',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('metered');
        expect(getAndroidNetworkPolicy()).toEqual({
            mode: 'metered',
            prefetchNextCount: 1,
            prefetchPrevCount: 0,
            allowRemotePrefetch: true,
            allowRemoteAutomixAnalysis: false,
            allowPlayedTrackAudioCache: false,
            allowPlayedTrackCoverCache: false,
            allowAutoAiTheme: false,
        });

        // System Data Saver takes precedence over unmetered Wi-Fi and disables all remote background work.
        recordAndroidNetworkState({
            seq: 2,
            connected: true,
            validated: true,
            transport: 'wifi',
            metered: false,
            dataSaver: true,
            reason: 'data-saver',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('data-saver');
        expect(getAndroidNetworkPolicy()).toEqual({
            mode: 'data-saver',
            prefetchNextCount: 0,
            prefetchPrevCount: 0,
            allowRemotePrefetch: false,
            allowRemoteAutomixAnalysis: false,
            allowPlayedTrackAudioCache: false,
            allowPlayedTrackCoverCache: false,
            allowAutoAiTheme: false,
        });

        // Returning to unmetered Wi-Fi with Data Saver off restores full policy.
        recordAndroidNetworkState({
            seq: 3,
            connected: true,
            validated: true,
            transport: 'wifi',
            metered: false,
            dataSaver: false,
            reason: 'wifi',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('unmetered');
        expect(getAndroidNetworkPolicy().allowRemotePrefetch).toBe(true);
        expect(getAndroidNetworkPolicy().allowAutoAiTheme).toBe(true);
    });

    it('maps native offline and browser offline states to offline policy with precedence over Data Saver', () => {
        const expectedOfflinePolicy = {
            mode: 'offline',
            prefetchNextCount: 0,
            prefetchPrevCount: 0,
            allowRemotePrefetch: false,
            allowRemoteAutomixAnalysis: false,
            allowPlayedTrackAudioCache: false,
            allowPlayedTrackCoverCache: false,
            allowAutoAiTheme: false,
        };

        // Browser offline event before any native snapshot maps to explicit offline policy.
        const unsub = subscribeAndroidNetworkState(() => { });
        try {
            window.dispatchEvent(new Event('offline'));
            expect(getAndroidNetworkPolicyMode()).toBe('offline');
            expect(getAndroidNetworkPolicy()).toEqual(expectedOfflinePolicy);

            window.dispatchEvent(new Event('online'));
            expect(getAndroidNetworkPolicyMode()).toBe('unmetered');
        } finally {
            unsub();
        }

        resetAndroidNetworkStateForTests();

        // Native offline transition with metered=false and dataSaver=false maps to offline (not unmetered).
        recordAndroidNetworkState({
            seq: 1,
            connected: false,
            validated: false,
            transport: 'none',
            metered: false,
            dataSaver: false,
            reason: 'lost',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('offline');
        expect(getAndroidNetworkPolicy()).toEqual(expectedOfflinePolicy);

        // Native offline with Data Saver enabled still prioritizes offline over data-saver.
        recordAndroidNetworkState({
            seq: 2,
            connected: false,
            validated: false,
            transport: 'none',
            metered: false,
            dataSaver: true,
            reason: 'lost-data-saver',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('offline');
        expect(getAndroidNetworkPolicy()).toEqual(expectedOfflinePolicy);

        // Reconnecting to Wi-Fi while Data Saver remains on switches cleanly back to data-saver.
        recordAndroidNetworkState({
            seq: 3,
            connected: true,
            validated: true,
            transport: 'wifi',
            metered: false,
            dataSaver: true,
            reason: 'wifi-data-saver',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('data-saver');

        // Reconnecting to metered cellular with Data Saver off restores metered policy.
        recordAndroidNetworkState({
            seq: 4,
            connected: true,
            validated: true,
            transport: 'cellular',
            metered: true,
            dataSaver: false,
            reason: 'cellular',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('metered');

        // Reconnecting to unmetered Wi-Fi restores full unmetered policy.
        recordAndroidNetworkState({
            seq: 5,
            connected: true,
            validated: true,
            transport: 'wifi',
            metered: false,
            dataSaver: false,
            reason: 'wifi',
        });
        expect(getAndroidNetworkPolicyMode()).toBe('unmetered');
    });

    it('emits recovery on Captive Portal validation pass, same-transport handle switch, and generation advance', () => {
        const recoveries: AndroidNetworkStateEvent[] = [];
        const unsub = subscribeNetworkRecovery(state => recoveries.push(state));

        try {
            // Initial connected but unvalidated Wi-Fi (Captive Portal) does not emit recovery.
            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: false,
                transport: 'wifi',
                networkHandle: '9007199254740993',
                generation: 0,
                reason: 'initial',
            });
            expect(recoveries).toHaveLength(0);
            expect(getLastAndroidNetworkRecovery()).toBeNull();

            // Captive Portal authentication completes: validated false -> true triggers recovery.
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '9007199254740993',
                generation: 1,
                reason: 'capabilities',
            });
            expect(recoveries).toHaveLength(1);
            expect(recoveries[0]).toMatchObject({
                validated: true,
                transport: 'wifi',
                networkHandle: '9007199254740993',
                generation: 1,
            });
            expect(getLastAndroidNetworkRecovery()).toMatchObject({
                generation: 1,
                seq: 2,
                transport: 'wifi',
                networkHandle: '9007199254740993',
            });

            // Same-network metered toggle without handle/generation/validation change does NOT trigger recovery.
            recordAndroidNetworkState({
                seq: 3,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: true,
                networkHandle: '9007199254740993',
                generation: 1,
                reason: 'capabilities',
            });
            expect(recoveries).toHaveLength(1);

            // Same transport (wifi -> wifi) but 64-bit networkHandle changes (AP roam) triggers recovery even without generation bump.
            recordAndroidNetworkState({
                seq: 4,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: true,
                networkHandle: '9007199254740995',
                reason: 'available',
            });
            expect(recoveries).toHaveLength(2);
            expect(getLastAndroidNetworkRecovery()).toMatchObject({
                generation: 2,
                seq: 4,
                networkHandle: '9007199254740995',
            });

            // Explicit generation advance on same transport triggers recovery.
            recordAndroidNetworkState({
                seq: 5,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '9007199254740995',
                generation: 5,
                reason: 'vpn-route-refresh',
            });
            expect(recoveries).toHaveLength(3);
            expect(getLastAndroidNetworkRecovery()).toMatchObject({
                generation: 5,
                seq: 5,
            });

            // Going offline clears the recent recovery record so stale transitions are not reused while offline.
            recordAndroidNetworkState({
                seq: 6,
                connected: false,
                validated: false,
                transport: 'none',
                networkHandle: '0',
                generation: 5,
                reason: 'lost',
            });
            expect(getLastAndroidNetworkRecovery()).toBeNull();
            expect(recoveries).toHaveLength(3);
        } finally {
            unsub();
        }
    });
});
