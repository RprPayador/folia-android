import fs from 'node:fs';
import path from 'node:path';

// Reads the single-source Android versionName and versionCode from android/app/build.gradle.

export const FALLBACK_ANDROID_VERSION = '0.0.0-dev';

/** Parses versionName and versionCode from an Android Gradle script string. */
export function parseAndroidGradleVersion(gradleText) {
    const nameMatch = /\bversionName\s+["']([^"'\r\n]+)["']/.exec(gradleText);
    const codeMatch = /\bversionCode\s+(\d+)/.exec(gradleText);
    const versionName = nameMatch?.[1]?.trim() || FALLBACK_ANDROID_VERSION;
    const parsedCode = codeMatch ? Number.parseInt(codeMatch[1], 10) : Number.NaN;
    const versionCode = Number.isFinite(parsedCode) && parsedCode > 0 ? parsedCode : 0;
    return { versionName, versionCode };
}

/** Reads android/app/build.gradle from the given repository root, with optional env override. */
export function readAndroidGradleVersion(repoRoot, env = process.env) {
    const envVersion = env?.ANDROID_APP_VERSION?.trim();
    const envCodeRaw = env?.ANDROID_VERSION_CODE?.trim();
    const gradlePath = path.resolve(repoRoot, 'android/app/build.gradle');
    let parsed = { versionName: FALLBACK_ANDROID_VERSION, versionCode: 0 };
    try {
        const text = fs.readFileSync(gradlePath, 'utf-8');
        parsed = parseAndroidGradleVersion(text);
    } catch {
        // Fallback when android/ is absent.
    }
    const envCode = envCodeRaw ? Number.parseInt(envCodeRaw, 10) : Number.NaN;
    return {
        versionName: envVersion || parsed.versionName,
        versionCode: Number.isFinite(envCode) && envCode > 0 ? envCode : parsed.versionCode,
    };
}
