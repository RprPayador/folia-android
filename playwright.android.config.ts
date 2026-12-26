import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// playwright.android.config.ts
// Dedicated Playwright config for the formal `android-touch` regression suite running against the
// `VITE_ANDROID_APP=true` production web bundle served via `vite preview` on an isolated port.

const loopbackNoProxy = '127.0.0.1,localhost,::1';
process.env.NO_PROXY = process.env.NO_PROXY ? `${process.env.NO_PROXY},${loopbackNoProxy}` : loopbackNoProxy;
process.env.no_proxy = process.env.no_proxy ? `${process.env.no_proxy},${loopbackNoProxy}` : loopbackNoProxy;

const port = Number(process.env.FOLIA_ANDROID_TEST_PORT || 4190);
const baseURL = process.env.FOLIA_ANDROID_BASE_URL || `http://127.0.0.1:${port}`;
const useExternalServer = process.env.FOLIA_ANDROID_EXTERNAL_SERVER === 'true';

const chromiumCandidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
].filter((value): value is string => Boolean(value));

// Prefer Playwright's bundled Chromium in CI (where it is cached and version-matched);
// allow explicit override or system Chrome fallback locally when bundled Chromium is absent.
const chromiumExecutablePath = process.env.CI
    ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined
    : chromiumCandidates.find(candidate => existsSync(candidate));

export default defineConfig({
    workers: process.env.CI ? 2 : 2,
    fullyParallel: false,
    retries: process.env.CI ? 1 : 0,
    timeout: 120_000,
    expect: {
        timeout: 15_000,
    },
    reporter: process.env.CI
        ? [
            ['line'],
            ['html', { open: 'never', outputFolder: 'playwright-report/android-touch' }],
        ]
        : 'line',
    outputDir: 'test-results/android-touch',
    use: {
        baseURL,
        locale: 'zh-CN',
        viewport: { width: 1024, height: 768 },
        deviceScaleFactor: 2,
        hasTouch: true,
        // Block Service Workers so page.route() mocks deterministically intercept all API/cover requests.
        serviceWorkers: 'block',
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'off',
        launchOptions: {
            executablePath: chromiumExecutablePath,
            args: [
                '--no-sandbox',
                '--disable-dev-shm-usage',
            ],
        },
    },
    projects: [
        {
            name: 'android-touch',
            testDir: './test/ui/android',
            testMatch: '**/*.spec.ts',
        },
    ],
    ...(useExternalServer
        ? {}
        : {
            webServer: {
                command: `npx vite preview --port ${port} --strictPort --host 127.0.0.1`,
                url: baseURL,
                reuseExistingServer: !process.env.CI,
                timeout: 120_000,
            },
        }),
});
