import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import i18n from '@/i18n/config';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import {
    BUILTIN_VISUALIZER_MODE_LABELS,
    registerVisualizerModeLabelResolver,
    resolveVisualizerModeLabel,
} from '@/utils/visualizerModeLabels';
import type { VisualizerRegistryEntry } from '@/components/visualizer/definition';

// test/unit/visualizer/visualizerModeLabels.test.ts
// 验证可视化模式标签解析在未加载 registry.tsx 与已加载内建/mod 模式两种场景下均正常工作。

describe('visualizer mode labels decoupling', () => {
    it('generates switch notifications before visualizer/registry.tsx is loaded', () => {
        registerVisualizerModeLabelResolver(null);
        useStatusMessageStore.getState().setMessage(null);

        useVisualizerSettingsStore.getState().handleSetVisualizerMode('partita');

        const expectedLabel = resolveVisualizerModeLabel('partita', key => i18n.t(key));
        expect(expectedLabel).toBeTruthy();
        expect(useStatusMessageStore.getState().message?.text).toBe(
            i18n.t('notifications.visualizerSwitched', { mode: expectedLabel }),
        );

        // 未加载 registry 时的未知/mod 模式安全回退到模式名本身。
        expect(resolveVisualizerModeLabel('mod:test:unloaded', key => key)).toBe('mod:test:unloaded');
        useVisualizerSettingsStore.getState().handleSetVisualizerMode('mod:test:unloaded');
        expect(useStatusMessageStore.getState().message?.text).toBe(
            i18n.t('notifications.visualizerSwitched', { mode: 'mod:test:unloaded' }),
        );
    });

    it('resolves builtin and runtime mod modes once visualizer/registry.tsx is loaded', async () => {
        const registry = await import('@/components/visualizer/registry');
        // 确保测试顺序不会因为上一个用例重置解析器而失效。
        registerVisualizerModeLabelResolver(registry.getVisualizerModeLabel);

        // 静态回退表应与 registry 自动发现的全部内建模式保持逐项一致。
        for (const entry of registry.VISUALIZER_REGISTRY) {
            expect(BUILTIN_VISUALIZER_MODE_LABELS[entry.mode]).toEqual({
                labelKey: entry.labelKey,
                labelFallback: entry.labelFallback,
            });
        }

        const modEntry: VisualizerRegistryEntry = {
            mode: 'mod:test:live-label',
            order: 999,
            labelKey: 'ui.modVisualizer.mod.test.liveLabel',
            labelFallback: 'Live Mod Style',
            previewSeed: 'mod:test:live-label',
            previewStartOffset: 0,
            render: () => createElement('div'),
        };

        expect(registry.appendVisualizerEntry(modEntry)).toBe(true);
        try {
            useVisualizerSettingsStore.getState().handleSetVisualizerMode(modEntry.mode);
            expect(useStatusMessageStore.getState().message?.text).toBe(
                i18n.t('notifications.visualizerSwitched', { mode: 'Live Mod Style' }),
            );
        } finally {
            registry.removeVisualizerEntry(modEntry.mode);
        }

        // 移除 mod 后回退到默认模式标签。
        const defaultLabel = registry.getVisualizerModeLabel(registry.DEFAULT_VISUALIZER_MODE, key => i18n.t(key));
        useVisualizerSettingsStore.getState().handleSetVisualizerMode(modEntry.mode);
        expect(useStatusMessageStore.getState().message?.text).toBe(
            i18n.t('notifications.visualizerSwitched', { mode: defaultLabel }),
        );
    });
});
