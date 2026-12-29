import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';

// Verifies that the packaged Android Release APK contains real offline web assets and retains R8 reflective bridge symbols.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_APK_PATH = 'android/app/build/outputs/apk/release/app-release.apk';
const DEFAULT_MAPPING_DIR = 'android/app/build/outputs/mapping/release';
const DEFAULT_ANDROID_SRC_DIR = 'android/app/src/main';
const REQUIRED_PLUGIN_CLASS = 'top.izuna.foliamajor.android.FoliaAndroidPlugin';
const CAPACITOR_CORE_JS_BRIDGE = {
    className: 'com.getcapacitor.MessageHandler',
    methods: ['postMessage'],
};

export function stripSourceComments(source) {
    let out = '';
    let i = 0;
    let inString = false;
    let quoteChar = '';
    let inTripleString = false;

    while (i < source.length) {
        const ch = source[i];
        const next = source[i + 1];

        if (inTripleString) {
            if (ch === '"' && next === '"' && source[i + 2] === '"') {
                out += '"""';
                i += 3;
                inTripleString = false;
            } else {
                out += ch;
                i += 1;
            }
            continue;
        }

        if (inString) {
            out += ch;
            if (ch === '\\' && i + 1 < source.length) {
                out += next;
                i += 2;
                continue;
            }
            if (ch === quoteChar) {
                inString = false;
                quoteChar = '';
            }
            i += 1;
            continue;
        }

        if (ch === '/' && next === '/') {
            i += 2;
            while (i < source.length && source[i] !== '\n') {
                i += 1;
            }
            continue;
        }

        if (ch === '/' && next === '*') {
            i += 2;
            while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
                if (source[i] === '\n') out += '\n';
                i += 1;
            }
            i += 2;
            continue;
        }

        if (ch === '"' && next === '"' && source[i + 2] === '"') {
            out += '"""';
            i += 3;
            inTripleString = true;
            continue;
        }

        if (ch === '"' || ch === "'") {
            inString = true;
            quoteChar = ch;
            out += ch;
            i += 1;
            continue;
        }

        out += ch;
        i += 1;
    }

    return out;
}

function walkSourceFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...walkSourceFiles(full));
        } else if (entry.name.endsWith('.kt') || entry.name.endsWith('.java')) {
            files.push(full);
        }
    }
    return files.sort();
}

function extractAnnotatedMethods(cleanedSource, annotationName, isKotlin) {
    const methods = [];
    const annotationPattern = new RegExp(
        `@${annotationName}(?:\\s*\\([^)]*\\))?(?:\\s+@[A-Za-z0-9_.]+(?:\\s*\\([^)]*\\))?)*\\s+`
        + (isKotlin
            ? `(?:(?:public|private|protected|internal|override|open|final|suspend|inline|tailrec|operator|infix|external|synchronized)\\s+)*fun\\s+(?:<[^>]+>\\s+)?([A-Za-z_][A-Za-z0-9_]*)\\s*\\(`
            : `(?:(?:public|private|protected|static|final|synchronized|native|abstract)\\s+)*(?:<[^>]+>\\s+)?[A-Za-z0-9_$.<>\\[\\]]+\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\(`),
        'g',
    );
    for (const match of cleanedSource.matchAll(annotationPattern)) {
        methods.push(match[1]);
    }
    return [...new Set(methods)];
}

