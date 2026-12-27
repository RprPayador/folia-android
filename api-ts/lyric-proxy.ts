import { URL } from 'url';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { fetchPublicCover } from './_lib/publicCover.js';
import {
    fetchLyricProxyWithRedirects,
    isValidLyricProxyUrl,
    LYRIC_PROXY_IGNORED_FORWARD_HEADERS,
} from './_lib/lyricProxySecurity.js';

// 当前文件：Vercel 歌词请求代理函数的 TypeScript 源文件。

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,OPTIONS,PATCH,DELETE,POST,PUT',
    'Access-Control-Allow-Headers': [
        'X-CSRF-Token',
        'X-Requested-With',
        'Accept',
        'Accept-Version',
        'Content-Length',
        'Content-MD5',
        'Content-Type',
        'Date',
        'X-Api-Version',
        'KG-Rec',
        'KG-RC',
        'KG-CLIENTTIMEMS',
        'mid',
        'x-router',
    ].join(', '),
};

function isAllowedLyricProxyHost(hostname: string): boolean {
    return hostname === 'qq.com' || hostname.endsWith('.qq.com') ||
    hostname === 'y.gtimg.cn' ||
    hostname === 'kugou.com' || hostname.endsWith('.kugou.com');
}

interface RelayRequest {
    method: string;
    query: { url?: string };
    headers: IncomingHttpHeaders;
    body?: string | object | null;
}

interface RelayResponse extends ServerResponse {
    status(code: number): this;
    json(value: unknown): void;
    send(value: Buffer): void;
}

export default async function handler(req: RelayRequest, res: RelayResponse) {
    // Allow CORS for the proxy
    Object.entries(CORS_HEADERS).forEach(([key, value]) => {
        res.setHeader(key, value);
    });
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    const { url: targetUrlStr } = req.query;
    if (!targetUrlStr) {
        return res.status(400).json({ error: 'Missing url parameter' });
    }

    try {
        const targetUrl = new URL(targetUrlStr);
        const cover = await fetchPublicCover(targetUrl, req.method);
        if (cover) {
            cover.headers.forEach((value, key) => { res.setHeader(key, value); });
            res.status(cover.status).end(Buffer.from(await cover.arrayBuffer()));
            return;
        }

        // Security check: only allow proxying to known lyric provider domains over http/https without credentials or custom ports.
        if (!isValidLyricProxyUrl(targetUrl, isAllowedLyricProxyHost)) {
            return res.status(403).json({ error: 'Forbidden: Domain not allowed' });
        }

        // Filter headers to forward
        const baseHeaders: Record<string, string> = {};
        for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined || LYRIC_PROXY_IGNORED_FORWARD_HEADERS.has(key.toLowerCase())) {
                continue;
            }
            baseHeaders[key] = Array.isArray(value) ? value.join(', ') : value;
        }

        // Forward the method and body (if present and method is not GET/HEAD)
        const hasBody = ['POST', 'PUT', 'PATCH'].includes(req.method);
        let body: BodyInit | undefined;
        if (hasBody) {
            if (typeof req.body === 'object' && req.body !== null) {
                body = JSON.stringify(req.body);
            } else if (typeof req.body === 'string') {
                body = req.body;
            }
        }

        const result = await fetchLyricProxyWithRedirects({
            initialUrl: targetUrl,
            method: req.method,
            headers: baseHeaders,
            body,
            isAllowedHost: isAllowedLyricProxyHost,
            prepareHopHeaders: (hopUrl, headers) => {
                const nextHeaders: Record<string, string> = { ...(headers as Record<string, string>) };
                if (hopUrl.hostname.toLowerCase() === 'u.y.qq.com') {
                    nextHeaders.Cookie = 'tmeLoginType=-1;';
                    nextHeaders['User-Agent'] = 'okhttp/3.14.9';
                }
                return nextHeaders;
            },
        });

        if (!result.ok) {
            return res.status(result.status).json({ error: result.error });
        }

        const { response } = result;
        const contentType = response.headers.get('content-type') || 'application/octet-stream';

        // Forward allowlisted response headers only
        res.setHeader('Content-Type', contentType);
        const retryAfter = response.headers.get('retry-after');
        if (retryAfter) {
            res.setHeader('Retry-After', retryAfter);
        }
        const cacheControl = response.headers.get('cache-control');
        if (cacheControl) {
            res.setHeader('Cache-Control', cacheControl);
        }

        if (contentType.includes('application/json')) {
            const json: unknown = await response.json();
            return res.status(response.status).json(json);
        } else {
            const buffer = await response.arrayBuffer();
            return res.status(response.status).send(Buffer.from(buffer));
        }
    } catch (error) {
        console.error('Proxy request failed:', error);
        return res.status(500).json({ error: 'Proxy request failed', details: String(error) });
    }
}
