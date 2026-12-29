import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from 'rolldown/experimental';

// Static TypeScript AST (via rolldown/OXC) and multi-file Kotlin parsers for Android bridge contract verification.

export interface TsMethodInfo {
    name: string;
    firstParamType: AstNode | null;
    returnType: AstNode | null;
    returnKind: 'void' | 'object' | 'objectOrVoid' | 'record';
}

export interface TsContractModel {
    constants: Map<string, string>;
    interfaces: Map<string, AstNode>;
    typeAliases: Map<string, AstNode>;
    methods: Map<string, TsMethodInfo>;
    listenerEvents: Map<string, AstNode>;
}

/** Minimal structural shape for ESTree / OXC TypeScript AST nodes. */
export interface AstNode {
    type: string;
    name?: string;
    value?: unknown;
    raw?: string;
    key?: AstNode;
    id?: AstNode;
    init?: AstNode | null;
    declaration?: AstNode | null;
    declarations?: AstNode[];
    body?: AstNode | AstNode[];
    members?: AstNode[];
    extends?: AstNode[];
    expression?: AstNode;
    typeAnnotation?: AstNode;
    typeName?: AstNode;
    typeArguments?: AstNode;
    params?: AstNode[];
    returnType?: AstNode;
    types?: AstNode[];
    elementType?: AstNode;
    literal?: AstNode;
    left?: AstNode;
    right?: AstNode;
}

const asAstNode = (value: unknown): AstNode | null => {
    if (typeof value === 'object' && value !== null && 'type' in value && typeof (value as { type: unknown }).type === 'string') {
        return value as AstNode;
    }
    return null;
};

const getAstArray = (value: unknown): AstNode[] => {
    if (!Array.isArray(value)) return [];
    const result: AstNode[] = [];
    for (const item of value) {
        const node = asAstNode(item);
        if (node) result.push(node);
    }
    return result;
};

const extractIdentifierName = (node: AstNode | null | undefined): string | null => {
    if (!node) return null;
    if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    if (node.type === 'TSQualifiedName') {
        return extractIdentifierName(node.right);
    }
    return null;
};

const unwrapTypeAnnotation = (node: AstNode | null | undefined): AstNode | null => {
    if (!node) return null;
    if (node.type === 'TSTypeAnnotation') {
        return unwrapTypeAnnotation(node.typeAnnotation);
    }
    if (node.type === 'TSParenthesizedType') {
        return unwrapTypeAnnotation(node.typeAnnotation);
    }
    return node;
};

const getTypeRefName = (node: AstNode): string | null => {
    if (node.type !== 'TSTypeReference') return null;
    return extractIdentifierName(node.typeName);
};

const getTypeRefArgs = (node: AstNode): AstNode[] => {
    if (node.type !== 'TSTypeReference') return [];
    const argsContainer = node.typeArguments;
    if (!argsContainer) return [];
    return getAstArray((argsContainer as AstNode & { params?: unknown }).params);
};

const unwrapPromiseType = (node: AstNode | null): AstNode | null => {
    const inner = unwrapTypeAnnotation(node);
    if (!inner) return null;
    if (inner.type === 'TSTypeReference' && getTypeRefName(inner) === 'Promise') {
        const args = getTypeRefArgs(inner);
        return unwrapTypeAnnotation(args[0]);
    }
    return inner;
};

const isVoidLikeNode = (node: AstNode | null): boolean => {
    const inner = unwrapTypeAnnotation(node);
    if (!inner) return true;
    return inner.type === 'TSVoidKeyword' || inner.type === 'TSUndefinedKeyword' || inner.type === 'TSNullKeyword';
};

const isRecordTypeNode = (node: AstNode | null, typeAliases: Map<string, AstNode>, visited = new Set<string>()): boolean => {
    const inner = unwrapPromiseType(node);
    if (!inner) return false;
    if (inner.type === 'TSTypeReference') {
        const name = getTypeRefName(inner);
        if (name === 'Record') return true;
        if (name && !visited.has(name)) {
            visited.add(name);
            const alias = typeAliases.get(name);
            if (alias) return isRecordTypeNode(alias, typeAliases, visited);
        }
    }
    return false;
};

/** Classifies a TypeScript plugin method return type into void, object, objectOrVoid, or record. */
const classifyTsReturnKind = (
    returnType: AstNode | null,
    typeAliases: Map<string, AstNode>,
): 'void' | 'object' | 'objectOrVoid' | 'record' => {
    const inner = unwrapTypeAnnotation(returnType);
    if (!inner) return 'void';
    if (inner.type === 'TSUnionType') {
        const members = getAstArray(inner.types);
        let hasVoid = false;
        let hasObject = false;
        for (const member of members) {
            const unwrapped = unwrapPromiseType(member);
            if (isVoidLikeNode(unwrapped)) {
                hasVoid = true;
            } else {
                hasObject = true;
            }
        }
        if (hasVoid && hasObject) return 'objectOrVoid';
        if (hasVoid) return 'void';
        return 'object';
    }
    const unwrapped = unwrapPromiseType(inner);
    if (isVoidLikeNode(unwrapped)) return 'void';
    if (isRecordTypeNode(unwrapped, typeAliases)) return 'record';
    return 'object';
};

