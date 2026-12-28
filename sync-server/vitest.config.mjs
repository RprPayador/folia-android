import { defineConfig } from 'vitest/config';
// sync-server/vitest.config.mjs：隔离 sync-server 的 Vitest 配置，避免向上读取仓库根目录 vitest.config.ts。

export default defineConfig({
    test: {
        environment: 'node',
        include: ['test/**/*.test.ts'],
    },
});