export function scanAndroidReflectiveSymbols(srcDir) {
    const capacitorPlugins = [];
    const jsInterfaces = [];

    for (const filePath of walkSourceFiles(srcDir)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        if (!raw.includes('@CapacitorPlugin') && !raw.includes('@JavascriptInterface')) {
            continue;
        }

        const cleaned = stripSourceComments(raw);
        const isKotlin = filePath.endsWith('.kt');
        const pkgMatch = /^\s*package\s+([A-Za-z0-9_.]+)/m.exec(cleaned);
        const pkg = pkgMatch ? pkgMatch[1] : '';

        const pluginClassPattern = /@CapacitorPlugin(?:\s*\([^)]*\))?(?:\s+@[A-Za-z0-9_.]+(?:\s*\([^)]*\))?)*\s+(?:(?:public|private|protected|internal|open|final|abstract)\s+)*class\s+([A-Za-z_][A-Za-z0-9_]*)/g;
        for (const match of cleaned.matchAll(pluginClassPattern)) {
            const simpleName = match[1];
            const className = pkg ? `${pkg}.${simpleName}` : simpleName;
            capacitorPlugins.push({
                className,
                simpleName,
                filePath,
                pluginMethods: extractAnnotatedMethods(cleaned, 'PluginMethod', isKotlin),
                activityCallbacks: extractAnnotatedMethods(cleaned, 'ActivityCallback', isKotlin),
                permissionCallbacks: extractAnnotatedMethods(cleaned, 'PermissionCallback', isKotlin),
            });
        }

        const jsMethods = extractAnnotatedMethods(cleaned, 'JavascriptInterface', isKotlin);
        if (jsMethods.length > 0) {
            const classMatch = /(?:^|\s)(?:(?:public|private|protected|internal|open|final|abstract|inner)\s+)*(?:class|object)\s+([A-Za-z_][A-Za-z0-9_]*)/m.exec(cleaned);
            const simpleName = classMatch ? classMatch[1] : path.basename(filePath, path.extname(filePath));
            const className = pkg ? `${pkg}.${simpleName}` : simpleName;
            jsInterfaces.push({
                className,
                simpleName,
                filePath,
                methods: jsMethods,
            });
        }
    }

    return { capacitorPlugins, jsInterfaces };
}

export function parseSeedsTxt(seedsText) {
    const classes = new Set();
    const membersByClass = new Map();
    const methodNamesByClass = new Map();

    for (const rawLine of seedsText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;

        const colonIndex = line.indexOf(':');
        if (colonIndex === -1) {
            classes.add(line);
            continue;
        }

        const className = line.slice(0, colonIndex).trim();
        const member = line.slice(colonIndex + 1).trim();
        if (!className || !member) continue;

        if (!membersByClass.has(className)) {
            membersByClass.set(className, new Set());
        }
        membersByClass.get(className).add(member);

        const parenIndex = member.indexOf('(');
        if (parenIndex !== -1) {
            const beforeParen = member.slice(0, parenIndex).trim();
            const parts = beforeParen.split(/\s+/);
            const methodName = parts[parts.length - 1];
            if (methodName) {
                if (!methodNamesByClass.has(className)) {
                    methodNamesByClass.set(className, new Set());
                }
                methodNamesByClass.get(className).add(methodName);
            }
        }
    }

    return { classes, membersByClass, methodNamesByClass };
}

