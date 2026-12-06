import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import baseConfig from '../../playwright.config';

// test/ui/playwright.android-probe.config.ts
// Dedicated single-worker Playwright probe config pinned to port 4190 (preview of Android web build).
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.FOLIA_PROBE_PORT || 4190);
const baseURL = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${port}`;
const useExternalServer = process.env.FOLIA_PROBE_EXTERNAL_SERVER === 'true';

export default defineConfig({
    ...baseConfig,
    timeout: 180_000,
    workers: 1,
    fullyParallel: false,
    use: {
        ...baseConfig.use,
        baseURL,
        viewport: { width: 1480, height: 924 },
        deviceScaleFactor: 2,
        serviceWorkers: 'block',
    },
    projects: [
        {
            name: 'android-render-probe',
            testDir: '.',
            testMatch: '**/*.probe.ts',
        },
    ],
    ...(useExternalServer
        ? { webServer: undefined }
        : {
            webServer: {
                command: `npx vite preview --port ${port} --strictPort --host 127.0.0.1`,
                cwd: repoRoot,
                url: baseURL,
                reuseExistingServer: true,
                timeout: 120_000,
            },
        }),
});
