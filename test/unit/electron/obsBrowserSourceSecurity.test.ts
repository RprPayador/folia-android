import { readFileSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';

// test/unit/electron/obsBrowserSourceSecurity.test.ts
// Verifies OBS browser source health payload sanitization, CORS restrictions, constant-time token comparison,
// and main.cjs wiring for /obs/health and /obs/events.

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const {
    buildObsBrowserSourceHealth,
    resolveObsCorsHeaders,
    timingSafeTokenEquals,
} = require('../../../electron/obsBrowserSourceSecurity.cjs') as {
    buildObsBrowserSourceHealth: (input: { enabled: boolean; port: number; clientCount: number }) => Record<string, unknown>;
    resolveObsCorsHeaders: (
        origin: string | undefined,
        options: { port: number; isDevRuntime?: boolean; devServerOrigin?: string | null },
    ) => Record<string, string>;
    timingSafeTokenEquals: (candidate: string | null | undefined, expected: string | null | undefined) => boolean;
};

describe('OBS browser source HTTP security', () => {
    it('omits token and url from the sanitized /obs/health payload', () => {
        const health = buildObsBrowserSourceHealth({ enabled: true, port: 32108, clientCount: 2 });
        expect(health).toEqual({ enabled: true, port: 32108, clientCount: 2 });
        expect('token' in health).toBe(false);
        expect('url' in health).toBe(false);
    });

    it('restricts CORS headers to the local OBS origin and dev server origin in dev mode only', () => {
        expect(resolveObsCorsHeaders('https://example.com', { port: 32108, isDevRuntime: false, devServerOrigin: 'http://localhost:3000' }))
            .toEqual({});
        expect(resolveObsCorsHeaders('https://example.com', { port: 32108, isDevRuntime: true, devServerOrigin: 'http://localhost:3000' }))
            .toEqual({});
        expect(resolveObsCorsHeaders('http://localhost:3000', { port: 32108, isDevRuntime: false, devServerOrigin: 'http://localhost:3000' }))
            .toEqual({});
        expect(resolveObsCorsHeaders('http://localhost:3000', { port: 32108, isDevRuntime: true, devServerOrigin: 'http://localhost:3000' }))
            .toEqual({ 'Access-Control-Allow-Origin': 'http://localhost:3000', Vary: 'Origin' });
        expect(resolveObsCorsHeaders('http://127.0.0.1:32108', { port: 32108, isDevRuntime: false, devServerOrigin: 'http://localhost:3000' }))
            .toEqual({ 'Access-Control-Allow-Origin': 'http://127.0.0.1:32108', Vary: 'Origin' });
        expect(resolveObsCorsHeaders(undefined, { port: 32108, isDevRuntime: true, devServerOrigin: 'http://localhost:3000' }))
            .toEqual({});
    });

    it('compares tokens in constant time without throwing on empty or differing-length values', () => {
        expect(timingSafeTokenEquals('abc123token', 'abc123token')).toBe(true);
        expect(timingSafeTokenEquals('abc123token', 'abc123tokeN')).toBe(false);
        expect(timingSafeTokenEquals('short', 'much-longer-token')).toBe(false);
        expect(timingSafeTokenEquals('', 'abc123token')).toBe(false);
        expect(timingSafeTokenEquals(null, 'abc123token')).toBe(false);
        expect(timingSafeTokenEquals('abc123token', undefined)).toBe(false);
    });

    it('wires main.cjs /obs/health, /obs/events, and token comparison through obsBrowserSourceSecurity', () => {
        const mainCjs = readFileSync(path.join(rootDir, 'electron/main.cjs'), 'utf8');
        expect(mainCjs).toContain("require('./obsBrowserSourceSecurity.cjs')");

        const obsSection = mainCjs.match(/function sendObsJson[\s\S]*?async function startObsBrowserSourceServerIfNeeded/)?.[0] ?? '';
        expect(obsSection).not.toBe('');
        expect(obsSection).toContain('buildObsBrowserSourceHealth()');
        expect(obsSection).not.toContain('sendObsJson(res, 200, buildObsBrowserSourceStatus()');
        expect(obsSection).not.toContain("'Access-Control-Allow-Origin': '*'");
        expect(obsSection).toContain('timingSafeTokenEquals(');
        expect(obsSection).toContain('resolveObsCorsHeaders(');
    });
});