export function parseMappingTxt(mappingText) {
    const classMap = new Map();
    const methodMappingsByClass = new Map();
    let currentClass = null;

    const classHeaderPattern = /^([^\s:#]+)\s+->\s+([^\s:]+):$/;
    const methodLinePattern = /^\s+(?:\d+:\d+:)?[^\s:]+\s+([A-Za-z0-9_$<>]+)\([^)]*\)(?::\d+(?::\d+)?)?\s*->\s*([A-Za-z0-9_$<>]+)\s*$/;

    for (const rawLine of mappingText.split(/\r?\n/)) {
        if (!rawLine || rawLine.trimStart().startsWith('#')) continue;

        if (!/^\s/.test(rawLine)) {
            const headerMatch = classHeaderPattern.exec(rawLine.trim());
            if (headerMatch) {
                currentClass = headerMatch[1];
                classMap.set(headerMatch[1], headerMatch[2]);
            } else {
                currentClass = null;
            }
            continue;
        }

        if (!currentClass) continue;
        const methodMatch = methodLinePattern.exec(rawLine);
        if (!methodMatch) continue;

        const origMethod = methodMatch[1];
        const mappedMethod = methodMatch[2];
        if (!methodMappingsByClass.has(currentClass)) {
            methodMappingsByClass.set(currentClass, new Map());
        }
        const classMethods = methodMappingsByClass.get(currentClass);
        if (!classMethods.has(origMethod)) {
            classMethods.set(origMethod, new Set());
        }
        classMethods.get(origMethod).add(mappedMethod);
    }

    return { classMap, methodMappingsByClass };
}

function assertMethodRetained({
    className,
    methodName,
    category,
    seeds,
    mapping,
    errors,
}) {
    const seedMethods = seeds.methodNamesByClass.get(className);
    if (!seedMethods || !seedMethods.has(methodName)) {
        errors.push(`Missing ${category} method in seeds.txt: ${className}#${methodName}`);
        return;
    }

    const mappedTargets = mapping.methodMappingsByClass.get(className)?.get(methodName);
    if (mappedTargets && mappedTargets.size > 0) {
        const renamedTargets = [...mappedTargets].filter(target => target !== methodName);
        if (!mappedTargets.has(methodName) || renamedTargets.length > 0) {
            errors.push(
                `${category} method renamed in mapping.txt: ${className}#${methodName} -> ${[...mappedTargets].join(', ')}`,
            );
        }
    }
}

export function verifyR8BridgeSymbols({ seedsText, mappingText, scannedSymbols }) {
    const errors = [];
    const seeds = parseSeedsTxt(seedsText);
    const mapping = parseMappingTxt(mappingText);

    const { capacitorPlugins, jsInterfaces } = scannedSymbols;
    const foliaPlugin = capacitorPlugins.find(plugin => plugin.className === REQUIRED_PLUGIN_CLASS);
    if (!foliaPlugin) {
        errors.push(`Could not locate @CapacitorPlugin declaration for ${REQUIRED_PLUGIN_CLASS} in Android sources.`);
    } else if (foliaPlugin.pluginMethods.length === 0) {
        errors.push(`No @PluginMethod entries were extracted from ${REQUIRED_PLUGIN_CLASS}.`);
    }

    let totalPluginMethods = 0;
    let totalActivityCallbacks = 0;
    let totalPermissionCallbacks = 0;

    for (const plugin of capacitorPlugins) {
        if (!seeds.classes.has(plugin.className)) {
            errors.push(`Missing @CapacitorPlugin class in seeds.txt: ${plugin.className}`);
        }

        const mappedClass = mapping.classMap.get(plugin.className);
        if (mappedClass && mappedClass !== plugin.className) {
            errors.push(`@CapacitorPlugin class was renamed in mapping.txt: ${plugin.className} -> ${mappedClass}`);
        }

        const seedMembers = seeds.membersByClass.get(plugin.className) || new Set();
        const hasNoArgCtor = seedMembers.has(`${plugin.simpleName}()`)
            || seedMembers.has('<init>()')
            || seedMembers.has('void <init>()');
        if (!hasNoArgCtor) {
            errors.push(`Missing no-arg constructor in seeds.txt: ${plugin.className}#${plugin.simpleName}()`);
        }

        for (const methodName of plugin.pluginMethods) {
            totalPluginMethods += 1;
            assertMethodRetained({
                className: plugin.className,
                methodName,
                category: '@PluginMethod',
                seeds,
                mapping,
                errors,
            });
        }

        for (const methodName of plugin.activityCallbacks) {
            totalActivityCallbacks += 1;
            assertMethodRetained({
                className: plugin.className,
                methodName,
                category: '@ActivityCallback',
                seeds,
                mapping,
                errors,
            });
        }

        for (const methodName of plugin.permissionCallbacks) {
            totalPermissionCallbacks += 1;
            assertMethodRetained({
                className: plugin.className,
                methodName,
                category: '@PermissionCallback',
                seeds,
                mapping,
                errors,
            });
        }
    }

    let totalJsInterfaceMethods = 0;
    const allJsBridges = [CAPACITOR_CORE_JS_BRIDGE, ...jsInterfaces];
    for (const bridge of allJsBridges) {
        for (const methodName of bridge.methods) {
            totalJsInterfaceMethods += 1;
            assertMethodRetained({
                className: bridge.className,
                methodName,
                category: '@JavascriptInterface',
                seeds,
                mapping,
                errors,
            });
        }
    }

    return {
        ok: errors.length === 0,
        errors,
        summary: {
            pluginClasses: capacitorPlugins.length,
            pluginMethods: totalPluginMethods,
            activityCallbacks: totalActivityCallbacks,
            permissionCallbacks: totalPermissionCallbacks,
            jsInterfaceMethods: totalJsInterfaceMethods,
        },
    };
}

function parseCliArgs(argv) {
    const options = {
        apkPath: DEFAULT_APK_PATH,
        mappingDir: DEFAULT_MAPPING_DIR,
        androidSrcDir: DEFAULT_ANDROID_SRC_DIR,
    };

    const positionals = [];
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--mapping-dir' && argv[i + 1]) {
            options.mappingDir = argv[++i];
        } else if (arg === '--android-src' && argv[i + 1]) {
            options.androidSrcDir = argv[++i];
        } else if (!arg.startsWith('-')) {
            positionals.push(arg);
        }
    }

    if (positionals[0]) options.apkPath = positionals[0];
    if (positionals[1]) options.mappingDir = positionals[1];
    return options;
}

