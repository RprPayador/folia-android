'use strict';

const crypto = require('crypto');
const path = require('path');

// electron/obsBrowserSourceSecurity.cjs
// Security helpers for the local OBS browser source HTTP server: sanitized health payload,
// strict local/dev CORS resolution, constant-time token comparison, and strict static path boundary checks.

/**
 * Returns only non-secret OBS browser source status fields for GET /obs/health.
 * @param {{ enabled: unknown, port: number, clientCount: unknown }} state
 * @returns {{ enabled: boolean, port: number, clientCount: number }}
 */
function buildObsBrowserSourceHealth({ enabled, port, clientCount }) {
    return {
        enabled: Boolean(enabled),
        port,
        clientCount: typeof clientCount === 'number' && Number.isFinite(clientCount) ? clientCount : 0,
    };
}

/**
 * Resolves CORS headers for OBS HTTP responses.
 * Allows only the local OBS server origin and, in dev runtime, the configured dev server origin.
 * @param {unknown} origin
 * @param {{ port?: number, isDevRuntime?: boolean, devServerOrigin?: string | null }} [options]
 * @returns {Record<string, string>}
 */
function resolveObsCorsHeaders(origin, { port, isDevRuntime = false, devServerOrigin = null } = {}) {
    if (typeof origin !== 'string' || !origin.trim()) {
        return {};
    }
    const normalizedOrigin = origin.trim();
    const allowedOrigins = new Set([`http://127.0.0.1:${port ?? ''}`]);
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

/**
 * Compares two secret token strings in constant time without throwing on length mismatches.
 * @param {unknown} candidate
 * @param {unknown} expected
 * @returns {boolean}
 */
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

/**
 * Returns true only when `targetPath` strictly resolves inside `rootDir` (not equal to `rootDir` or outside it).
 * @param {unknown} rootDir
 * @param {unknown} targetPath
 * @returns {boolean}
 */
function isPathWithinDirectory(rootDir, targetPath) {
    if (typeof rootDir !== 'string' || !rootDir || typeof targetPath !== 'string' || !targetPath) {
        return false;
    }
    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(targetPath);
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        return false;
    }
    return true;
}

/**
 * Resolves an OBS static HTTP pathname against `distRoot` with strict directory boundary checks.
 * Returns `{ ok: true, filePath }` for valid in-root paths, `{ ok: false, statusCode: 400, reason }`
 * for malformed percent-encoding or null bytes, and `{ ok: false, statusCode: 403, reason }` for
 * paths that escape `distRoot` (including sibling `dist*` directories).
 * @param {unknown} distRoot
 * @param {unknown} pathname
 * @returns {{ ok: true, filePath: string } | { ok: false, statusCode: 400 | 403, reason: string }}
 */
function resolveObsStaticFilePath(distRoot, pathname) {
    if (typeof distRoot !== 'string' || !distRoot || typeof pathname !== 'string') {
        return { ok: false, statusCode: 400, reason: 'invalid-path' };
    }
    const normalizedPath = pathname === '/' || pathname === '/obs'
        ? '/index.html'
        : pathname;

    let decodedPath;
    try {
        decodedPath = decodeURIComponent(normalizedPath);
    } catch {
        return { ok: false, statusCode: 400, reason: 'malformed-encoding' };
    }

    if (decodedPath.includes('\0')) {
        return { ok: false, statusCode: 400, reason: 'null-byte' };
    }

    const resolvedDistRoot = path.resolve(distRoot);
    const relativeCandidate = decodedPath.startsWith('/') ? `.${decodedPath}` : decodedPath;
    const requestedPath = path.resolve(resolvedDistRoot, relativeCandidate);

    if (!isPathWithinDirectory(resolvedDistRoot, requestedPath)) {
        return { ok: false, statusCode: 403, reason: 'outside-root' };
    }

    return { ok: true, filePath: requestedPath };
}

module.exports = {
    buildObsBrowserSourceHealth,
    isPathWithinDirectory,
    resolveObsCorsHeaders,
    resolveObsStaticFilePath,
    timingSafeTokenEquals,
};
