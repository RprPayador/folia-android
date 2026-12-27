// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import vercelLyricProxy from '../../../api-ts/lyric-proxy';
import builtLyricProxy from '../../../api/lyric-proxy.js';
import { handleLyricProxy } from '../../../worker/lyric-proxy';

// test/unit/services/lyricProxyRelays.test.ts
// The web relays /api/lyric-proxy forwarding a JSON POST to QQ's musicu, as the QQ adapter sends a song lookup
// (`requestQqMusicu`) and as QQ lyrics and the anonymous search send theirs: Vercel's source in api-ts/, the
// file built from it in api/ (Vercel and the Docker backend run it), and Cloudflare's in worker/. Recorded with
// a fake fetch; no request leaves the test. The dev server's relay (vite.config.ts) and the desktop's CORS
// allowance (electron/main.cjs) are not here: they are checked by hand.

const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const SENT = {
    comm: { ct: 24, cv: 0 },
    q0: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_type: 0, song_id: 97773 } },
};
// What musicu answers: JSON, sent as text/plain.
const ANSWER = JSON.stringify({ code: 0, q0: { code: 0, data: { track_info: { id: 97773, mid: '0039MnYb0qxYhV', name: '晴天' } } } });
const ANSWER_TYPE = 'text/plain; charset=utf-8';

type Recorded = { url: string; init: RequestInit };

/** A fake fetch that records each request and answers as musicu would. */
const recordMusicu = (status = 200, headers: Record<string, string> = {}) => {
    const requests: Recorded[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(ANSWER, { status, headers: { 'content-type': ANSWER_TYPE, ...headers } });
    });
    vi.stubGlobal('fetch', fetchMock);
    return { requests, fetchMock };
};