function runCli() {
    const options = parseCliArgs(process.argv.slice(2));
    const apkPath = path.resolve(rootDir, options.apkPath);
    const mappingDir = path.resolve(rootDir, options.mappingDir);
    const androidSrcDir = path.resolve(rootDir, options.androidSrcDir);

    if (!fs.existsSync(apkPath)) {
        console.error(`[AndroidReleaseApk] Release APK not found at: ${apkPath}`);
        process.exit(1);
    }

    const apkBuffer = fs.readFileSync(apkPath);
    if (apkBuffer.length === 0) {
        console.error(`[AndroidReleaseApk] Release APK is empty: ${apkPath}`);
        process.exit(1);
    }

    const entries = new Map();
    const extracted = unzipSync(apkBuffer, {
        filter(file) {
            entries.set(file.name, file.originalSize);
            return file.name === 'assets/public/index.html';
        },
    });

    const indexBytes = extracted['assets/public/index.html'];
    if (!indexBytes || indexBytes.length === 0) {
        console.error('[AndroidReleaseApk] Missing or empty assets/public/index.html inside Release APK.');
        process.exit(1);
    }

    const indexHtml = strFromU8(indexBytes);
    if (/^\s*<!doctype html>\s*<html>\s*<\/html>\s*$/i.test(indexHtml)) {
        console.error('[AndroidReleaseApk] Detected placeholder assets/public/index.html inside Release APK.');
        process.exit(1);
    }

    if (/<script\b[^>]*\btype\s*=\s*['"]importmap['"]/i.test(indexHtml)) {
        console.error('[AndroidReleaseApk] Unexpected <script type="importmap"> found in packaged assets/public/index.html.');
        process.exit(1);
    }

    const jsAssets = [];
    const cssAssets = [];
    for (const [name, size] of entries.entries()) {
        if (!name.startsWith('assets/public/assets/') || size <= 0) continue;
        if (name.endsWith('.js') || name.endsWith('.mjs')) {
            jsAssets.push(name);
        } else if (name.endsWith('.css')) {
            cssAssets.push(name);
        }
    }

    if (jsAssets.length === 0) {
        console.error('[AndroidReleaseApk] No bundled JavaScript files found under assets/public/assets/ inside Release APK.');
        process.exit(1);
    }

    if (cssAssets.length === 0) {
        console.error('[AndroidReleaseApk] No bundled CSS files found under assets/public/assets/ inside Release APK.');
        process.exit(1);
    }

    const referencedAssets = [];
    const attrPattern = /\b(?:src|href)\s*=\s*['"]((?:\.?\/)?assets\/[^'"?#]+)['"]/gi;
    for (const match of indexHtml.matchAll(attrPattern)) {
        const normalized = match[1].replace(/^\.?\//, '');
        referencedAssets.push(`assets/public/${normalized}`);
    }

    if (referencedAssets.length === 0) {
        console.error('[AndroidReleaseApk] Packaged assets/public/index.html does not reference any bundled assets/* files.');
        process.exit(1);
    }

    const missingReferenced = referencedAssets.filter(assetPath => !entries.has(assetPath));
    if (missingReferenced.length > 0) {
        console.error(
            `[AndroidReleaseApk] Referenced web assets missing from Release APK: ${missingReferenced.join(', ')}`,
        );
        process.exit(1);
    }

    if (!entries.has('classes.dex')) {
        console.error('[AndroidReleaseApk] Missing classes.dex inside Release APK.');
        process.exit(1);
    }

    const seedsPath = path.join(mappingDir, 'seeds.txt');
    const mappingPath = path.join(mappingDir, 'mapping.txt');
    if (!fs.existsSync(seedsPath)) {
        console.error(`[AndroidReleaseApk] Missing R8 seeds.txt at: ${seedsPath}`);
        console.error('[AndroidReleaseApk] Ensure release build ran with minifyEnabled = true before verification.');
        process.exit(1);
    }
    if (!fs.existsSync(mappingPath)) {
        console.error(`[AndroidReleaseApk] Missing R8 mapping.txt at: ${mappingPath}`);
        console.error('[AndroidReleaseApk] Ensure release build ran with minifyEnabled = true before verification.');
        process.exit(1);
    }

    const seedsText = fs.readFileSync(seedsPath, 'utf8');
    const mappingText = fs.readFileSync(mappingPath, 'utf8');
    if (seedsText.trim().length === 0 || mappingText.trim().length === 0) {
        console.error(`[AndroidReleaseApk] R8 seeds.txt or mapping.txt is empty in: ${mappingDir}`);
        process.exit(1);
    }

    const scannedSymbols = scanAndroidReflectiveSymbols(androidSrcDir);
    const r8Result = verifyR8BridgeSymbols({ seedsText, mappingText, scannedSymbols });
    if (!r8Result.ok) {
        console.error(`[AndroidReleaseApk] R8 bridge symbol contract verification FAILED (${r8Result.errors.length} issue(s)):`);
        for (const error of r8Result.errors) {
            console.error(`[AndroidReleaseApk]   - ${error}`);
        }
        console.error(
            '[AndroidReleaseApk] Check android/app/proguard-rules.pro keep rules and inspect '
            + `${path.relative(rootDir, mappingDir)}/{seeds.txt,mapping.txt}.`,
        );
        process.exit(1);
    }

    const { summary } = r8Result;
    console.log(
        `[AndroidReleaseApk] Verified ${path.relative(rootDir, apkPath)} (${(apkBuffer.length / (1024 * 1024)).toFixed(2)} MiB): `
        + `assets/public/index.html (${indexBytes.length} B), ${jsAssets.length} JS assets, ${cssAssets.length} CSS assets, `
        + `${referencedAssets.length} referenced entry assets present.`,
    );
    console.log(
        `[AndroidReleaseApk] Verified R8 bridge symbols (${path.relative(rootDir, mappingDir)}): `
        + `${summary.pluginClasses} @CapacitorPlugin class(es), `
        + `${summary.pluginMethods} @PluginMethod, `
        + `${summary.activityCallbacks} @ActivityCallback, `
        + `${summary.permissionCallbacks} @PermissionCallback, `
        + `${summary.jsInterfaceMethods} @JavascriptInterface method(s) retained without renaming.`,
    );
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
    runCli();
}
