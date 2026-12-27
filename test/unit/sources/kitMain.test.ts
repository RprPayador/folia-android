import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
    assertEncryptionAvailable,
    createEncryptedSessionRepository,
    encryptionAvailable,
    sealAsSafeStorage,
    type SafeStorageLike,
    type SessionStoreLike,
} from '@folia/folium-source-kit/main';

// test/unit/sources/kitMain.test.ts
// 验证 @folia/folium-source-kit/main 中的加密会话仓库、系统加密校验与 sealAsSafeStorage，
// 并核对 bodian / spotify / qishui 三个音源会话仓库在关键异常场景下的行为一致性。

const requireHere = createRequire(import.meta.url);
const bodianSession = requireHere('../../../sources/bodian/main/session.cjs') as {
    createSessionRepository: (deps: Record<string, unknown>) => any;
    SESSION_KEY: string;
};
const spotifySession = requireHere('../../../sources/spotify/main/session.cjs') as {
    createSpotifySessionRepository: (deps: Record<string, unknown>) => any;
    SESSION_KEY: string;
};
const qishuiSession = requireHere('../../../sources/qishui/main/session.cjs') as {
    createSessionRepository: (deps: Record<string, unknown>) => any;
    SESSION_KEY: string;
};

interface DemoSession {
    version: number;
    uid: string;
    token: string;
}

const createStore = (): SessionStoreLike & { map: Map<string, unknown> } => {
    const map = new Map<string, unknown>();
    return {
        map,
        get: (key: string) => map.get(key),
        set: (key: string, value: unknown) => { map.set(key, value); },
        delete: (key: string) => { map.delete(key); },
    };
};

const createCipher = (): SafeStorageLike => ({
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (text: string) => Buffer.from(Buffer.from(text, 'utf8').map(byte => byte ^ 0xa5)),
    decryptString: (data: Buffer) => Buffer.from(data.map(byte => byte ^ 0xa5)).toString('utf8'),
});

const isDemoSession = (value: unknown): value is DemoSession => Boolean(
    value && typeof value === 'object'
    && (value as DemoSession).version === 1
    && typeof (value as DemoSession).uid === 'string'
    && typeof (value as DemoSession).token === 'string',
);

describe('@folia/folium-source-kit/main osEncryption & sealAsSafeStorage', () => {
    it('accepts available encryption and rejects unavailable or Linux basic_text backends', () => {
        const cipher = createCipher();
        expect(encryptionAvailable(cipher)).toBe(true);
        expect(encryptionAvailable(cipher, 'linux')).toBe(true);
        expect(() => assertEncryptionAvailable(cipher, 'linux')).not.toThrow();

        expect(encryptionAvailable(null)).toBe(false);
        expect(() => assertEncryptionAvailable(null)).toThrow('Electron safeStorage is unavailable');

        expect(encryptionAvailable({ ...cipher, isEncryptionAvailable: () => false })).toBe(false);
        expect(() => assertEncryptionAvailable({ ...cipher, isEncryptionAvailable: () => false }))
            .toThrow('Electron safeStorage encryption is unavailable');

        const basicText = { ...cipher, getSelectedStorageBackend: () => 'basic_text' };
        expect(encryptionAvailable(basicText, 'linux')).toBe(false);
        expect(encryptionAvailable(basicText)).toBe(false);
        expect(() => assertEncryptionAvailable(basicText, 'linux'))
            .toThrow('Electron safeStorage selected the unencrypted basic_text backend');
        expect(encryptionAvailable(basicText, 'darwin')).toBe(true);
    });

    it('adapts SealLike into SafeStorageLike', () => {
        const seal = {
            available: () => true,
            seal: (plain: string) => Buffer.from(`sealed:${plain}`, 'utf8').toString('base64'),
            open: (sealed: string) => Buffer.from(sealed, 'base64').toString('utf8').replace(/^sealed:/, ''),
        };
        const adapted = sealAsSafeStorage(seal);
        expect(adapted.isEncryptionAvailable()).toBe(true);
        const encrypted = adapted.encryptString('hello');
        expect(Buffer.isBuffer(encrypted)).toBe(true);
        expect(adapted.decryptString(encrypted)).toBe('hello');
    });
});

