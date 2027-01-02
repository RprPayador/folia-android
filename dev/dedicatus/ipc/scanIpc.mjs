import fs from 'node:fs';
import path from 'node:path';
// dev/dedicatus/ipc/scanIpc.mjs
// 读出主进程注册的 IPC 通道、主进程推送通道、动态前缀通道表、preload 调用/暴露键和 Window.electron 类型键
// （零依赖，按文本扫描）。D605（通道的信任级别与来源校验）和 D606（preload、主进程与类型三处一致）的契约测试用它。

const listCjs = (root, dir) => {
    const fullDir = path.join(root, dir);
    if (!fs.existsSync(fullDir)) return [];
    return fs.readdirSync(fullDir, { withFileTypes: true }).flatMap(entry => {
        const relative = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : listCjs(root, relative);
        return entry.name.endsWith('.cjs') ? [relative] : [];
    });
};

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/**
 * 去掉 `//` 和 `/* ... *\/` 注释，保留换行和字符偏移，字符串与模板字面量内的内容保持不动。
 */
const stripCommentsKeepLines = text => {
    let out = '';
    let i = 0;
    const len = text.length;
    while (i < len) {
        const ch = text[i];
        const next = text[i + 1];
        if (ch === "'" || ch === '"' || ch === '`') {
            const quote = ch;
            out += ch;
            i += 1;
            while (i < len) {
                const c = text[i];
                out += c;
                if (c === '\\' && i + 1 < len) {
                    out += text[i + 1];
                    i += 2;
                    continue;
                }
                i += 1;
                if (c === quote) break;
            }
            continue;
        }
        if (ch === '/' && next === '/') {
            out += '  ';
            i += 2;
            while (i < len && text[i] !== '\n') {
                out += ' ';
                i += 1;
            }
            continue;
        }
        if (ch === '/' && next === '*') {
            out += '  ';
            i += 2;
            while (i < len) {
                if (text[i] === '*' && text[i + 1] === '/') {
                    out += '  ';
                    i += 2;
                    break;
                }
                out += text[i] === '\n' ? '\n' : ' ';
                i += 1;
            }
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
};

/** 跳过从 `index` 开始的字符串/模板字面量，返回闭合引号之后的索引。 */
const skipStringLiteral = (text, index) => {
    const quote = text[index];
    let i = index + 1;
    while (i < text.length) {
        if (text[i] === '\\') {
            i += 2;
            continue;
        }
        if (text[i] === quote) return i + 1;
        i += 1;
    }
    return text.length;
};

/** 从 `openIndex`（`openChar` 位置）起找到配对的 `closeChar` 索引；找不到返回 -1。 */
const findMatchingDelim = (text, openIndex, openChar = '{', closeChar = '}') => {
    let depth = 0;
    let i = openIndex;
    while (i < text.length) {
        const ch = text[i];
        if (ch === "'" || ch === '"' || ch === '`') {
            i = skipStringLiteral(text, i);
            continue;
        }
        if (ch === openChar) depth += 1;
        else if (ch === closeChar) {
            depth -= 1;
            if (depth === 0) return i;
        }
        i += 1;
    }
    return -1;
};

const collectStringConstants = cleaned => {
    const consts = new Map();
    for (const match of cleaned.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(['"`])([^'"`${}\n]+)\2\s*;/g)) {
        consts.set(match[1], match[3]);
    }
    return consts;
};

/**
 * 找出同文件里把第一个参数直接转发给 `(webContents|contents|target).send(param, ...)` 的本地辅助函数。
 * @returns {{ name: string, declStart: number, declEnd: number }[]}
 */
const collectLocalPushHelpers = cleaned => {
    const helpers = [];
    const seen = new Set();
    const patterns = [
        /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\(\s*([A-Za-z_$][\w$]*)[^)]*\)|([A-Za-z_$][\w$]*))\s*=>\s*\{/g,
        /\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)[^)]*\)\s*\{/g,
    ];
    for (const pattern of patterns) {
        for (const match of cleaned.matchAll(pattern)) {
            const name = match[1];
            const param = match[2] ?? match[3];
            if (!name || !param || seen.has(name)) continue;
            const openBrace = match.index + match[0].length - 1;
            const closeBrace = findMatchingDelim(cleaned, openBrace, '{', '}');
            if (closeBrace === -1) continue;
            const body = cleaned.slice(openBrace, closeBrace + 1);
            const sendRe = new RegExp(String.raw`\b(?:webContents|contents|target)\s*\??\.\s*send\s*\(\s*${param}\b`);
            if (sendRe.test(body)) {
                seen.add(name);
                helpers.push({ name, declStart: match.index, declEnd: closeBrace + 1 });
            }
        }
    }
    return helpers;
};

/** 从实参起点解析字符串字面量或同文件字符串常量，返回通道名或 null。 */
const resolveChannelArg = (slice, consts) => {
    const literal = /^(['"`])([^'"`${}\n]+)\1(?=\s*[,)])/.exec(slice);
    if (literal) return literal[2];
    const ident = /^([A-Za-z_$][\w$]*)(?=\s*[,)])/.exec(slice);
    if (ident && consts.has(ident[1])) return consts.get(ident[1]);
    return null;
};

/**
 * 收 `event` 的守卫开头，前面允许有注释：第一条语句是 `if (!isX(event))` / `if (!isX(event.sender))`
 * （前面可以用 `||` 连着别的条件，比如只在某个平台上开放：`if (process.platform !== 'win32' || !isX(event.sender))`；
 * `&&` 连着的不算，那样只在条件成立时才校验），或者 `assertX(event)`。
 */
const GUARD_FIRST_STATEMENT = /^(?:async\s+)?(?:function\s*\w*\s*)?\(?\s*(?:event|_event|e)\b[^{]*\{\s*(?:\/\/[^\n]*\n\s*)*(?:if\s*\(\s*(?:[^{&]*?\|\|\s*)?!\s*is\w+\(\s*(?:event|e)(?:\.sender)?\s*\)|assert\w*\(\s*(?:event|e)\s*\))/;
/** 表达式体直接按来源二选一：`(event) => (isX(event.sender) ? 真的值 : 受限的值)`。 */
const GUARD_TERNARY = /^(?:async\s+)?\(?\s*(?:event|e)\s*\)?\s*=>\s*\(?\s*is\w+\(\s*(?:event|e)(?:\.sender)?\s*\)\s*\?/;

/**
 * 校验来源的处理函数工厂：名字 → 定义它的文件、它交给 isTrusted 的是什么（event 还是 webContents）、
 * 工厂本身校验来源的那一句。契约测试读这些文件，确认工厂还在校验。
 * @type {Record<string, { file: string, trustedTakes: 'event' | 'webContents', check: RegExp }>}
 */
export const GUARD_FACTORIES = {
    createSenderGuardedHandler: { file: 'electron/ipcAccessGuard.cjs', trustedTakes: 'event', check: /if \(!isTrusted\(event\)\)/ },
};

const FACTORY_NAMES = Object.keys(GUARD_FACTORIES).join('|');
/** 同一文件里直接交回守卫工厂结果的本地包装：`const guarded = (…) => createSenderGuardedHandler(`、`function guarded(…) { return createSenderGuardedHandler(`。 */
const LOCAL_WRAPPERS = new RegExp(String.raw`(?:\b(?:const|let)\s+(\w+)\s*=\s*(?:\([^)]*\)|\w+)\s*=>\s*\(?\s*|\bfunction\s+(\w+)\s*\([^)]*\)\s*\{\s*return\s+)(${FACTORY_NAMES})\(`, 'g');
/** 交给工厂的判断函数：只认 `isTrusted: isX` 这种直接给名字的；写成箭头函数的自己决定交什么，不追究（null）。 */
const trustedCheckOf = text => /isTrusted:\s*([\w.]+)\b(?!\s*\()/.exec(text)?.[1] ?? null;

/**
 * 本文件里守卫工厂的本地包装（#654：同一组通道共用一个 `guarded(channel, handler)`）：包装名 → 工厂、交给工厂的判断函数。
 * @returns {Map<string, { factory: string, isTrusted: string | null }>}
 */
const localWrappers = text => {
    const wrappers = new Map();
    for (const match of text.matchAll(LOCAL_WRAPPERS)) {
        const body = text.slice(match.index, match.index + match[0].length + 600);
        wrappers.set(match[1] ?? match[2], { factory: match[3], isTrusted: trustedCheckOf(body) });
    }
    return wrappers;
};

/**
 * 主进程注册的通道。经本地包装交给守卫工厂的，factory 记工厂、via 记包装名。
 * @returns {{ file: string, line: number, channel: string, kind: string, guarded: boolean, factory: string | null, isTrusted: string | null, via?: string }[]}
 */
export function scanMainChannels(root) {
    const found = [];
    for (const file of listCjs(root, 'electron')) {
        if (file === 'electron/preload.cjs') continue;
        const text = fs.readFileSync(path.join(root, file), 'utf8');
        const wrappers = localWrappers(text);
        for (const match of text.matchAll(/ipcMain\.(handle|on|handleOnce|once)\(\s*(['"`])([^'"`]+)\2\s*,\s*/g)) {
            const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 600);
            const direct = Object.keys(GUARD_FACTORIES).find(name => rest.startsWith(`${name}(`)) ?? null;
            const via = direct ? null : [...wrappers.keys()].find(name => rest.startsWith(`${name}(`)) ?? null;
            const factory = direct ?? (via ? wrappers.get(via).factory : null);
            found.push({
                file,
                line: lineOf(text, match.index),
                channel: match[3],
                kind: match[1],
                guarded: factory !== null || GUARD_FIRST_STATEMENT.test(rest) || GUARD_TERNARY.test(rest),
                factory,
                isTrusted: direct ? trustedCheckOf(rest) : via ? wrappers.get(via).isTrusted : null,
                ...(via ? { via } : {}),
            });
        }
    }
    return found;
}

/**
 * preload 调用的通道。
 * @returns {{ line: number, channel: string, kind: string }[]}
 */
export function scanPreloadChannels(root) {
    const text = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8');
    const cleaned = stripCommentsKeepLines(text);
    return [...cleaned.matchAll(/ipcRenderer\.(invoke|send|sendSync|on|once|removeListener|removeAllListeners)\(\s*(['"`])([^'"`]+)\2/g)]
        .map(match => ({ line: lineOf(text, match.index), channel: match[3], kind: match[1] }));
}

/**
 * 主进程向渲染进程推送的事件通道（`webContents.send` / `contents.send` / `target.send`，含同文件常量与本地转发函数）。
 * @returns {{ file: string, line: number, channel: string, via?: string }[]}
 */
export function scanMainPushChannels(root) {
    const found = [];
    for (const file of listCjs(root, 'electron')) {
        if (file === 'electron/preload.cjs') continue;
        const text = fs.readFileSync(path.join(root, file), 'utf8');
        const cleaned = stripCommentsKeepLines(text);
        const consts = collectStringConstants(cleaned);
        for (const match of cleaned.matchAll(/\b(?:webContents|contents|target)\s*\??\.\s*send\s*\(\s*/g)) {
            const argSlice = cleaned.slice(match.index + match[0].length, match.index + match[0].length + 200);
            const channel = resolveChannelArg(argSlice, consts);
            if (channel) {
                found.push({ file, line: lineOf(text, match.index), channel });
            }
        }
        for (const helper of collectLocalPushHelpers(cleaned)) {
            const callRe = new RegExp(String.raw`(?<![.\w$])${helper.name}\s*\(\s*`, 'g');
            for (const match of cleaned.matchAll(callRe)) {
                if (match.index >= helper.declStart && match.index < helper.declEnd) continue;
                const before = cleaned.slice(Math.max(0, match.index - 20), match.index);
                if (/\bfunction\s+$/.test(before)) continue;
                const argSlice = cleaned.slice(match.index + match[0].length, match.index + match[0].length + 200);
                const channel = resolveChannelArg(argSlice, consts);
                if (channel) {
                    found.push({ file, line: lineOf(text, match.index), channel, via: helper.name });
                }
            }
        }
    }
    return found;
}

/**
 * 提取 JS 对象字面量顶层属性键（假设 `cleaned` 已去除注释并保留偏移）。
 * @returns {{ key: string, line: number }[]}
 */
const extractObjectTopLevelKeys = (text, cleaned, openBrace) => {
    const closeBrace = findMatchingDelim(cleaned, openBrace, '{', '}');
    if (closeBrace === -1) return [];
    const keys = [];
    let i = openBrace + 1;
    while (i < closeBrace) {
        while (i < closeBrace && /\s/.test(cleaned[i])) i += 1;
        if (i >= closeBrace) break;
        if (cleaned[i] === ',') {
            i += 1;
            continue;
        }
        const slice = cleaned.slice(i, closeBrace);
        let key = null;
        let advance = 0;
        const quoted = /^(['"])([^'"]+)\1\s*:/.exec(slice);
        if (quoted) {
            key = quoted[2];
            advance = quoted[0].length;
        } else {
            const ident = /^(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?::|\(|(?=,|$))/.exec(slice);
            if (ident) {
                key = ident[1];
                advance = ident[0].length;
            }
        }
        if (key) {
            keys.push({ key, line: lineOf(text, i) });
            i += advance;
        }
        let brace = 0;
        let paren = 0;
        let bracket = 0;
        while (i < closeBrace) {
            const ch = cleaned[i];
            if (ch === "'" || ch === '"' || ch === '`') {
                i = skipStringLiteral(cleaned, i);
                continue;
            }
            if (ch === '{') brace += 1;
            else if (ch === '}') brace -= 1;
            else if (ch === '(') paren += 1;
            else if (ch === ')') paren -= 1;
            else if (ch === '[') bracket += 1;
            else if (ch === ']') bracket -= 1;
            else if (ch === ',' && brace === 0 && paren === 0 && bracket === 0) {
                i += 1;
                break;
            }
            i += 1;
        }
    }
    return keys;
};

/**
 * 提取 `electron/preload.cjs` 中 `contextBridge.exposeInMainWorld('electron', { ... })` 暴露的顶层键。
 * @returns {{ key: string, line: number }[]}
 */
export function scanPreloadExposedKeys(root) {
    const text = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8');
    const cleaned = stripCommentsKeepLines(text);
    const match = /\bcontextBridge\s*\.\s*exposeInMainWorld\s*\(\s*(['"`])electron\1\s*,\s*\{/.exec(cleaned);
    if (!match) return [];
    const openBrace = match.index + match[0].length - 1;
    return extractObjectTopLevelKeys(text, cleaned, openBrace);
}

/**
 * 提取 TypeScript 对象类型字面量顶层成员键（支持可选 `?`、`readonly`、嵌套对象、泛型与方法签名）。
 * @returns {{ key: string, line: number }[]}
 */
const extractTsTypeTopLevelKeys = (text, cleaned, openBrace) => {
    const closeBrace = findMatchingDelim(cleaned, openBrace, '{', '}');
    if (closeBrace === -1) return [];
    const keys = [];
    let i = openBrace + 1;
    while (i < closeBrace) {
        while (i < closeBrace && /[\s;,]/.test(cleaned[i])) i += 1;
        if (i >= closeBrace) break;
        const slice = cleaned.slice(i, closeBrace);
        let key = null;
        let advance = 0;
        const quoted = /^(?:readonly\s+)?(['"])([^'"]+)\1\s*\??\s*(?::|\()/.exec(slice);
        if (quoted) {
            key = quoted[2];
            advance = quoted[0].length;
        } else {
            const ident = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*\??\s*(?::|\()/.exec(slice);
            if (ident) {
                key = ident[1];
                advance = ident[0].length;
            }
        }
        if (key) {
            keys.push({ key, line: lineOf(text, i) });
            i += advance;
        } else {
            i += 1;
        }
        let brace = 0;
        let paren = 0;
        let bracket = 0;
        let angle = 0;
        while (i < closeBrace) {
            const ch = cleaned[i];
            if (ch === "'" || ch === '"' || ch === '`') {
                i = skipStringLiteral(cleaned, i);
                continue;
            }
            if (ch === '{') brace += 1;
            else if (ch === '}') brace -= 1;
            else if (ch === '(') paren += 1;
            else if (ch === ')') paren -= 1;
            else if (ch === '[') bracket += 1;
            else if (ch === ']') bracket -= 1;
            else if (ch === '<') angle += 1;
            else if (ch === '>' && cleaned[i - 1] !== '=' && angle > 0) angle -= 1;
            else if ((ch === ';' || ch === ',') && brace === 0 && paren === 0 && bracket === 0 && angle === 0) {
                i += 1;
                break;
            }
            i += 1;
        }
    }
    return keys;
};

/**
 * 提取 `src/vite-env.d.ts` 中 `Window.electron` 声明的顶层键。
 * @returns {{ key: string, line: number }[]}
 */
export function scanElectronTypeKeys(root) {
    const text = fs.readFileSync(path.join(root, 'src/vite-env.d.ts'), 'utf8');
    const cleaned = stripCommentsKeepLines(text);
    const keys = [];
    for (const winMatch of cleaned.matchAll(/\binterface\s+Window\b[^{]*\{/g)) {
        const winOpen = winMatch.index + winMatch[0].length - 1;
        const winClose = findMatchingDelim(cleaned, winOpen, '{', '}');
        if (winClose === -1) continue;
        // 只在 Window 接口的顶层查找 electron?: { ... }
        let i = winOpen + 1;
        let depth = 0;
        while (i < winClose) {
            const ch = cleaned[i];
            if (ch === "'" || ch === '"' || ch === '`') {
                i = skipStringLiteral(cleaned, i);
                continue;
            }
            if (depth === 0) {
                const slice = cleaned.slice(i, winClose);
                const electronMatch = /^electron\s*\??\s*:\s*\{/.exec(slice);
                if (electronMatch) {
                    const electronOpen = i + electronMatch[0].length - 1;
                    keys.push(...extractTsTypeTopLevelKeys(text, cleaned, electronOpen));
                    const electronClose = findMatchingDelim(cleaned, electronOpen, '{', '}');
                    i = electronClose === -1 ? winClose : electronClose + 1;
                    continue;
                }
            }
            if (ch === '{') depth += 1;
            else if (ch === '}') depth -= 1;
            i += 1;
        }
    }
    return keys;
}

const collectStringLiterals = slice =>
    [...slice.matchAll(/(['"`])([^'"`${}\n]+)\1/g)].map(match => match[2]);

/**
 * 解析动态前缀通道表：`folia-mods:`（`electron/modSystem/foliumShared.json`）与
 * `hifi:`（`electron/hifi/hifiIpc.cjs` 及 `electron/hifi/mpris/mprisIpc.cjs`）。
 * @returns {Record<string, { invoke: string[], push: string[], sources: string[] }>}
 */
export function scanDynamicChannelTables(root) {
    /** @type {Record<string, { invoke: string[], push: string[], sources: string[] }>} */
    const tables = {};

    const foliumPath = path.join(root, 'electron/modSystem/foliumShared.json');
    if (fs.existsSync(foliumPath)) {
        const shared = JSON.parse(fs.readFileSync(foliumPath, 'utf8'));
        const invoke = [];
        const push = [];
        for (const [key, channel] of Object.entries(shared.channels ?? {})) {
            if (typeof channel !== 'string') continue;
            if (/^f[A-Z]/.test(key)) push.push(channel);
            else invoke.push(channel);
        }
        tables['folia-mods:'] = {
            invoke,
            push,
            sources: ['electron/modSystem/foliumShared.json'],
        };
    }

    const hifiPath = path.join(root, 'electron/hifi/hifiIpc.cjs');
    const mprisPath = path.join(root, 'electron/hifi/mpris/mprisIpc.cjs');
    if (fs.existsSync(hifiPath) || fs.existsSync(mprisPath)) {
        const invoke = [];
        const push = [];
        const sources = [];
        if (fs.existsSync(hifiPath)) {
            sources.push('electron/hifi/hifiIpc.cjs');
            const cleaned = stripCommentsKeepLines(fs.readFileSync(hifiPath, 'utf8'));
            const invokeMatch = /\bINVOKE_CHANNELS\s*=\s*(?:Object\.freeze\s*\(\s*)?\[/.exec(cleaned);
            if (invokeMatch) {
                const openBracket = invokeMatch.index + invokeMatch[0].length - 1;
                const closeBracket = findMatchingDelim(cleaned, openBracket, '[', ']');
                if (closeBracket !== -1) {
                    invoke.push(...collectStringLiterals(cleaned.slice(openBracket + 1, closeBracket)));
                }
            }
            const readResultMatch = /\bREAD_RESULT_CHANNEL\s*=\s*(['"`])([^'"`${}\n]+)\1/.exec(cleaned);
            if (readResultMatch) invoke.push(readResultMatch[2]);
            const pushMatch = /\bPUSH_CHANNELS\s*=\s*(?:Object\.freeze\s*\(\s*)?\{/.exec(cleaned);
            if (pushMatch) {
                const openBrace = pushMatch.index + pushMatch[0].length - 1;
                const closeBrace = findMatchingDelim(cleaned, openBrace, '{', '}');
                if (closeBrace !== -1) {
                    push.push(...collectStringLiterals(cleaned.slice(openBrace + 1, closeBrace)));
                }
            }
        }
        if (fs.existsSync(mprisPath)) {
            sources.push('electron/hifi/mpris/mprisIpc.cjs');
            const cleaned = stripCommentsKeepLines(fs.readFileSync(mprisPath, 'utf8'));
            const consts = collectStringConstants(cleaned);
            for (const [name, channel] of consts.entries()) {
                if (!channel.startsWith('hifi:')) continue;
                const handleRe = new RegExp(String.raw`\b(?:ipcMain\.)?handle\s*\(\s*${name}\b`);
                const sendRe = new RegExp(String.raw`\b(?:sendToMainWindow|(?:webContents|contents|target)\s*\??\.\s*send)\s*\(\s*${name}\b`);
                if (handleRe.test(cleaned)) invoke.push(channel);
                else if (sendRe.test(cleaned)) push.push(channel);
            }
        }
        tables['hifi:'] = { invoke, push, sources };
    }

    return tables;
}
