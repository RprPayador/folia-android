import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
    FOLIUM_SOURCE_ERROR_CODES,
    isFoliumSourceErrorCode,
    isSourceError,
    normalizeFoliumSourceErrorCode,
} from '@folia/folium-source-kit';
import { FOLIUM_SOURCE_ERROR_CODES as HOST_SOURCE_ERROR_CODES } from '../../../src/mods/folium/sources/errors';
import { isQqError } from '../../../sources/qq/core/qqEnv';
import { isNeteaseError } from '../../../sources/netease/core/neteaseEnv';

// test/unit/sources/kitSourceErrors.test.ts
// 校验 @folia/folium-source-kit 的 10 项标准错误码单一事实源、主进程 errors.cjs 与各音源环境判定。

const require = createRequire(import.meta.url);
const spotifyMainErrors = require('../../../sources/spotify/main/errors.cjs') as {
    spotifyError: (code: string, message: string, detail?: string, reason?: string) => Error;
    toErrorResult: (error: unknown) => { ok: false; error: { code: string; message: string; reason?: string } };
};
const ytmMainErrors = require('../../../sources/ytm/main/errors.cjs') as {
    ytmError: (code: string, message: string, detail?: string, reason?: string) => Error;
    toErrorResult: (error: unknown) => { ok: false; error: { code: string; message: string; reason?: string } };
};

describe('FOLIUM_SOURCE_ERROR_CODES and pure helpers', () => {
    it('exports the frozen 10 standard codes as the single source of truth shared with host', () => {
        expect(FOLIUM_SOURCE_ERROR_CODES).toHaveLength(10);
        expect(Object.isFrozen(FOLIUM_SOURCE_ERROR_CODES)).toBe(true);
        expect(HOST_SOURCE_ERROR_CODES).toBe(FOLIUM_SOURCE_ERROR_CODES);
    });

    it('validates and normalizes error codes without accepting unknown strings', () => {
        for (const code of FOLIUM_SOURCE_ERROR_CODES) {
            expect(isFoliumSourceErrorCode(code)).toBe(true);
            expect(normalizeFoliumSourceErrorCode(code)).toBe(code);
        }
        for (const invalid of ['ECONNRESET', 'CUSTOM_ERR', '', null, undefined, 404, {}]) {
            expect(isFoliumSourceErrorCode(invalid)).toBe(false);
            expect(normalizeFoliumSourceErrorCode(invalid)).toBe('invalid-response');
            expect(normalizeFoliumSourceErrorCode(invalid, 'network')).toBe('network');
        }
    });

    it('checks source errors by shape rather than instanceof', () => {
        const standardErr = Object.assign(new Error('offline'), { code: 'network' });
        const crossRealmErr = { name: 'OnlineProviderError', message: 'private list', code: 'not-public' };
        const nonStandardErr = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
        const missingFields = { code: 'network' };

        expect(isSourceError(standardErr)).toBe(true);
        expect(isSourceError(standardErr, 'network')).toBe(true);
        expect(isSourceError(standardErr, 'auth-required')).toBe(false);
        expect(isSourceError(crossRealmErr)).toBe(true);
        expect(isSourceError(crossRealmErr, 'not-public')).toBe(true);
        expect(isSourceError(nonStandardErr)).toBe(false);
        expect(isSourceError(missingFields)).toBe(false);
        expect(isSourceError(null)).toBe(false);
        expect(isSourceError('network')).toBe(false);
    });
});

describe('Spotify and YTM main process errors.cjs', () => {
    it.each(FOLIUM_SOURCE_ERROR_CODES)('Spotify toErrorResult preserves standard code %s', (code) => {
        const result = spotifyMainErrors.toErrorResult(spotifyMainErrors.spotifyError(code, 'spotify failed'));
        expect(result).toEqual({ ok: false, error: { code, message: 'spotify failed' } });
    });

    it.each(FOLIUM_SOURCE_ERROR_CODES)('YTM toErrorResult preserves standard code %s', (code) => {
        const result = ytmMainErrors.toErrorResult(ytmMainErrors.ytmError(code, 'ytm failed'));
        expect(result).toEqual({ ok: false, error: { code, message: 'ytm failed' } });
    });

    it('falls back to invalid-response for non-standard codes in both main error modules', () => {
        expect(spotifyMainErrors.toErrorResult(spotifyMainErrors.spotifyError('CUSTOM_ERR', 'bad'))).toEqual({
            ok: false,
            error: { code: 'invalid-response', message: 'Spotify operation failed' },
        });
        expect(ytmMainErrors.toErrorResult(ytmMainErrors.ytmError('CUSTOM_ERR', 'bad'))).toEqual({
            ok: false,
            error: { code: 'invalid-response', message: 'YouTube Music operation failed' },
        });
    });
});

describe('isQqError and isNeteaseError standard code validation', () => {
    it('rejects non-standard string error codes and accepts standard codes', () => {
        const connReset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        const customErr = Object.assign(new Error('custom'), { code: 'CUSTOM_ERR' });
        const validErr = Object.assign(new Error('expired'), { code: 'auth-required' });

        expect(isQqError(connReset)).toBe(false);
        expect(isQqError(customErr)).toBe(false);
        expect(isQqError(validErr)).toBe(true);
        expect(isQqError(validErr, 'auth-required')).toBe(true);
        expect(isQqError(validErr, 'network')).toBe(false);

        expect(isNeteaseError(connReset)).toBe(false);
        expect(isNeteaseError(customErr)).toBe(false);
        expect(isNeteaseError(validErr)).toBe(true);
        expect(isNeteaseError(validErr, 'auth-required')).toBe(true);
        expect(isNeteaseError(validErr, 'network')).toBe(false);
    });
});
