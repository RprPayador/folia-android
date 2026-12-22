import { fetchPublicCover } from '../api-ts/_lib/publicCover';
import {
  fetchLyricProxyWithRedirects,
  isValidLyricProxyUrl,
  LYRIC_PROXY_ALLOWED_RESPONSE_HEADERS,
  LYRIC_PROXY_IGNORED_FORWARD_HEADERS,
} from '../api-ts/_lib/lyricProxySecurity';

// worker/lyric-proxy.ts

/**
 * Cloudflare Worker API Proxy handler.
 * Proxies requests to known lyric provider domains to bypass CORS.
 */

export async function handleLyricProxy(request: Request): Promise<Response> {
  const corsHeaders = {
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
  const isAllowedLyricProxyHost = (hostname: string): boolean =>
    hostname === 'qq.com' || hostname.endsWith('.qq.com') ||
    hostname === 'kugou.com' || hostname.endsWith('.kugou.com');

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(request.url);
  const targetUrlStr = url.searchParams.get('url');

  if (!targetUrlStr) {
    return new Response(JSON.stringify({ error: 'Missing url parameter' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
    });
  }

  try {
    const targetUrl = new URL(targetUrlStr);
    const cover = await fetchPublicCover(targetUrl, request.method);
    if (cover) return cover;

    // Security check: only allow proxying to known lyric provider domains over http/https without credentials or custom ports.
    if (!isValidLyricProxyUrl(targetUrl, isAllowedLyricProxyHost)) {
      return new Response(JSON.stringify({ error: 'Forbidden: Domain not allowed' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
      });
    }

    // Filter headers to forward
    const headers = new Headers();
    request.headers.forEach((value, key) => {
      if (!LYRIC_PROXY_IGNORED_FORWARD_HEADERS.has(key.toLowerCase())) {
        headers.set(key, value);
      }
    });

    const hasBody = ['POST', 'PUT', 'PATCH'].includes(request.method);
    const body = hasBody ? await request.clone().arrayBuffer() : undefined;

    const result = await fetchLyricProxyWithRedirects({
      initialUrl: targetUrl,
      method: request.method,
      headers,
      body,
      isAllowedHost: isAllowedLyricProxyHost,
    });

    if (!result.ok) {
      return new Response(JSON.stringify({ error: result.error }), {
        status: result.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
      });
    }

    const { response } = result;
    const responseHeaders = new Headers();
    for (const allowedHeader of LYRIC_PROXY_ALLOWED_RESPONSE_HEADERS) {
      const value = response.headers.get(allowedHeader);
      if (value) {
        responseHeaders.set(allowedHeader, value);
      }
    }
    if (!responseHeaders.has('content-type')) {
      responseHeaders.set('Content-Type', 'application/octet-stream');
    }
    responseHeaders.set('X-Content-Type-Options', 'nosniff');

    // Add CORS headers to the response
    Object.entries(corsHeaders).forEach(([key, val]) => {
      responseHeaders.set(key, val);
    });

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error('Cloudflare Worker Proxy request failed:', error);
    return new Response(JSON.stringify({ error: 'Proxy request failed', details: String(error) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
    });
  }
}