describe('createEncryptedSessionRepository', () => {
    const SESSION_KEY = 'DEMO_SESSION_V1';
    const accountA: DemoSession = { version: 1, uid: 'acc-1', token: 'secret-token-a' };
    const accountB: DemoSession = { version: 1, uid: 'acc-2', token: 'secret-token-b' };

    it('preserves unread ciphertext on non-signOut clear() and removes it on explicit clear({ signOut: true })', () => {
        const store = createStore();
        const cipher = createCipher();
        const seed = createEncryptedSessionRepository({
            store,
            safeStorage: cipher,
            sessionKey: SESSION_KEY,
            logPrefix: '[Demo]',
            validate: isDemoSession,
            accountIdOf: session => session.uid,
            warn: vi.fn(),
        });
        seed.set(accountA);
        const savedCiphertext = store.get(SESSION_KEY);
        expect(typeof savedCiphertext).toBe('string');

        const warn = vi.fn();
        const unavailableRepo = createEncryptedSessionRepository({
            store,
            safeStorage: { ...cipher, isEncryptionAvailable: () => false },
            sessionKey: SESSION_KEY,
            logPrefix: '[Demo]',
            validate: isDemoSession,
            accountIdOf: session => session.uid,
            warn,
        });

        expect(unavailableRepo.get()).toBeNull();
        expect(unavailableRepo.unreadable()).toBe(true);

        // 非显式登出清理：保留未读密文，待后续加密恢复后可还原。
        unavailableRepo.clear();
        expect(store.get(SESSION_KEY)).toBe(savedCiphertext);
        expect(unavailableRepo.unreadable()).toBe(true);

        // 显式登出清理：删除已存密文并重置未读状态。
        unavailableRepo.clear({ signOut: true });
        expect(store.get(SESSION_KEY)).toBeUndefined();
        expect(unavailableRepo.unreadable()).toBe(false);
    });

    it('keeps stored ciphertext on transient same-account write failure and removes it on cross-account write failure', () => {
        const store = createStore();
        const cipher = createCipher();
        createEncryptedSessionRepository({
            store,
            safeStorage: cipher,
            sessionKey: SESSION_KEY,
            logPrefix: '[Demo]',
            validate: isDemoSession,
            accountIdOf: session => session.uid,
            warn: vi.fn(),
        }).set(accountA);
        const original = store.get(SESSION_KEY);

        const lockError = Object.assign(new Error('file locked'), { code: 'EPERM' });
        const lockedStore: SessionStoreLike = {
            get: key => store.get(key),
            set: () => { throw lockError; },
            delete: key => { store.delete(key); },
        };

        const sameWarn = vi.fn();
        createEncryptedSessionRepository({
            store: lockedStore,
            safeStorage: cipher,
            sessionKey: SESSION_KEY,
            logPrefix: '[Demo]',
            validate: isDemoSession,
            accountIdOf: session => session.uid,
            warn: sameWarn,
        }).set({ ...accountA, token: 'secret-token-a2' });
        expect(store.get(SESSION_KEY)).toBe(original);
        expect(sameWarn).toHaveBeenLastCalledWith(
            '[Demo] Session could not be stored; what is stored stays as it was',
            lockError,
        );

        const switchWarn = vi.fn();
        createEncryptedSessionRepository({
            store: lockedStore,
            safeStorage: cipher,
            sessionKey: SESSION_KEY,
            logPrefix: '[Demo]',
            validate: isDemoSession,
            accountIdOf: session => session.uid,
            warn: switchWarn,
        }).set(accountB);
        expect(store.get(SESSION_KEY)).toBeUndefined();
        expect(switchWarn).toHaveBeenLastCalledWith(
            '[Demo] Session could not be stored; the one of another account stored before was removed',
            lockError,
        );
    });

    it('sanitizes SyntaxError during JSON.parse so decrypted credentials never enter logs', () => {
        const store = createStore();
        const cipher = createCipher();
        store.set(SESSION_KEY, cipher.encryptString('{"token":"top-secret-plaintext"').toString('base64'));

        const warn = vi.fn();
        const repo = createEncryptedSessionRepository({
            store,
            safeStorage: cipher,
            sessionKey: SESSION_KEY,
            logPrefix: '[Demo]',
            validate: isDemoSession,
            accountIdOf: session => session.uid,
            warn,
        });
        expect(repo.get()).toBeNull();
        expect(warn).toHaveBeenCalledOnce();
        expect(warn.mock.calls[0]).toHaveLength(1);
        expect(warn.mock.calls[0].map(String).join(' ')).not.toContain('top-secret-plaintext');
    });
});

