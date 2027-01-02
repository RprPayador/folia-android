import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveThemeFontStack, resolveThemeFontWeight, resolveThemeTranslationFontStack } from '../../../utils/fontStacks';
import { resolveLyricPixelRatio } from '../../../utils/lyricRenderQuality';
import { resolveLyricSubtitleTracks, resolveSubtitleContentMode } from '../../../utils/lyrics/alternateText';
import { computeLyricPhase } from '../../scenes/engine/lyricPhase';
import type { VisualizerSharedProps } from '../definition';
import { useLyricRenderQuality } from '../renderQuality/useLyricRenderQuality';
import { useAndroidStageSafeArea } from '../splitStageLayout';
import VisualizerShell from '../VisualizerShell';
import MiroSnowNight from './MiroSnowNight';
import { drawMiroPaper, miroPalette } from './miroPaper';
import { drawMiroStrokeGlyph, resolveMiroStrokeGlyph, useMiroStrokeSource } from './miroStrokes';
import { miroPage, miroPageMotion, miroTiming, readableMiroText, swapMiroLine } from './miroTiming';
import type { MiroTuning } from './tuning';

// src/components/visualizer/miro/VisualizerMiro.tsx
// 米偌把一句歌词当成一页，纸面、字和题注都用同一个播放时钟。
// Android 分屏/折叠屏下背景 100% 全屏铺满，前景歌词、译文与眉脚文字严格限定在 [safeLeft, width] × [0, safeHeight] 安全区内。

export interface MiroStageRect {
    safeLeft: number;
    safeWidth: number;
    safeHeight: number;
    safeCenterX: number;
    margin: number;
}

/** 计算米偌前景安全区矩形，保证所有歌词、译文与眉脚文字落在 [safeLeft, width] × [0, safeHeight] 内。 */
export const resolveMiroStageRect = (
    width: number,
    height: number,
    safeInsetLeft = 0,
    safeInsetBottom = 0,
): MiroStageRect => {
    const clampedLeft = Math.max(0, Math.min(0.85, Number.isFinite(safeInsetLeft) ? safeInsetLeft : 0));
    const clampedBottom = Math.max(0, Math.min(0.85, Number.isFinite(safeInsetBottom) ? safeInsetBottom : 0));
    const safeLeft = Math.round(width * clampedLeft);
    const safeWidth = Math.max(1, width - safeLeft);
    const safeHeight = Math.max(1, Math.round(height * (1 - clampedBottom)));
    return {
        safeLeft,
        safeWidth,
        safeHeight,
        safeCenterX: safeLeft + safeWidth / 2,
        margin: safeWidth * 0.054,
    };
};