/** Parses a TypeScript contract file (e.g. src/utils/android/nativePlugin.ts) using OXC AST. */
export const parseTsContractFile = (source: string, fileName = 'nativePlugin.ts'): TsContractModel => {
    const parsed = parseSync(fileName, source);
    if (parsed.errors.length > 0) {
        const messages = parsed.errors.map(err => err.message).join('; ');
        throw new Error(`Failed to parse TypeScript file ${fileName}: ${messages}`);
    }

    const constants = new Map<string, string>();
    const interfaces = new Map<string, AstNode>();
    const typeAliases = new Map<string, AstNode>();

    const program = asAstNode(parsed.program);
    const statements = getAstArray(program?.body);

    for (const stmt of statements) {
        const decl = stmt.type === 'ExportNamedDeclaration' ? asAstNode(stmt.declaration) : stmt;
        if (!decl) continue;

        if (decl.type === 'VariableDeclaration') {
            for (const declarator of getAstArray(decl.declarations)) {
                const name = extractIdentifierName(declarator.id);
                const init = asAstNode(declarator.init);
                if (name && init?.type === 'Literal' && typeof init.value === 'string') {
                    constants.set(name, init.value);
                }
            }
        } else if (decl.type === 'TSInterfaceDeclaration') {
            const name = extractIdentifierName(decl.id);
            if (name) interfaces.set(name, decl);
        } else if (decl.type === 'TSTypeAliasDeclaration') {
            const name = extractIdentifierName(decl.id);
            const aliasType = unwrapTypeAnnotation(decl.typeAnnotation);
            if (name && aliasType) typeAliases.set(name, aliasType);
        }
    }

    const methods = new Map<string, TsMethodInfo>();
    const listenerEvents = new Map<string, AstNode>();

    const pluginInterface = interfaces.get('FoliaAndroidNativePlugin');
    if (pluginInterface) {
        const ifaceBody = asAstNode(pluginInterface.body);
        const members = getAstArray(ifaceBody?.body);
        for (const member of members) {
            const name = extractIdentifierName(member.key);
            if (!name) continue;

            if (member.type === 'TSMethodSignature') {
                const params = getAstArray(member.params);
                if (name === 'addListener') {
                    const eventParam = params[0];
                    const listenerParam = params[1];
                    const eventType = unwrapTypeAnnotation(eventParam?.typeAnnotation);
                    const eventName = eventType?.type === 'TSLiteralType' && typeof eventType.literal?.value === 'string'
                        ? eventType.literal.value
                        : null;
                    const listenerFn = unwrapTypeAnnotation(listenerParam?.typeAnnotation);
                    const listenerParams = getAstArray(listenerFn?.params);
                    const payloadType = unwrapTypeAnnotation(listenerParams[0]?.typeAnnotation);
                    if (eventName && payloadType) {
                        listenerEvents.set(eventName, payloadType);
                    }
                    continue;
                }
                const firstParamType = unwrapTypeAnnotation(params[0]?.typeAnnotation);
                const returnType = unwrapTypeAnnotation(member.returnType);
                methods.set(name, {
                    name,
                    firstParamType,
                    returnType,
                    returnKind: classifyTsReturnKind(returnType, typeAliases),
                });
            } else if (member.type === 'TSPropertySignature') {
                const propType = unwrapTypeAnnotation(member.typeAnnotation);
                if (propType?.type === 'TSFunctionType') {
                    const params = getAstArray(propType.params);
                    const firstParamType = unwrapTypeAnnotation(params[0]?.typeAnnotation);
                    const returnType = unwrapTypeAnnotation(propType.returnType);
                    methods.set(name, {
                        name,
                        firstParamType,
                        returnType,
                        returnKind: classifyTsReturnKind(returnType, typeAliases),
                    });
                }
            }
        }
    }

    return {
        constants,
        interfaces,
        typeAliases,
        methods,
        listenerEvents,
    };
};

/** Resolves all property keys of a TypeScript AST type node (interfaces, inheritance, unions, inline literals, Promises). */
export const resolveTsTypeKeys = (
    node: AstNode | null,
    model: TsContractModel,
    visited = new Set<string>(),
): Set<string> => {
    const keys = new Set<string>();
    const inner = unwrapTypeAnnotation(node);
    if (!inner || isVoidLikeNode(inner)) return keys;

    if (inner.type === 'TSUnionType') {
        for (const member of getAstArray(inner.types)) {
            for (const key of resolveTsTypeKeys(member, model, visited)) {
                keys.add(key);
            }
        }
        return keys;
    }

    if (inner.type === 'TSTypeLiteral') {
        for (const member of getAstArray(inner.members)) {
            const propName = extractIdentifierName(member.key);
            if (propName) keys.add(propName);
        }
        return keys;
    }

    if (inner.type === 'TSTypeReference') {
        const refName = getTypeRefName(inner);
        if (!refName) return keys;

        if (refName === 'Promise') {
            const args = getTypeRefArgs(inner);
            return resolveTsTypeKeys(args[0] ?? null, model, visited);
        }
        if (refName === 'Record') {
            const args = getTypeRefArgs(inner);
            return resolveTsTypeKeys(args[1] ?? null, model, visited);
        }
        if (visited.has(refName)) return keys;
        visited.add(refName);

        const iface = model.interfaces.get(refName);
        if (iface) {
            for (const heritage of getAstArray(iface.extends)) {
                const baseName = extractIdentifierName(heritage.expression);
                if (baseName) {
                    const baseRef: AstNode = {
                        type: 'TSTypeReference',
                        typeName: { type: 'Identifier', name: baseName },
                    };
                    for (const key of resolveTsTypeKeys(baseRef, model, visited)) {
                        keys.add(key);
                    }
                }
            }
            const ifaceBody = asAstNode(iface.body);
            for (const member of getAstArray(ifaceBody?.body)) {
                const propName = extractIdentifierName(member.key);
                if (propName) keys.add(propName);
            }
            return keys;
        }

        const alias = model.typeAliases.get(refName);
        if (alias) {
            return resolveTsTypeKeys(alias, model, visited);
        }
    }

    return keys;
};

/** Resolves property keys by named interface or type alias in the TypeScript contract model. */
export const resolveTsNamedTypeKeys = (typeName: string, model: TsContractModel): Set<string> => {
    const ref: AstNode = {
        type: 'TSTypeReference',
        typeName: { type: 'Identifier', name: typeName },
    };
    return resolveTsTypeKeys(ref, model);
};

