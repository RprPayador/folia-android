// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/localFolderAccess/localFolderAccessCheck.test.ts
// The one-time check at the end of the start sequence: owed only when an imported folder cannot be reached,
// and never run again once it found nothing or its page was closed.

const mocks = vi.hoisted(() => ({
    probeLocalRootAccess: vi.fn(),
    reauthorizeLocalRoot: vi.fn(),
    getLocalLibraryAvailability: vi.fn(() => ({ supported: true, reason: null, mode: 'desktop' as 'desktop' | 'android-saf' })),
}));

vi.mock('@/services/localMusicService', () => ({
    probeLocalRootAccess: mocks.probeLocalRootAccess,
    reauthorizeLocalRoot: mocks.reauthorizeLocalRoot,
}));
vi.mock('@/services/localLibraryAvailability', () => ({
    getLocalLibraryAvailability: mocks.getLocalLibraryAvailability,
}));

const CHECKED_KEY = 'folia_local_folder_access_checked';

// A fresh module per test: the check runs once per run.
const loadModule = async () => {
    vi.resetModules();
    return await import('@/components/local-folder-access/localFolderAccessCheck');
};

describe('local folder access check', () => {
    beforeEach(() => {
        localStorage.clear();
        mocks.probeLocalRootAccess.mockReset();
        mocks.reauthorizeLocalRoot.mockReset();
        mocks.getLocalLibraryAvailability.mockReset();
        mocks.getLocalLibraryAvailability.mockReturnValue({ supported: true, reason: null, mode: 'desktop' });
        vi.spyOn(console, 'info').mockImplementation(() => { });
    });

    it('owes the page only for the roots that cannot be reached', async () => {
        mocks.probeLocalRootAccess.mockResolvedValue([
            { rootFolderName: 'Music', songCount: 3, access: 'ok' },
            { rootFolderName: 'Radio', songCount: 2, access: 'dead' },
            { rootFolderName: 'New', songCount: 19, access: 'missing' },
        ]);
        const check = await loadModule();
        await check.loadLocalFolderAccessCheck();

        const state = check.useLocalFolderAccessStore.getState();
        expect(state.status).toBe('owed');
        expect(state.rows.map(row => row.rootFolderName)).toEqual(['Radio', 'New']);
        expect(localStorage.getItem(CHECKED_KEY)).toBeNull();
    });

    it('marks the install checked when every folder is reachable', async () => {
        mocks.probeLocalRootAccess.mockResolvedValue([{ rootFolderName: 'Music', songCount: 3, access: 'ok' }]);
        const check = await loadModule();
        await check.loadLocalFolderAccessCheck();

        expect(check.useLocalFolderAccessStore.getState().status).toBe('none');
        expect(localStorage.getItem(CHECKED_KEY)).toBe('true');
    });

    it('does not look again once checked, and closing the page marks it checked', async () => {
        mocks.probeLocalRootAccess.mockResolvedValue([{ rootFolderName: 'Radio', songCount: 2, access: 'dead' }]);
        let check = await loadModule();
        await check.loadLocalFolderAccessCheck();
        check.openLocalFolderAccessPrompt();
        check.closeLocalFolderAccessPrompt();
        expect(check.useLocalFolderAccessStore.getState()).toMatchObject({ status: 'none', isOpen: false });

        check = await loadModule();
        await check.loadLocalFolderAccessCheck();
        expect(mocks.probeLocalRootAccess).toHaveBeenCalledTimes(1);
        expect(check.useLocalFolderAccessStore.getState().status).toBe('none');
    });

    it('records what picking a folder again came to', async () => {
        mocks.probeLocalRootAccess.mockResolvedValue([
            { rootFolderName: 'Radio', songCount: 2, access: 'dead' },
            { rootFolderName: 'New', songCount: 19, access: 'missing' },
        ]);
        mocks.reauthorizeLocalRoot.mockImplementation(async (root: string) => (root === 'Radio' ? 'restored' : 'mismatch'));
        const check = await loadModule();
        await check.loadLocalFolderAccessCheck();
        await check.reauthorizeFolder('Radio');
        await check.reauthorizeFolder('New');

        expect(check.useLocalFolderAccessStore.getState().rows.map(row => row.result)).toEqual(['restored', 'mismatch']);
    });

    it('keeps probing on Android SAF launches even after earlier healthy launches or closing the prompt', async () => {
        mocks.getLocalLibraryAvailability.mockReturnValue({ supported: true, reason: null, mode: 'android-saf' });
        mocks.probeLocalRootAccess.mockResolvedValueOnce([]);

        let check = await loadModule();
        await check.loadLocalFolderAccessCheck();
        expect(check.useLocalFolderAccessStore.getState().status).toBe('none');
        expect(localStorage.getItem(CHECKED_KEY)).toBeNull();

        // Simulate a later launch where a previously imported SAF folder lost OS permission,
        // even if the desktop checked flag happened to be stored.
        localStorage.setItem(CHECKED_KEY, 'true');
        mocks.probeLocalRootAccess.mockResolvedValueOnce([{ rootFolderName: 'Music', songCount: 12, access: 'dead' }]);
        check = await loadModule();
        await check.loadLocalFolderAccessCheck();
        expect(check.useLocalFolderAccessStore.getState()).toMatchObject({
            status: 'owed',
            rows: [{ rootFolderName: 'Music', songCount: 12, result: null }],
        });

        check.openLocalFolderAccessPrompt();
        check.closeLocalFolderAccessPrompt();
        expect(check.useLocalFolderAccessStore.getState()).toMatchObject({ status: 'none', isOpen: false });

        // Next Android launch still probes and detects the revoked root.
        mocks.probeLocalRootAccess.mockResolvedValueOnce([{ rootFolderName: 'Music', songCount: 12, access: 'dead' }]);
        check = await loadModule();
        await check.loadLocalFolderAccessCheck();
        expect(check.useLocalFolderAccessStore.getState().status).toBe('owed');
    });

    it('opens the recovery prompt on demand via promptLocalFolderAccessRecovery', async () => {
        mocks.getLocalLibraryAvailability.mockReturnValue({ supported: true, reason: null, mode: 'android-saf' });
        mocks.probeLocalRootAccess.mockResolvedValueOnce([{ rootFolderName: 'Music', songCount: 5, access: 'dead' }]);

        const check = await loadModule();
        const opened = await check.promptLocalFolderAccessRecovery('Music');
        expect(opened).toBe(true);
        expect(check.useLocalFolderAccessStore.getState()).toMatchObject({
            status: 'owed',
            isOpen: true,
            rows: [{ rootFolderName: 'Music', songCount: 5, result: null }],
        });
    });
});