/** A Vercel response object that records what the handler set and sent. */
const recordingResponse = () => {
    const recorded: { headers: Record<string, string>; status?: number; sent?: unknown; json?: unknown; ended: boolean } = { headers: {}, ended: false };
    const res = {
        setHeader: (key: string, value: string) => { recorded.headers[key.toLowerCase()] = value; },
        status: (code: number) => { recorded.status = code; return res; },
        send: (value: unknown) => { recorded.sent = value; return res; },
        json: (value: unknown) => { recorded.json = value; return res; },
        end: () => { recorded.ended = true; return res; },
    };
    return { res, recorded };
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe.each([
    ['api-ts/lyric-proxy.ts', vercelLyricProxy],
    ['api/lyric-proxy.js', builtLyricProxy],
])('the Vercel relay (%s)', (_file, handler: (req: any, res: any) => Promise<unknown>) => {
    it('forwards a musicu POST with its JSON body, without the page\'s cookies, and hands back QQ\'s bytes and type', async () => {
        const { requests } = recordMusicu();
        const { res, recorded } = recordingResponse();

        await handler({
            method: 'POST',
            query: { url: MUSICU },
            headers: { 'content-type': 'application/json', cookie: 'a=b' },
            body: SENT,
        }, res);

        expect(requests).toHaveLength(1);
        const [{ url, init }] = requests;
        expect(url).toBe(MUSICU);
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual(SENT);
        const headers = init.headers as Record<string, string>;
        expect(headers.Cookie).toBe('tmeLoginType=-1;');
        expect(headers).not.toHaveProperty('cookie');
        expect(recorded.status).toBe(200);
        expect(Buffer.from(recorded.sent as Uint8Array).toString('utf8')).toBe(ANSWER);
        expect(recorded.headers['content-type']).toBe(ANSWER_TYPE);
    });

    it('refuses a target that is not a QQ or KuGou host, without fetching it', async () => {
        const { fetchMock } = recordMusicu();
        const { res, recorded } = recordingResponse();

        await handler({ method: 'POST', query: { url: 'https://example.com/' }, headers: {}, body: SENT }, res);

        expect(recorded.status).toBe(403);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('blocks 302 redirects to non-allowlisted hosts with 403 without following them', async () => {
        const fetchMock = vi.fn(async () => new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1:9999/internal-marker' },
        }));
        vi.stubGlobal('fetch', fetchMock);
        const { res, recorded } = recordingResponse();

        await handler({ method: 'GET', query: { url: 'https://c.y.qq.com/lyric' }, headers: {} }, res);

        expect(recorded.status).toBe(403);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(recorded.headers['x-content-type-options']).toBe('nosniff');
    });

    it('rejects text/html upstream responses with 415 and sets X-Content-Type-Options: nosniff', async () => {
        const fetchMock = vi.fn(async () => new Response('<html><body>xss</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'injected_marker=1' },
        }));
        vi.stubGlobal('fetch', fetchMock);
        const { res, recorded } = recordingResponse();

        await handler({ method: 'GET', query: { url: 'https://c.y.qq.com/lyric' }, headers: {} }, res);

        expect(recorded.status).toBe(415);
        expect(recorded.headers['x-content-type-options']).toBe('nosniff');
        expect(recorded.headers['set-cookie']).toBeUndefined();
    });

    it('answers OPTIONS preflight with 200, CORS headers, and X-Content-Type-Options: nosniff without fetching', async () => {
        const { fetchMock } = recordMusicu();
        const { res, recorded } = recordingResponse();

        await handler({ method: 'OPTIONS', query: {}, headers: {} }, res);

        expect(recorded.status).toBe(200);
        expect(recorded.ended).toBe(true);
        expect(recorded.headers['access-control-allow-origin']).toBe('*');
        expect(recorded.headers['access-control-allow-methods']).toContain('OPTIONS');
        expect(recorded.headers['access-control-allow-headers']).toContain('Content-Type');
        expect(recorded.headers['x-content-type-options']).toBe('nosniff');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 400 with error JSON when url query parameter is missing, without fetching', async () => {
        const { fetchMock } = recordMusicu();
        const { res, recorded } = recordingResponse();

        await handler({ method: 'GET', query: {}, headers: {} }, res);

        expect(recorded.status).toBe(400);
        expect(recorded.json).toEqual({ error: 'Missing url parameter' });
        expect(recorded.headers['x-content-type-options']).toBe('nosniff');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('parses application/json upstream responses and forwards them via json()', async () => {
        const payload = { code: 0, lyric: '[00:00.00]晴天' };
        const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' },
        }));
        vi.stubGlobal('fetch', fetchMock);
        const { res, recorded } = recordingResponse();

        await handler({ method: 'GET', query: { url: 'https://c.y.qq.com/lyric' }, headers: {} }, res);

        expect(recorded.status).toBe(200);
        expect(recorded.json).toEqual(payload);
        expect(recorded.sent).toBeUndefined();
        expect(recorded.headers['content-type']).toBe('application/json; charset=utf-8');
        expect(recorded.headers['x-content-type-options']).toBe('nosniff');
    });

    it('forwards Retry-After and Cache-Control while stripping non-allowlisted response headers like Set-Cookie', async () => {
        const fetchMock = vi.fn(async () => new Response('{"code":429}', {
            status: 429,
            headers: {
                'content-type': 'application/json',
                'retry-after': '42',
                'cache-control': 'public, max-age=60',
                'set-cookie': 'session=leaked',
                'x-internal-upstream': 'secret',
            },
        }));
        vi.stubGlobal('fetch', fetchMock);
        const { res, recorded } = recordingResponse();

        await handler({ method: 'GET', query: { url: 'https://c.y.qq.com/lyric' }, headers: {} }, res);

        expect(recorded.status).toBe(429);
        expect(recorded.json).toEqual({ code: 429 });
        expect(recorded.headers['retry-after']).toBe('42');
        expect(recorded.headers['cache-control']).toBe('public, max-age=60');
        expect(recorded.headers['set-cookie']).toBeUndefined();
        expect(recorded.headers['x-internal-upstream']).toBeUndefined();
    });

    it('rejects image/svg+xml upstream responses with 415 even on y.gtimg.cn', async () => {
        const fetchMock = vi.fn(async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', {
            status: 200,
            headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'set-cookie': 'injected_marker=1' },
        }));
        vi.stubGlobal('fetch', fetchMock);
        const { res, recorded } = recordingResponse();

        await handler({ method: 'GET', query: { url: 'https://y.gtimg.cn/music/photo_new/cover.svg' }, headers: {} }, res);

        expect(recorded.status).toBe(415);
        expect(recorded.headers['x-content-type-options']).toBe('nosniff');
        expect(recorded.headers['set-cookie']).toBeUndefined();
    });

    it.each([
        'https://user:pass@c.y.qq.com/lyric',
        'https://c.y.qq.com:8443/lyric',
    ])('refuses credential or custom-port target URL (%s) with 403 without fetching', async (targetUrl) => {
        const { fetchMock } = recordMusicu();
        const { res, recorded } = recordingResponse();

        await handler({ method: 'GET', query: { url: targetUrl }, headers: {} }, res);

        expect(recorded.status).toBe(403);
        expect(recorded.json).toEqual({ error: 'Forbidden: Domain not allowed' });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('the Cloudflare relay (worker/lyric-proxy.ts)', () => {
    const relayed = (target: string, extraHeaders: Record<string, string> = {}) => new Request(
        `https://folia.example/api/lyric-proxy?url=${encodeURIComponent(target)}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...extraHeaders },
            body: JSON.stringify(SENT),
        },
    );

    // requestQqMusicu reads the wait of a refused request from Retry-After, which only this relay hands on.
    it.each([200, 429])('forwards a musicu POST with its body and hands back QQ\'s %s as it came, Retry-After included', async (status) => {
        const { requests } = recordMusicu(status, { 'Retry-After': '25' });

        const response = await handleLyricProxy(relayed(MUSICU));

        expect(requests).toHaveLength(1);
        const [{ url, init }] = requests;
        expect(url).toBe(MUSICU);
        expect(init.method).toBe('POST');
        expect(JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))).toEqual(SENT);
        expect(response.status).toBe(status);
        await expect(response.text()).resolves.toBe(ANSWER);
        expect(response.headers.get('content-type')).toBe(ANSWER_TYPE);
        expect(response.headers.get('retry-after')).toBe('25');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    });

    it('refuses a target that is not a QQ or KuGou host, without fetching it', async () => {
        const { fetchMock } = recordMusicu();

        const response = await handleLyricProxy(relayed('https://example.com/'));

        expect(response.status).toBe(403);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('blocks 302 redirects to non-allowlisted hosts, strips Cookie/Authorization, and omits Set-Cookie', async () => {
        const requests: Recorded[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            requests.push({ url: String(url), init: init ?? {} });
            return new Response(null, {
                status: 302,
                headers: {
                    location: 'http://127.0.0.1:9999/internal-marker',
                    'set-cookie': 'injected_marker=1',
                },
            });
        });
        vi.stubGlobal('fetch', fetchMock);

        const response = await handleLyricProxy(relayed(MUSICU, {
            Cookie: 'session=inert-cookie-marker',
            Authorization: 'Bearer inert-auth-marker',
            'Proxy-Authorization': 'Basic inert-proxy-marker',
        }));

        expect(response.status).toBe(403);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const forwardedHeaders = new Headers(requests[0].init.headers);
        expect(forwardedHeaders.get('cookie')).toBeNull();
        expect(forwardedHeaders.get('authorization')).toBeNull();
        expect(forwardedHeaders.get('proxy-authorization')).toBeNull();
        expect(response.headers.get('set-cookie')).toBeNull();
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    });

    it('strips Set-Cookie on allowed responses and rejects text/html with 415', async () => {
        const { requests } = recordMusicu(200, { 'Set-Cookie': 'upstream_secret=1' });
        const okResponse = await handleLyricProxy(relayed(MUSICU));
        expect(requests).toHaveLength(1);
        expect(okResponse.status).toBe(200);
        expect(okResponse.headers.get('set-cookie')).toBeNull();
        expect(okResponse.headers.get('x-content-type-options')).toBe('nosniff');

        vi.stubGlobal('fetch', vi.fn(async () => new Response('<html><script>alert(1)</script></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'injected_marker=1' },
        })));
        const htmlResponse = await handleLyricProxy(relayed(MUSICU));
        expect(htmlResponse.status).toBe(415);
        expect(htmlResponse.headers.get('set-cookie')).toBeNull();
        expect(htmlResponse.headers.get('x-content-type-options')).toBe('nosniff');
    });
});
