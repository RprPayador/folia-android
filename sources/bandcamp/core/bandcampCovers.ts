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

const ALBUM_ART_PATH_PATTERN = /^(\/img\/a\d+)_(\d+)\.(jpe?g|png|webp)$/i;
const PHOTO_PATH_PATTERN = /^(\/img\/00\d+)_(\d+)\.(jpe?g|png|webp)$/i;

export const bandcampArtUrl = (artId: string | number | null | undefined, formatCode = 10): string | undefined => {
    const clean = String(artId ?? '').trim().replace(/^a/i, '');
    if (!clean || !/^\d+$/.test(clean) || clean === '0') return undefined;
    return `https://f4.bcbits.com/img/a${clean}_${formatCode}.jpg`;
};

/** Builds a Bandcamp fan/artist `00`-prefixed photo URL (`_41` is Bandcamp's 210x210 profile avatar format). */
export const bandcampPhotoUrl = (photoId: string | number | null | undefined, formatCode = 41): string | undefined => {
    const clean = String(photoId ?? '').trim().replace(/^0+/, '');
    if (!clean || !/^\d+$/.test(clean)) return undefined;
    const padded = clean.length >= 9 ? `00${clean}` : clean.padStart(10, '0');
    return `https://f4.bcbits.com/img/${padded}_${formatCode}.jpg`;
};

const selectFormatCode = (size: number): number => {
    const target = Math.max(1, Math.round(size));
    const bucket = SIZE_BUCKETS.find(item => item.maxSize >= target);
    return bucket ? bucket.code : 10;
};

export const bandcampCovers: FoliumSourceCovers = {
    hosts: BANDCAMP_COVER_HOSTS,

    sized(url, size) {
        // Protect `00`-prefixed fan/artist photos from being rewritten with album-art format codes.
        if (PHOTO_PATH_PATTERN.test(url.pathname)) return null;
        const match = ALBUM_ART_PATH_PATTERN.exec(url.pathname);
        if (!match) return null;
        url.pathname = `${match[1]}_${selectFormatCode(size)}.${match[3]}`;
        return url.toString();
    },

    identity(url) {
        const match = ALBUM_ART_PATH_PATTERN.exec(url.pathname) ?? PHOTO_PATH_PATTERN.exec(url.pathname);
        if (!match) return null;
        return `bandcamp:${match[1]}`;
    },

    original(url) {
        if (PHOTO_PATH_PATTERN.test(url.pathname)) return null;
        const match = ALBUM_ART_PATH_PATTERN.exec(url.pathname);
        if (!match) return null;
        url.pathname = `${match[1]}_0.${match[3]}`;
        return url.toString();
    },

    requestedSize(url) {
        if (PHOTO_PATH_PATTERN.test(url.pathname)) return null;
        const match = ALBUM_ART_PATH_PATTERN.exec(url.pathname);
        if (!match) return undefined;
        const code = Number(match[2]);
        return CODE_TO_WIDTH[code] ?? null;
    },
};