/** Finds the AST type node of a specific property on an object/interface type node. */
export const findTsPropertyType = (
    node: AstNode | null,
    propertyName: string,
    model: TsContractModel,
    visited = new Set<string>(),
): AstNode | null => {
    const inner = unwrapPromiseType(node);
    if (!inner || isVoidLikeNode(inner)) return null;

    if (inner.type === 'TSUnionType') {
        const foundTypes: AstNode[] = [];
        for (const member of getAstArray(inner.types)) {
            const found = findTsPropertyType(member, propertyName, model, new Set(visited));
            if (found) foundTypes.push(found);
        }
        if (foundTypes.length === 0) return null;
        if (foundTypes.length === 1) return foundTypes[0];
        return { type: 'TSUnionType', types: foundTypes };
    }

    if (inner.type === 'TSTypeLiteral') {
        for (const member of getAstArray(inner.members)) {
            if (extractIdentifierName(member.key) === propertyName) {
                return unwrapTypeAnnotation(member.typeAnnotation);
            }
        }
        return null;
    }

    if (inner.type === 'TSTypeReference') {
        const refName = getTypeRefName(inner);
        if (!refName || visited.has(refName)) return null;
        visited.add(refName);

        const iface = model.interfaces.get(refName);
        if (iface) {
            const ifaceBody = asAstNode(iface.body);
            for (const member of getAstArray(ifaceBody?.body)) {
                if (extractIdentifierName(member.key) === propertyName) {
                    return unwrapTypeAnnotation(member.typeAnnotation);
                }
            }
            for (const heritage of getAstArray(iface.extends)) {
                const baseName = extractIdentifierName(heritage.expression);
                if (baseName) {
                    const baseRef: AstNode = {
                        type: 'TSTypeReference',
                        typeName: { type: 'Identifier', name: baseName },
                    };
                    const found = findTsPropertyType(baseRef, propertyName, model, visited);
                    if (found) return found;
                }
            }
            return null;
        }

        const alias = model.typeAliases.get(refName);
        if (alias) {
            return findTsPropertyType(alias, propertyName, model, visited);
        }
    }

    return null;
};

/** Unwraps `T[]`, `Array<T>`, or `T | null | undefined` to reach the underlying object/element AST node. */
export const unwrapTsElementType = (node: AstNode | null): AstNode | null => {
    const inner = unwrapTypeAnnotation(node);
    if (!inner) return null;
    if (inner.type === 'TSUnionType') {
        const nonVoid: AstNode[] = [];
        for (const member of getAstArray(inner.types)) {
            if (!isVoidLikeNode(member)) {
                const unwrapped = unwrapTsElementType(member);
                if (unwrapped) nonVoid.push(unwrapped);
            }
        }
        if (nonVoid.length === 0) return null;
        if (nonVoid.length === 1) return nonVoid[0];
        return { type: 'TSUnionType', types: nonVoid };
    }
    if (inner.type === 'TSArrayType') {
        return unwrapTypeAnnotation(inner.elementType);
    }
    if (inner.type === 'TSTypeReference' && getTypeRefName(inner) === 'Array') {
        const args = getTypeRefArgs(inner);
        return unwrapTypeAnnotation(args[0]);
    }
    return inner;
};

/** Resolves all string literal enum values from a TypeScript type node (unions and type aliases). */
export const resolveTsStringLiteralValues = (
    node: AstNode | null,
    model: TsContractModel,
    visited = new Set<string>(),
): Set<string> => {
    const values = new Set<string>();
    const inner = unwrapTypeAnnotation(node);
    if (!inner) return values;

    if (inner.type === 'TSLiteralType' && typeof inner.literal?.value === 'string') {
        values.add(inner.literal.value);
        return values;
    }

    if (inner.type === 'TSUnionType') {
        for (const member of getAstArray(inner.types)) {
            for (const val of resolveTsStringLiteralValues(member, model, visited)) {
                values.add(val);
            }
        }
        return values;
    }

    if (inner.type === 'TSTypeReference') {
        const refName = getTypeRefName(inner);
        if (refName && !visited.has(refName)) {
            visited.add(refName);
            const alias = model.typeAliases.get(refName);
            if (alias) {
                return resolveTsStringLiteralValues(alias, model, visited);
            }
        }
    }

    return values;
};

/** Recursively collects dot-separated property paths whose TypeScript type resolves to string literal values. */
export const collectTsStringLiteralUnionPaths = (
    node: AstNode | null,
    model: TsContractModel,
    prefix = '',
    visited = new Set<string>(),
): Set<string> => {
    const paths = new Set<string>();
    const inner = unwrapTypeAnnotation(node);
    if (!inner || isVoidLikeNode(inner)) return paths;

    if (inner.type === 'TSUnionType') {
        for (const member of getAstArray(inner.types)) {
            for (const p of collectTsStringLiteralUnionPaths(member, model, prefix, new Set(visited))) {
                paths.add(p);
            }
        }
        return paths;
    }

    if (inner.type === 'TSArrayType') {
        return collectTsStringLiteralUnionPaths(inner.elementType ?? null, model, prefix, visited);
    }

    if (inner.type === 'TSTypeLiteral') {
        for (const member of getAstArray(inner.members)) {
            const propName = extractIdentifierName(member.key);
            if (!propName) continue;
            const propType = unwrapTypeAnnotation(member.typeAnnotation);
            const nextPath = prefix ? `${prefix}.${propName}` : propName;
            if (resolveTsStringLiteralValues(propType, model).size > 0) {
                paths.add(nextPath);
            } else {
                for (const nested of collectTsStringLiteralUnionPaths(propType, model, nextPath, new Set(visited))) {
                    paths.add(nested);
                }
            }
        }
        return paths;
    }

    if (inner.type === 'TSTypeReference') {
        const refName = getTypeRefName(inner);
        if (!refName) return paths;
        if (refName === 'Promise' || refName === 'Array') {
            const args = getTypeRefArgs(inner);
            return collectTsStringLiteralUnionPaths(args[0] ?? null, model, prefix, visited);
        }
        if (refName === 'Record') {
            const args = getTypeRefArgs(inner);
            return collectTsStringLiteralUnionPaths(args[1] ?? null, model, prefix, visited);
        }
        if (visited.has(refName)) return paths;
        const nextVisited = new Set(visited);
        nextVisited.add(refName);

        const iface = model.interfaces.get(refName);
        if (iface) {
            for (const heritage of getAstArray(iface.extends)) {
                const baseName = extractIdentifierName(heritage.expression);
                if (baseName) {
                    const baseRef: AstNode = {
                        type: 'TSTypeReference',
                        typeName: { type: 'Identifier', name: baseName },
                    };
                    for (const p of collectTsStringLiteralUnionPaths(baseRef, model, prefix, new Set(nextVisited))) {
                        paths.add(p);
                    }
                }
            }
            const ifaceBody = asAstNode(iface.body);
            for (const member of getAstArray(ifaceBody?.body)) {
                const propName = extractIdentifierName(member.key);
                if (!propName) continue;
                const propType = unwrapTypeAnnotation(member.typeAnnotation);
                const nextPath = prefix ? `${prefix}.${propName}` : propName;
                if (resolveTsStringLiteralValues(propType, model).size > 0) {
                    paths.add(nextPath);
                } else {
                    for (const nested of collectTsStringLiteralUnionPaths(propType, model, nextPath, new Set(nextVisited))) {
                        paths.add(nested);
                    }
                }
            }
            return paths;
        }

        const alias = model.typeAliases.get(refName);
        if (alias) {
            return collectTsStringLiteralUnionPaths(alias, model, prefix, nextVisited);
        }
    }

    return paths;
};

