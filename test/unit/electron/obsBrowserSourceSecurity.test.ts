import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';

// test/unit/electron/obsBrowserSourceSecurity.test.ts
// Verifies OBS browser source health payload sanitization, CORS restrictions, constant-time token comparison,
// strict static file path boundary resolution, and main.cjs wiring for /obs/health, /obs/events, and static serving.

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const {
    buildObsBrowserSourceHealth,
    isPathWithinDirectory,
    resolveObsCorsHeaders,
    resolveObsStaticFilePath,
    timingSafeTokenEquals,
} = require('../../../electron/obsBrowserSourceSecurity.cjs') as {
    buildObsBrowserSourceHealth: (input: { enabled: boolean; port: number; clientCount: number }) => Record<string, unknown>;
    isPathWithinDirectory: (rootDir: string, targetPath: string) => boolean;
    resolveObsCorsHeaders: (
        origin: string | undefined,
        options: { port: number; isDevRuntime?: boolean; devServerOrigin?: string | null },
    ) => Record<string, string>;
    resolveObsStaticFilePath: (
        distRoot: string,
        pathname: string,
    ) => { ok: true; filePath: string } | { ok: false; statusCode: number; reason: string };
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
        expect(obsSection).toContain('resolveObsStaticFilePath(');
        expect(obsSection).toContain('isPathWithinDirectory(');
        expect(obsSection).not.toContain('!requestedPath.startsWith(distRoot)');
    });

    it('resolves valid OBS static paths inside distRoot and maps / and /obs to index.html', () => {
        const distRoot = path.resolve('/tmp/folia-obs-test/dist');
        expect(resolveObsStaticFilePath(distRoot, '/')).toEqual({
            ok: true,
            filePath: path.join(distRoot, 'index.html'),
        });
        expect(resolveObsStaticFilePath(distRoot, '/obs')).toEqual({
            ok: true,
            filePath: path.join(distRoot, 'index.html'),
        });
        expect(resolveObsStaticFilePath(distRoot, '/assets/app.js')).toEqual({
            ok: true,
            filePath: path.join(distRoot, 'assets', 'app.js'),
        });
        expect(resolveObsStaticFilePath(distRoot, '/..literal.txt')).toEqual({
            ok: true,
            filePath: path.join(distRoot, '..literal.txt'),
        });
    });

    it('rejects sibling-directory and parent-directory traversal with 403', () => {
        const distRoot = path.resolve('/tmp/folia-obs-test/dist');
        const traversalPaths = [
            '/..%2fdist-mods/secret.txt',
            '/%2e%2e%2fdist-canary/canary.txt',
            '/..%2Fdist-canary/canary.txt',
            '/..%2fpackage.json',
            '/../../etc/passwd',
            '/.',
        ];
        for (const pathname of traversalPaths) {
            expect(resolveObsStaticFilePath(distRoot, pathname), pathname).toEqual({
                ok: false,
                statusCode: 403,
                reason: 'outside-root',
            });
        }
    });

    it('returns 400 without throwing for malformed percent-encoding and null bytes', () => {
        const distRoot = path.resolve('/tmp/folia-obs-test/dist');
        expect(resolveObsStaticFilePath(distRoot, '/%E0%A4%A')).toEqual({
            ok: false,
            statusCode: 400,
            reason: 'malformed-encoding',
        });
        expect(resolveObsStaticFilePath(distRoot, '/%c0%af')).toEqual({
            ok: false,
            statusCode: 400,
            reason: 'malformed-encoding',
        });
        expect(resolveObsStaticFilePath(distRoot, '/index.html%00.js')).toEqual({
            ok: false,
            statusCode: 400,
            reason: 'null-byte',
        });
    });

    it('rejects symlinks inside distRoot whose realpath escapes into a sibling dist* directory', () => {
        const baseDir = mkdtempSync(path.join(os.tmpdir(), 'folia-obs-symlink-'));
        try {
            const distDir = path.join(baseDir, 'dist');
            const siblingDir = path.join(baseDir, 'dist-canary');
            const canaryFile = path.join(siblingDir, 'canary.txt');
            const escapeLink = path.join(distDir, 'escape.txt');

            const fs = require('fs') as typeof import('fs');
            fs.mkdirSync(distDir, { recursive: true });
            fs.mkdirSync(siblingDir, { recursive: true });
            writeFileSync(canaryFile, 'OBS_STATIC_PREFIX_CANARY_2026', 'utf8');
            symlinkSync(canaryFile, escapeLink);

            const resolved = resolveObsStaticFilePath(distDir, '/escape.txt');
            expect(resolved).toEqual({ ok: true, filePath: escapeLink });

            const realDistRoot = realpathSync(distDir);
            const realTarget = realpathSync(escapeLink);
            expect(isPathWithinDirectory(realDistRoot, realTarget)).toBe(false);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});