describe('bodian / spotify / qishui session repositories share consistent safety semantics', () => {
    it('protects unread ciphertext on clear() and removes it on clear({ signOut: true }) across spotify and qishui', () => {
        const cipher = createCipher();

        // Spotify
        const spotifyStore = createStore();
        spotifySession.createSpotifySessionRepository({ store: spotifyStore, safeStorage: cipher, log: vi.fn(), warn: vi.fn() }).set({
            credentials: { access_token: 'sp-access', refresh_token: 'sp-refresh', expires_at: 2_000_000 },
            user: { id: 'sp-user-1', nickname: 'Listener', avatarUrl: '', premium: true },
        });
        const spotifySealed = spotifyStore.get(spotifySession.SESSION_KEY);
        const spotifyLocked = spotifySession.createSpotifySessionRepository({
            store: spotifyStore,
            safeStorage: { ...cipher, isEncryptionAvailable: () => false },
            log: vi.fn(),
            warn: vi.fn(),
        });
        expect(spotifyLocked.unreadable()).toBe(true);
        spotifyLocked.clear();
        expect(spotifyStore.get(spotifySession.SESSION_KEY)).toBe(spotifySealed);
        spotifyLocked.clear({ signOut: true });
        expect(spotifyStore.get(spotifySession.SESSION_KEY)).toBeUndefined();

        // Qishui
        const qishuiStore = createStore();
        const qishuiAccount = {
            userId: 'qs-user-1',
            user: { id: 'qs-user-1', nickname: 'Listener' },
            ticket: 'qs-secret-ticket',
            guardKey: 'k',
            guardCert: 'c',
            guardTsSign: 's',
            accessCode: 'a',
            expiresAt: Date.now() + 60_000,
        };
        qishuiSession.createSessionRepository({ store: qishuiStore, safeStorage: cipher, warn: vi.fn() }).set(qishuiAccount);
        const qishuiSealed = qishuiStore.get(qishuiSession.SESSION_KEY);
        const qishuiLocked = qishuiSession.createSessionRepository({
            store: qishuiStore,
            safeStorage: { ...cipher, isEncryptionAvailable: () => false },
            warn: vi.fn(),
        });
        expect(qishuiLocked.unreadable()).toBe(true);
        qishuiLocked.clear();
        expect(qishuiStore.get(qishuiSession.SESSION_KEY)).toBe(qishuiSealed);
        qishuiLocked.clear({ signOut: true });
        expect(qishuiStore.get(qishuiSession.SESSION_KEY)).toBeUndefined();
    });

    it('handles transient write failures in qishui without deleting same-account ciphertext or misreporting unavailable encryption', () => {
        const store = createStore();
        const cipher = createCipher();
        const baseAccount = {
            userId: 'qs-user-1',
            user: { id: 'qs-user-1', nickname: 'Listener' },
            ticket: 'qs-secret-ticket',
            guardKey: 'k',
            guardCert: 'c',
            guardTsSign: 's',
            accessCode: 'a',
            expiresAt: Date.now() + 60_000,
        };
        qishuiSession.createSessionRepository({ store, safeStorage: cipher, warn: vi.fn() }).set(baseAccount);
        const original = store.get(qishuiSession.SESSION_KEY);
        const locked: SessionStoreLike = {
            get: key => store.get(key),
            set: () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); },
            delete: key => { store.delete(key); },
        };
        const warn = vi.fn();
        qishuiSession.createSessionRepository({ store: locked, safeStorage: cipher, warn }).set({ ...baseAccount, ticket: 'qs-ticket-2' });
        expect(store.get(qishuiSession.SESSION_KEY)).toBe(original);
        expect(warn.mock.calls[0][0]).not.toContain('OS encryption is unavailable');

        qishuiSession.createSessionRepository({ store: locked, safeStorage: cipher, warn }).set({ ...baseAccount, userId: 'qs-user-2' });
        expect(store.get(qishuiSession.SESSION_KEY)).toBeUndefined();
    });

    it('sanitizes SyntaxError logs in bodian and spotify repositories', () => {
        const cipher = createCipher();

        const bodianStore = createStore();
        bodianStore.set(bodianSession.SESSION_KEY, cipher.encryptString('{"token":"bodian-secret-token"').toString('base64'));
        const bodianWarn = vi.fn();
        expect(bodianSession.createSessionRepository({ store: bodianStore, safeStorage: cipher, warn: bodianWarn }).get()).toBeNull();
        expect(bodianWarn).toHaveBeenCalledOnce();
        expect(bodianWarn.mock.calls[0].map(String).join(' ')).not.toContain('bodian-secret-token');

        const spotifyStore = createStore();
        spotifyStore.set(spotifySession.SESSION_KEY, cipher.encryptString('{"refresh_token":"spotify-secret-token"').toString('base64'));
        const spotifyWarn = vi.fn();
        expect(spotifySession.createSpotifySessionRepository({ store: spotifyStore, safeStorage: cipher, log: vi.fn(), warn: spotifyWarn }).get()).toBeNull();
        expect(spotifyWarn).toHaveBeenCalledOnce();
        expect(spotifyWarn.mock.calls[0].map(String).join(' ')).not.toContain('spotify-secret-token');
    });
});
