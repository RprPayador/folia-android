import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as CodeMapFilesModule from '../../../dev/mcp/ts-code-map/files.mjs';
import { buildModuleGraph } from '../../../dev/mcp/ts-code-map/graph/modules.mjs';
import {
    SETTINGS_SNAPSHOT_ALLOWED_CONSUMERS,
    checkSettingsSnapshots,
} from '../../../dev/dedicatus/checks/settingsSnapshots.mjs';
import { codeInfo } from '../../../dev/dedicatus/codes.mjs';

// test/unit/dedicatus/settingsSnapshots.test.ts
// 验证 D313 静态防回归规则：放行白名单全量编辑器与 stores 内部，拦截非白名单文件引入整域设置快照选择器。

const { mockFiles } = vi.hoisted(() => ({ mockFiles: { current: null as string[] | null } }));

vi.mock('../../../dev/mcp/ts-code-map/files.mjs', async (importOriginal) => {
    const actual = await importOriginal<typeof CodeMapFilesModule>();
    return {
        ...actual,
        listFiles: (dir: string) => mockFiles.current ?? actual.listFiles(dir),
    };
});

const REPO_ROOT = path.resolve(__dirname, '../../..');

const FIXTURE_FILES: Record<string, string> = {
    'src/stores/useVisualizerSettingsStore.tsx': 'export const selectVisualizerSettingsSnapshot = (s: unknown) => s;\nexport const useVisualizerSettingsStore = () => ({});\n',
    'src/stores/useThemeSettingsStore.tsx': 'export const selectThemeSettingsSnapshot = (s: unknown) => s;\nexport const useThemeSettingsStore = () => ({});\n',
    'src/stores/useSleepTimerStore.tsx': 'export const selectSleepTimerSnapshot = (s: unknown) => s;\nexport const useSleepTimerStore = () => ({});\n',
    // 白名单内的全量编辑器：放行
    'src/components/visualizer/window/VisPlayground.tsx': "import { selectVisualizerSettingsSnapshot, useVisualizerSettingsStore } from '../../../stores/useVisualizerSettingsStore';\nexport const editor = [selectVisualizerSettingsSnapshot, useVisualizerSettingsStore];\n",
    // 白名单外的普通文件：必须拦截
    'src/App.tsx': "import { selectThemeSettingsSnapshot, useThemeSettingsStore } from './stores/useThemeSettingsStore';\nexport const app = [selectThemeSettingsSnapshot, useThemeSettingsStore];\n",
    'src/components/modal/SettingsModal.tsx': "import {\n    selectVisualizerSettingsSnapshot,\n    useVisualizerSettingsStore,\n} from '../../stores/useVisualizerSettingsStore';\nexport const modal = [selectVisualizerSettingsSnapshot, useVisualizerSettingsStore];\n",
    'src/components/app/playback/useAppPlaybackOrchestrator.ts': "import { selectSleepTimerSnapshot, useSleepTimerStore } from '../../../stores/useSleepTimerStore';\nexport const playback = [selectSleepTimerSnapshot, useSleepTimerStore];\n",
    // 仅 import type 不算运行时订阅
    'src/components/TypeOnly.tsx': "import type { selectThemeSettingsSnapshot } from '../stores/useThemeSettingsStore';\nexport type T = typeof selectThemeSettingsSnapshot;\n",
    // 仅细粒度引入 store：放行
    'src/components/FineGrained.tsx': "import { useThemeSettingsStore } from '../stores/useThemeSettingsStore';\nexport const ok = useThemeSettingsStore;\n",
};

describe('D313 settings snapshot boundary check', () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'dedicatus-settings-snapshots-'));

    beforeAll(() => {
        for (const [file, text] of Object.entries(FIXTURE_FILES)) {
            mkdirSync(path.join(fixtureRoot, path.dirname(file)), { recursive: true });
            writeFileSync(path.join(fixtureRoot, file), text);
        }
    });

    afterAll(() => {
        mockFiles.current = null;
        rmSync(fixtureRoot, { recursive: true, force: true });
    });

    it('registers D313 as an error code in codes.mjs', () => {
        expect(codeInfo('D313')).toEqual({
            name: '非全量编辑器引入整域设置快照',
            level: 'error',
        });
    });

    it('intercepts non-whitelisted files importing select*SettingsSnapshot while allowing whitelisted editors', () => {
        mockFiles.current = Object.keys(FIXTURE_FILES);
        try {
            const findings = checkSettingsSnapshots(fixtureRoot, buildModuleGraph(fixtureRoot));
            expect(findings.map(finding => finding.key)).toEqual([
                'D313:src/App.tsx:selectThemeSettingsSnapshot',
                'D313:src/components/app/playback/useAppPlaybackOrchestrator.ts:selectSleepTimerSnapshot',
                'D313:src/components/modal/SettingsModal.tsx:selectVisualizerSettingsSnapshot',
            ]);
            for (const finding of findings) {
                expect(finding.code).toBe('D313');
            }
        } finally {
            mockFiles.current = null;
        }
    });

    it('passes with zero findings on the real repository and keeps target files free of wide snapshots', () => {
        mockFiles.current = null;
        const findings = checkSettingsSnapshots(REPO_ROOT, buildModuleGraph(REPO_ROOT));
        expect(findings).toEqual([]);

        for (const allowed of SETTINGS_SNAPSHOT_ALLOWED_CONSUMERS) {
            const text = readFileSync(path.join(REPO_ROOT, allowed), 'utf8');
            expect(text, allowed).toMatch(/select[A-Za-z0-9]*SettingsSnapshot/);
        }

        const guardedFiles = [
            'src/App.tsx',
            'src/components/app/playback/useAppPlaybackOrchestrator.ts',
            'src/components/app/presentation/useAppSurfaceOrchestrator.ts',
            'src/components/modal/SettingsModal.tsx',
            'src/components/modal/settings/SettingsModalSubviews.tsx',
        ];
        for (const file of guardedFiles) {
            const source = readFileSync(path.join(REPO_ROOT, file), 'utf8');
            expect(source, file).not.toMatch(/\bselect[A-Za-z0-9]*SettingsSnapshot\b/);
            expect(source, file).not.toMatch(/\bselect(?:SleepTimer|SettingsModal|VisualizerAsset)Snapshot\b/);
        }
    }, 15_000);
});
