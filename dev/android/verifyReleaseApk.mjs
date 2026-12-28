import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';

// Verifies that the packaged Android Release APK contains real offline web assets instead of a placeholder page.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const apkPath = path.resolve(
    rootDir,
    process.argv[2] || 'android/app/build/outputs/apk/release/app-release.apk',
);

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

console.log(
    `[AndroidReleaseApk] Verified ${path.relative(rootDir, apkPath)} (${(apkBuffer.length / (1024 * 1024)).toFixed(2)} MiB): `
    + `assets/public/index.html (${indexBytes.length} B), ${jsAssets.length} JS assets, ${cssAssets.length} CSS assets, `
    + `${referencedAssets.length} referenced entry assets present.`,
);