const VisualizerMiro: React.FC<VisualizerSharedProps & { tuning: MiroTuning }> = props => {
    const { currentTime, lines: original, theme, subtitleTheme = theme, audioPower, audioBands,
        showText = true, isDaylight = false, lyricsFontScale = 1, subtitleFontScale = 1, hideTranslationSubtitle,
        subtitleContentMode, showSubtitleTranslation, songTitle, songArtist, staticMode, backgroundStaticMode, isPreviewMode } = props;
    const { transparent: hidePaper, swapTranslation, keywordColors, themeColorMix } = props.tuning;
    const desktop = !isPreviewMode && Boolean(props.background?.transparent);
    const [snowNightUnavailable, setSnowNightUnavailable] = useState(false);
    useEffect(() => {
        if (!props.tuning.snowNight) {
            setSnowNightUnavailable(false);
        }
    }, [props.tuning.snowNight]);
    const handleSnowNightUnavailable = useCallback(() => {
        setSnowNightUnavailable(true);
    }, []);
    const staticPreview = Boolean(isPreviewMode && (staticMode || backgroundStaticMode));
    const snowNight = props.tuning.snowNight && !desktop && !snowNightUnavailable && !staticPreview;
    const transparent = hidePaper || desktop || snowNight;
    const lines = useMemo(() => swapTranslation
        ? original.map((item, i) => swapMiroLine(item, original[i + 1]?.startTime))
        : original, [original, swapTranslation]);
    const ref = useRef<HTMLCanvasElement>(null);
    const drawRef = useRef<(() => void) | null>(null);
    const paperTheme = useMemo(() => theme.fontFamily?.trim() ? theme : { ...theme, fontFamily: snowNight ? 'KaiTi' : 'SimSun' }, [theme, snowNight]);
    const weight = resolveThemeFontWeight(paperTheme, 400);
    const family = useMemo(() => resolveThemeFontStack(paperTheme), [paperTheme]);
    const handleStrokesReady = useCallback(() => {
        drawRef.current?.();
    }, []);
    const source = useMiroStrokeSource(showText, family, weight, handleStrokesReady);
    const quality = useLyricRenderQuality();
    const scale = isPreviewMode ? 1 : quality.scale;
    const { insetLeftRatio: safeInsetLeft, insetBottomRatio: safeInsetBottom } = useAndroidStageSafeArea(isPreviewMode || staticMode);

    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const subFamily = subtitleTheme.fontFamily ? resolveThemeTranslationFontStack(subtitleTheme) : 'Georgia, serif';
        const mode = resolveSubtitleContentMode(subtitleContentMode, showSubtitleTranslation);
        const subWeight = resolveThemeFontWeight(subtitleTheme, 400);
        const palette = miroPalette(paperTheme, subtitleTheme, isDaylight, themeColorMix);
        const color = snowNight ? '#fff9ee' : palette.ink;
        const frozen = staticMode || backgroundStaticMode;
        let width = 0, height = 0;
        let stage = resolveMiroStageRect(0, 0, safeInsetLeft, safeInsetBottom);

        const preparePage = (index: number) => {
            const line = lines[index];
            const next = lines[index + 1]?.startTime ?? Infinity;
            const timeline = miroTiming(line, next, paperTheme.wordColors, keywordColors);
            const tracks = resolveLyricSubtitleTracks(line, hideTranslationSubtitle ? 'none' : mode, readableMiroText);
            ctx.font = `${weight} 100px ${family}`;
            const rawWidths = timeline.map(g => ctx.measureText(g.char).width / 100);
            const advances = rawWidths.map(w => w + 0.065);
            const total = advances.reduce((sum, v) => sum + v, 0);
            const fontPx = Math.min(
                stage.safeHeight * 0.23,
                stage.safeHeight * (snowNight ? 0.108 : 0.136) * lyricsFontScale,
                stage.safeWidth * 0.84 / Math.max(1, total),
            );
            let x = -total * fontPx / 2;
            const glyphs = timeline.map((g, i) => {
                const placed = { ...g, x, charWidth: rawWidths[i] * fontPx, key: `${index}/${i}` };
                x += advances[i] * fontPx;
                return placed;
            });
            return { index, timing: miroPage(line, next), tracks, fontPx, glyphs };
        };
        let page: ReturnType<typeof preparePage> | null = null;

        const draw = () => {
            if (!width || !height) return;
            const t = currentTime.get();
            // 背景层 100% 全屏铺满，不做安全区裁剪。
            ctx.save();
            ctx.scale(canvas.width / 1600, canvas.height / 900);
            if (transparent) ctx.clearRect(0, 0, 1600, 900);
            else drawMiroPaper(ctx, frozen ? 74 : t, frozen ? 0 : audioPower.get(), isDaylight, palette);
            ctx.restore();
            if (!showText) return;
            // The player can report -1 during a breath. Use the same lyric clock for the page and its fade,
            // including when seeking into a gap or stepping through frames during export.
            const { lineIndex } = computeLyricPhase(lines, t);
            if (page?.index !== lineIndex) page = lineIndex < 0 ? null : preparePage(lineIndex);
            const motion = page && miroPageMotion(page.timing, t, staticMode);
            ctx.save();
            ctx.scale(canvas.width / width, canvas.height / height);
            ctx.textBaseline = 'middle';
            ctx.fillStyle = color;
            const { safeLeft, safeWidth, safeHeight, safeCenterX, margin } = stage;
            const small = Math.min(safeWidth / 85, safeHeight / 46);
            if (snowNight) {
                ctx.textAlign = 'center';
                ctx.font = `italic ${subWeight} ${small * 1.55}px Georgia, serif`;
                ctx.fillText(songTitle || '', safeCenterX, safeHeight * 0.936, safeWidth * 0.8);
                ctx.textAlign = 'left';
            } else {
                ctx.font = `500 ${small}px sans-serif`;
                ctx.letterSpacing = `${small * 0.15}px`;
                ctx.fillText('FOLIA   /   MIRO', safeLeft + margin, safeHeight * 0.076, safeWidth * 0.36);
                ctx.textAlign = 'right';
                ctx.fillText(songTitle || '', safeLeft + safeWidth - margin, safeHeight * 0.076, safeWidth * 0.48);
                ctx.letterSpacing = '0px';
                ctx.globalAlpha = 0.2;
                ctx.fillRect(safeLeft + margin, safeHeight * 0.122, Math.max(0, safeWidth - margin * 2), 1);
                ctx.globalAlpha = 1;
                ctx.textAlign = 'left';
                ctx.font = `italic ${small * 1.3}px Georgia, serif`;
                ctx.fillText(String(Math.max(0, lineIndex + 1)).padStart(2, '0'), safeLeft + margin, safeHeight * 0.92);
                ctx.fillRect(safeLeft + margin + small * 4, safeHeight * 0.92, small * 4, 1);
                ctx.font = `${small * 1.15}px sans-serif`;
                ctx.fillText(songArtist || '', safeLeft + margin + small * 10, safeHeight * 0.92, Math.max(0, safeWidth * 0.64));
            }
            if (page && motion && motion.opacity > 0) {
                const { tracks, glyphs, fontPx } = page;
                const { zoom, opacity, lift } = motion;
                ctx.translate(safeCenterX, safeHeight * ((tracks.length ? (snowNight ? 0.45 : 0.475) : 0.5) + lift / 900));
                ctx.scale(zoom, zoom);
                const font = `${weight} ${fontPx}px ${family}`;
                ctx.font = font;
                for (const glyph of glyphs) {
                    const { char, startTime, x, charWidth, key } = glyph;
                    if (t < startTime) continue;
                    const progress = Math.min(1, (t - startTime) / glyph.duration);
                    const ink = glyph.color ?? color;
                    const strokeGlyph = resolveMiroStrokeGlyph(source, key, char, progress);
                    const drawCrispText = (alpha: number) => {
                        ctx.save();
                        ctx.font = font;
                        ctx.textAlign = 'left';
                        ctx.textBaseline = 'middle';
                        ctx.fillStyle = ink;
                        ctx.globalAlpha = alpha;
                        ctx.fillText(char, x, 0);
                        ctx.restore();
                    };
                    if (strokeGlyph && drawMiroStrokeGlyph(
                        ctx,
                        strokeGlyph,
                        progress,
                        x,
                        0,
                        charWidth,
                        fontPx,
                        weight,
                        ink,
                        opacity,
                        drawCrispText,
                    )) {
                        continue;
                    }
                    ctx.fillStyle = ink;
                    ctx.globalAlpha = progress >= 1 ? opacity : opacity * progress;
                    ctx.fillText(char, x, 0);
                }
                if (tracks.length) {
                    ctx.globalAlpha = opacity;
                    ctx.fillStyle = snowNight ? '#ffdda6' : palette.caption;
                    ctx.textAlign = 'center';
                    const size = Math.min(safeHeight * 0.07, small * (snowNight ? 2.1 : 1.85) * subtitleFontScale);
                    ctx.font = `italic ${subWeight} ${size}px ${subFamily}`;
                    tracks.forEach(({ text }, i) => {
                        ctx.fillText(text, 0, Math.max(fontPx * 0.85, safeHeight * (snowNight ? 0.165 : 0.15)) + i * size * 1.25, safeWidth * 0.82);
                    });
                }
            }
            ctx.restore();
        };
        drawRef.current = draw;
        const layout = () => {
            width = canvas.clientWidth;
            height = canvas.clientHeight;
            if (!width || !height) return;
            const ratio = resolveLyricPixelRatio(Math.min(2, window.devicePixelRatio || 1), scale);
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            stage = resolveMiroStageRect(width, height, safeInsetLeft, safeInsetBottom);
            page = null;
            draw();
        };
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(layout) : null;
        observer?.observe(canvas);
        document.fonts?.addEventListener?.('loadingdone', layout);
        layout();
        const stop = showText || (!transparent && !frozen) ? currentTime.on('change', draw) : undefined;
        return () => {
            drawRef.current = null;
            stop?.();
            observer?.disconnect();
            document.fonts?.removeEventListener?.('loadingdone', layout);
        };
    }, [currentTime, lines, snowNight, transparent, keywordColors, themeColorMix, showSubtitleTranslation, paperTheme, family, weight, source, audioPower, isDaylight, showText, scale,
        lyricsFontScale, subtitleFontScale, subtitleTheme, hideTranslationSubtitle, subtitleContentMode, songTitle, songArtist, staticMode, backgroundStaticMode, safeInsetLeft, safeInsetBottom]);

    return (
        <VisualizerShell theme={theme} audioPower={audioPower} audioBands={audioBands} sharedProps={props} renderBackground={hidePaper}>
            {snowNight && (
                <MiroSnowNight
                    theme={theme}
                    currentTime={currentTime}
                    frozen={Boolean(staticMode || backgroundStaticMode)}
                    onUnavailable={handleSnowNightUnavailable}
                />
            )}
            <canvas ref={ref} className="pointer-events-none absolute inset-0 h-full w-full" />
        </VisualizerShell>
    );
};

export default VisualizerMiro;
