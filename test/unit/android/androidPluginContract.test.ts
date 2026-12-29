import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    ALL_KOTLIN_CONTRACT_FILES,
    COLD_START_GLOBAL_MANIFEST,
    CUSTOM_EVENT_MANIFEST,
    INTERNAL_WEBVIEW_DEDUPE_GLOBALS,
    NOTIFY_LISTENER_EVENT_MANIFEST,
    PLUGIN_METHOD_MANIFEST,
    WEB_ONLY_TS_EVENT_CONSTANTS,
} from './androidContractManifest';
import type {
    EnumLiteralConstraint,
    KotlinEnumExtractorSpec,
    KotlinPayloadSourceSpec,
    NotifyListenerEventContractEntry,
    PluginMethodContractEntry,
} from './androidContractManifest';
import {
    collectTsStringLiteralUnionPaths,
    extractAnchoredKotlinObjectBlock,
    extractKotlinComparisonLiterals,
    extractKotlinConstValPrefixValues,
    extractKotlinCustomEvents,
    extractKotlinEnumClassWireValues,
    extractKotlinInlineJsDetailKeys,
    extractKotlinNestedOptKeys,
    extractKotlinPutKeys,
    extractKotlinPutValueLiterals,
    extractKotlinRequestKeys,
    extractKotlinSnippetByRef,
    extractKotlinWhenBranchLiterals,
    extractKotlinWindowGlobals,
    findTsPropertyType,
    kotlinResolvesEmpty,
    kotlinResolvesPayload,
    loadKotlinSources,
    parseKotlinNotifyListenerEvents,
    parseKotlinPluginMethods,
    parseTsContractFile,
    resolveTsNamedTypeKeys,
    resolveTsStringLiteralValues,
    resolveTsTypeKeys,
    unwrapTsElementType,
} from './androidContractParsers';
import type { AstNode, KotlinFileSources, TsContractModel } from './androidContractParsers';

// Cross-platform declarative manifest and bidirectional static contract verification
// between Android Kotlin bridge/protocol files and src/utils/android/nativePlugin.ts.

const REPO_ROOT = path.resolve(__dirname, '../../..');
const ANDROID_SRC_DIR = path.join(REPO_ROOT, 'android/app/src/main/java/top/izuna/foliamajor/android');
const TS_RUNTIME_PATH = path.join(REPO_ROOT, 'src/utils/android/nativePlugin.ts');

const kotlinSources = loadKotlinSources(ANDROID_SRC_DIR, ALL_KOTLIN_CONTRACT_FILES);
const pluginKtSource = kotlinSources.files.get('FoliaAndroidPlugin.kt') ?? '';
const tsSource = fs.readFileSync(TS_RUNTIME_PATH, 'utf8');

const sortSet = (values: Iterable<string>): string[] => Array.from(new Set(values)).sort();

const subtractKeys = (source: Set<string>, excluded?: readonly string[]): Set<string> => {
    if (!excluded || excluded.length === 0) return new Set(source);
    const excludeSet = new Set(excluded);
    return new Set(Array.from(source).filter(key => !excludeSet.has(key)));
};

const formatKeyDiff = (label: string, leftLabel: string, left: Set<string>, rightLabel: string, right: Set<string>): string | null => {
    const missingInRight = sortSet(Array.from(left).filter(k => !right.has(k)));
    const missingInLeft = sortSet(Array.from(right).filter(k => !left.has(k)));
    if (missingInRight.length === 0 && missingInLeft.length === 0) return null;
    const parts: string[] = [];
    if (missingInRight.length > 0) parts.push(`missing in ${rightLabel}: [${missingInRight.join(', ')}]`);
    if (missingInLeft.length > 0) parts.push(`missing in ${leftLabel}: [${missingInLeft.join(', ')}]`);
    return `${label}: ${parts.join('; ')}`;
};

/** Resolves a dot-separated property path (e.g. `intent.audioItems`) on a TypeScript AST type node. */
const resolveTsPropertyPathType = (rootType: AstNode | null, propertyPath: string, model: TsContractModel): AstNode | null => {
    let current = rootType;
    for (const segment of propertyPath.split('.')) {
        const unwrapped = unwrapTsElementType(current);
        current = findTsPropertyType(unwrapped, segment, model);
        if (!current) return null;
    }
    return unwrapTsElementType(current);
};

/** Extracts payload keys from a Kotlin source specification (either `put(...)` calls or inline JS `detail: { ... }`). */
const extractKeysFromKotlinPayloadSource = (sources: KotlinFileSources, spec: KotlinPayloadSourceSpec): Set<string> => {
    const rawSnippet = extractKotlinSnippetByRef(sources, spec.ref);
    const targetSnippet = spec.blockAnchor ? extractAnchoredKotlinObjectBlock(rawSnippet, spec.blockAnchor) : rawSnippet;
    if (spec.mode === 'inlineJsDetail') {
        return extractKotlinInlineJsDetailKeys(targetSnippet);
    }
    return extractKotlinPutKeys([targetSnippet], { topLevelOnly: spec.topLevelOnly });
};

