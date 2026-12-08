import type { FoliumSourceCovers } from '@folia/folium';

// Cover artwork sizing and identity rules for Bandcamp's bcbits.com image CDN.

export const BANDCAMP_COVER_HOSTS: readonly string[] = ['*.bcbits.com'];

// Standard Bandcamp square image format codes in ascending pixel width order.
const SIZE_BUCKETS: ReadonlyArray<{ maxSize: number; code: number; width: number }> = [
    { maxSize: 100, code: 3, width: 100 },
    { maxSize: 210, code: 9, width: 210 },
    { maxSize: 350, code: 2, width: 350 },
    { maxSize: 700, code: 5, width: 700 },
    { maxSize: 1200, code: 10, width: 1200 },
];

const CODE_TO_WIDTH: Readonly<Record<number, number>> = {
    3: 100,
    7: 150,
    9: 210,
    2: 350,
    4: 300,
    5: 700,
    16: 700,
    10: 1200,
    0: 3000,
};

const ART_PATH_PATTERN = /^(\/img\/[a-z]?\d+)_(\d+)\.(jpe?g|png|webp)$/i;

export const bandcampArtUrl = (artId: string | number | null | undefined, formatCode = 10): string | undefined => {
    const clean = String(artId ?? '').trim().replace(/^a/i, '');
    if (!clean || !/^\d+$/.test(clean) || clean === '0') return undefined;
    return `https://f4.bcbits.com/img/a${clean}_${formatCode}.jpg`;
};

const selectFormatCode = (size: number): number => {
    const target = Math.max(1, Math.round(size));
    const bucket = SIZE_BUCKETS.find(item => item.maxSize >= target);
    return bucket ? bucket.code : 10;
};

export const bandcampCovers: FoliumSourceCovers = {
    hosts: BANDCAMP_COVER_HOSTS,

    sized(url, size) {
        const match = ART_PATH_PATTERN.exec(url.pathname);
        if (!match) return null;
        url.pathname = `${match[1]}_${selectFormatCode(size)}.${match[3]}`;
        return url.toString();
    },

    identity(url) {
        const match = ART_PATH_PATTERN.exec(url.pathname);
        if (!match) return null;
        return `bandcamp:${match[1]}`;
    },

    original(url) {
        const match = ART_PATH_PATTERN.exec(url.pathname);
        if (!match) return null;
        url.pathname = `${match[1]}_0.${match[3]}`;
        return url.toString();
    },

    requestedSize(url) {
        const match = ART_PATH_PATTERN.exec(url.pathname);
        if (!match) return undefined;
        const code = Number(match[2]);
        return CODE_TO_WIDTH[code] ?? null;
    },
};
