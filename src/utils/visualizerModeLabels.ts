import type { VisualizerMode } from '../types';

// src/utils/visualizerModeLabels.ts
// 无 UI 依赖的可视化模式标签解析模块。store 与纯工具层通过这里取模式文案，
// 避免在运行时反向依赖拉进全部 renderer 的 components/visualizer/registry.tsx。

export type VisualizerModeLabelSpec = {
    labelKey: string;
    labelFallback: string;
};

export type VisualizerModeLabelResolver = (
    mode: VisualizerMode,
    t: (key: string) => string,
) => string;

// 19 个内建模式的静态回退表，仅在纯单测环境尚未加载 registry.tsx 时兜底。
export const BUILTIN_VISUALIZER_MODE_LABELS: Partial<Record<VisualizerMode, VisualizerModeLabelSpec>> = {
    cadenza: { labelKey: 'ui.visualizerCadenze', labelFallback: 'Mindscape' },
    cappella: { labelKey: 'ui.visualizerCappella', labelFallback: 'Cappella' },
    claddagh: { labelKey: 'ui.visualizerCladdagh', labelFallback: 'Claddagh' },
    classic: { labelKey: 'ui.visualizerClassic', labelFallback: 'Luminous' },
    diorama: { labelKey: 'ui.visualizerDiorama', labelFallback: '镜台' },
    fume: { labelKey: 'ui.visualizerFume', labelFallback: 'Fume' },
    hanabi: { labelKey: 'ui.visualizerHanabi', labelFallback: '花火' },
    lumiere: { labelKey: 'ui.visualizerLumiere', labelFallback: '绘光' },
    machi: { labelKey: 'ui.visualizerMachi', labelFallback: '町景' },
    metaphor: { labelKey: 'ui.visualizerMetaphor', labelFallback: '隐喻' },
    miro: { labelKey: 'ui.visualizerMiro', labelFallback: 'Miro' },
    monet: { labelKey: 'ui.visualizerMonet', labelFallback: 'Monet' },
    nebbia: { labelKey: 'ui.visualizerNebbia', labelFallback: '雾笺' },
    partita: { labelKey: 'ui.visualizerPartita', labelFallback: '云阶' },
    pendolo: { labelKey: 'ui.visualizerPendolo', labelFallback: 'Pendolo' },
    sonnet: { labelKey: 'ui.visualizerSonnet', labelFallback: '商籁' },
    still: { labelKey: 'ui.visualizerStill', labelFallback: 'Still' },
    tempera: { labelKey: 'ui.visualizerTempera', labelFallback: 'Tempera' },
    tilt: { labelKey: 'ui.visualizerTilt', labelFallback: 'Tilt' },
};

let runtimeLabelResolver: VisualizerModeLabelResolver | null = null;

/** 由 visualizer registry 在初始化时注册运行时解析器，覆盖内建模式与动态 mod 模式。 */
export const registerVisualizerModeLabelResolver = (
    resolver: VisualizerModeLabelResolver | null,
): void => {
    runtimeLabelResolver = resolver;
};

/** 解析可视化模式显示名称；未加载 registry 时回退到内建标签表或模式名本身。 */
export const resolveVisualizerModeLabel = (
    mode: VisualizerMode,
    t: (key: string) => string,
): string => {
    if (runtimeLabelResolver) {
        return runtimeLabelResolver(mode, t);
    }
    const spec = BUILTIN_VISUALIZER_MODE_LABELS[mode];
    if (!spec) {
        return mode;
    }
    const translated = t(spec.labelKey);
    return !translated || translated === spec.labelKey ? spec.labelFallback : translated;
};
