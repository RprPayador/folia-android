const crypto = require('node:crypto');

// sources/spotify/main/session.cjs
// The signed-in Spotify account as it is kept between runs: its tokens, and what the app shows of it.

let kitMain;
try {
    kitMain = require('@folia/folium-source-kit/main');
} catch {
    kitMain = require('../../../packages/folium-source-kit/src/main/index.ts');
}
const { createEncryptedSessionRepository } = kitMain;

const SESSION_KEY = 'SPOTIFY_SESSION_V1';

const isCredentials = value => Boolean(value && typeof value.access_token === 'string' && value.access_token
    && typeof value.refresh_token === 'string' && value.refresh_token && Number.isFinite(value.expires_at));
const isUser = value => Boolean(value && typeof value.id === 'string' && value.id && typeof value.nickname === 'string');
const isSpotifySession = value => Boolean(
    value && typeof value === 'object'
    && value.version === 1
    && isCredentials(value.credentials)
    && isUser(value.user),
);

// The renderer shows and stores the account id, so it only ever sees a digest of Spotify's own name for the account.
const publicAccountId = username => crypto.createHash('sha256').update(`folia-spotify:${username}`).digest('hex').slice(0, 24);

// Spotify credentials stay in the main process, encrypted with the OS keychain when it is available.
function createSpotifySessionRepository({ store, safeStorage, log = (...args) => console.log(...args), warn = (...args) => console.warn(...args) }) {
    const repo = createEncryptedSessionRepository({
        store,
        safeStorage,
        sessionKey: SESSION_KEY,
        logPrefix: '[Spotify]',
        validate: isSpotifySession,
        accountIdOf: session => session.user.id,
        normalize: ({ credentials, user }) => {
            if (!isCredentials(credentials) || !isUser(user)) throw new Error('Invalid Spotify session');
            return { version: 1, credentials: { ...credentials }, user: { ...user } };
        },
        log,
        warn,
        messages: {
            missing: '[Spotify] No stored sign-in',
            restored: '[Spotify] Stored sign-in restored',
            unreadableOnGet: '[Spotify] Stored sign-in cannot be read: OS encryption is unavailable',
            restoreSyntaxError: '[Spotify] Stored sign-in could not be restored: stored data is not readable',
            restoreFailed: '[Spotify] Stored sign-in could not be restored',
            unsealedWrite: '[Spotify] Sign-in is kept for this run only: OS encryption is unavailable',
            writeFailedKept: '[Spotify] Sign-in could not be stored; what is stored stays as it was',
            writeFailedRemovedOther: '[Spotify] Sign-in could not be stored; the one of another account stored before was removed',
        },
    });
    return {
        get: () => repo.get(),
        set: input => repo.set(input),
        // A renewed access token, or the account read again, replaces what is stored; without a
        // session there is nothing to replace.
        update({ credentials, user }) {
            if ((credentials && !isCredentials(credentials)) || (user && !isUser(user))) return;
            repo.update(existing => ({
                ...existing,
                ...(credentials ? { credentials: { ...credentials } } : {}),
                ...(user ? { user: { ...user } } : {}),
            }));
        },
        unreadable: () => repo.unreadable(),
        clear: options => repo.clear(options),
    };
}

module.exports = { createSpotifySessionRepository, publicAccountId, SESSION_KEY };