// --- Multi-file Kotlin static parser ---

export interface KotlinFileSources {
    files: Map<string, string>;
}

/** Finds the matching closing delimiter (`}` or `)`) in Kotlin source while skipping strings and comments. */
export const findMatchingDelimiter = (
    source: string,
    openIndex: number,
    openChar: '{' | '(',
    closeChar: '}' | ')',
): number => {
    let depth = 0;
    let inLineComment = false;
    let inBlockComment = false;
    let inTripleQuote = false;
    let quote: '"' | '\'' | null = null;

    for (let i = openIndex; i < source.length; i += 1) {
        const ch = source[i];
        const next = source[i + 1];
        const next2 = source[i + 2];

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
        if (inTripleQuote) {
            if (ch === '"' && next === '"' && next2 === '"') {
                inTripleQuote = false;
                i += 2;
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
        if (ch === '"' && next === '"' && next2 === '"') {
            inTripleQuote = true;
            i += 2;
            continue;
        }
        if (ch === '"' || ch === '\'') {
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

/** Loads all specified Kotlin source files relative to the Android package directory. */
export const loadKotlinSources = (androidDir: string, fileNames: readonly string[]): KotlinFileSources => {
    const files = new Map<string, string>();
    for (const fileName of fileNames) {
        const fullPath = path.join(androidDir, fileName);
        files.set(fileName, fs.readFileSync(fullPath, 'utf8'));
    }
    return { files };
};

/** Extracts a Kotlin class/object/data-class body by name from source. */
export const extractKotlinClassBody = (source: string, typeName: string): string => {
    const pattern = new RegExp(`\\b(?:class|object)\\s+${typeName}\\b`);
    const match = pattern.exec(source);
    if (!match) {
        throw new Error(`Kotlin type "${typeName}" not found`);
    }
    let cursor = match.index + match[0].length;
    // Skip optional primary constructor `(...)`.
    const afterName = source.slice(cursor);
    const parenMatch = /^\s*\(/.exec(afterName);
    if (parenMatch) {
        const openParen = cursor + parenMatch[0].length - 1;
        const closeParen = findMatchingDelimiter(source, openParen, '(', ')');
        if (closeParen < 0) {
            throw new Error(`Unmatched constructor paren in Kotlin type "${typeName}"`);
        }
        cursor = closeParen + 1;
    }
    const openBrace = source.indexOf('{', cursor);
    if (openBrace < 0) {
        throw new Error(`Kotlin type "${typeName}" has no opening brace`);
    }
    const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
    if (closeBrace < 0) {
        throw new Error(`Unmatched brace in Kotlin type "${typeName}"`);
    }
    return source.slice(openBrace, closeBrace + 1);
};

/** Extracts a brace-delimited or expression-bodied Kotlin function body by function name. */
export const extractKotlinFunctionBody = (source: string, functionName: string): string => {
    const pattern = new RegExp(`\\bfun\\s+${functionName}\\s*\\(`);
    const match = pattern.exec(source);
    if (!match) {
        throw new Error(`Kotlin function "${functionName}" not found`);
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

const PLUGIN_COLLABORATOR_FILES = [
    'FoliaAndroidPlugin.kt',
    'PluginBridgeRuntime.kt',
    'PluginMediaBridgeHandler.kt',
    'PluginSystemBridgeHandler.kt',
    'PluginAiBridgeHandler.kt',
    'PluginExportCacheCoordinator.kt',
    'PluginSourceAuthCoordinator.kt',
    'PluginSafLibraryHandler.kt',
    'PluginLocalCoverHandler.kt',
] as const;

const PLUGIN_DELEGATE_FIELD_TO_FILE: Readonly<Record<string, string>> = {
    runtime: 'PluginBridgeRuntime.kt',
    mediaBridgeHandler: 'PluginMediaBridgeHandler.kt',
    systemBridgeHandler: 'PluginSystemBridgeHandler.kt',
    aiBridgeHandler: 'PluginAiBridgeHandler.kt',
    exportCacheCoordinator: 'PluginExportCacheCoordinator.kt',
    sourceAuthCoordinator: 'PluginSourceAuthCoordinator.kt',
    safLibraryHandler: 'PluginSafLibraryHandler.kt',
    localCoverHandler: 'PluginLocalCoverHandler.kt',
};

/** Extracts a function body from a specific `FileName.kt` or `FileName.kt::ClassName.fnName` reference. */
export const extractKotlinSnippetByRef = (sources: KotlinFileSources, ref: string): string => {
    if (ref.includes('::')) {
        const [fileName, target] = ref.split('::');
        const fileSource = sources.files.get(fileName ?? '');
        if (fileSource === undefined) {
            throw new Error(`Kotlin file "${fileName ?? ''}" not loaded`);
        }
        const cleanTarget = target ?? '';
        if (cleanTarget.includes('.')) {
            const [className, fnName] = cleanTarget.split('.');
            const classBody = extractKotlinClassBody(fileSource, className ?? '');
            return extractKotlinFunctionBody(classBody, fnName ?? '');
        }
        return extractKotlinFunctionBody(fileSource, cleanTarget);
    }

    const fnPattern = new RegExp(`\\bfun\\s+${ref}\\s*\\(`);
    for (const fileName of PLUGIN_COLLABORATOR_FILES) {
        const fileSource = sources.files.get(fileName);
        if (!fileSource || !fnPattern.test(fileSource)) continue;
        // Skip 1-line facade expression delegations in FoliaAndroidPlugin.kt so we resolve the actual implementation.
        if (fileName === 'FoliaAndroidPlugin.kt') {
            const match = fnPattern.exec(fileSource);
            if (match) {
                const openParen = match.index + match[0].length - 1;
                const closeParen = findMatchingDelimiter(fileSource, openParen, '(', ')');
                if (closeParen >= 0) {
                    const tail = fileSource.slice(closeParen + 1, closeParen + 160).trimStart();
                    if (/^(?::\s*[^={\n]+)?=/.test(tail)) {
                        continue;
                    }
                }
            }
        }
        return extractKotlinFunctionBody(fileSource, ref);
    }

    throw new Error(`Kotlin function "${ref}" not found in plugin files`);
};

/** Extracts the `JSObject().apply { ... }` or `JSONObject().apply { ... }` block immediately following an anchor regex. */
export const extractAnchoredKotlinObjectBlock = (snippet: string, anchor: RegExp): string => {
    const match = anchor.exec(snippet);
    if (!match) {
        throw new Error(`Anchor ${String(anchor)} not found in Kotlin snippet`);
    }
    const searchStart = match.index;
    const applyMatch = /(?:JSObject|JSONObject)\s*\(\s*\)\s*\.apply\s*\{/.exec(snippet.slice(searchStart));
    if (!applyMatch) {
        throw new Error(`No JSObject/JSONObject.apply block found after anchor ${String(anchor)}`);
    }
    const openBrace = searchStart + applyMatch.index + applyMatch[0].length - 1;
    const closeBrace = findMatchingDelimiter(snippet, openBrace, '{', '}');
    if (closeBrace < 0) {
        throw new Error(`Unmatched brace for JSObject/JSONObject.apply after anchor ${String(anchor)}`);
    }
    return snippet.slice(openBrace, closeBrace + 1);
};

/** Strips nested `JSObject().apply { ... }` and `JSONObject().apply { ... }` blocks so only outer `put(...)` calls remain. */
const stripNestedJsonApplyBlocks = (body: string): string => {
    // Only strip nested apply blocks that occur inside the outer body (index > 0).
    let result = '';
    let i = 0;
    const regex = /\b(?:JSObject|JSONObject)\s*\(\s*\)\s*\.apply\s*\{/g;
    let match: RegExpExecArray | null = regex.exec(body);
    while (match) {
        const openBrace = match.index + match[0].length - 1;
        const closeBrace = findMatchingDelimiter(body, openBrace, '{', '}');
        if (closeBrace < 0) break;
        if (match.index > 0) {
            result += body.slice(i, match.index);
            i = closeBrace + 1;
            regex.lastIndex = i;
        } else {
            regex.lastIndex = openBrace + 1;
        }
        match = regex.exec(body);
    }
    result += body.slice(i);
    return result;
};

/** Parses all `@PluginMethod` declarations and their bodies from FoliaAndroidPlugin.kt (following 1-line collaborator delegations). */
export const parseKotlinPluginMethods = (sourceOrSources: string | KotlinFileSources): Map<string, string> => {
    const source = typeof sourceOrSources === 'string'
        ? sourceOrSources
        : (sourceOrSources.files.get('FoliaAndroidPlugin.kt') ?? '');
    const sources = typeof sourceOrSources === 'string' ? null : sourceOrSources;
    const methods = new Map<string, string>();
    const regex = /@PluginMethod\s+(?:(?:public|internal|private|override)\s+)*fun\s+(\w+)\s*\(/g;
    let match: RegExpExecArray | null = regex.exec(source);
    while (match) {
        const name = match[1];
        if (name) {
            const openParen = match.index + match[0].length - 1;
            const closeParen = findMatchingDelimiter(source, openParen, '(', ')');
            const afterSig = closeParen >= 0 ? source.slice(closeParen + 1, closeParen + 240).trimStart() : '';
            const delegateMatch = afterSig.match(/^=\s*(\w+)\.(\w+)\s*\(/);
            if (delegateMatch && sources) {
                const [, fieldName, targetFn] = delegateMatch;
                const delegateFile = fieldName ? PLUGIN_DELEGATE_FIELD_TO_FILE[fieldName] : undefined;
                const delegateSource = delegateFile ? sources.files.get(delegateFile) : undefined;
                if (delegateSource && targetFn) {
                    methods.set(name, extractKotlinFunctionBody(delegateSource, targetFn));
                    match = regex.exec(source);
                    continue;
                }
            }
            methods.set(name, extractKotlinFunctionBody(source, name));
        }
        match = regex.exec(source);
    }
    return methods;
};

/** Parses all `notifyListeners("<event>", ...)` event names from Kotlin source(s). */
export const parseKotlinNotifyListenerEvents = (sourceOrSources: string | KotlinFileSources): Set<string> => {
    const events = new Set<string>();
    const targets: string[] = typeof sourceOrSources === 'string'
        ? [sourceOrSources]
        : PLUGIN_COLLABORATOR_FILES
            .map(fileName => sourceOrSources.files.get(fileName))
            .filter((src): src is string => src !== undefined);
    const regex = /\b(?:notifyListeners\s*\(\s*"([^"]+)"|dispatchWebViewEvent\s*\([^)]*\beventName\s*=\s*"([^"]+)")/g;
    for (const source of targets) {
        regex.lastIndex = 0;
        let match: RegExpExecArray | null = regex.exec(source);
        while (match) {
            const eventName = match[1] ?? match[2];
            if (eventName) events.add(eventName);
            match = regex.exec(source);
        }
    }
    return events;
};

/** Extracts request parameter keys read from `call` inside a Kotlin `@PluginMethod` body. */
export const extractKotlinRequestKeys = (body: string): Set<string> => {
    const keys = new Set<string>();
    const callGetterRegex = /\bcall\.(?:getString|getBoolean|getInt|getDouble|getLong|getFloat|getObject|getArray)\s*\(\s*"([^"]+)"/g;
    let match: RegExpExecArray | null = callGetterRegex.exec(body);
    while (match) {
        const key = match[1];
        if (key) keys.add(key);
        match = callGetterRegex.exec(body);
    }
    const callDataRegex = /\bcall\.data\.(?:has|optLong|optString|optBoolean|optInt|optDouble|optJSONObject|optJSONArray|getString|getBoolean|getInt|getLong)\s*\(\s*"([^"]+)"/g;
    match = callDataRegex.exec(body);
    while (match) {
        const key = match[1];
        if (key) keys.add(key);
        match = callDataRegex.exec(body);
    }
    return keys;
};

/** Extracts nested JSON object keys read via `optString`/`optDouble`/`optBoolean`/`optInt`/`optLong` in a Kotlin parser helper. */
export const extractKotlinNestedOptKeys = (body: string): Set<string> => {
    const keys = new Set<string>();
    const optRegex = /\.(?:optString|optDouble|optBoolean|optInt|optLong|optJSONObject|optJSONArray|getString|getDouble|getBoolean|getInt|getLong)\s*\(\s*"([^"]+)"/g;
    let match: RegExpExecArray | null = optRegex.exec(body);
    while (match) {
        const key = match[1];
        if (key) keys.add(key);
        match = optRegex.exec(body);
    }
    return keys;
};

/** Extracts JSON payload keys written via `put("<key>", ...)` inside Kotlin snippets (optionally excluding nested apply blocks). */
export const extractKotlinPutKeys = (snippets: string[], options?: { topLevelOnly?: boolean }): Set<string> => {
    const keys = new Set<string>();
    const putRegex = /\bput\s*\(\s*"([^"]+)"\s*,/g;
    for (const rawSnippet of snippets) {
        const snippet = options?.topLevelOnly ? stripNestedJsonApplyBlocks(rawSnippet) : rawSnippet;
        putRegex.lastIndex = 0;
        let match: RegExpExecArray | null = putRegex.exec(snippet);
        while (match) {
            const key = match[1];
            if (key) keys.add(key);
            match = putRegex.exec(snippet);
        }
    }
    return keys;
};

/** Extracts JS object literal property keys from inline `detail: { ... }` or `var detail = { ... }` in Kotlin WebView scripts. */
export const extractKotlinInlineJsDetailKeys = (snippet: string): Set<string> => {
    const keys = new Set<string>();
    const anchor = /(?:var\s+detail\s*=|detail\s*:)\s*\{/.exec(snippet);
    if (!anchor) return keys;
    const openBrace = anchor.index + anchor[0].length - 1;
    const closeBrace = findMatchingDelimiter(snippet, openBrace, '{', '}');
    if (closeBrace < 0) return keys;
    const objectBody = snippet.slice(openBrace + 1, closeBrace);
    const keyRegex = /(?:^|[{,\n])\s*(\w+)\s*:/g;
    let match: RegExpExecArray | null = keyRegex.exec(objectBody);
    while (match) {
        const key = match[1];
        if (key) keys.add(key);
        match = keyRegex.exec(objectBody);
    }
    return keys;
};

/** Extracts `const val NAME = "value"` string constants from a Kotlin file. */
export const extractKotlinStringConstants = (source: string): Map<string, string> => {
    const constants = new Map<string, string>();
    const regex = /\bconst\s+val\s+(\w+)\s*(?::\s*String\s*)?=\s*"([^"]+)"/g;
    let match: RegExpExecArray | null = regex.exec(source);
    while (match) {
        const name = match[1];
        const value = match[2];
        if (name && value !== undefined) {
            constants.set(name, value);
        }
        match = regex.exec(source);
    }
    return constants;
};

/** Extracts all native-injected `CustomEvent(...)` names across the loaded Kotlin source files. */
export const extractKotlinCustomEvents = (sources: KotlinFileSources): Map<string, string[]> => {
    const eventToFiles = new Map<string, string[]>();
    const sharedConstants = new Map<string, string>();
    for (const source of sources.files.values()) {
        for (const [k, v] of extractKotlinStringConstants(source).entries()) {
            sharedConstants.set(k, v);
        }
    }

    for (const [fileName, source] of sources.files.entries()) {
        const constants = new Map(sharedConstants);
        for (const [k, v] of extractKotlinStringConstants(source).entries()) {
            constants.set(k, v);
        }
        const regex = /new\s+CustomEvent\s*\(\s*'([^']+)'/g;
        let match: RegExpExecArray | null = regex.exec(source);
        while (match) {
            const rawToken = match[1];
            if (rawToken) {
                let resolved = rawToken;
                if (rawToken.startsWith('$')) {
                    const constName = rawToken.replace(/^\$\{?(\w+)\}?$/, '$1');
                    resolved = constants.get(constName) ?? rawToken;
                }
                const list = eventToFiles.get(resolved) ?? [];
                if (!list.includes(fileName)) list.push(fileName);
                eventToFiles.set(resolved, list);
            }
            match = regex.exec(source);
        }
    }

    return eventToFiles;
};

/** Extracts all `window.__folia*` / `window.$CONST` global assignments across the loaded Kotlin source files. */
export const extractKotlinWindowGlobals = (sources: KotlinFileSources): Map<string, string[]> => {
    const globalToFiles = new Map<string, string[]>();

    for (const [fileName, source] of sources.files.entries()) {
        const constants = extractKotlinStringConstants(source);
        const regex = /\bwindow\.(\$\{?\w+\}?|__folia[A-Za-z0-9_]+)\s*=/g;
        let match: RegExpExecArray | null = regex.exec(source);
        while (match) {
            const rawToken = match[1];
            if (rawToken) {
                let resolved = rawToken;
                if (rawToken.startsWith('$')) {
                    const constName = rawToken.replace(/^\$\{?(\w+)\}?$/, '$1');
                    resolved = constants.get(constName) ?? rawToken;
                }
                if (resolved.startsWith('__folia')) {
                    const list = globalToFiles.get(resolved) ?? [];
                    if (!list.includes(fileName)) list.push(fileName);
                    globalToFiles.set(resolved, list);
                }
            }
            match = regex.exec(source);
        }
    }

    return globalToFiles;
};

/** Checks whether a Kotlin method body resolves empty (`call.resolve()` / `safeResolve(call)`). */
export const kotlinResolvesEmpty = (body: string): boolean =>
    /\b(?:call\.resolve|safeResolve)\s*\(\s*(?:call\s*)?\)/.test(body);

/** Checks whether a Kotlin method body resolves a payload object (`call.resolve(x)`, `safeResolve(call, x)`, or `resolveFailedPayload(call, ...)`). */
export const kotlinResolvesPayload = (body: string): boolean =>
    /\bcall\.resolve\s*\(\s*[^)\s]/.test(body)
    || /\bsafeResolve\s*\(\s*call\s*,/.test(body)
    || /\bresolveFailedPayload\s*\(\s*call\s*,/.test(body);

/** Extracts all double-quoted string literals inside a Kotlin snippet (for enum literal checks). */
export const extractKotlinStringLiterals = (snippet: string): Set<string> => {
    const literals = new Set<string>();
    const regex = /"([^"\\]*(?:\\.[^"\\]*)*)"/g;
    let match: RegExpExecArray | null = regex.exec(snippet);
    while (match) {
        const value = match[1];
        if (value !== undefined) literals.add(value);
        match = regex.exec(snippet);
    }
    return literals;
};

/** Strips line and block comments from a Kotlin snippet while preserving string literals. */
const stripKotlinComments = (source: string): string => {
    let result = '';
    let inLineComment = false;
    let inBlockComment = false;
    let inTripleQuote = false;
    let quote: '"' | '\'' | null = null;

    for (let i = 0; i < source.length; i += 1) {
        const ch = source[i] ?? '';
        const next = source[i + 1] ?? '';
        const next2 = source[i + 2] ?? '';

        if (inLineComment) {
            if (ch === '\n') {
                inLineComment = false;
                result += ch;
            }
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i += 1;
            }
            continue;
        }
        if (inTripleQuote) {
            result += ch;
            if (ch === '"' && next === '"' && next2 === '"') {
                result += '""';
                inTripleQuote = false;
                i += 2;
            }
            continue;
        }
        if (quote) {
            result += ch;
            if (ch === '\\' && i + 1 < source.length) {
                result += next;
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
        if (ch === '"' && next === '"' && next2 === '"') {
            inTripleQuote = true;
            result += '"""';
            i += 2;
            continue;
        }
        if (ch === '"' || ch === '\'') {
            quote = ch;
            result += ch;
            continue;
        }
        result += ch;
    }
    return result;
};

/** Extracts constructor wire-value string literals from a Kotlin `enum class Name(val wireValue: String)`. */
export const extractKotlinEnumClassWireValues = (
    source: string,
    enumName: string,
    options?: {
        includeEntries?: readonly string[];
        excludeValues?: readonly string[];
    },
): Set<string> => {
    const classBody = extractKotlinClassBody(source, enumName);
    const inner = stripKotlinComments(classBody.slice(1, -1));
    // Enum constants precede the first top-level semicolon (if methods or companion object exist).
    let entrySection = inner;
    let depth = 0;
    let inString = false;
    for (let i = 0; i < inner.length; i += 1) {
        const ch = inner[i];
        if (inString) {
            if (ch === '\\') {
                i += 1;
                continue;
            }
            if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
        } else if (ch === '(' || ch === '{') {
            depth += 1;
        } else if (ch === ')' || ch === '}') {
            depth -= 1;
        } else if (ch === ';' && depth === 0) {
            entrySection = inner.slice(0, i);
            break;
        }
    }

    const includeSet = options?.includeEntries ? new Set(options.includeEntries) : null;
    const excludeSet = options?.excludeValues ? new Set(options.excludeValues) : null;
    const values = new Set<string>();
    const entryRegex = /\b([A-Z][A-Z0-9_]*)\s*\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g;
    let match: RegExpExecArray | null = entryRegex.exec(entrySection);
    while (match) {
        const entryName = match[1];
        const wireValue = match[2];
        if (entryName && wireValue !== undefined) {
            if ((!includeSet || includeSet.has(entryName)) && (!excludeSet || !excludeSet.has(wireValue))) {
                values.add(wireValue);
            }
        }
        match = entryRegex.exec(entrySection);
    }
    return values;
};

/** Extracts values of `const val <PREFIX>* = "..."` string constants from a Kotlin file or class snippet. */
export const extractKotlinConstValPrefixValues = (source: string, prefix: string): Set<string> => {
    const constants = extractKotlinStringConstants(source);
    const values = new Set<string>();
    for (const [name, value] of constants.entries()) {
        if (name.startsWith(prefix)) {
            values.add(value);
        }
    }
    return values;
};

/** Extracts top-level string literal branch conditions from a Kotlin `when (...) { ... }` block. */
export const extractKotlinWhenBranchLiterals = (
    snippet: string,
    options?: {
        blockAnchor?: RegExp;
        defaultVarName?: string;
        excludeValues?: readonly string[];
    },
): Set<string> => {
    const clean = stripKotlinComments(snippet);
    const anchor = options?.blockAnchor ?? /\bwhen\s*\(/;
    const anchorMatch = anchor.exec(clean);
    if (!anchorMatch) {
        throw new Error(`Kotlin when-block anchor ${String(anchor)} not found`);
    }
    const whenOpenBrace = clean.indexOf('{', anchorMatch.index);
    if (whenOpenBrace < 0) {
        throw new Error(`Kotlin when-block has no opening brace after ${String(anchor)}`);
    }
    const whenCloseBrace = findMatchingDelimiter(clean, whenOpenBrace, '{', '}');
    if (whenCloseBrace < 0) {
        throw new Error(`Unmatched brace in Kotlin when-block after ${String(anchor)}`);
    }

    const body = clean.slice(whenOpenBrace + 1, whenCloseBrace);
    const values = new Set<string>();
    const excludeSet = options?.excludeValues ? new Set(options.excludeValues) : null;

    // Walk `when { ... }` tracking brace/paren depth and extract string literals only from condition lines before top-level `->`.
    let depth = 0;
    let inString = false;
    for (let i = 0; i < body.length; i += 1) {
        const ch = body[i];
        const next = body[i + 1];
        if (inString) {
            if (ch === '\\') {
                i += 1;
                continue;
            }
            if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === '{' || ch === '(') {
            depth += 1;
            continue;
        }
        if (ch === '}' || ch === ')') {
            depth -= 1;
            continue;
        }
        if (depth === 0 && ch === '-' && next === '>') {
            // Walk back to the start of the current condition line (and any preceding comma-continued condition lines).
            let lineStart = body.lastIndexOf('\n', i - 1) + 1;
            while (lineStart > 0) {
                const prevLineEnd = lineStart - 1;
                const prevLineStart = body.lastIndexOf('\n', prevLineEnd - 1) + 1;
                const prevLineTrimmed = body.slice(prevLineStart, prevLineEnd).trimEnd();
                if (prevLineTrimmed.endsWith(',')) {
                    lineStart = prevLineStart;
                } else {
                    break;
                }
            }
            const condSegment = body.slice(lineStart, i);
            const litRegex = /"([^"\\]*(?:\\.[^"\\]*)*)"/g;
            let litMatch: RegExpExecArray | null = litRegex.exec(condSegment);
            while (litMatch) {
                const val = litMatch[1];
                if (val !== undefined && (!excludeSet || !excludeSet.has(val))) {
                    values.add(val);
                }
                litMatch = litRegex.exec(condSegment);
            }
            i += 1;
        }
    }

    if (options?.defaultVarName) {
        const defaultRegex = new RegExp(`\\bval\\s+${options.defaultVarName}\\b[^\\n]*\\?:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`);
        const defaultMatch = defaultRegex.exec(clean);
        const defaultVal = defaultMatch?.[1];
        if (defaultVal !== undefined && (!excludeSet || !excludeSet.has(defaultVal))) {
            values.add(defaultVal);
        }
    }

    return values;
};

/** Extracts string literals compared via `==` or `!=` against a Kotlin variable name. */
export const extractKotlinComparisonLiterals = (snippet: string, varName: string): Set<string> => {
    const clean = stripKotlinComments(snippet);
    const values = new Set<string>();
    const lhsRegex = new RegExp(`\\b${varName}\\s*(?:==|!=)\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`, 'g');
    let match: RegExpExecArray | null = lhsRegex.exec(clean);
    while (match) {
        const val = match[1];
        if (val !== undefined) values.add(val);
        match = lhsRegex.exec(clean);
    }
    const rhsRegex = new RegExp(`"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"\\s*(?:==|!=)\\s*${varName}\\b`, 'g');
    match = rhsRegex.exec(clean);
    while (match) {
        const val = match[1];
        if (val !== undefined) values.add(val);
        match = rhsRegex.exec(clean);
    }
    return values;
};

/** Extracts string literal values written to `put("<keyName>", ...)` across one or more Kotlin snippets. */
export const extractKotlinPutValueLiterals = (snippets: readonly string[], keyName: string): Set<string> => {
    const values = new Set<string>();
    const putStartRegex = new RegExp(`\\bput\\s*\\(\\s*"${keyName}"\\s*,`, 'g');

    for (const raw of snippets) {
        const clean = stripKotlinComments(raw);
        putStartRegex.lastIndex = 0;
        let match: RegExpExecArray | null = putStartRegex.exec(clean);
        while (match) {
            const openParen = clean.indexOf('(', match.index);
            const closeParen = openParen >= 0 ? findMatchingDelimiter(clean, openParen, '(', ')') : -1;
            if (closeParen < 0) break;
            const valueExpr = clean.slice(match.index + match[0].length, closeParen).trim();
            const directLit = /^"([^"\\]*(?:\\.[^"\\]*)*)"$/.exec(valueExpr);
            if (directLit?.[1] !== undefined) {
                values.add(directLit[1]);
            } else if (/^when\b/.test(valueExpr)) {
                const arrowLitRegex = /->\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g;
                let arrowMatch: RegExpExecArray | null = arrowLitRegex.exec(valueExpr);
                while (arrowMatch) {
                    if (arrowMatch[1] !== undefined) values.add(arrowMatch[1]);
                    arrowMatch = arrowLitRegex.exec(valueExpr);
                }
            }
            match = putStartRegex.exec(clean);
        }
    }
    return values;
};
