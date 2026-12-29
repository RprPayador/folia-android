// packages/folium-source-kit/src/jsonRecord.ts
// 第三方音源响应载荷的运行时类型窄化与异常规范化纯函数（零外部依赖，遵守 D308）。

export type JsonRecord = Record<string, unknown>;

/** 将未知值窄化为普通 JSON 记录对象（排除 null 与数组）。 */
export const asRecord = (value: unknown): JsonRecord | null => (
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as JsonRecord
        : null
);

/** 将未知值窄化为普通 JSON 记录数组，非对象元素会被过滤。 */
export const asRecords = (value: unknown): JsonRecord[] => (
    Array.isArray(value)
        ? value.map(asRecord).filter((item): item is JsonRecord => item !== null)
        : []
);

/** 仅当值为字符串时原样返回，否则返回空串。 */
export const readString = (value: unknown): string => (
    typeof value === 'string' ? value : ''
);

/** 读取标量文本：字符串原样，有限数字与布尔转字符串，其余返回空串。 */
export const readText = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    if (typeof value === 'boolean') return String(value);
    return '';
};

/** 读取有限数字（支持数字字符串），非有限或不可解析时返回 undefined。 */
export const readNumber = (value: unknown): number | undefined => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
};

/** 仅当值为布尔类型时返回该值，否则返回 undefined。 */
export const readBoolean = (value: unknown): boolean | undefined => (
    typeof value === 'boolean' ? value : undefined
);

/** 按键路径逐层安全读取嵌套记录字段，中途遇到非记录对象时返回 undefined。 */
export const readPath = (value: unknown, path: readonly string[]): unknown => {
    let current: unknown = value;
    for (const key of path) {
        const record = asRecord(current);
        if (!record) return undefined;
        current = record[key];
    }
    return current;
};

/** 将任意捕获到的异常或拒绝值规范化为 Error 实例，同时保留原始 cause。 */
export const toError = (thrown: unknown, fallback = 'Unknown error'): Error => {
    if (thrown instanceof Error) return thrown;
    if (typeof thrown === 'string' && thrown) return new Error(thrown, { cause: thrown });
    const record = asRecord(thrown);
    if (record && typeof record.message === 'string' && record.message) {
        return new Error(record.message, { cause: thrown });
    }
    return new Error(fallback, { cause: thrown });
};
