import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerWebSource } from '@/services/onlineMusic/web/netease';
import { fetchCoverBlob } from '@/services/coverCache';
import { getSizedCoverUrl, isCoverFetchedThroughProxy } from '@/utils/coverUrl';
import { resolveCorsSafeImageUrl } from '@/utils/colorExtractor';
import { fetchPublicCover } from '../../../api-ts/_lib/publicCover';

// Exercise the actual source registration and the shared web relay used by development and deployments.
afterEach(() => vi.unstubAllGlobals());

describe('public cover byte reads', () => {
    it('relays only artwork reads and preserves the display URL, size and Electron path', async () => {
        registerWebSource();
        for (const host of ['music.126.net', 'p1.music.126.net', 'p2.music.126.net', 'p3.music.126.net', 'p4.music.126.net']) {
            expect(isCoverFetchedThroughProxy(`https://${host}/a.jpg`)).toBe(true);
        }
        for (const host of ['other.126.net', 'music.126.net.example', 'p3.music.126.net:1234', 'user@p3.music.126.net']) {
            expect(isCoverFetchedThroughProxy(`https://${host}/a.jpg`)).toBe(false);
        }
        const url = getSizedCoverUrl('https://p1.music.126.net/a.jpg', 256);
        expect(url).toBe('https://p1.music.126.net/a.jpg?param=256y256');
        const proxyUrl = `/api/lyric-proxy?url=${encodeURIComponent(url)}`;
        expect(resolveCorsSafeImageUrl(url)).toBe(proxyUrl);
        const fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array([1])));
        vi.stubGlobal('fetch', fetch);
        await fetchCoverBlob(url);
        expect(fetch).toHaveBeenCalledWith(proxyUrl, { mode: 'cors' });
        vi.stubGlobal('window', { electron: {} });
        expect(resolveCorsSafeImageUrl(url)).toBe(url);
    });

    it('fetches anonymously, rechecks redirects, and only returns raster images', async () => {
        const url = new URL('https://p4.music.126.net/a.jpg');
        const fetch = vi.fn().mockResolvedValueOnce(new Response(null, {
            status: 302, headers: { Location: 'https://p3.music.126.net/b.jpg' },
        })).mockResolvedValueOnce(new Response(new Uint8Array([42]), { headers: { 'Content-Type': 'image/jpg' } }));
        vi.stubGlobal('fetch', fetch);
        const image = await fetchPublicCover(url, 'GET');
        expect(await image?.arrayBuffer()).toEqual(new Uint8Array([42]).buffer);
        expect(image?.headers.get('Access-Control-Allow-Origin')).toBe('*');
        expect(fetch).toHaveBeenLastCalledWith('https://p3.music.126.net/b.jpg', {
            method: 'GET', headers: { Accept: 'image/*' }, credentials: 'omit', redirect: 'manual',
        });
        expect((await fetchPublicCover(url, 'POST'))?.status).toBe(405);
        expect((await fetchPublicCover(new URL('http://music.126.net/a.jpg'), 'GET'))?.status).toBe(403);
        fetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://other.example/a' } }));
        expect((await fetchPublicCover(url, 'GET'))?.status).toBe(403);
        expect(fetch).toHaveBeenCalledTimes(3);
        fetch.mockResolvedValueOnce(new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }));
        expect((await fetchPublicCover(url, 'GET'))?.status).toBe(415);
    });
});
