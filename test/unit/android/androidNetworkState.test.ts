// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getAndroidNetworkState,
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

    it('preserves dataSaver across browser offline/online fallback events', () => {
        const changes: AndroidNetworkStateEvent[] = [];
        const unsub = subscribeAndroidNetworkState(state => changes.push(state));

        try {
            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'cellular',
                metered: true,
                dataSaver: true,
                reason: 'initial',
            });

            window.dispatchEvent(new Event('offline'));
            expect(getAndroidNetworkState()).toMatchObject({
                connected: false,
                transport: 'none',
                metered: false,
                dataSaver: true,
                reason: 'browser-offline',
            });

            window.dispatchEvent(new Event('online'));
            expect(getAndroidNetworkState()).toMatchObject({
                connected: true,
                transport: 'other',
                metered: false,
                dataSaver: true,
                reason: 'browser-online',
            });
            expect(changes).toHaveLength(3);
        } finally {
            unsub();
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
    });
});