/** Describes a Kotlin enum extractor in human-readable form for contract diff diagnostics. */
const describeKotlinEnumExtractor = (spec: KotlinEnumExtractorSpec): string => {
    switch (spec.mode) {
        case 'enumClass':
            return `Kotlin(${spec.file}::${spec.enumName})`;
        case 'constValPrefix':
            return `Kotlin(${spec.file}::${spec.prefix}*)`;
        case 'whenBranches':
            return `Kotlin(${spec.kotlinSourceRef})`;
        case 'comparisonLiterals':
            return `Kotlin(${spec.kotlinSourceRef}:${spec.varName})`;
        case 'putKeyLiterals':
            return `Kotlin(${spec.kotlinSourceRefs.join('+')}:${spec.keyName})`;
    }
};

/** Extracts wire-level enum string literals from Kotlin source using a structured extractor spec. */
const extractKotlinEnumLiterals = (sources: KotlinFileSources, spec: KotlinEnumExtractorSpec): Set<string> => {
    switch (spec.mode) {
        case 'enumClass': {
            const fileSource = sources.files.get(spec.file);
            if (fileSource === undefined) {
                throw new Error(`Kotlin enum source file "${spec.file}" not loaded`);
            }
            return extractKotlinEnumClassWireValues(fileSource, spec.enumName, {
                includeEntries: spec.includeEntries,
                excludeValues: spec.excludeValues,
            });
        }
        case 'constValPrefix': {
            const fileSource = sources.files.get(spec.file);
            if (fileSource === undefined) {
                throw new Error(`Kotlin constant source file "${spec.file}" not loaded`);
            }
            return extractKotlinConstValPrefixValues(fileSource, spec.prefix);
        }
        case 'whenBranches': {
            const snippet = extractKotlinSnippetByRef(sources, spec.kotlinSourceRef);
            return extractKotlinWhenBranchLiterals(snippet, {
                blockAnchor: spec.blockAnchor,
                defaultVarName: spec.defaultVarName,
                excludeValues: spec.excludeValues,
            });
        }
        case 'comparisonLiterals': {
            const snippet = extractKotlinSnippetByRef(sources, spec.kotlinSourceRef);
            return extractKotlinComparisonLiterals(snippet, spec.varName);
        }
        case 'putKeyLiterals': {
            const snippets = spec.kotlinSourceRefs.map(ref => extractKotlinSnippetByRef(sources, ref));
            return extractKotlinPutValueLiterals(snippets, spec.keyName);
        }
    }
};

/** Verifies bidirectional enum literal equality between a TS type root and Kotlin extractors. */
const collectEnumConstraintIssues = (
    scopeLabel: string,
    tsRootNode: AstNode | null,
    constraints: readonly EnumLiteralConstraint[],
    sources: KotlinFileSources,
    tsModel: TsContractModel,
): string[] => {
    const issues: string[] = [];
    for (const constraint of constraints) {
        const propType = resolveTsPropertyPathType(tsRootNode, constraint.tsPropertyPath, tsModel);
        const tsLiterals = resolveTsStringLiteralValues(propType, tsModel);
        if (tsLiterals.size === 0) {
            issues.push(`${scopeLabel} enum constraint "${constraint.tsPropertyPath}" resolved 0 TS string literals`);
            continue;
        }
        const ktLiterals = extractKotlinEnumLiterals(sources, constraint.kotlinExtractor);
        const diff = formatKeyDiff(
            `${scopeLabel} enum "${constraint.tsPropertyPath}"`,
            'TS',
            tsLiterals,
            describeKotlinEnumExtractor(constraint.kotlinExtractor),
            ktLiterals,
        );
        if (diff) issues.push(diff);
    }
    return issues;
};

