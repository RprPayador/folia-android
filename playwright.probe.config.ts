import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config';

// playwright.probe.config.ts
// Runs the *.probe.ts measurement files, which are deliberately excluded from `npm run test:ui`.
// A render count is only attributable on a machine that is not otherwise busy: under the parallel
// suite the app never goes idle, and the numbers stop meaning anything. One worker, on purpose.
//
// 必须自己定义 project：base config 拆成 e2e / components 之后，顶层的 testMatch 对 project 内的
// 用例不再生效，照抄 `...baseConfig` 会连带把那两个 project 拉进来，测量文件反而一个都跑不到。
// 同时把桌面 dev 探针（renderCounts.probe.ts）与依赖 Android Web 预览包的 Lattice/切歌探针拆成
// 两个顺序 project，确保 `npm run test:render` 单命令即可在 workers: 1 下完整覆盖全部 5 个探针。
const androidProbePort = Number(process.env.FOLIA_PROBE_PORT || 4190);
const androidProbeBaseURL = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${androidProbePort}`;
const useExternalAndroidServer = Boolean(process.env.FOLIA_PROBE_BASE_URL);
const skipAndroidBuild = process.env.FOLIA_PROBE_SKIP_ANDROID_BUILD === 'true';

const baseWebServers = baseConfig.webServer
    ? (Array.isArray(baseConfig.webServer) ? baseConfig.webServer : [baseConfig.webServer])
    : [];

const androidPreviewServer = {
    command: skipAndroidBuild
        ? `npx vite preview --port ${androidProbePort} --strictPort --host 127.0.0.1`
        : `npm run build:android:web && npx vite preview --port ${androidProbePort} --strictPort --host 127.0.0.1`,
    url: androidProbeBaseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
};

export default defineConfig({
    ...baseConfig,
    timeout: 180_000,
    use: {
        ...baseConfig.use,
        trace: 'retain-on-failure',
    },
    projects: [
        {
            name: 'render-probe-desktop',
            testDir: './test/ui',
            testMatch: ['renderCounts.probe.ts'],
            use: {
                ...baseConfig.use,
                trace: 'retain-on-failure',
            },
        },
        {
            name: 'render-probe-android',
            testDir: './test/ui',
            testMatch: ['**/*.probe.ts'],
            testIgnore: ['android/**', 'renderCounts.probe.ts'],
            use: {
                ...baseConfig.use,
                baseURL: androidProbeBaseURL,
                deviceScaleFactor: 2,
                serviceWorkers: 'block',
                trace: 'retain-on-failure',
            },
        },
    ],
    webServer: useExternalAndroidServer
        ? baseWebServers
        : [...baseWebServers, androidPreviewServer],
    workers: 1,
    fullyParallel: false,
});
