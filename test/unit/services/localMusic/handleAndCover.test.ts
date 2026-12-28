import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    bumpRemovedRootGeneration,
    clearLostRoot,
    findImportedRootForHandle,
    getRemovedRootGeneration,
    isLostRoot,
    markRootLost,
    querySavedHandlePermission,
} from '@/services/localMusic/handleAndCover';
import { getDirHandles } from '@/services/db';
import { asDirHandle, FakeDirectoryHandle } from './fixtures';

// Direct isolated unit tests for localMusic/handleAndCover dead-handle timeout recovery and generation tracking.

vi.mock('@/services/db', () => ({
    deleteDirHandle: vi.fn(),
    deleteLocalLibrarySnapshot: vi.fn(),
    getDirHandles: vi.fn(),
    getLocalLibrarySnapshot: vi.fn(),
    getLocalSongs: vi.fn(),
    saveLocalSong: vi.fn(),
}));

const mockedGetDirHandles = vi.mocked(getDirHandles);

describe('localMusic/handleAndCover', () => {
    const touchedRoots = new Set<string>();

    const trackRoot = (name: string): string => {
        touchedRoots.add(name);
        return name;
    };

    beforeEach(() => {
        vi.useFakeTimers();
        mockedGetDirHandles.mockReset();
    });

    afterEach(() => {
        for (const root of touchedRoots) {
            clearLostRoot(root);
        }
        touchedRoots.clear();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe('querySavedHandlePermission', () => {
        it('returns dead after 3000ms timeout, marks root lost, and recovers if the slow handle answers late', async () => {
            const rootName = trackRoot('SlowRoot');
            let resolvePermission: ((state: PermissionState) => void) | undefined;
            const slowHandle = {
                kind: 'directory' as const,
                name: rootName,
                queryPermission: vi.fn(() => new Promise<PermissionState>((resolve) => {
                    resolvePermission = resolve;
                })),
            } as unknown as FileSystemDirectoryHandle;

            const permissionPromise = querySavedHandlePermission(slowHandle, rootName);

            await vi.advanceTimersByTimeAsync(2999);
            expect(isLostRoot(rootName)).toBe(false);

            await vi.advanceTimersByTimeAsync(1);
            await expect(permissionPromise).resolves.toBe('dead');
            expect(isLostRoot(rootName)).toBe(true);

            // Already-lost root fails fast without re-invoking queryPermission.
            await expect(querySavedHandlePermission(slowHandle, rootName)).resolves.toBe('dead');
            expect((slowHandle as unknown as { queryPermission: ReturnType<typeof vi.fn>; }).queryPermission).toHaveBeenCalledTimes(1);

            // Late settlement clears the lost marker so the root is usable again.
            resolvePermission?.('granted');
            await Promise.resolve();
            expect(isLostRoot(rootName)).toBe(false);
        });

        it('returns dead and marks root lost when queryPermission throws', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const rootName = trackRoot('BrokenPermRoot');
            const brokenHandle = {
                kind: 'directory' as const,
                name: rootName,
                queryPermission: vi.fn().mockRejectedValue(new Error('handle invalidated')),
            } as unknown as FileSystemDirectoryHandle;

            await expect(querySavedHandlePermission(brokenHandle, rootName)).resolves.toBe('dead');
            expect(isLostRoot(rootName)).toBe(true);
            expect(warnSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('removed root generation counter', () => {
        it('monotonically increments per root name and isolates distinct roots', () => {
            const rootA = 'GenRootA';
            const rootB = 'GenRootB';

            expect(getRemovedRootGeneration(rootA)).toBeUndefined();
            expect(getRemovedRootGeneration(rootB)).toBeUndefined();

            expect(bumpRemovedRootGeneration(rootA)).toBe(1);
            expect(bumpRemovedRootGeneration(rootA)).toBe(2);
            expect(getRemovedRootGeneration(rootA)).toBe(2);

            expect(bumpRemovedRootGeneration(rootB)).toBe(1);
            expect(getRemovedRootGeneration(rootB)).toBe(1);
            expect(getRemovedRootGeneration(rootA)).toBe(2);
        });
    });

    describe('findImportedRootForHandle', () => {
        it('isolates a hanging saved handle at 3000ms without blocking a healthy handle match', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const deadRoot = trackRoot('HangingRoot');
            const healthyRoot = trackRoot('HealthyRoot');
            const skippedRoot = trackRoot('AlreadyLostRoot');
            markRootLost(skippedRoot);

            const hangingHandle = asDirHandle(new FakeDirectoryHandle(deadRoot, [], 'dead-token'));
            const healthyHandle = asDirHandle(new FakeDirectoryHandle(healthyRoot, [], 'healthy-token'));
            const skippedHandle = asDirHandle(new FakeDirectoryHandle(skippedRoot, [], 'skipped-token'));

            mockedGetDirHandles.mockResolvedValue({
                [deadRoot]: hangingHandle,
                [healthyRoot]: healthyHandle,
                [skippedRoot]: skippedHandle,
            });

            const pickedHandle = {
                kind: 'directory' as const,
                name: 'Picked',
                isSameEntry: vi.fn((other: FileSystemHandle) => {
                    if (other === hangingHandle) {
                        return new Promise<boolean>(() => {});
                    }
                    return Promise.resolve(other === healthyHandle);
                }),
            } as unknown as FileSystemDirectoryHandle;

            const matchPromise = findImportedRootForHandle(pickedHandle);
            await vi.advanceTimersByTimeAsync(3000);

            await expect(matchPromise).resolves.toBe(healthyRoot);
            expect(isLostRoot(deadRoot)).toBe(true);
            expect(isLostRoot(healthyRoot)).toBe(false);
            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect((pickedHandle as unknown as { isSameEntry: ReturnType<typeof vi.fn>; }).isSameEntry).toHaveBeenCalledTimes(2);
        });
    });
});
