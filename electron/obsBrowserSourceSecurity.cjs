'use strict';

const crypto = require('crypto');

// electron/obsBrowserSourceSecurity.cjs
// Security helpers for the local OBS browser source HTTP server: sanitized health payload,
// strict local/dev CORS resolution, and constant-time token comparison.

/** Returns only non-secret OBS browser source status fields for GET /obs/health. */
function buildObsBrowserSourceHealth({ enabled, port, clientCount }) {
    return {
        enabled: Boolean(enabled),
        port,
        clientCount: Number.isFinite(clientCount) ? clientCount : 0,
    };
}

/**
 * Resolves CORS headers for OBS HTTP responses.
 * Allows only the local OBS server origin and, in dev runtime, the configured dev server origin.
 */
function resolveObsCorsHeaders(origin, { port, isDevRuntime = false, devServerOrigin = null } = {}) {
    if (typeof origin !== 'string' || !origin.trim()) {
        return {};
    }
    const normalizedOrigin = origin.trim();
    const allowedOrigins = new Set([`http://127.0.0.1:${port}`]);
    if (isDevRuntime && typeof devServerOrigin === 'string' && devServerOrigin.trim()) {
        allowedOrigins.add(devServerOrigin.trim());
    }
    if (!allowedOrigins.has(normalizedOrigin)) {
        return {};
    }
    return {
        'Access-Control-Allow-Origin': normalizedOrigin,
        Vary: 'Origin',
    };
}

/** Compares two secret token strings in constant time without throwing on length mismatches. */
function timingSafeTokenEquals(candidate, expected) {
    if (typeof candidate !== 'string' || typeof expected !== 'string' || !candidate || !expected) {
        return false;
    }
    const candidateBuf = Buffer.from(candidate, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (candidateBuf.length !== expectedBuf.length) {
        return false;
    }
    return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

module.exports = {
    buildObsBrowserSourceHealth,
    resolveObsCorsHeaders,
    timingSafeTokenEquals,
};
