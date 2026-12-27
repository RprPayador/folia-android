import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// test/unit/android/androidPluginContract.test.ts
// Cross-platform static contract verification between Android's FoliaAndroidPlugin.kt and
// TypeScript's FoliaAndroidNativePlugin in src/utils/android/nativePlugin.ts.

const REPO_ROOT = path.resolve(__dirname, '../../..');
const KOTLIN_PLUGIN_PATH = path.join(
    REPO_ROOT,
    'android/app/src/main/java/top/izuna/foliamajor/android/FoliaAndroidPlugin.kt',
);
const TS_RUNTIME_PATH = path.join(REPO_ROOT, 'src/utils/android/nativePlugin.ts');

const kotlinSource = fs.readFileSync(KOTLIN_PLUGIN_PATH, 'utf8');
const tsSource = fs.readFileSync(TS_RUNTIME_PATH, 'utf8');

/** Finds the matching closing delimiter index (`}` or `)`) while skipping strings and comments. */
const findMatchingDelimiter = (source: string, openIndex: number, openChar: '{' | '(', closeChar: '}' | ')'): number => {
    let depth = 0;
    let inLineComment = false;
    let inBlockComment = false;
    let quote: '"' | '\'' | '`' | null = null;
    for (let i = openIndex; i < source.length; i += 1) {
        const ch = source[i];
        const next = source[i + 1];
        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i += 1;
            }
            continue;
        }
        if (quote) {
            if (ch === '\\') {
                i += 1;
                continue;
            }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '/' && next === '/') {
            inLineComment = true;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i += 1;
            continue;
        }
        if (ch === '"' || ch === '\'' || ch === '`') {
            quote = ch;
            continue;
        }
        if (ch === openChar) {
            depth += 1;
        } else if (ch === closeChar) {
            depth -= 1;
            if (depth === 0) return i;
        }
    }
    return -1;
};

/** Removes line and block comments from TypeScript source while preserving string literals. */
const stripComments = (source: string): string => {
    let out = '';
    let inLineComment = false;
    let inBlockComment = false;
    let quote: '"' | '\'' | '`' | null = null;
    for (let i = 0; i < source.length; i += 1) {
        const ch = source[i];
        const next = source[i + 1];
        if (inLineComment) {
            if (ch === '\n') {
                inLineComment = false;
                out += '\n';
            }
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i += 1;
            } else if (ch === '\n') {
                out += '\n';
            }
            continue;
        }
        if (quote) {
            out += ch;
            if (ch === '\\' && next !== undefined) {
                out += next;
                i += 1;
                continue;
            }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '/' && next === '/') {
            inLineComment = true;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i += 1;
            continue;
        }
        if (ch === '"' || ch === '\'' || ch === '`') {
            quote = ch;
        }
        out += ch;
    }
    return out;
};

/** Extracts a brace-delimited Kotlin function body by function name. */
const extractKotlinFunctionBody = (source: string, functionName: string): string => {
    const pattern = new RegExp(`\\bfun\\s+${functionName}\\s*\\(`);
    const match = pattern.exec(source);
    if (!match) {
        throw new Error(`Kotlin function "${functionName}" not found in FoliaAndroidPlugin.kt`);
    }
    const openParen = match.index + match[0].length - 1;
    const closeParen = findMatchingDelimiter(source, openParen, '(', ')');
    if (closeParen < 0) {
        throw new Error(`Unmatched paren in Kotlin function "${functionName}"`);
    }
    const openBrace = source.indexOf('{', closeParen + 1);
    if (openBrace < 0) {
        throw new Error(`Kotlin function "${functionName}" has no opening brace`);
    }
    const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
    if (closeBrace < 0) {
        throw new Error(`Unmatched brace in Kotlin function "${functionName}"`);
    }
    return source.slice(openBrace, closeBrace + 1);
};

/** Parses all `@PluginMethod` declarations and their bodies from FoliaAndroidPlugin.kt. */
const parseKotlinPluginMethods = (source: string): Map<string, string> => {
    const methods = new Map<string, string>();
    const regex = /@PluginMethod\s+(?:(?:public|internal|private|override)\s+)*fun\s+(\w+)\s*\(/g;
    let match: RegExpExecArray | null = regex.exec(source);
    while (match) {
        const name = match[1];
        if (name) {
            methods.set(name, extractKotlinFunctionBody(source, name));
        }
        match = regex.exec(source);
    }
    return methods;
};

/** Parses all `notifyListeners("<event>", ...)` event names from FoliaAndroidPlugin.kt. */
const parseKotlinNotifyListenerEvents = (source: string): Set<string> => {
    const events = new Set<string>();
    const regex = /\bnotifyListeners\s*\(\s*"([^"]+)"/g;
    let match: RegExpExecArray | null = regex.exec(source);
    while (match) {
        const eventName = match[1];
        if (eventName) events.add(eventName);
        match = regex.exec(source);
    }
    return events;
};

