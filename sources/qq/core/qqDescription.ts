import type { FoliumSourceCollection } from '@folia/folium';

// sources/qq/core/qqDescription.ts
// QQ 音乐歌单、专辑、歌手与榜单简介的纯文本规范化：把历史接口里的 <br>、\r\n 与 HTML 实体转成普通换行和字符，
// 避免在纯文本视图里露出原始标记。

const NAMED_ENTITIES = new Map<string, string>([
    ['nbsp', ' '],
    ['quot', '"'],
    ['apos', "'"],
    ['lt', '<'],
    ['gt', '>'],
    ['amp', '&'],
]);

const HTML_ENTITY_RE = /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi;

const decodeHtmlEntity = (
    match: string,
    hex: string | undefined,
    dec: string | undefined,
    named: string | undefined,
): string => {
    if (named !== undefined) {
        return NAMED_ENTITIES.get(named.toLowerCase()) ?? match;
    }
    const codePoint = hex !== undefined
        ? Number.parseInt(hex, 16)
        : Number.parseInt(dec ?? '', 10);
    if (!Number.isSafeInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        return match;
    }
    return String.fromCodePoint(codePoint);
};

/** 将 QQ 音乐简介里的 `<br>`、`\r\n` 与 HTML 实体规范化为纯文本。 */
export const normalizeQqDescription = (description: unknown): string => {
    if (typeof description !== 'string') return '';
    return description
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(HTML_ENTITY_RE, decodeHtmlEntity)
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
};

/** 清洗缓存集合里的简介；未定义或结果未变化时返回原引用，避免无谓重建对象。 */
export const withNormalizedQqDescription = (collection: FoliumSourceCollection): FoliumSourceCollection => {
    if (collection.description === undefined) return collection;
    const description = normalizeQqDescription(collection.description);
    return description === collection.description ? collection : { ...collection, description };
};
