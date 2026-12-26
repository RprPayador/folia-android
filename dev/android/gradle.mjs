import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Cross-platform Gradle runner for the Android project in `android/`.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const androidDir = path.join(rootDir, 'android');

const resolveJavaHome = () => {
    if (process.env.JAVA_HOME && fs.existsSync(process.env.JAVA_HOME)) {
        return process.env.JAVA_HOME;
    }
    const candidates = [
        path.join(process.env.USERPROFILE || '', '.jdks', 'temurin-21'),
        'C:\\Program Files\\Android\\Android Studio\\jbr',
    ];
    return candidates.find(candidate => candidate && fs.existsSync(candidate)) || undefined;
};

const proxyGradleFlags = () => {
    const flags = [];
    const appendFor = (scheme, rawUrl) => {
        if (!rawUrl) return;
        try {
            const parsed = new URL(rawUrl);
            if (parsed.hostname) flags.push(`-D${scheme}.proxyHost=${parsed.hostname}`);
            if (parsed.port) flags.push(`-D${scheme}.proxyPort=${parsed.port}`);
        } catch {
            // Ignore malformed proxy env vars
        }
    };
    const httpProxy = process.env.HTTP_PROXY || process.env.http_proxy || '';
    const httpsProxy = process.env.HTTPS_PROXY || process.env.https_proxy || httpProxy;
    appendFor('http', httpProxy);
    appendFor('https', httpsProxy);
    return flags;
};

const args = process.argv.slice(2);
if (args.length === 0) {
    console.error('[AndroidGradle] Usage: node dev/android/gradle.mjs <gradle-task...>');
    process.exit(1);
}

const isWin = process.platform === 'win32';
const gradleCmd = isWin ? path.join(androidDir, 'gradlew.bat') : path.join(androidDir, 'gradlew');
if (!fs.existsSync(gradleCmd)) {
    console.error(`[AndroidGradle] Gradle wrapper not found at ${gradleCmd}. Run "npx cap add android" first.`);
    process.exit(1);
}

const env = { ...process.env };
const javaHome = resolveJavaHome();
if (javaHome) {
    env.JAVA_HOME = javaHome;
    env.PATH = `${path.join(javaHome, 'bin')}${path.delimiter}${env.PATH || ''}`;
}

const fullArgs = [...proxyGradleFlags(), ...args];
const result = spawnSync(gradleCmd, fullArgs, {
    cwd: androidDir,
    stdio: 'inherit',
    env,
    shell: isWin,
});

if (result.error) {
    if (result.error.code === 'EACCES') {
        console.error(
            `[AndroidGradle] Gradle wrapper is not executable at ${gradleCmd} (EACCES). Run "chmod +x android/gradlew" and try again.`,
            result.error,
        );
    } else {
        console.error('[AndroidGradle] Failed to start Gradle:', result.error);
    }
    process.exit(1);
}

process.exit(result.status ?? 1);