/** Validates a single `@PluginMethod` manifest entry against parsed Kotlin & TypeScript models. */
const collectMethodContractIssues = (
    entry: PluginMethodContractEntry,
    kotlinMethods: Map<string, string>,
    sources: KotlinFileSources,
    tsModel: TsContractModel,
): string[] => {
    const issues: string[] = [];
    const ktBody = kotlinMethods.get(entry.name);
    const tsMethod = tsModel.methods.get(entry.name);

    if (ktBody === undefined) {
        issues.push(`[${entry.name}] missing Kotlin @PluginMethod declaration`);
        return issues;
    }
    if (!tsMethod) {
        issues.push(`[${entry.name}] missing TypeScript method on FoliaAndroidNativePlugin`);
        return issues;
    }

    // 1. Request keys alignment.
    const rawKtRequestKeys = extractKotlinRequestKeys(ktBody);
    const ktRequestKeys = subtractKeys(rawKtRequestKeys, entry.allowedKotlinCompatRequestKeys);
    const tsRequestKeys = resolveTsTypeKeys(tsMethod.firstParamType, tsModel);
    const reqDiff = formatKeyDiff(`[${entry.name}] request keys`, 'TS', tsRequestKeys, 'Kotlin', ktRequestKeys);
    if (reqDiff) issues.push(reqDiff);

    // 2. Return kind alignment.
    if (tsMethod.returnKind !== entry.returnKind) {
        issues.push(`[${entry.name}] returnKind mismatch: manifest="${entry.returnKind}", TS="${tsMethod.returnKind}"`);
    }

    const helperSnippets = (entry.kotlinResponseHelpers ?? []).map(ref => extractKotlinSnippetByRef(sources, ref));
    const combinedReturnCheckSource = [ktBody, ...helperSnippets].join('\n');

    if (entry.returnKind === 'void') {
        if (!kotlinResolvesEmpty(ktBody)) {
            issues.push(`[${entry.name}] void method does not call call.resolve() in Kotlin`);
        }
    } else if (entry.returnKind === 'objectOrVoid') {
        if (!kotlinResolvesEmpty(ktBody) || !kotlinResolvesPayload(combinedReturnCheckSource)) {
            issues.push(`[${entry.name}] objectOrVoid method must resolve both empty and payload in Kotlin`);
        }
    } else if (!kotlinResolvesPayload(combinedReturnCheckSource)) {
        issues.push(`[${entry.name}] ${entry.returnKind} method does not resolve a payload in Kotlin`);
    }

    // 3. Top-level response payload keys alignment (for non-void methods).
    if (entry.returnKind !== 'void') {
        const responseSnippets: string[] = [];
        if (entry.kotlinTopLevelResponseAnchor) {
            responseSnippets.push(extractAnchoredKotlinObjectBlock(ktBody, entry.kotlinTopLevelResponseAnchor));
        } else if (entry.includeMethodBodyPuts !== false) {
            responseSnippets.push(ktBody);
        }
        responseSnippets.push(...helperSnippets);

        const ktResponseKeys = extractKotlinPutKeys(responseSnippets);
        const tsResponseKeys = resolveTsTypeKeys(tsMethod.returnType, tsModel);
        const resDiff = formatKeyDiff(`[${entry.name}] response keys`, 'TS', tsResponseKeys, 'Kotlin', ktResponseKeys);
        if (resDiff) issues.push(resDiff);
    }

    // 4. Nested request object keys alignment.
    for (const nested of entry.nestedRequestObjects ?? []) {
        const nestedTsType = resolveTsPropertyPathType(tsMethod.firstParamType, nested.tsProperty, tsModel);
        const tsNestedKeys = resolveTsTypeKeys(nestedTsType, tsModel);
        const helperBody = extractKotlinSnippetByRef(sources, nested.kotlinParserHelper);
        const ktNestedKeys = extractKotlinNestedOptKeys(helperBody);
        const diff = formatKeyDiff(
            `[${entry.name}] nested request "${nested.tsProperty}"`,
            'TS',
            tsNestedKeys,
            `Kotlin(${nested.kotlinParserHelper})`,
            ktNestedKeys,
        );
        if (diff) issues.push(diff);
    }

    // 5. Nested response object keys alignment.
    for (const nested of entry.nestedResponseObjects ?? []) {
        const nestedTsType = resolveTsPropertyPathType(tsMethod.returnType, nested.tsPropertyPath, tsModel);
        const tsNestedKeys = subtractKeys(resolveTsTypeKeys(nestedTsType, tsModel), nested.tsWebOnlyKeys);
        const rawSnippet = extractKotlinSnippetByRef(sources, nested.kotlinSourceRef);
        const targetSnippet = nested.kotlinBlockAnchor
            ? extractAnchoredKotlinObjectBlock(rawSnippet, nested.kotlinBlockAnchor)
            : rawSnippet;
        const ktNestedKeys = extractKotlinPutKeys([targetSnippet], { topLevelOnly: nested.topLevelOnly });
        const diff = formatKeyDiff(
            `[${entry.name}] nested response "${nested.tsPropertyPath}"`,
            'TS',
            tsNestedKeys,
            `Kotlin(${nested.kotlinSourceRef})`,
            ktNestedKeys,
        );
        if (diff) issues.push(diff);
    }

    // 6. Explicit bidirectional enum literal constraints (both request and response, including nested paths).
    const requestEnumConstraints = (entry.enumConstraints ?? []).filter(c => (c.tsTarget ?? 'request') === 'request');
    const responseEnumConstraints = (entry.enumConstraints ?? []).filter(c => c.tsTarget === 'response');
    issues.push(
        ...collectEnumConstraintIssues(`[${entry.name}] request`, tsMethod.firstParamType, requestEnumConstraints, sources, tsModel),
        ...collectEnumConstraintIssues(`[${entry.name}] response`, tsMethod.returnType, responseEnumConstraints, sources, tsModel),
    );

    return issues;
};

