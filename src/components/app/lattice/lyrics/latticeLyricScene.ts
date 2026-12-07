import type { Container, GlProgram, Mesh, MeshGeometry, Shader, Sprite, Texture } from 'pixi.js';
import type { MonetVisibleLineEntry } from '../../../visualizer/monet/monetLyricsModel';
import { resolveMonetSweepEdgeSoftness, resolveMonetSweepEnd } from '../../../visualizer/monet/monetLyricsModel';
import { resolveMonetFillWidth, resolveMonetGlow, clampMonetProgress } from '../../../visualizer/monet/monetLyricMotion';
import { buildWordColorRangesFromMatchers, prepareWordColorMatchers, resolveTokenColorMap } from '../../../visualizer/wordColoring';
import { colorWithAlpha, mixColors, resolveGlowColorStrength } from '../../../../utils/colorMix';
import { getLineRenderEndTime } from '../../../../utils/lyrics/renderHints';
import type { LatticeLyricInput } from './types';
import type { LatticeLineLayout, LatticeTypography, LyricPiece } from './latticeLyricLayout';
import type { LatticeRaster } from './latticeLyricRaster';
import { createLatticeQuadGeometry, createLatticeSweepShader, type LatticeSweep } from './latticeLyricFilters';

// src/components/app/lattice/lyrics/latticeLyricScene.ts
type Pixi = typeof import('pixi.js');

export interface LatticeLineSharedResources {
    quad: MeshGeometry;
    sweepProgram: GlProgram;
    stageSize: Float32Array;
}

interface PieceView {
    sprite: Mesh<MeshGeometry, Shader>;
    glow: [Sprite, Sprite];
    texture: Texture;
    sweep: LatticeSweep;
    pad: number;
    width: number;
    height: number;
    piece: LyricPiece;
    color: string;
    base: number[];
}

const GLOW_VISIBLE_EPSILON = 0.004;

type LatticeLineRaster = Pick<LatticeRaster, 'measure' | 'rasterize' | 'clearMeasureCache'> & Partial<Pick<LatticeRaster, 'release'>>;

