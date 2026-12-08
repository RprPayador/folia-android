import type { FoliumSourceCovers } from '@folia/folium';

// Cover artwork sizing and cache identity rules for SoundCloud's sndcdn.com image CDN.

export const SOUNDCLOUD_COVER_HOSTS: readonly string[] = ['*.sndcdn.com'];

const ARTWORK_SIZE_PATTERN = /^(.+)-(original|t500x500|crop|t300x300|large|t67x67|badge|small|tiny|mini)(\.(?:jpe?g|png|webp))$/i;

const TOKEN_TO_WIDTH: Readonly<Record<string, number>> = {
    mini: 16,
    tiny: 20,
    small: 32,
    badge: 47,
    t67x67: 67,
    large: 100,
    t300x300: 300,
    crop: 400,
    t500x500: 500,
    original: 1200,
};

const selectSizeToken = (size: number): string => {
    const target = Math.max(1, Math.round(size));
    if (target <= 100) return 'large';
    if (target <= 300) return 't300x300';
    return 't500x500';
};

/** Upgrades a SoundCloud artwork or avatar URL to crisp 500x500 resolution when possible. */
export const normalizeSoundCloudCoverUrl = (rawUrl: string | null | undefined): string | undefined => {
    const clean = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!clean) return undefined;
    try {
        const parsed = new URL(clean.startsWith('//') ? `https:${clean}` : clean);
        if (parsed.protocol === 'http:') parsed.protocol = 'https:';
        if (parsed.protocol !== 'https:') return undefined;
        const match = ARTWORK_SIZE_PATTERN.exec(parsed.pathname);
        if (match && match[2].toLowerCase() !== 't500x500' && match[2].toLowerCase() !== 'original') {
            parsed.pathname = `${match[1]}-t500x500${match[3]}`;
        }
        return parsed.toString();
    } catch {
        return undefined;
    }
};

export const soundcloudCovers: FoliumSourceCovers = {
    hosts: SOUNDCLOUD_COVER_HOSTS,

    sized(url, size) {
        const match = ARTWORK_SIZE_PATTERN.exec(url.pathname);
        if (!match) return null;
        url.pathname = `${match[1]}-${selectSizeToken(size)}${match[3]}`;
        return url.toString();
    },

    identity(url) {
        const match = ARTWORK_SIZE_PATTERN.exec(url.pathname);
        if (!match) return null;
        return `soundcloud:${match[1]}`;
    },

    original(url) {
        const match = ARTWORK_SIZE_PATTERN.exec(url.pathname);
        if (!match) return null;
        url.pathname = `${match[1]}-t500x500${match[3]}`;
        return url.toString();
    },

    requestedSize(url) {
        const match = ARTWORK_SIZE_PATTERN.exec(url.pathname);
        if (!match) return undefined;
        return TOKEN_TO_WIDTH[match[2].toLowerCase()] ?? null;
    },
};