/** Validates a `notifyListeners` event across `notifyListeners`, `evaluateJavascript`, and TypeScript `addListener`. */
const collectNotifyEventIssues = (
    entry: NotifyListenerEventContractEntry,
    sources: KotlinFileSources,
    tsModel: TsContractModel,
): string[] => {
    const issues: string[] = [];
    const tsPayloadNode = tsModel.listenerEvents.get(entry.eventName);
    if (!tsPayloadNode) {
        issues.push(`[event:${entry.eventName}] missing TypeScript addListener overload`);
        return issues;
    }

    const tsConstantValue = tsModel.constants.get(entry.tsEventConstant);
    if (tsConstantValue !== entry.customEventName) {
        issues.push(
            `[event:${entry.eventName}] TS constant ${entry.tsEventConstant}="${tsConstantValue ?? 'undefined'}" !== "${entry.customEventName}"`,
        );
    }

    const tsKeys = subtractKeys(resolveTsTypeKeys(tsPayloadNode, tsModel), entry.tsWebOnlyPayloadKeys);
    const notifyKeys = new Set<string>();
    for (const src of entry.kotlinNotifySources) {
        for (const key of extractKeysFromKotlinPayloadSource(sources, src)) {
            notifyKeys.add(key);
        }
    }
    const evalJsKeys = new Set<string>();
    for (const src of entry.kotlinEvaluateJsSources) {
        for (const key of extractKeysFromKotlinPayloadSource(sources, src)) {
            evalJsKeys.add(key);
        }
    }

    const notifyVsEval = formatKeyDiff(
        `[event:${entry.eventName}] dual-channel keys`,
        'notifyListeners',
        notifyKeys,
        'evaluateJavascript',
        evalJsKeys,
    );
    if (notifyVsEval) issues.push(notifyVsEval);

    const tsVsNotify = formatKeyDiff(
        `[event:${entry.eventName}] TS vs notifyListeners keys`,
        'TS',
        tsKeys,
        'notifyListeners',
        notifyKeys,
    );
    if (tsVsNotify) issues.push(tsVsNotify);

    const tsVsEval = formatKeyDiff(
        `[event:${entry.eventName}] TS vs evaluateJavascript keys`,
        'TS',
        tsKeys,
        'evaluateJavascript',
        evalJsKeys,
    );
    if (tsVsEval) issues.push(tsVsEval);

    for (const nested of entry.nestedObjects ?? []) {
        const nestedTsType = resolveTsPropertyPathType(tsPayloadNode, nested.tsProperty, tsModel);
        const nestedTsKeys = resolveTsTypeKeys(nestedTsType, tsModel);
        const nestedNotifyKeys = extractKeysFromKotlinPayloadSource(sources, nested.kotlinNotifySource);
        const nestedEvalKeys = extractKeysFromKotlinPayloadSource(sources, nested.kotlinEvaluateJsSource);

        const nestedDualDiff = formatKeyDiff(
            `[event:${entry.eventName}.${nested.tsProperty}] dual-channel keys`,
            'notifyListeners',
            nestedNotifyKeys,
            'evaluateJavascript',
            nestedEvalKeys,
        );
        if (nestedDualDiff) issues.push(nestedDualDiff);

        const nestedTsDiff = formatKeyDiff(
            `[event:${entry.eventName}.${nested.tsProperty}] TS vs Kotlin keys`,
            'TS',
            nestedTsKeys,
            'notifyListeners',
            nestedNotifyKeys,
        );
        if (nestedTsDiff) issues.push(nestedTsDiff);
    }

    issues.push(
        ...collectEnumConstraintIssues(
            `[event:${entry.eventName}]`,
            tsPayloadNode,
            entry.enumConstraints ?? [],
            sources,
            tsModel,
        ),
    );

    return issues;
};

/** Validates that every TS string-literal union property on methods, events, and CustomEvents has an enum constraint. */
const collectEnumCompletenessIssues = (tsModel: TsContractModel): string[] => {
    const issues: string[] = [];

    for (const entry of PLUGIN_METHOD_MANIFEST) {
        const tsMethod = tsModel.methods.get(entry.name);
        if (!tsMethod) continue;

        const actualReqPaths = collectTsStringLiteralUnionPaths(tsMethod.firstParamType, tsModel);
        const manifestReqPaths = new Set(
            (entry.enumConstraints ?? [])
                .filter(c => (c.tsTarget ?? 'request') === 'request')
                .map(c => c.tsPropertyPath),
        );
        const reqDiff = formatKeyDiff(
            `[${entry.name}] request enum constraint coverage`,
            'TS union paths',
            actualReqPaths,
            'Manifest enumConstraints',
            manifestReqPaths,
        );
        if (reqDiff) issues.push(reqDiff);

        const actualResPaths = collectTsStringLiteralUnionPaths(tsMethod.returnType, tsModel);
        const manifestResPaths = new Set(
            (entry.enumConstraints ?? [])
                .filter(c => c.tsTarget === 'response')
                .map(c => c.tsPropertyPath),
        );
        const resDiff = formatKeyDiff(
            `[${entry.name}] response enum constraint coverage`,
            'TS union paths',
            actualResPaths,
            'Manifest enumConstraints',
            manifestResPaths,
        );
        if (resDiff) issues.push(resDiff);
    }

    for (const entry of NOTIFY_LISTENER_EVENT_MANIFEST) {
        const tsPayloadNode = tsModel.listenerEvents.get(entry.eventName);
        if (!tsPayloadNode) continue;

        const actualEventPaths = subtractKeys(
            collectTsStringLiteralUnionPaths(tsPayloadNode, tsModel),
            entry.tsWebOnlyPayloadKeys,
        );
        const manifestEventPaths = new Set((entry.enumConstraints ?? []).map(c => c.tsPropertyPath));
        const eventDiff = formatKeyDiff(
            `[event:${entry.eventName}] enum constraint coverage`,
            'TS union paths',
            actualEventPaths,
            'Manifest enumConstraints',
            manifestEventPaths,
        );
        if (eventDiff) issues.push(eventDiff);
    }

    for (const entry of CUSTOM_EVENT_MANIFEST) {
        if (!entry.payloadCheck) continue;
        const ifaceRef: AstNode = {
            type: 'TSTypeReference',
            typeName: { type: 'Identifier', name: entry.payloadCheck.tsInterfaceName },
        };
        const actualPaths = collectTsStringLiteralUnionPaths(ifaceRef, tsModel);
        const manifestPaths = new Set((entry.payloadCheck.enumConstraints ?? []).map(c => c.tsPropertyPath));
        const ceDiff = formatKeyDiff(
            `[CustomEvent:${entry.eventName}] enum constraint coverage`,
            'TS union paths',
            actualPaths,
            'Manifest enumConstraints',
            manifestPaths,
        );
        if (ceDiff) issues.push(ceDiff);
    }

    return issues;
};

