const crypto = require('node:crypto');

// sources/bodian/main/session.cjs

let kitMain;
try {
    kitMain = require('@folia/folium-source-kit/main');
} catch {
    kitMain = require('../../../packages/folium-source-kit/src/main/index.ts');
}
const { createEncryptedSessionRepository } = kitMain;

const SESSION_KEY = 'BODIAN_SESSION_V2';
const DEVICE_KEY = 'BODIAN_DEVICE_ID';

const isBodianSession = value => Boolean(
    value && typeof value === 'object'
    && value.version === 2
    && typeof value.uid === 'string' && /^[1-9]\d{0,19}$/.test(value.uid)
    && value.user?.id === value.uid
    && typeof value.token === 'string' && value.token,
);

// Credentials are loaded lazily, after Electron's OS encryption service becomes available.
function createSessionRepository({ store, safeStorage, warn = console.warn }) {
    return createEncryptedSessionRepository({
        store,
        safeStorage,
        sessionKey: SESSION_KEY,
        logPrefix: '[BodianSession]',
        validate: isBodianSession,
        accountIdOf: session => session.uid,
        normalize: value => ({ version: 2, uid: String(value.uid), token: value.token, user: value.user }),
        warn,
        deviceId: {
            key: DEVICE_KEY,
            isValid: value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value),
            generate: () => crypto.randomBytes(16).toString('hex'),
        },
        messages: {
            unreadableOnGet: '[BodianSession] Stored session cannot be read: OS encryption is unavailable',
            restoreSyntaxError: '[BodianSession] Encrypted session could not be restored: stored data is not readable',
            restoreFailed: '[BodianSession] Encrypted session could not be restored',
            unsealedWrite: '[BodianSession] Login is available for this run only; OS encryption is unavailable',
            writeFailedKept: '[BodianSession] Login could not be stored; what is stored stays as it was',
            writeFailedRemovedOther: '[BodianSession] Login could not be stored; the one of another account stored before was removed',
        },
    });
}

module.exports = { createSessionRepository, SESSION_KEY, DEVICE_KEY };
