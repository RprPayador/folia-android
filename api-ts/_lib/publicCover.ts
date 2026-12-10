// Anonymous raster artwork reads shared by the Vercel, Docker, Worker and Vite relays.
const isArtworkHost = (url: URL) => url.hostname === 'music.126.net' || url.hostname.endsWith('.music.126.net');
const isArtworkUrl = (url: URL) => isArtworkHost(url) && url.protocol === 'https:'
    && !url.port && !url.username && !url.password;
const rasterMime = /^image\/(?:jpe?g|png|webp|gif|avif|bmp)$/i;

/** Returns null for hosts handled by the existing lyric relay. */
export async function fetchPublicCover(target: URL, method: string): Promise<Response | null> {
    if (!isArtworkHost(target)) return null;
    const error = (status: number) => new Response(null, {
        status, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
    });
    if (method !== 'GET' && method !== 'HEAD') return error(405);
    for (let hop = 0; hop <= 5; hop++) {
        if (!isArtworkUrl(target)) return error(403);
        const upstream = await fetch(target.href, {
            method, headers: { Accept: 'image/*' }, credentials: 'omit', redirect: 'manual',
        });
        if ([301, 302, 303, 307, 308].includes(upstream.status)) {
            await upstream.body?.cancel();
            const location = upstream.headers.get('location');
            if (!location) return error(502);
            target = new URL(location, target);
            continue;
        }
        const type = upstream.headers.get('content-type')?.split(';')[0].trim() ?? '';
        if (upstream.status !== 200 || !rasterMime.test(type)) {
            await upstream.body?.cancel();
            return error(upstream.status >= 400 ? upstream.status : 415);
        }
        return new Response(upstream.body, {
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'public, max-age=86400',
                'Content-Type': type,
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }
    return error(502);
}