/** Validates manifest exhaustiveness against actual symbols scanned from Kotlin and TypeScript sources. */
const collectManifestCompletenessIssues = (
    kotlinMethods: Map<string, string>,
    kotlinNotifyEvents: Set<string>,
    kotlinCustomEvents: Map<string, string[]>,
    kotlinWindowGlobals: Map<string, string[]>,
    tsModel: TsContractModel,
): string[] => {
    const issues: string[] = [];

    const manifestMethodNames = new Set(PLUGIN_METHOD_MANIFEST.map(m => m.name));
    const kotlinMethodNames = new Set(kotlinMethods.keys());
    const tsMethodNames = new Set(tsModel.methods.keys());

    const methodKtDiff = formatKeyDiff('Manifest vs Kotlin @PluginMethod', 'Manifest', manifestMethodNames, 'Kotlin', kotlinMethodNames);
    if (methodKtDiff) issues.push(methodKtDiff);
    const methodTsDiff = formatKeyDiff('Manifest vs TS FoliaAndroidNativePlugin', 'Manifest', manifestMethodNames, 'TS', tsMethodNames);
    if (methodTsDiff) issues.push(methodTsDiff);

    const manifestNotifyNames = new Set(NOTIFY_LISTENER_EVENT_MANIFEST.map(e => e.eventName));
    const tsListenerNames = new Set(tsModel.listenerEvents.keys());
    const eventKtDiff = formatKeyDiff('Manifest vs Kotlin notifyListeners', 'Manifest', manifestNotifyNames, 'Kotlin', kotlinNotifyEvents);
    if (eventKtDiff) issues.push(eventKtDiff);
    const eventTsDiff = formatKeyDiff('Manifest vs TS addListener', 'Manifest', manifestNotifyNames, 'TS', tsListenerNames);
    if (eventTsDiff) issues.push(eventTsDiff);

    const manifestCustomEventNames = new Set(CUSTOM_EVENT_MANIFEST.map(e => e.eventName));
    const actualCustomEventNames = new Set(kotlinCustomEvents.keys());
    const ceDiff = formatKeyDiff('Manifest vs Kotlin CustomEvents', 'Manifest', manifestCustomEventNames, 'Kotlin', actualCustomEventNames);
    if (ceDiff) issues.push(ceDiff);

    const tsEventConstantNames = new Set(
        Array.from(tsModel.constants.keys()).filter(name => name.startsWith('ANDROID_') && name.endsWith('_EVENT')),
    );
    const accountedTsEventConstants = new Set([
        ...CUSTOM_EVENT_MANIFEST.map(e => e.tsConstantName),
        ...WEB_ONLY_TS_EVENT_CONSTANTS,
    ]);
    const tsConstDiff = formatKeyDiff(
        'Manifest vs TS ANDROID_*_EVENT constants',
        'Manifest',
        accountedTsEventConstants,
        'TS',
        tsEventConstantNames,
    );
    if (tsConstDiff) issues.push(tsConstDiff);

    const accountedGlobals = new Set([
        ...COLD_START_GLOBAL_MANIFEST.map(g => g.globalName),
        ...INTERNAL_WEBVIEW_DEDUPE_GLOBALS,
    ]);
    const actualGlobals = new Set(kotlinWindowGlobals.keys());
    const globalDiff = formatKeyDiff('Manifest vs Kotlin window.__folia* globals', 'Manifest', accountedGlobals, 'Kotlin', actualGlobals);
    if (globalDiff) issues.push(globalDiff);

    const tsGlobalConstantNames = new Set(
        Array.from(tsModel.constants.keys()).filter(name => name.startsWith('ANDROID_') && name.endsWith('_GLOBAL')),
    );
    const accountedTsGlobalConstants = new Set(
        COLD_START_GLOBAL_MANIFEST.map(g => g.tsConstantName).filter((name): name is string => name !== null),
    );
    const tsGlobalConstDiff = formatKeyDiff(
        'Manifest vs TS ANDROID_*_GLOBAL constants',
        'Manifest',
        accountedTsGlobalConstants,
        'TS',
        tsGlobalConstantNames,
    );
    if (tsGlobalConstDiff) issues.push(tsGlobalConstDiff);

    return issues;
};