/** Extracts request parameter keys read from `call` inside a Kotlin `@PluginMethod` body. */
const extractKotlinRequestKeys = (body: string): Set<string> => {
    const keys = new Set<string>();
    const callGetterRegex = /\bcall\.(?:getString|getBoolean|getInt|getDouble|getLong|getFloat|getObject|getArray)\s*\(\s*"([^"]+)"/g;
    let match: RegExpExecArray | null = callGetterRegex.exec(body);
    while (match) {
        const key = match[1];
        if (key) keys.add(key);
        match = callGetterRegex.exec(body);
    }
    const callDataRegex = /\bcall\.data\.(?:has|optLong|optString|optBoolean|optInt|optDouble|getString|getBoolean|getInt|getLong)\s*\(\s*"([^"]+)"/g;
    match = callDataRegex.exec(body);
    while (match) {
        const key = match[1];
        if (key) keys.add(key);
        match = callDataRegex.exec(body);
    }
    return keys;
};

/** Extracts JSON payload keys written via `put("<key>", ...)` inside Kotlin code snippets. */
const extractKotlinPutKeys = (snippets: string[]): Set<string> => {
    const keys = new Set<string>();
    const putRegex = /\bput\s*\(\s*"([^"]+)"\s*,/g;
    for (const snippet of snippets) {
        let match: RegExpExecArray | null = putRegex.exec(snippet);
        while (match) {
            const key = match[1];
            if (key) keys.add(key);
            match = putRegex.exec(snippet);
        }
    }
    return keys;
};

interface TsInterfaceInfo {
    extendsNames: string[];
    body: string;
}

