// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    fetchLyricProxyWithRedirects,
    isSafeLyricProxyContentType,
    isValidLyricProxyUrl,
} from '../../../api-ts/_lib/lyricProxySecurity';

// test/unit/services/lyricProxySecurity.test.ts
// Direct unit tests for the shared lyric-proxy URL, MIME, and multi-hop redirect security guards.

const isAllowedHost = (hostname: string): boolean =>
    hostname === 'qq.com' || hostname.endsWith('.qq.com')
    || hostname === 'y.gtimg.cn'
    || hostname === 'kugou.com' || hostname.endsWith('.kugou.com')
    || hostname === 'kgimg.com' || hostname.endsWith('.kgimg.com');

type RecordedCall = { url: string; init: RequestInit };

const createResponseWithCancelSpy = (
    body: BodyInit | null,
    init: ResponseInit,
) => {
    const response = new Response(body, init);
    const cancelSpy = response.body ? vi.spyOn(response.body, 'cancel') : null;
    return { response, cancelSpy };
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('isValidLyricProxyUrl', () => {
    it('allows http and https URLs on allowlisted hosts and normalizes host case', () => {
        const seenHosts: string[] = [];
        const checkHost = (hostname: string) => {
            seenHosts.push(hostname);
            return isAllowedHost(hostname);
        };

        expect(isValidLyricProxyUrl(new URL('https://U.Y.QQ.COM/cgi-bin/musicu.fcg'), checkHost)).toBe(true);
        expect(isValidLyricProxyUrl(new URL('http://C.Y.QQ.COM/lyric/fcgi-bin/fcg_query_lyric.fcg'), checkHost)).toBe(true);
        expect(isValidLyricProxyUrl(new URL('https://kugou.com/api/v1/lyric'), checkHost)).toBe(true);
        expect(seenHosts).toEqual(['u.y.qq.com', 'c.y.qq.com', 'kugou.com']);
    });

    it.each([
        'file:///etc/passwd',
        'ftp://c.y.qq.com/lyric.lrc',
        'javascript:alert(1)',
        'data:text/plain;base64,SGVsbG8=',
    ])('rejects non-HTTP(S) scheme: %s', (rawUrl) => {
        expect(isValidLyricProxyUrl(new URL(rawUrl), isAllowedHost)).toBe(false);
    });

    it.each([
        'https://user@c.y.qq.com/lyric',
        'https://:secret@c.y.qq.com/lyric',
        'https://user:secret@c.y.qq.com/lyric',
    ])('rejects URLs containing credentials: %s', (rawUrl) => {
        expect(isValidLyricProxyUrl(new URL(rawUrl), isAllowedHost)).toBe(false);
    });

    it.each([
        'https://c.y.qq.com:8443/lyric',
        'http://c.y.qq.com:8080/lyric',
        'https://u.y.qq.com:1/cgi-bin/musicu.fcg',
    ])('rejects URLs with custom ports: %s', (rawUrl) => {
        expect(isValidLyricProxyUrl(new URL(rawUrl), isAllowedHost)).toBe(false);
    });

    it.each([
        'https://example.com/lyric',
        'http://127.0.0.1/internal',
        'http://169.254.169.254/latest/meta-data/',
        'https://evil-qq.com/lyric',
        'https://qq.com.evil.example/lyric',
    ])('rejects non-allowlisted hosts: %s', (rawUrl) => {
        expect(isValidLyricProxyUrl(new URL(rawUrl), isAllowedHost)).toBe(false);
    });
});

describe('isSafeLyricProxyContentType', () => {
    it.each([
        null,
        '',
        'application/json',
        'application/json; charset=utf-8',
        'text/plain',
        'TEXT/PLAIN; charset=gbk',
        'application/xml',
        'application/xml; charset=utf-8',
        'text/xml',
        'application/octet-stream',
    ])('allows safe lyric MIME type or empty Content-Type: %s', (header) => {
        expect(isSafeLyricProxyContentType(header, 'u.y.qq.com')).toBe(true);
    });

    it.each([
        ['image/svg+xml', 'y.gtimg.cn'],
        ['image/svg+xml; charset=utf-8', 'y.gtimg.cn'],
        ['image/svg+xml', 'kgimg.com'],
        ['image/svg+xml', 'imge.kgimg.com'],
        ['IMAGE/SVG+XML', 'c.y.qq.com'],
    ])('rejects SVG (%s) even on image hosts (%s)', (header, host) => {
        expect(isSafeLyricProxyContentType(header, host)).toBe(false);
    });

    it.each([
        ['image/jpeg', 'y.gtimg.cn'],
        ['image/jpg', 'Y.GTIMG.CN'],
        ['image/png; charset=binary', 'kgimg.com'],
        ['image/webp', 'imge.kgimg.com'],
        ['image/gif', 'singerimg.kgimg.com'],
        ['image/avif', 'y.gtimg.cn'],
        ['image/bmp', 'kgimg.com'],
    ])('allows raster image MIME (%s) on allowed image host (%s)', (header, host) => {
        expect(isSafeLyricProxyContentType(header, host)).toBe(true);
    });

    it.each([
        ['image/png', 'u.y.qq.com'],
        ['image/jpeg', 'c.y.qq.com'],
        ['image/webp', 'kugou.com'],
        ['image/png', 'notkgimg.com'],
        ['image/png', 'y.gtimg.cn.evil.com'],
    ])('rejects raster image MIME (%s) on non-image host (%s)', (header, host) => {
        expect(isSafeLyricProxyContentType(header, host)).toBe(false);
    });

    it.each([
        ['text/html', 'c.y.qq.com'],
        ['text/html; charset=utf-8', 'y.gtimg.cn'],
        ['application/javascript', 'u.y.qq.com'],
    ])('rejects unsafe MIME (%s) on host (%s)', (header, host) => {
        expect(isSafeLyricProxyContentType(header, host)).toBe(false);
    });
});

describe('fetchLyricProxyWithRedirects', () => {
    it.each([
        'https://example.com/lyric',
        'http://127.0.0.1/internal',
        'https://c.y.qq.com:8443/lyric',
        'https://user:pass@c.y.qq.com/lyric',
    ])('returns 403 without calling fetch when initial URL is disallowed: %s', async (rawUrl) => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL(rawUrl),
            method: 'GET',
            headers: {},
            isAllowedHost,
        });

        expect(result).toEqual({ ok: false, status: 403, error: 'Forbidden: Domain not allowed' });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        'https://evil.example/steal',
        'http://127.0.0.1/admin',
        'https://c.y.qq.com:8443/next',
        'https://user:pass@c.y.qq.com/next',
    ])('returns 403 and stops before following disallowed redirect target: %s', async (location) => {
        const { response: redirectResponse, cancelSpy } = createResponseWithCancelSpy('redirecting', {
            status: 302,
            headers: { location },
        });
        const fetchMock = vi.fn(async () => redirectResponse);
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://c.y.qq.com/start'),
            method: 'GET',
            headers: {},
            isAllowedHost,
        });

        expect(result).toEqual({ ok: false, status: 403, error: 'Forbidden: Domain not allowed' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('returns 502 when a redirect response is missing the Location header', async () => {
        const { response: redirectResponse, cancelSpy } = createResponseWithCancelSpy('no location', {
            status: 302,
        });
        const fetchMock = vi.fn(async () => redirectResponse);
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://c.y.qq.com/start'),
            method: 'GET',
            headers: {},
            isAllowedHost,
        });

        expect(result).toEqual({ ok: false, status: 502, error: 'Invalid redirect response' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('returns 502 when redirects exceed default maxRedirects (5 hops)', async () => {
        let hop = 0;
        const fetchMock = vi.fn(async () => {
            hop += 1;
            return new Response(null, {
                status: 302,
                headers: { location: `https://c.y.qq.com/hop-${hop}` },
            });
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://c.y.qq.com/hop-0'),
            method: 'GET',
            headers: {},
            isAllowedHost,
        });

        expect(result).toEqual({ ok: false, status: 502, error: 'Too many redirects' });
        expect(fetchMock).toHaveBeenCalledTimes(6);
    });

    it('succeeds at exactly maxRedirects hops and resolves relative Location paths', async () => {
        const calls: RecordedCall[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), init: init ?? {} });
            if (calls.length === 1) {
                return new Response(null, { status: 302, headers: { location: '/v2/lyrics?id=1' } });
            }
            if (calls.length === 2) {
                return new Response(null, { status: 302, headers: { location: '../final/song.lrc' } });
            }
            return new Response('[00:00.00]ok', {
                status: 200,
                headers: { 'content-type': 'text/plain; charset=utf-8' },
            });
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://c.y.qq.com/v1/query'),
            method: 'GET',
            headers: { 'x-test': '1' },
            isAllowedHost,
            maxRedirects: 2,
            prepareHopHeaders: (target, headers) => ({
                ...(headers as Record<string, string>),
                'x-hop-path': target.pathname,
            }),
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.finalUrl.href).toBe('https://c.y.qq.com/final/song.lrc');
            await expect(result.response.text()).resolves.toBe('[00:00.00]ok');
        }
        expect(calls.map((call) => call.url)).toEqual([
            'https://c.y.qq.com/v1/query',
            'https://c.y.qq.com/v2/lyrics?id=1',
            'https://c.y.qq.com/final/song.lrc',
        ]);
        expect(calls[0].init.redirect).toBe('manual');
        expect(calls[0].init.credentials).toBe('omit');
        expect((calls[2].init.headers as Record<string, string>)['x-hop-path']).toBe('/final/song.lrc');
    });

    it.each([301, 302, 303])('downgrades POST to GET and clears body on %s redirect', async (status) => {
        const calls: RecordedCall[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), init: init ?? {} });
            if (calls.length === 1) {
                return new Response(null, { status, headers: { location: 'https://u.y.qq.com/after' } });
            }
            return new Response('{"ok":true}', {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://u.y.qq.com/before'),
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"a":1}',
            isAllowedHost,
        });

        expect(result.ok).toBe(true);
        expect(calls).toHaveLength(2);
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.body).toBe('{"a":1}');
        expect(calls[1].init.method).toBe('GET');
        expect(calls[1].init.body).toBeUndefined();
    });

    it('keeps HEAD on 301/302 redirects and downgrades HEAD to GET on 303', async () => {
        const calls: RecordedCall[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), init: init ?? {} });
            if (calls.length === 1) {
                return new Response(null, { status: 301, headers: { location: 'https://c.y.qq.com/hop1' } });
            }
            if (calls.length === 2) {
                return new Response(null, { status: 302, headers: { location: 'https://c.y.qq.com/hop2' } });
            }
            if (calls.length === 3) {
                return new Response(null, { status: 303, headers: { location: 'https://c.y.qq.com/hop3' } });
            }
            return new Response('', { status: 200, headers: { 'content-type': 'text/plain' } });
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://c.y.qq.com/start'),
            method: 'HEAD',
            headers: {},
            isAllowedHost,
        });

        expect(result.ok).toBe(true);
        expect(calls.map((call) => call.init.method)).toEqual(['HEAD', 'HEAD', 'HEAD', 'GET']);
    });

    it.each([307, 308])('preserves original method and body on %s redirect', async (status) => {
        const calls: RecordedCall[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), init: init ?? {} });
            if (calls.length === 1) {
                return new Response(null, { status, headers: { location: 'https://u.y.qq.com/after' } });
            }
            return new Response('{"ok":true}', {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://u.y.qq.com/before'),
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"keep":true}',
            isAllowedHost,
        });

        expect(result.ok).toBe(true);
        expect(calls).toHaveLength(2);
        expect(calls[1].init.method).toBe('POST');
        expect(calls[1].init.body).toBe('{"keep":true}');
    });

    it('returns 415 and cancels upstream response stream on unsafe Content-Type', async () => {
        const { response: unsafeResponse, cancelSpy } = createResponseWithCancelSpy('<svg onload="alert(1)"/>', {
            status: 200,
            headers: { 'content-type': 'image/svg+xml; charset=utf-8' },
        });
        const fetchMock = vi.fn(async () => unsafeResponse);
        vi.stubGlobal('fetch', fetchMock);

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: new URL('https://y.gtimg.cn/music/photo_new/cover.svg'),
            method: 'GET',
            headers: {},
            isAllowedHost,
        });

        expect(result).toEqual({ ok: false, status: 415, error: 'Unsupported upstream media type' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(cancelSpy).toHaveBeenCalledTimes(1);
    });
});