describe('FoliaAndroidPlugin <-> FoliaAndroidNativePlugin declarative cross-platform contract', () => {
    const kotlinMethods = parseKotlinPluginMethods(kotlinSources);
    const kotlinNotifyEvents = parseKotlinNotifyListenerEvents(kotlinSources);
    const kotlinCustomEvents = extractKotlinCustomEvents(kotlinSources);
    const kotlinWindowGlobals = extractKotlinWindowGlobals(kotlinSources);
    const tsModel = parseTsContractFile(tsSource);

    it('enforces 100% manifest completeness across all 53 @PluginMethods, 10 notifyListeners, 14 CustomEvents, and 3 cold-start globals', () => {
        expect(PLUGIN_METHOD_MANIFEST.length).toBe(53);
        expect(new Set(PLUGIN_METHOD_MANIFEST.map(m => m.name)).size).toBe(PLUGIN_METHOD_MANIFEST.length);
        expect(NOTIFY_LISTENER_EVENT_MANIFEST.length).toBe(10);
        expect(CUSTOM_EVENT_MANIFEST.length).toBe(14);
        expect(COLD_START_GLOBAL_MANIFEST.length).toBe(3);

        const issues = collectManifestCompletenessIssues(
            kotlinMethods,
            kotlinNotifyEvents,
            kotlinCustomEvents,
            kotlinWindowGlobals,
            tsModel,
        );
        expect(issues, issues.join('\n')).toEqual([]);
    });

    describe('all 53 @PluginMethod request, response, nested object, and enum contracts', () => {
        for (const entry of PLUGIN_METHOD_MANIFEST) {
            it(`keeps ${entry.name} bidirectionally aligned`, () => {
                const issues = collectMethodContractIssues(entry, kotlinMethods, kotlinSources, tsModel);
                expect(issues, issues.join('\n')).toEqual([]);
            });
        }
    });

    describe('all 10 notifyListeners events and evaluateJavascript dual-channel consistency', () => {
        for (const entry of NOTIFY_LISTENER_EVENT_MANIFEST) {
            it(`keeps ${entry.eventName} <-> ${entry.customEventName} three-way aligned`, () => {
                const issues = collectNotifyEventIssues(entry, kotlinSources, tsModel);
                expect(issues, issues.join('\n')).toEqual([]);
            });
        }
    });

    it('keeps all 14 native-injected CustomEvent names, TS constants, and CustomEvent-only payloads aligned', () => {
        const issues: string[] = [];

        for (const entry of CUSTOM_EVENT_MANIFEST) {
            const tsVal = tsModel.constants.get(entry.tsConstantName);
            if (tsVal !== entry.eventName) {
                issues.push(`[CustomEvent:${entry.eventName}] TS ${entry.tsConstantName}="${tsVal ?? 'undefined'}" !== "${entry.eventName}"`);
            }
            const actualFiles = kotlinCustomEvents.get(entry.eventName) ?? [];
            const missingFiles = entry.kotlinFiles.filter(f => !actualFiles.includes(f));
            if (missingFiles.length > 0) {
                issues.push(`[CustomEvent:${entry.eventName}] expected in Kotlin file(s) [${missingFiles.join(', ')}], found in [${actualFiles.join(', ')}]`);
            }
            if (entry.payloadCheck) {
                const tsKeys = resolveTsNamedTypeKeys(entry.payloadCheck.tsInterfaceName, tsModel);
                const ktKeys = extractKeysFromKotlinPayloadSource(kotlinSources, entry.payloadCheck.kotlinSource);
                const diff = formatKeyDiff(
                    `[CustomEvent:${entry.eventName}] payload keys`,
                    `TS(${entry.payloadCheck.tsInterfaceName})`,
                    tsKeys,
                    `Kotlin(${entry.payloadCheck.kotlinSource.ref})`,
                    ktKeys,
                );
                if (diff) issues.push(diff);

                const ifaceRef: AstNode = {
                    type: 'TSTypeReference',
                    typeName: { type: 'Identifier', name: entry.payloadCheck.tsInterfaceName },
                };
                issues.push(
                    ...collectEnumConstraintIssues(
                        `[CustomEvent:${entry.eventName}]`,
                        ifaceRef,
                        entry.payloadCheck.enumConstraints ?? [],
                        kotlinSources,
                        tsModel,
                    ),
                );
            }
        }

        expect(issues, issues.join('\n')).toEqual([]);
    });

    it('enforces 100% enum constraint coverage across all TS string-literal unions on methods, events, and CustomEvents', () => {
        const issues = collectEnumCompletenessIssues(tsModel);
        expect(issues, issues.join('\n')).toEqual([]);
    });

    it('keeps all 3 cold-start window.__folia* globals aligned across Kotlin and TypeScript', () => {
        const issues: string[] = [];

        for (const entry of COLD_START_GLOBAL_MANIFEST) {
            const actualFiles = kotlinWindowGlobals.get(entry.globalName) ?? [];
            if (!actualFiles.includes(entry.kotlinFile)) {
                issues.push(`[Global:${entry.globalName}] expected in ${entry.kotlinFile}, found in [${actualFiles.join(', ')}]`);
            }
            if (entry.tsConstantName !== null) {
                const tsVal = tsModel.constants.get(entry.tsConstantName);
                if (tsVal !== entry.globalName) {
                    issues.push(`[Global:${entry.globalName}] TS ${entry.tsConstantName}="${tsVal ?? 'undefined'}" !== "${entry.globalName}"`);
                }
            }
        }

        expect(issues, issues.join('\n')).toEqual([]);
    });
});

