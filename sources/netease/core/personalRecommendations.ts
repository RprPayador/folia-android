import type { NeteaseAnswer } from './netease';

// Semantic filtering for account-generated NetEase personal playlists (radar & MGC), rejecting generic/UGC/chart feeds.

export const NETEASE_MGC_RADAR_BLOCK_CODE = 'HOMEPAGE_BLOCK_MGC_PLAYLIST';
export const NETEASE_PERSONAL_RADAR_SPECIAL_TYPE = 100;
export const NETEASE_TOPLIST_SPECIAL_TYPE = 10;
export const NETEASE_OFFICIAL_RADAR_USER_TYPE = 10;

const MGC_ALGORITHM_PATTERN = /^(?:alg_)?mgc_/i;
const HOMEPAGE_MGC_OFFICIAL_ALG_PATTERN = /^official_image_/i;

const asRecord = (value: unknown): Record<string, unknown> | null => (
    value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
);

const toPositiveId = (value: unknown): number | null => {
    const num = Number(value);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
};

const readText = (value: unknown): string => (
    typeof value === 'string'
        ? value.trim()
        : typeof value === 'number' && Number.isFinite(value)
            ? String(value)
            : ''
);

const toHttpsUrl = (value: unknown): string | undefined => (
    typeof value === 'string' && value.trim()
        ? value.trim().replace(/^http:/i, 'https:')
        : undefined
);

const parseLogInfoMgcType = (logInfo: unknown): string | null => {
    if (typeof logInfo === 'string' && logInfo.trim()) {
        try {
            const parsed = asRecord(JSON.parse(logInfo));
            return typeof parsed?.mgc_type === 'string' && parsed.mgc_type.trim() ? parsed.mgc_type.trim() : null;
        } catch {
            return null;
        }
    }
    const obj = asRecord(logInfo);
    return typeof obj?.mgc_type === 'string' && obj.mgc_type.trim() ? obj.mgc_type.trim() : null;
};

/**
 * Determines by NetEase payload semantics (never by title heuristics) whether a `/recommend/resource` item
 * is an official machine-generated personal playlist for the signed-in account (e.g. Private Radar),
 * rejecting public UGC playlists, charts/toplists, editorial/featured lists, and generic recommendations.
 */
export const isPersonalGeneratedRecommendResource = (value: unknown): boolean => {
    const raw = asRecord(value);
    if (!raw) return false;
    if (toPositiveId(raw.id) === null) return false;

    const specialType = Number(raw.specialType);
    if (specialType === NETEASE_TOPLIST_SPECIAL_TYPE) return false;
    if (typeof raw.ToplistType === 'string' && raw.ToplistType.trim().length > 0) return false;
    if (specialType === NETEASE_PERSONAL_RADAR_SPECIAL_TYPE) return true;

    const alg = typeof raw.alg === 'string' ? raw.alg.trim() : '';
    if (!MGC_ALGORITHM_PATTERN.test(alg)) return false;

    // Require official NetEase radar creator metadata when creator is present so UGC playlists cannot match.
    const creator = asRecord(raw.creator);
    if (creator && creator.userType !== undefined && creator.userType !== null) {
        return Number(creator.userType) === NETEASE_OFFICIAL_RADAR_USER_TYPE;
    }
    return true;
};

/** Filters raw `/recommend/resource` playlist records down to account-generated personal playlists only. */
export const filterPersonalGeneratedRecommendResources = (list: unknown): NeteaseAnswer[] => (
    Array.isArray(list)
        ? list.filter((item): item is NeteaseAnswer => isPersonalGeneratedRecommendResource(item))
        : []
);

/**
 * Extracts account-generated personal radar playlists from `/homepage/block/page` strictly by block and
 * resource semantics (`HOMEPAGE_BLOCK_MGC_PLAYLIST`, `resourceType === 'list'`, `specialType === 100` / MGC metadata),
 * ignoring generic recommended playlists, charts, VIP/hot lists, and editorial blocks.
 */
export const extractPersonalHomepageRadarPlaylists = (response: unknown): NeteaseAnswer[] => {
    const root = asRecord(response);
    const blocks: unknown = asRecord(root?.data)?.blocks ?? root?.blocks;
    if (!Array.isArray(blocks)) return [];

    const results: NeteaseAnswer[] = [];
    const seenIds = new Set<number>();

    for (const rawBlock of blocks) {
        const block = asRecord(rawBlock);
        if (!block || block.blockCode !== NETEASE_MGC_RADAR_BLOCK_CODE) continue;

        const blockSubtitle = readText(asRecord(asRecord(block.uiElement)?.subTitle)?.title);
        const creatives = Array.isArray(block.creatives) ? block.creatives : [];

        for (const rawCreative of creatives) {
            const creative = asRecord(rawCreative);
            if (!creative) continue;
            const resources = Array.isArray(creative.resources) && creative.resources.length > 0
                ? creative.resources
                : [creative];

            for (const rawResource of resources) {
                const resource = asRecord(rawResource);
                if (!resource) continue;

                const resourceType = readText(resource.resourceType ?? creative.creativeType).toLowerCase();
                if (resourceType !== 'list') continue;

                const id = toPositiveId(resource.resourceId ?? creative.creativeId ?? resource.id);
                if (id === null || seenIds.has(id)) continue;

                const extInfo = asRecord(resource.resourceExtInfo);
                const specialType = Number(extInfo?.specialType ?? resource.specialType ?? creative.specialType);
                if (specialType === NETEASE_TOPLIST_SPECIAL_TYPE) continue;

                const alg = readText(resource.alg ?? creative.alg);
                const mgcType = parseLogInfoMgcType(resource.logInfo ?? creative.logInfo);
                const hasPersonalSemantics = specialType === NETEASE_PERSONAL_RADAR_SPECIAL_TYPE
                    || Boolean(mgcType)
                    || MGC_ALGORITHM_PATTERN.test(alg)
                    || HOMEPAGE_MGC_OFFICIAL_ALG_PATTERN.test(alg);
                if (!hasPersonalSemantics) continue;

                const resUi = asRecord(resource.uiElement);
                const creativeUi = asRecord(creative.uiElement);
                const title = readText(
                    asRecord(resUi?.mainTitle)?.title
                    ?? asRecord(creativeUi?.mainTitle)?.title
                    ?? resource.name,
                );
                if (!title) continue;

                const subTitle = readText(
                    asRecord(resUi?.subTitle)?.title
                    ?? asRecord(creativeUi?.subTitle)?.title
                    ?? blockSubtitle,
                );
                const coverUrl = toHttpsUrl(
                    asRecord(resUi?.image)?.imageUrl
                    ?? asRecord(creativeUi?.image)?.imageUrl,
                );
                const playCount = Number(extInfo?.playCount);

                seenIds.add(id);
                results.push({
                    id,
                    name: title,
                    ...(coverUrl ? { picUrl: coverUrl } : {}),
                    ...(subTitle ? { copywriter: subTitle } : {}),
                    ...(Number.isFinite(playCount) && playCount >= 0 ? { playCount } : {}),
                    specialType: Number.isFinite(specialType) ? specialType : NETEASE_PERSONAL_RADAR_SPECIAL_TYPE,
                    alg,
                });
            }
        }
    }

    return results;
};
