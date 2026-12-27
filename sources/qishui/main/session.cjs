const { createQishuiDeviceId, isQishuiDeviceId, isAccountId } = require('qishui-music-api');

// sources/qishui/main/session.cjs
// Stores only accounts explicitly authorized in Folia; never imports another application's files.
// Account IDs are opaque strings; unlike track IDs they are not necessarily decimal numbers.

let kitMain;
try {
    kitMain = require('@folia/folium-source-kit/main');
} catch {
    kitMain = require('../../../packages/folium-source-kit/src/main/index.ts');
}
const { createEncryptedSessionRepository } = kitMain;

const SESSION_KEY = 'QISHUI_SESSION_V1';
const DEVICE_KEY = 'QISHUI_DEVICE_ID';

const isQishuiSession = value => Boolean(
    value && typeof value === 'object'
    && value.version === 1
    && isAccountId(value.userId)
    && value.ticket && value.guardKey && value.guardCert && value.guardTsSign
    && value.accessCode && Number.isFinite(value.expiresAt),
);

function createSessionRepository({ store, safeStorage, warn = console.warn }) {
    return createEncryptedSessionRepository({
        store,
        safeStorage,
        sessionKey: SESSION_KEY,
        logPrefix: '[Qishui]',
        validate: isQishuiSession,
        accountIdOf: session => String(session.userId),
        normalize: value => ({ ...value, version: 1 }),
        warn,
        deviceId: {
            key: DEVICE_KEY,
            isValid: isQishuiDeviceId,
            generate: createQishuiDeviceId,
        },
        messages: {
            unreadableOnGet: '[Qishui] Stored account cannot be read: OS encryption is unavailable',
            restoreSyntaxError: '[Qishui] Account could not be restored: the saved account is not readable',
            restoreFailed: '[Qishui] Account could not be restored',
            unsealedWrite: '[Qishui] Account kept in memory for this run; OS encryption is unavailable',
            writeFailedKept: '[Qishui] Account could not be stored; what is stored stays as it was',
            writeFailedRemovedOther: '[Qishui] Account could not be stored; the one of another account stored before was removed',
        },
    });
}

module.exports = { createSessionRepository, SESSION_KEY, DEVICE_KEY, isAccountId };