describe('negative contract guardrails', () => {
    const kotlinMethods = parseKotlinPluginMethods(kotlinSources);
    const kotlinNotifyEvents = parseKotlinNotifyListenerEvents(kotlinSources);
    const kotlinCustomEvents = extractKotlinCustomEvents(kotlinSources);
    const kotlinWindowGlobals = extractKotlinWindowGlobals(kotlinSources);
    const tsModel = parseTsContractFile(tsSource);

    it('detects a misspelled or deleted request key in a @PluginMethod', () => {
        const mutatedMethods = new Map(kotlinMethods);
        const originalBody = mutatedMethods.get('updateMediaState') ?? '';
        mutatedMethods.set('updateMediaState', originalBody.replace('"closeAckGeneration"', '"closeAckGenTypo"'));

        const entry = PLUGIN_METHOD_MANIFEST.find(m => m.name === 'updateMediaState');
        expect(entry).toBeDefined();
        if (!entry) return;

        const issues = collectMethodContractIssues(entry, mutatedMethods, kotlinSources, tsModel);
        expect(issues.length).toBeGreaterThan(0);
        expect(issues[0]).toContain('updateMediaState');
        expect(issues[0]).toContain('closeAckGeneration');
        expect(issues[0]).toContain('closeAckGenTypo');
    });

    it('detects dual-channel payload key drift between notifyListeners and evaluateJavascript', () => {
        const mutatedFiles = new Map(kotlinSources.files);
        const mediaHandlerSource = kotlinSources.files.get('PluginMediaBridgeHandler.kt') ?? pluginKtSource;
        mutatedFiles.set(
            'PluginMediaBridgeHandler.kt',
            mediaHandlerSource.replace('put("dataSaver", snapshot.dataSaver)', '// removed dataSaver from evaluateJavascript'),
        );
        const mutatedSources: KotlinFileSources = { files: mutatedFiles };

        const entry = NOTIFY_LISTENER_EVENT_MANIFEST.find(e => e.eventName === 'networkStateChanged');
        expect(entry).toBeDefined();
        if (!entry) return;

        const issues = collectNotifyEventIssues(entry, mutatedSources, tsModel);
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.some(msg => msg.includes('networkStateChanged') && msg.includes('dataSaver'))).toBe(true);
    });

    it('detects an unregistered @PluginMethod added to Kotlin source', () => {
        const mutatedMethods = new Map(kotlinMethods);
        mutatedMethods.set('undocumentedBridgeMethod', '{ call.resolve() }');

        const issues = collectManifestCompletenessIssues(
            mutatedMethods,
            kotlinNotifyEvents,
            kotlinCustomEvents,
            kotlinWindowGlobals,
            tsModel,
        );
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.some(msg => msg.includes('undocumentedBridgeMethod'))).toBe(true);
    });

    it('detects an unregistered notifyListeners event or CustomEvent added to Kotlin source', () => {
        const mutatedNotify = new Set(kotlinNotifyEvents);
        mutatedNotify.add('unregisteredEvent');
        const mutatedCustom = new Map(kotlinCustomEvents);
        mutatedCustom.set('folia-android-unregistered-event', ['FoliaAndroidPlugin.kt']);

        const issues = collectManifestCompletenessIssues(
            kotlinMethods,
            mutatedNotify,
            mutatedCustom,
            kotlinWindowGlobals,
            tsModel,
        );
        expect(issues.some(msg => msg.includes('unregisteredEvent'))).toBe(true);
        expect(issues.some(msg => msg.includes('folia-android-unregistered-event'))).toBe(true);
    });

    it('detects a mutated Kotlin AudioInterruptionPhase wireValue bidirectionally', () => {
        const mutatedFiles = new Map(kotlinSources.files);
        const observerSrc = kotlinSources.files.get('media/AudioInterruptionObserver.kt') ?? '';
        mutatedFiles.set(
            'media/AudioInterruptionObserver.kt',
            observerSrc.replace('CONFLICT("conflict")', 'CONFLICT("conflict_v2")'),
        );
        const mutatedSources: KotlinFileSources = { files: mutatedFiles };

        const entry = NOTIFY_LISTENER_EVENT_MANIFEST.find(e => e.eventName === 'audioInterruption');
        expect(entry).toBeDefined();
        if (!entry) return;

        const issues = collectNotifyEventIssues(entry, mutatedSources, tsModel);
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.some(msg => msg.includes('phase') && msg.includes('conflict') && msg.includes('conflict_v2'))).toBe(true);
    });

    it('detects an extra undocumented Kotlin NetworkTransportKind wireValue', () => {
        const mutatedFiles = new Map(kotlinSources.files);
        const networkSrc = kotlinSources.files.get('NetworkTransitionState.kt') ?? '';
        mutatedFiles.set(
            'NetworkTransitionState.kt',
            networkSrc.replace('OTHER("other"),', 'OTHER("other"),\n    SATELLITE("satellite"),'),
        );
        const mutatedSources: KotlinFileSources = { files: mutatedFiles };

        const entry = PLUGIN_METHOD_MANIFEST.find(m => m.name === 'getNetworkState');
        expect(entry).toBeDefined();
        if (!entry) return;

        const issues = collectMethodContractIssues(entry, kotlinMethods, mutatedSources, tsModel);
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.some(msg => msg.includes('transport') && msg.includes('satellite'))).toBe(true);
    });

    it('detects a mutated Kotlin FoldPosture wireValue on folia-android-fold-posture-changed', () => {
        const mutatedFiles = new Map(kotlinSources.files);
        const foldSrc = kotlinSources.files.get('FoldablePostureState.kt') ?? '';
        mutatedFiles.set(
            'FoldablePostureState.kt',
            foldSrc.replace('BOOK("book")', 'BOOK("half_open_book")'),
        );
        const mutatedSources: KotlinFileSources = { files: mutatedFiles };

        const foldEvent = CUSTOM_EVENT_MANIFEST.find(e => e.eventName === 'folia-android-fold-posture-changed');
        expect(foldEvent?.payloadCheck?.enumConstraints).toBeDefined();
        if (!foldEvent?.payloadCheck) return;

        const ifaceRef: AstNode = {
            type: 'TSTypeReference',
            typeName: { type: 'Identifier', name: foldEvent.payloadCheck.tsInterfaceName },
        };
        const issues = collectEnumConstraintIssues(
            `[CustomEvent:${foldEvent.eventName}]`,
            ifaceRef,
            foldEvent.payloadCheck.enumConstraints ?? [],
            mutatedSources,
            tsModel,
        );
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.some(msg => msg.includes('posture') && msg.includes('book') && msg.includes('half_open_book'))).toBe(true);
    });

    it('detects a mutated Kotlin MediaPlaybackService REPEAT_MODE constant', () => {
        const mutatedFiles = new Map(kotlinSources.files);
        const serviceSrc = kotlinSources.files.get('media/MediaPlaybackService.kt') ?? '';
        mutatedFiles.set(
            'media/MediaPlaybackService.kt',
            serviceSrc.replace('const val REPEAT_MODE_ONE = "one"', 'const val REPEAT_MODE_ONE = "single"'),
        );
        const mutatedSources: KotlinFileSources = { files: mutatedFiles };

        const entry = PLUGIN_METHOD_MANIFEST.find(m => m.name === 'updateMediaState');
        expect(entry).toBeDefined();
        if (!entry) return;

        const issues = collectMethodContractIssues(entry, kotlinMethods, mutatedSources, tsModel);
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.some(msg => msg.includes('repeatMode') && msg.includes('one') && msg.includes('single'))).toBe(true);
    });

    it('detects a mutated TypeScript union literal and an undeclared TS string-literal union property', () => {
        const mutatedTsSource = tsSource
            .replace(
                "export type AndroidExternalIntentKind = 'share' | 'deeplink' | 'audio' | 'voice_search' | 'unsupported';",
                "export type AndroidExternalIntentKind = 'share' | 'deeplink' | 'audio' | 'voice_search' | 'unsupported' | 'widget';",
            )
            .replace(
                'export interface AndroidAppInfo {\n    versionName: string;',
                "export interface AndroidAppInfo {\n    buildChannel?: 'stable' | 'beta';\n    versionName: string;",
            );
        const mutatedTsModel = parseTsContractFile(mutatedTsSource);

        const intentEntry = NOTIFY_LISTENER_EVENT_MANIFEST.find(e => e.eventName === 'externalIntent');
        expect(intentEntry).toBeDefined();
        if (!intentEntry) return;

        const eventIssues = collectNotifyEventIssues(intentEntry, kotlinSources, mutatedTsModel);
        expect(eventIssues.some(msg => msg.includes('kind') && msg.includes('widget'))).toBe(true);

        const completenessIssues = collectEnumCompletenessIssues(mutatedTsModel);
        expect(completenessIssues.some(msg => msg.includes('getAppInfo') && msg.includes('buildChannel'))).toBe(true);
    });
});