/** Extracts top-level `export interface Name [extends Base] { ... }` blocks from TypeScript source. */
const parseTsInterfaces = (source: string): Map<string, TsInterfaceInfo> => {
    const cleaned = stripComments(source);
    const result = new Map<string, TsInterfaceInfo>();
    const regex = /\binterface\s+(\w+)(?:\s+extends\s+([^{]+))?\s*\{/g;
    let match: RegExpExecArray | null = regex.exec(cleaned);
    while (match) {
        const name = match[1];
        const extendsClause = match[2] ?? '';
        const openBrace = match.index + match[0].length - 1;
        const closeBrace = findMatchingDelimiter(cleaned, openBrace, '{', '}');
        if (name && closeBrace > openBrace) {
            const extendsNames = extendsClause
                .split(',')
                .map(part => part.trim())
                .filter(Boolean);
            result.set(name, {
                extendsNames,
                body: cleaned.slice(openBrace + 1, closeBrace),
            });
        }
        match = regex.exec(cleaned);
    }
    return result;
};

/** Splits top-level `;`-separated member declarations inside a TypeScript interface body. */
const splitTopLevelMembers = (body: string): string[] => {
    const members: string[] = [];
    let braceDepth = 0;
    let parenDepth = 0;
    let angleDepth = 0;
    let start = 0;
    for (let i = 0; i < body.length; i += 1) {
        const ch = body[i];
        if (ch === '{') braceDepth += 1;
        else if (ch === '}') braceDepth -= 1;
        else if (ch === '(') parenDepth += 1;
        else if (ch === ')') parenDepth -= 1;
        else if (ch === '<') angleDepth += 1;
        else if (ch === '>' && body[i - 1] !== '=') angleDepth = Math.max(0, angleDepth - 1);
        else if (ch === ';' && braceDepth === 0 && parenDepth === 0 && angleDepth === 0) {
            const segment = body.slice(start, i).trim();
            if (segment) members.push(segment);
            start = i + 1;
        }
    }
    const tail = body.slice(start).trim();
    if (tail) members.push(tail);
    return members;
};

/** Extracts property keys from a TypeScript object literal or interface body. */
const extractKeysFromObjectBody = (body: string): Set<string> => {
    const keys = new Set<string>();
    for (const member of splitTopLevelMembers(body)) {
        const propMatch = /^(\w+)\s*\??\s*:/.exec(member);
        if (propMatch?.[1]) {
            keys.add(propMatch[1]);
        }
    }
    return keys;
};

/** Resolves all property keys for a TypeScript type expression (inline `{ ... }`, interface name, `Promise<...>`, or union). */
const resolveTsTypeKeys = (
    typeExpr: string,
    interfaces: Map<string, TsInterfaceInfo>,
    visited = new Set<string>(),
): Set<string> => {
    const keys = new Set<string>();
    const trimmed = typeExpr.trim();
    if (!trimmed || trimmed === 'void' || trimmed === 'undefined') return keys;

    // Split top-level union members (`|`) while respecting `<...>` and `{...}`.
    const unionParts: string[] = [];
    let braceDepth = 0;
    let angleDepth = 0;
    let start = 0;
    for (let i = 0; i < trimmed.length; i += 1) {
        const ch = trimmed[i];
        if (ch === '{') braceDepth += 1;
        else if (ch === '}') braceDepth -= 1;
        else if (ch === '<') angleDepth += 1;
        else if (ch === '>') angleDepth = Math.max(0, angleDepth - 1);
        else if (ch === '|' && braceDepth === 0 && angleDepth === 0) {
            unionParts.push(trimmed.slice(start, i).trim());
            start = i + 1;
        }
    }
    unionParts.push(trimmed.slice(start).trim());
    if (unionParts.length > 1) {
        for (const part of unionParts) {
            for (const key of resolveTsTypeKeys(part, interfaces, visited)) {
                keys.add(key);
            }
        }
        return keys;
    }

    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        return extractKeysFromObjectBody(trimmed.slice(1, -1));
    }

    const promiseMatch = /^Promise<([\s\S]+)>$/.exec(trimmed);
    if (promiseMatch?.[1]) {
        return resolveTsTypeKeys(promiseMatch[1], interfaces, visited);
    }

    const identMatch = /^(\w+)$/.exec(trimmed);
    if (identMatch?.[1]) {
        const ifaceName = identMatch[1];
        if (visited.has(ifaceName)) return keys;
        visited.add(ifaceName);
        const info = interfaces.get(ifaceName);
        if (info) {
            for (const base of info.extendsNames) {
                for (const key of resolveTsTypeKeys(base, interfaces, visited)) {
                    keys.add(key);
                }
            }
            for (const key of extractKeysFromObjectBody(info.body)) {
                keys.add(key);
            }
        }
    }
    return keys;
};

interface TsMethodSignatureInfo {
    name: string;
    firstParamType: string;
    returnType: string;
}

/** Parses methods and `addListener` event overloads from `interface FoliaAndroidNativePlugin`. */
const parseTsPluginInterface = (
    interfaces: Map<string, TsInterfaceInfo>,
): {
    methods: Map<string, TsMethodSignatureInfo>;
    listenerEvents: Set<string>;
} => {
    const pluginInfo = interfaces.get('FoliaAndroidNativePlugin');
    if (!pluginInfo) {
        throw new Error('interface FoliaAndroidNativePlugin not found in src/utils/android/nativePlugin.ts');
    }

    const methods = new Map<string, TsMethodSignatureInfo>();
    const listenerEvents = new Set<string>();

    for (const member of splitTopLevelMembers(pluginInfo.body)) {
        // Method signature: `foo(param: Type): ReturnType`
        const methodMatch = /^(\w+)\s*\(/.exec(member);
        if (methodMatch?.[1]) {
            const name = methodMatch[1];
            const openParen = member.indexOf('(');
            const closeParen = findMatchingDelimiter(member, openParen, '(', ')');
            const paramsText = member.slice(openParen + 1, closeParen).trim();
            const returnType = member.slice(closeParen + 1).replace(/^\s*:\s*/, '').trim();

            if (name === 'addListener') {
                const eventMatch = /eventName\s*:\s*'([^']+)'/.exec(paramsText);
                if (eventMatch?.[1]) listenerEvents.add(eventMatch[1]);
                continue;
            }

            const firstParamMatch = /^\w+\??\s*:\s*([\s\S]+)$/.exec(paramsText);
            methods.set(name, {
                name,
                firstParamType: firstParamMatch?.[1]?.trim() ?? '',
                returnType,
            });
            continue;
        }

        // Optional function property: `foo?: (param: Type) => ReturnType`
        const propFnMatch = /^(\w+)\s*\??\s*:\s*\(/.exec(member);
        if (propFnMatch?.[1]) {
            const name = propFnMatch[1];
            const openParen = member.indexOf('(');
            const closeParen = findMatchingDelimiter(member, openParen, '(', ')');
            const paramsText = member.slice(openParen + 1, closeParen).trim();
            const returnType = member.slice(closeParen + 1).replace(/^\s*=>\s*/, '').trim();
            const firstParamMatch = /^\w+\??\s*:\s*([\s\S]+)$/.exec(paramsText);
            methods.set(name, {
                name,
                firstParamType: firstParamMatch?.[1]?.trim() ?? '',
                returnType,
            });
        }
    }

    return { methods, listenerEvents };
};

const sortSet = (values: Iterable<string>): string[] => Array.from(values).sort();

describe('FoliaAndroidPlugin <-> FoliaAndroidNativePlugin cross-platform contract', () => {
    const kotlinMethods = parseKotlinPluginMethods(kotlinSource);
    const kotlinEvents = parseKotlinNotifyListenerEvents(kotlinSource);
    const tsInterfaces = parseTsInterfaces(tsSource);
    const { methods: tsMethods, listenerEvents: tsEvents } = parseTsPluginInterface(tsInterfaces);

    it('keeps all @PluginMethod names bidirectionally aligned with FoliaAndroidNativePlugin', () => {
        const kotlinNames = new Set(kotlinMethods.keys());
        const tsNames = new Set(tsMethods.keys());

        const missingInTs = sortSet(Array.from(kotlinNames).filter(name => !tsNames.has(name)));
        const missingInKotlin = sortSet(Array.from(tsNames).filter(name => !kotlinNames.has(name)));

        expect(kotlinNames.size).toBeGreaterThanOrEqual(37);
        expect(missingInTs, `Kotlin @PluginMethod missing in TS FoliaAndroidNativePlugin: ${missingInTs.join(', ')}`).toEqual([]);
        expect(missingInKotlin, `TS FoliaAndroidNativePlugin method missing in Kotlin: ${missingInKotlin.join(', ')}`).toEqual([]);
    });

    it('keeps all notifyListeners event names bidirectionally aligned with addListener overloads', () => {
        const missingInTs = sortSet(Array.from(kotlinEvents).filter(name => !tsEvents.has(name)));
        const missingInKotlin = sortSet(Array.from(tsEvents).filter(name => !kotlinEvents.has(name)));

        expect(kotlinEvents.size).toBeGreaterThanOrEqual(5);
        expect(missingInTs, `Kotlin notifyListeners event missing in TS addListener: ${missingInTs.join(', ')}`).toEqual([]);
        expect(missingInKotlin, `TS addListener event missing in Kotlin notifyListeners: ${missingInKotlin.join(', ')}`).toEqual([]);
    });

    it('keeps beginStagedExport request and response payload keys aligned', () => {
        const ktBody = kotlinMethods.get('beginStagedExport') ?? '';
        const tsSig = tsMethods.get('beginStagedExport');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));

        const ktResponseKeys = extractKotlinPutKeys([
            ktBody,
            extractKotlinFunctionBody(kotlinSource, 'buildExportFailurePayload'),
        ]);
        const tsResponseKeys = resolveTsTypeKeys(tsSig?.returnType ?? '', tsInterfaces);
        expect(sortSet(tsResponseKeys)).toEqual(sortSet(ktResponseKeys));
    });

    it('keeps commitStagedExport request and response payload keys aligned', () => {
        const ktBody = kotlinMethods.get('commitStagedExport') ?? '';
        const tsSig = tsMethods.get('commitStagedExport');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));

        const ktResponseKeys = extractKotlinPutKeys([
            extractKotlinFunctionBody(kotlinSource, 'handleExportFileResult'),
            extractKotlinFunctionBody(kotlinSource, 'shareStagedExportFile'),
            extractKotlinFunctionBody(kotlinSource, 'buildExportFailurePayload'),
        ]);
        const tsResponseKeys = resolveTsTypeKeys(tsSig?.returnType ?? '', tsInterfaces);
        expect(sortSet(tsResponseKeys)).toEqual(sortSet(ktResponseKeys));
    });

    it('keeps setSystemBarAppearance request keys and dual return contract aligned', () => {
        const ktBody = kotlinMethods.get('setSystemBarAppearance') ?? '';
        const tsSig = tsMethods.get('setSystemBarAppearance');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));

        // Native resolves either empty (void) or buildSystemBarsPayload(state) when immersive is passed.
        const ktResolvesSystemBars = ktBody.includes('buildSystemBarsPayload(');
        const ktResolvesEmpty = /\bcall\.resolve\(\s*\)/.test(ktBody);
        expect(ktResolvesSystemBars).toBe(true);
        expect(ktResolvesEmpty).toBe(true);

        const tsReturnType = tsSig?.returnType ?? '';
        expect(tsReturnType).toContain('AndroidSystemBarsState');
        expect(/\b(?:void|undefined)\b/.test(tsReturnType)).toBe(true);

        const ktPayloadKeys = extractKotlinPutKeys([
            extractKotlinFunctionBody(kotlinSource, 'buildSystemBarsPayload'),
        ]);
        const tsPayloadKeys = resolveTsTypeKeys(tsReturnType, tsInterfaces);
        expect(sortSet(tsPayloadKeys)).toEqual(sortSet(ktPayloadKeys));
    });

    it('keeps writeClipboardText request keys and void return aligned', () => {
        const ktBody = kotlinMethods.get('writeClipboardText') ?? '';
        const tsSig = tsMethods.get('writeClipboardText');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));
        expect(tsSig?.returnType).toBe('Promise<void>');
        expect(/\bcall\.resolve\(\s*\)/.test(ktBody)).toBe(true);
    });

    it('keeps getSystemHealthStatus response payload keys aligned', () => {
        const ktBody = kotlinMethods.get('getSystemHealthStatus') ?? '';
        const tsSig = tsMethods.get('getSystemHealthStatus');
        expect(ktBody).toContain('buildSystemHealthPayload(');

        const ktResponseKeys = extractKotlinPutKeys([
            extractKotlinFunctionBody(kotlinSource, 'buildSystemHealthPayload'),
        ]);
        const tsResponseKeys = resolveTsTypeKeys(tsSig?.returnType ?? '', tsInterfaces);
        expect(sortSet(tsResponseKeys)).toEqual(sortSet(ktResponseKeys));
    });

    it('keeps openAppSettings request keys, target values, and void return aligned', () => {
        const ktBody = kotlinMethods.get('openAppSettings') ?? '';
        const tsSig = tsMethods.get('openAppSettings');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));
        expect(ktBody).toContain('"notifications"');
        expect(ktBody).toContain('"notification_channel"');
        expect(ktBody).toContain('"battery"');
        expect(ktBody).toContain('"app"');
        expect(tsSig?.firstParamType).toContain('\'notifications\'');
        expect(tsSig?.firstParamType).toContain('\'notification_channel\'');
        expect(tsSig?.firstParamType).toContain('\'battery\'');
        expect(tsSig?.firstParamType).toContain('\'app\'');
        expect(tsSig?.returnType).toBe('Promise<void>');
        expect(/\bcall\.resolve\(\s*\)/.test(ktBody)).toBe(true);
    });

    it('keeps clearAiApiKey request and response payload keys aligned', () => {
        const ktBody = kotlinMethods.get('clearAiApiKey') ?? '';
        const tsSig = tsMethods.get('clearAiApiKey');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));

        const ktResponseKeys = extractKotlinPutKeys([
            extractKotlinFunctionBody(kotlinSource, 'buildAiStatusPayload'),
        ]);
        const tsResponseKeys = resolveTsTypeKeys(tsSig?.returnType ?? '', tsInterfaces);
        expect(sortSet(tsResponseKeys)).toEqual(sortSet(ktResponseKeys));
    });

    it('keeps clearSourceAuth request and response payload keys aligned', () => {
        const ktBody = kotlinMethods.get('clearSourceAuth') ?? '';
        const tsSig = tsMethods.get('clearSourceAuth');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));

        const ktResponseKeys = extractKotlinPutKeys([
            extractKotlinFunctionBody(kotlinSource, 'buildSourceAuthStatusPayload'),
        ]);
        const tsResponseKeys = resolveTsTypeKeys(tsSig?.returnType ?? '', tsInterfaces);
        expect(sortSet(tsResponseKeys)).toEqual(sortSet(ktResponseKeys));
    });

    it('keeps setBackInterceptionEnabled request keys and void return aligned', () => {
        const ktBody = kotlinMethods.get('setBackInterceptionEnabled') ?? '';
        const tsSig = tsMethods.get('setBackInterceptionEnabled');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));
        expect(tsSig?.returnType).toBe('Promise<void>');
        expect(/\bcall\.resolve\(\s*\)/.test(ktBody)).toBe(true);
    });

    it('keeps setGestureExclusionRects request keys and void return aligned', () => {
        const ktBody = kotlinMethods.get('setGestureExclusionRects') ?? '';
        const tsSig = tsMethods.get('setGestureExclusionRects');
        const ktRequestKeys = extractKotlinRequestKeys(ktBody);
        const tsRequestKeys = resolveTsTypeKeys(tsSig?.firstParamType ?? '', tsInterfaces);

        expect(sortSet(tsRequestKeys)).toEqual(sortSet(ktRequestKeys));
        expect(tsSig?.returnType).toBe('Promise<void>');
        expect(/\bcall\.resolve\(\s*\)/.test(ktBody)).toBe(true);
    });
});
