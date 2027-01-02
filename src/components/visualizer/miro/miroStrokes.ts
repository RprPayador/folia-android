import { useEffect, useMemo, useRef } from 'react';
import { NebbiaGlyphCache, type Glyph } from '../nebbia/nebbiaGlyphs';
import { loadNebbiaStrokes } from '../nebbia/nebbiaStrokes';

// src/components/visualizer/miro/miroStrokes.ts
// 轻量手写笔画适配器：桥接本仓 NebbiaGlyphCache（AnimCJK 中轴笔画 + 骨架追踪回退），
// 在 2D Canvas 上按归一化进度逐笔绘制路径，无笔画或未就绪时返回 false 交由调用方平滑回退为逐字渐显。

const MIN_STROKE_WEIGHT = 0.04;
const CROSSFADE_START = 0.85;

export interface MiroStrokeSource {
    getGlyph: (char: string) => Glyph | null;
    decisions: Map<string, boolean>;
    clear: () => void;
}

/** 创建基于 NebbiaGlyphCache 的手写笔画源；同一字形只做一次手写/渐显冻结决策。 */
export const createMiroStrokeSource = (fontFamily: string, fontWeight: number): MiroStrokeSource => {
    const cache = new NebbiaGlyphCache(fontFamily, fontWeight);
    const decisions = new Map<string, boolean>();
    return {
        getGlyph: char => {
            if (!char.trim()) return null;
            try {
                return cache.get(char);
            } catch {
                return null;
            }
        },
        decisions,
        clear: () => {
            cache.clear();
        },
    };
};

/** 挂载并异步加载 AnimCJK 笔顺数据，就绪后刷新字形缓存并触发重绘。 */
export const useMiroStrokeSource = (
    enabled: boolean,
    fontFamily: string,
    fontWeight: number,
    onReady?: () => void,
): MiroStrokeSource | null => {
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;

    const source = useMemo(
        () => (enabled ? createMiroStrokeSource(fontFamily, fontWeight) : null),
        [enabled, fontFamily, fontWeight],
    );

    useEffect(() => {
        if (!source) return;
        let active = true;
        void loadNebbiaStrokes().then(data => {
            if (!active || !data) return;
            source.clear();
            onReadyRef.current?.();
        });
        return () => {
            active = false;
        };
    }, [source]);

    return source;
};

/**
 * 冻结每个字是否采用笔画手写：首次进入书写窗口时有笔画则走逐笔绘制，否则全程走逐字渐显；
 * 书写进度达到 1 时清理记录并返回 null，由调用方直接以原生字体绘制清晰终态。
 */
export const resolveMiroStrokeGlyph = (
    source: MiroStrokeSource | null,
    key: string,
    char: string,
    progress: number,
): Glyph | null => {
    if (!source || !char.trim()) return null;
    if (progress >= 1) {
        if (source.decisions.size) source.decisions.delete(key);
        return null;
    }
    let decided = source.decisions.get(key);
    if (decided === undefined) {
        const glyph = source.getGlyph(char);
        decided = Boolean(glyph && glyph.strokes.length > 0 && glyph.total > 0);
        source.decisions.set(key, decided);
        return decided ? glyph : null;
    }
    if (!decided) return null;
    const glyph = source.getGlyph(char);
    return glyph && glyph.strokes.length > 0 && glyph.total > 0 ? glyph : null;
};

/** 按归一化进度 progress（0..1）将 Nebbia 中轴笔画绘制到 2D Canvas，末段平滑过渡到原生字体。 */
export const drawMiroStrokeGlyph = (
    ctx: CanvasRenderingContext2D,
    glyph: Glyph,
    progress: number,
    x: number,
    middleY: number,
    charWidth: number,
    fontPx: number,
    fontWeight: number,
    color: string,
    opacity: number,
    drawCrispText: (alpha: number) => void,
): boolean => {
    if (!glyph.strokes.length || !(fontPx > 0) || !(opacity > 0)) return false;
    const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
    if (p <= 0) return true;
    if (p >= 1) {
        drawCrispText(opacity);
        return true;
    }

    const weights = glyph.strokes.map(stroke => Math.max(stroke.len, MIN_STROKE_WEIGHT));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    if (!(totalWeight > 0)) return false;

    const blend = p > CROSSFADE_START ? (p - CROSSFADE_START) / (1 - CROSSFADE_START) : 0;
    const strokeAlpha = opacity * (1 - blend * 0.85);
    const scale = fontPx;
    const ox = x + charWidth * 0.5 - scale * 0.5;
    const oy = middleY - scale * 0.5;
    const weightFactor = Math.min(1, Math.max(0, (fontWeight - 300) / 600));
    const lineWidth = Math.max(1.4, fontPx * (0.056 + weightFactor * 0.032));

    ctx.save();
    ctx.globalAlpha = strokeAlpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const targetWeight = p * totalWeight;
    let consumed = 0;
    for (let s = 0; s < glyph.strokes.length; s += 1) {
        const stroke = glyph.strokes[s];
        const weight = weights[s];
        const sp = Math.min(1, Math.max(0, (targetWeight - consumed) / weight));
        consumed += weight;
        if (sp <= 0) break;

        const targetLen = stroke.len * sp;
        const { pts, cum } = stroke;
        if (pts.length < 2) continue;

        ctx.beginPath();
        ctx.moveTo(ox + pts[0][0] * scale, oy + pts[0][1] * scale);
        for (let i = 1; i < pts.length; i += 1) {
            if (cum[i] <= targetLen || sp >= 1) {
                ctx.lineTo(ox + pts[i][0] * scale, oy + pts[i][1] * scale);
            } else {
                const segLen = Math.max(1e-6, cum[i] - cum[i - 1]);
                const frac = Math.min(1, Math.max(0, (targetLen - cum[i - 1]) / segLen));
                const px = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * frac;
                const py = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * frac;
                ctx.lineTo(ox + px * scale, oy + py * scale);
                break;
            }
        }
        ctx.stroke();
    }
    ctx.restore();

    if (blend > 0) {
        drawCrispText(opacity * blend);
    }
    return true;
};
