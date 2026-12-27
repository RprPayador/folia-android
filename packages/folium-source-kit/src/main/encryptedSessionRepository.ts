import { encryptionAvailable, type SafeStorageLike } from './osEncryption.ts';

// packages/folium-source-kit/src/main/encryptedSessionRepository.ts
// 音源主进程共用的加密会话仓库工厂，统一三项安全与诊断语义：
// 1. 系统加密暂不可用时将已存密文标记为 unread 并保留在磁盘，仅显式 signOut 或无未读密文时 clear() 才删除；
// 2. 分离系统加密不可用与磁盘瞬时写入异常：写入失败时同账号保留原密文，切换不同账号时尝试删除旧密文；
// 3. 反序列化解密文本时单独拦截 SyntaxError，仅输出脱敏固定文案，阻止明文凭据片段落盘。

export interface SessionStoreLike {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
    delete(key: string): void;
}

export interface EncryptedSessionDeviceIdConfig {
    key: string;
    isValid: (value: unknown) => value is string;
    generate: () => string;
}

export interface EncryptedSessionMessages {
    missing?: string;
    restored?: string;
    unreadableOnGet?: string;
    restoreSyntaxError?: string;
    restoreFailed?: string;
    unsealedWrite?: string;
    writeFailedKept?: string;
    writeFailedRemovedOther?: string;
}

export interface EncryptedSessionRepositoryOptions<TSession, TInput = TSession> {
    store: SessionStoreLike;
    safeStorage?: Partial<SafeStorageLike> | null;
    sessionKey: string;
    logPrefix: string;
    validate: (value: unknown) => value is TSession;
    accountIdOf: (session: TSession) => string;
    normalize?: (input: TInput) => TSession;
    warn?: (...args: unknown[]) => void;
    log?: (...args: unknown[]) => void;
    messages?: EncryptedSessionMessages;
    deviceId?: EncryptedSessionDeviceIdConfig;
}

export interface EncryptedSessionRepository<TSession, TInput = TSession> {
    readonly deviceId?: string;
    readonly revision: number;
    get(): TSession | null;
    set(input: TInput): void;
    update(updater: (current: TSession) => TSession | null | undefined): void;
    clear(options?: { signOut?: boolean }): void;
    unreadable(): boolean;
}

/** 创建统一的加密会话仓库，可选托管持久化 deviceId。 */
export function createEncryptedSessionRepository<TSession, TInput = TSession>(
    options: EncryptedSessionRepositoryOptions<TSession, TInput>,
): EncryptedSessionRepository<TSession, TInput> {
    const {
        store,
        safeStorage,
        sessionKey,
        logPrefix,
        validate,
        accountIdOf,
        normalize,
        warn = console.warn,
        log,
        messages = {},
        deviceId: deviceIdConfig,
    } = options;

    let loaded = false;
    let current: TSession | null = null;
    let revision = 0;
    let unread = false;
    let toldUnsealed = false;

    const msgUnreadableOnGet = messages.unreadableOnGet ?? `${logPrefix} Stored session cannot be read: OS encryption is unavailable`;
    const msgRestoreSyntaxError = messages.restoreSyntaxError ?? `${logPrefix} Encrypted session could not be restored: stored data is not readable`;
    const msgRestoreFailed = messages.restoreFailed ?? `${logPrefix} Encrypted session could not be restored`;
    const msgUnsealedWrite = messages.unsealedWrite ?? `${logPrefix} Session is available for this run only; OS encryption is unavailable`;
    const msgWriteFailedKept = messages.writeFailedKept ?? `${logPrefix} Session could not be stored; what is stored stays as it was`;
    const msgWriteFailedRemovedOther = messages.writeFailedRemovedOther ?? `${logPrefix} Session could not be stored; the one of another account stored before was removed`;

    let resolvedDeviceId: string | undefined;
    if (deviceIdConfig) {
        const storedDeviceId = store.get(deviceIdConfig.key);
        if (deviceIdConfig.isValid(storedDeviceId)) {
            resolvedDeviceId = storedDeviceId;
        } else {
            resolvedDeviceId = deviceIdConfig.generate();
            store.set(deviceIdConfig.key, resolvedDeviceId);
        }
    }

    const canEncrypt = (): boolean => encryptionAvailable(safeStorage);

    const persist = (replaced: TSession | null): void => {
        if (!canEncrypt() || !safeStorage?.encryptString) {
            store.delete(sessionKey);
            unread = false;
            if (!toldUnsealed) warn(msgUnsealedWrite);
            toldUnsealed = true;
            return;
        }
        try {
            store.set(sessionKey, safeStorage.encryptString(JSON.stringify(current)).toString('base64'));
            unread = false;
        } catch (error) {
            let removed = false;
            if (replaced && current && accountIdOf(replaced) !== accountIdOf(current)) {
                try {
                    store.delete(sessionKey);
                    removed = true;
                } catch {
                    // 磁盘同样被锁定时保留原状，由下方告警说明。
                }
            }
            warn(removed ? msgWriteFailedRemovedOther : msgWriteFailedKept, error);
        }
    };

    const repo: EncryptedSessionRepository<TSession, TInput> = {
        ...(deviceIdConfig ? { deviceId: resolvedDeviceId } : {}),
        get revision(): number {
            return revision;
        },
        get(): TSession | null {
            if (loaded) return current;
            loaded = true;
            let loggedFailure = false;
            try {
                const sealed = store.get(sessionKey);
                if (typeof sealed !== 'string') {
                    if (messages.missing && log) log(messages.missing);
                    return null;
                }
                if (!canEncrypt() || !safeStorage?.decryptString) {
                    unread = true;
                    warn(msgUnreadableOnGet);
                    return null;
                }
                const parsed: unknown = JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64')));
                if (validate(parsed)) current = parsed;
            } catch (error) {
                loggedFailure = true;
                // JSON.parse 的 SyntaxError 会引用解密后的原文片段，只输出固定脱敏文案，不传 error 本体。
                if (error instanceof SyntaxError) warn(msgRestoreSyntaxError);
                else warn(msgRestoreFailed, error);
            }
            if (current) {
                if (messages.restored && log) log(messages.restored);
            } else if (!loggedFailure) {
                warn(msgRestoreFailed);
            }
            return current;
        },
        set(input: TInput): void {
            const next = normalize ? normalize(input) : (input as unknown as TSession);
            const replaced = canEncrypt() ? this.get() : null;
            loaded = true;
            current = next;
            revision += 1;
            persist(replaced);
        },
        update(updater: (existing: TSession) => TSession | null | undefined): void {
            const existing = this.get();
            if (!existing) return;
            const next = updater(existing);
            if (!next) return;
            current = next;
            revision += 1;
            persist(null);
        },
        clear({ signOut = false }: { signOut?: boolean } = {}): void {
            const kept = !signOut && this.unreadable();
            loaded = true;
            current = null;
            revision += 1;
            if (kept) return;
            store.delete(sessionKey);
            unread = false;
        },
        unreadable(): boolean {
            return !this.get() && unread;
        },
    };

    return repo;
}
