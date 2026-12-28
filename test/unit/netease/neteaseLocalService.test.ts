import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceError, FoliumSourceNotice, FoliumText } from '@folia/folium';
import { setNeteaseEnv, type NeteaseSourceEnv } from '../../../sources/netease/core/neteaseEnv';
import {
    neteaseLocalService,
    noteNeteaseBackendStatus,
    resetNeteaseLocalService,
} from '../../../sources/netease/core/neteaseLocalService';
import type { NeteaseBackendStatus } from '../../../sources/netease/core/netease';

// Deterministic unit tests for sources/netease/core/neteaseLocalService state machine, notification deduplication, and restart recovery.

describe('neteaseLocalService', () => {
    let callMock: ReturnType<typeof vi.fn<(name: string, ...args: unknown[]) => Promise<unknown>>>;
    let notifyMock: ReturnType<typeof vi.fn<(notice: FoliumSourceNotice) => void>>;
    const unsubscribers: Array<() => void> = [];

    const subscribeTracked = (listener: () => void): (() => void) => {
        const unsub = neteaseLocalService.subscribe(listener);
        unsubscribers.push(unsub);
        return unsub;
    };

    beforeEach(() => {
        resetNeteaseLocalService();
        callMock = vi.fn<(name: string, ...args: unknown[]) => Promise<unknown>>().mockResolvedValue(null);
        notifyMock = vi.fn<(notice: FoliumSourceNotice) => void>();

        const env: NeteaseSourceEnv = {
            modId: 'netease',
            call: <T>(name: string, ...args: unknown[]) => callMock(name, ...args) as Promise<T>,
            text: (key, params): FoliumText => (params ? { i18nKey: key, params } : { i18nKey: key }),
            translate: (key) => key,
            error: (code, message) => Object.assign(new Error(message), { code }) as FoliumSourceError,
            isPureMusicText: () => false,
            pageStore: () => ({
                get: () => null,
                set: () => {},
                delete: () => {},
                keys: () => [],
            }),
            notify: notifyMock,
        };
        setNeteaseEnv(env);
    });

    afterEach(() => {
        while (unsubscribers.length > 0) {
            unsubscribers.pop()?.();
        }
        resetNeteaseLocalService();
        vi.restoreAllMocks();
    });

    it('isolates throwing listeners in emit while continuing to notify subsequent listeners', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const listenerError = new Error('listener boom');
        const secondListener = vi.fn();

        subscribeTracked(() => {
            throw listenerError;
        });
        subscribeTracked(secondListener);

        noteNeteaseBackendStatus({ status: 'running', port: 3001, error: null, updatedAt: 100 });

        expect(secondListener).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith('[NeteaseLocalService] a listener failed', listenerError);
    });

    it('deduplicates error notices by updatedAt, formats reason vs generic failure, and stays silent when offline', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        // Error with reason -> startupFailedDetail + nonce.
        noteNeteaseBackendStatus({ status: 'error', port: null, error: '  EADDRINUSE  ', updatedAt: 1000 });
        expect(notifyMock).toHaveBeenCalledTimes(1);
        expect(notifyMock).toHaveBeenLastCalledWith({
            type: 'error',
            text: { i18nKey: 'status.startupFailedDetail', params: { reason: 'EADDRINUSE' } },
            nonce: 1000,
            durationMs: 8000,
        });

        // Duplicate error with same updatedAt -> deduplicated.
        noteNeteaseBackendStatus({ status: 'error', port: null, error: 'EADDRINUSE', updatedAt: 1000 });
        expect(notifyMock).toHaveBeenCalledTimes(1);

        // New error without reason -> generic startupFailed.
        noteNeteaseBackendStatus({ status: 'error', port: null, error: '   ', updatedAt: 2000 });
        expect(notifyMock).toHaveBeenCalledTimes(2);
        expect(notifyMock).toHaveBeenLastCalledWith({
            type: 'error',
            text: { i18nKey: 'status.startupFailed' },
            nonce: 2000,
            durationMs: 8000,
        });

        // Offline error -> logs warning but does not notify.
        noteNeteaseBackendStatus({ status: 'error', port: null, error: 'offline', offline: true, updatedAt: 3000 });
        expect(notifyMock).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalledTimes(3);
    });

    it('lazily queries status only on the first subscriber, re-queries after full unsubscribe, and logs on rejection', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const statusFailure = new Error('ipc closed');
        callMock
            .mockResolvedValueOnce({ status: 'running', port: 3000, error: null, updatedAt: 10 } satisfies NeteaseBackendStatus)
            .mockRejectedValueOnce(statusFailure);

        const firstUnsub = subscribeTracked(vi.fn());
        const secondUnsub = subscribeTracked(vi.fn());

        expect(callMock).toHaveBeenCalledTimes(1);
        expect(callMock).toHaveBeenCalledWith('status');

        firstUnsub();
        secondUnsub();

        // Becoming the first subscriber again triggers another lazy status query.
        subscribeTracked(vi.fn());
        expect(callMock).toHaveBeenCalledTimes(2);

        await Promise.resolve();
        await Promise.resolve();
        expect(warnSpy).toHaveBeenCalledWith('[NeteaseLocalService] could not read the NetEase API status', statusFailure);
    });

    it('keeps getStatus object reference stable when fields are unchanged and creates a new reference on change', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        const initial = neteaseLocalService.getStatus();
        expect(initial).toEqual({ failed: false, error: null, restarting: false });
        expect(neteaseLocalService.getStatus()).toBe(initial);

        noteNeteaseBackendStatus({ status: 'running', port: 3000, error: null, updatedAt: 10 });
        expect(neteaseLocalService.getStatus()).toBe(initial);

        noteNeteaseBackendStatus({ status: 'error', port: null, error: 'crash', updatedAt: 20 });
        const failedStatus = neteaseLocalService.getStatus();
        expect(failedStatus).not.toBe(initial);
        expect(failedStatus).toEqual({ failed: true, error: 'crash', restarting: false });
        expect(neteaseLocalService.getStatus()).toBe(failedStatus);

        noteNeteaseBackendStatus({ status: 'error', port: null, error: 'different crash', updatedAt: 30 });
        const updatedFailedStatus = neteaseLocalService.getStatus();
        expect(updatedFailedStatus).not.toBe(failedStatus);
        expect(updatedFailedStatus).toEqual({ failed: true, error: 'different crash', restarting: false });
    });

    it('toggles restarting around restart(), returns true only when running, and rolls back restarting on error', async () => {
        const snapshots: Array<{ failed: boolean; error: string | null; restarting: boolean; }> = [];
        subscribeTracked(() => {
            snapshots.push(neteaseLocalService.getStatus());
        });
        await Promise.resolve();
        snapshots.length = 0;

        callMock.mockResolvedValueOnce({ status: 'running', port: 4000, error: null, updatedAt: 50 } satisfies NeteaseBackendStatus);
        await expect(neteaseLocalService.restart()).resolves.toBe(true);

        expect(snapshots.map(snapshot => snapshot.restarting)).toEqual([true, true, false]);
        expect(neteaseLocalService.getStatus().restarting).toBe(false);

        snapshots.length = 0;
        const restartError = new Error('spawn failed');
        callMock.mockRejectedValueOnce(restartError);

        await expect(neteaseLocalService.restart()).rejects.toThrow('spawn failed');
        expect(snapshots.map(snapshot => snapshot.restarting)).toEqual([true, false]);
        expect(neteaseLocalService.getStatus().restarting).toBe(false);
    });

    it('clears state and lastToldFailureAt on resetNeteaseLocalService so the same updatedAt notifies again', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        noteNeteaseBackendStatus({ status: 'error', port: null, error: 'first failure', updatedAt: 5555 });
        expect(notifyMock).toHaveBeenCalledTimes(1);
        expect(neteaseLocalService.getStatus()).toEqual({ failed: true, error: 'first failure', restarting: false });

        resetNeteaseLocalService();
        expect(neteaseLocalService.getStatus()).toEqual({ failed: false, error: null, restarting: false });

        noteNeteaseBackendStatus({ status: 'error', port: null, error: 'first failure', updatedAt: 5555 });
        expect(notifyMock).toHaveBeenCalledTimes(2);
    });
});
