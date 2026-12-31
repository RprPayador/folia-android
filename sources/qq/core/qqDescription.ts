import type { FoliumSourceCollection } from '@folia/folium';
import { readString } from '@folia/folium-source-kit';

// sources/qq/core/qqDescription.ts
// QQ 音乐集合简介的纯文本规范化：统一换行、单次解码常见 HTML 实体并折叠多余空行。

const NAMED_HTML_ENTITIES = new Map<string, string>([
    ['nbsp', ' '],
    ['quot', '"'],
    ['apos', "'"],
    ['lt', '<'],
    ['gt', '>'],
    ['amp', '&'],
]);

const decodeHtmlEntity = (match: string, decimal?: string, hex?: string, named?: string): string => {
    if (named) {
        return NAMED_HTML_ENTITIES.get(named.toLowerCase()) ?? match;
    }
    const codePoint = decimal !== undefined
        ? Number.parseInt(decimal, 10)
        : hex !== undefined
            ? Number.parseInt(hex, 16)
            : Number.NaN;
    if (
        !Number.isFinite(codePoint)
        || codePoint <= 0
        || codePoint > 0x10ffff
        || (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
        return match;
    }
    return String.fromCodePoint(codePoint);
};

/** 将 QQ 音乐返回的原始简介（含 `<br>`、`\\r\\n` 与 HTML 实体）规范化为纯文本。 */
export const normalizeQqDescription = (description: unknown): string => {
    const raw = readString(description);
    if (!raw) return '';
    return raw
        .replace(/\r\n?/g, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, decodeHtmlEntity)
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(/\n(?:[ \t]*\n)+/g, '\n\n')
        .trim();
};

/** 清洗集合上已存在的简介字段；未定义或清洗前后无变化时返回原引用。 */
export const withNormalizedQqDescription = (collection: FoliumSourceCollection): FoliumSourceCollection => {
    if (collection.description === undefined) return collection;
    const description = normalizeQqDescription(collection.description);
    return description === collection.description ? collection : { ...collection, description };
};