/** Builds only the rows near the card viewport; a long lyric never allocates a song-sized texture. */
export function createLatticeLineView(
    pixi: Pixi,
    raster: LatticeLineRaster,
    parent: Container,
    entry: MonetVisibleLineEntry,
    layout: LatticeLineLayout,
    type: LatticeTypography,
    initialInput: LatticeLyricInput,
    resolution: number,
    shared?: LatticeLineSharedResources,
) {
    let input = initialInput;
    const container = new pixi.Container(); parent.addChild(container);
    const near = new pixi.Container(), far = new pixi.Container(), text = new pixi.Container();
    container.addChild(far, near, text);
    const chorus = Boolean(entry.line.isChorus);
    const radii = [Math.round(type.fontPx * (chorus ? 0.45 : 0.28)), Math.round(type.fontPx * (chorus ? 0.9 : 0.65))];
    // Wide Gaussian glow halos carry only low spatial frequencies; downsampled bloom passes produce
    // visually identical soft halos at a fraction of the mobile/software GPU fill-rate.
    const glowFilters = [
        new pixi.BlurFilter({ strength: radii[0], quality: 2, resolution: 0.5 }),
        new pixi.BlurFilter({ strength: radii[1], quality: 2, resolution: 0.25 }),
    ];
    near.filters = [glowFilters[0]]; far.filters = [glowFilters[1]];
    near.visible = far.visible = false;
    near.renderable = far.renderable = false;
    // Context blur explicitly runs at resolution 1 (defocused lines have no >1x high-frequency detail)
    // and is only attached while blur > 0.05 so sharp active lines skip the filter pipe entirely.
    const blur = new pixi.BlurFilter({ strength: 0, quality: 2, resolution: 1 });
    let blurAttached = false;
    const pieces = new Map<number, PieceView>();
    const pieceTokens = layout.pieces.map(piece => piece.token);
    const pieceHasInk = layout.pieces.map(piece => /\S/.test(piece.text));
    const ownsQuad = !shared;
    const quad = shared?.quad ?? createLatticeQuadGeometry(pixi);
    const sweepProgram = shared?.sweepProgram;
    const stageSize = shared?.stageSize;
    const stageOffset = new Float32Array([0, 0]);
    let stageScale = 1;

    let colors = new Map<string, string>();
    let accent = '';
    let accentColorArray: number[] = [];
    let primaryColorArray: number[] = [];
    let subtitleColorArray: number[] = [];
    const resolvePalette = (source: LatticeLyricInput) => {
        const matchers = prepareWordColorMatchers(source.theme.wordColors, source.keywordColoringEnabled);
        colors = resolveTokenColorMap(pieceTokens, buildWordColorRangesFromMatchers(entry.line.fullText, matchers));
        accent = chorus ? mixColors(source.theme.primaryColor, source.theme.accentColor, 0.48) : colorWithAlpha(source.theme.primaryColor, 0.98);
        accentColorArray = new pixi.Color(accent).toArray();
        primaryColorArray = new pixi.Color(source.theme.primaryColor).toArray();
        subtitleColorArray = new pixi.Color((source.subtitleTheme ?? source.theme).primaryColor).toArray();
    };
    resolvePalette(input);

    const resolveWordColorArray = (piece: LyricPiece, color: string): number[] => {
        if (piece.translation) return [...subtitleColorArray];
        if (color === accent) return [...accentColorArray];
        return new pixi.Color(color).toArray();
    };

    const destroyPiece = (view: PieceView) => {
        view.sprite.destroy();
        view.sweep.shader.destroy();
        view.glow[0].destroy();
        view.glow[1].destroy();
        if (raster.release) raster.release(view.texture);
        else view.texture.destroy(true);
    };

    const createPiece = (piece: LyricPiece): PieceView => {
        const px = piece.translation ? type.translationPx : type.fontPx;
        const image = raster.rasterize(piece.text, piece.translation ? type.translationFont : type.font, px, resolution, piece.rtl);
        const color = piece.translation ? (input.subtitleTheme ?? input.theme).primaryColor : colors.get(piece.token.key) ?? accent;
        const base = [...primaryColorArray];
        const word = resolveWordColorArray(piece, color);
        const sweep = createLatticeSweepShader(pixi, base, word, image.texture, sweepProgram, stageSize);
        sweep.uniforms.uGlyphRange = [(image.pad - piece.tokenOffset) / image.width, (piece.offsets.at(-1) ?? piece.width) / image.width];
        sweep.uniforms.uRtl = piece.rtl ? 1 : 0;
        sweep.uniforms.uStageOffset = stageOffset;
        sweep.uniforms.uStageScale = stageScale;
        const sprite = new pixi.Mesh({ geometry: quad, shader: sweep.shader, texture: image.texture });
        sprite.scale.set(image.width, image.height);
        sprite.position.set(piece.x - image.pad, piece.y - image.pad); text.addChild(sprite);
        const nearSprite = new pixi.Sprite(image.texture);
        nearSprite.position.copyFrom(sprite.position);
        nearSprite.visible = false;
        near.addChild(nearSprite);
        const farSprite = new pixi.Sprite(image.texture);
        farSprite.position.copyFrom(sprite.position);
        farSprite.visible = false;
        far.addChild(farSprite);
        return { ...image, sprite, glow: [nearSprite, farSprite], sweep, piece, color, base };
    };

    /** Updates shader colors in-place when dynamic album palette changes, avoiding glyph re-rasterization. */
    const updateColors = (nextInput: LatticeLyricInput) => {
        input = nextInput;
        resolvePalette(nextInput);
        for (const view of pieces.values()) {
            const color = view.piece.translation
                ? (nextInput.subtitleTheme ?? nextInput.theme).primaryColor
                : colors.get(view.piece.token.key) ?? accent;
            view.color = color;
            view.base[0] = primaryColorArray[0];
            view.base[1] = primaryColorArray[1];
            view.base[2] = primaryColorArray[2];
            view.base[3] = primaryColorArray[3];
            view.sweep.uniforms.uWord = resolveWordColorArray(view.piece, color);
        }
    };

    const setBlurStrength = (strength: number, enabled: boolean) => {
        blur.strength = strength;
        blur.enabled = enabled;
        if (enabled && !blurAttached) {
            container.filters = [blur];
            blurAttached = true;
        } else if (!enabled && blurAttached) {
            container.filters = null;
            blurAttached = false;
        }
    };

    const setStageMapping = (offsetX: number, offsetY: number, scale: number) => {
        stageOffset[0] = offsetX;
        stageOffset[1] = offsetY;
        stageScale = scale;
        for (const view of pieces.values()) {
            view.sweep.uniforms.uStageOffset = stageOffset;
            view.sweep.uniforms.uStageScale = scale;
        }
    };

    const update = (time: number, status: MonetVisibleLineEntry['status'], baseAlpha: number, viewportHeight: number,
        top: number, scale: number, quiet: boolean) => {
        const maxText = status === 'active' ? Infinity : type.lineHeight * 2;
        const softness = resolveMonetSweepEdgeSoftness(type.fontPx);
        const lineEndTime = getLineRenderEndTime(entry.line);
        let glowing = false;
        for (let i = 0; i < layout.pieces.length; i++) {
            // Pure whitespace contributes no visible ink or glow; skip empty GPU canvas/texture allocations.
            if (!pieceHasInk[i]) continue;
            const piece = layout.pieces[i];
            const y = piece.translation && status !== 'active' ? Math.min(layout.textHeight, maxText) + type.fontPx * 0.3 + piece.row * type.translationLineHeight : piece.y;
            const visible = (piece.translation ? status === 'active' : piece.y < maxText) && (top + y * scale > -type.lineHeight * 2)
                && (top + y * scale < viewportHeight + type.lineHeight * 2);
            const old = pieces.get(i);
            if (!visible) { if (old) { destroyPiece(old); pieces.delete(i); } continue; }
            const view = old ?? createPiece(piece);
            if (!old) pieces.set(i, view);
            const spriteY = y - view.pad;
            view.sprite.y = spriteY;
            view.glow[0].y = spriteY;
            view.glow[1].y = spriteY;
            const token = piece.token, start = token.startTime ?? Infinity, end = token.endTime ?? Infinity;
            const passed = token.timed && (status === 'passed' || (status === 'active' && time > end));
            const progress = status === 'active' && token.timed ? clampMonetProgress((time - start) / Math.max(0.001, end - start)) : 0;
            const width = status === 'active' ? resolveMonetFillWidth(time, start, end, piece.offsets, token.graphemeTimings) : 0;
            const front = resolveMonetSweepEnd(width, piece.offsets.at(-1) ?? 0, softness);
            const uniforms = view.sweep.uniforms;
            if (piece.translation) {
                uniforms.uBase = uniforms.uWord;
                uniforms.uBase[3] = 0.68;
            } else { view.base[3] = baseAlpha; uniforms.uBase = view.base; }
            uniforms.uProgress = progress; uniforms.uPassed = passed ? 1 : 0;
            uniforms.uFront = (front - piece.tokenOffset + view.pad) / view.width;
            uniforms.uSoftness = softness / view.width;
            const clipped = status !== 'active' && piece.row === 1 && layout.rows > 2;
            uniforms.uVerticalFade[0] = clipped ? (view.pad + type.lineHeight * 0.55) / view.height : 2;
            uniforms.uVerticalFade[1] = clipped ? (view.pad + type.lineHeight) / view.height : 3;
            const glow = !quiet && !piece.translation && token.timed && status !== 'waiting'
                ? resolveMonetGlow(time, start, end, lineEndTime) : 0;
            if (glow <= 0) {
                view.glow[0].alpha = 0;
                view.glow[0].visible = false;
                view.glow[1].alpha = 0;
                view.glow[1].visible = false;
                continue;
            }
            const word = uniforms.uWord;
            const r = Math.round((view.base[0] + (word[0] - view.base[0]) * glow) * 255);
            const g = Math.round((view.base[1] + (word[1] - view.base[1]) * glow) * 255);
            const b = Math.round((view.base[2] + (word[2] - view.base[2]) * glow) * 255);
            const glowAlpha = glow * (chorus ? 1 : 0.88) * resolveGlowColorStrength(r, g, b);
            const spriteGlowVisible = glowAlpha > GLOW_VISIBLE_EPSILON;
            const tint = (r << 16) | (g << 8) | b;
            glowing ||= glowAlpha > 0;
            view.glow[0].alpha = glowAlpha;
            view.glow[0].tint = tint;
            view.glow[0].visible = spriteGlowVisible;
            view.glow[1].alpha = glowAlpha;
            view.glow[1].tint = tint;
            view.glow[1].visible = spriteGlowVisible;
        }
        near.renderable = far.renderable = glowing;
        near.visible = far.visible = glowing;
    };

    return {
        container, blur, layout, entry, update, updateColors, setBlurStrength, setStageMapping,
        // quad.destroy(true) 连顶点 / 索引缓冲一起删；共享 quad 由 runtime 统一释放。
        destroy() {
            if (container.isCachedAsTexture) container.cacheAsTexture(false);
            pieces.forEach(destroyPiece); pieces.clear();
            container.filters = null;
            blur.destroy(); glowFilters.forEach(f => f.destroy());
            container.destroy({ children: true });
            if (ownsQuad) quad.destroy(true);
        },
    };
}
export type LatticeLineView = ReturnType<typeof createLatticeLineView>;
