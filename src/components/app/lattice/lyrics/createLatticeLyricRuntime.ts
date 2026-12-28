import { cubicBezier } from 'framer-motion';
import { loadPixi } from '../../../visualizer/pixi/loadPixi';
import { clearMonetMeasurementCaches, type MonetVisibleLineEntry } from '../../../visualizer/monet/monetLyricsModel';
import { MONET_SCROLL_SPRING, MONET_SCALE_SPRING, resolveMonetTone } from '../../../visualizer/monet/monetLyricMotion';
import { createLatticeRaster } from './latticeLyricRaster';
import { layoutLatticeLine, resolveLatticeTypography, resolveLatticeLongLineOffset, showsLatticeTranslation } from './latticeLyricLayout';
import { createLatticeLineView, type LatticeLineSharedResources, type LatticeLineView } from './latticeLyricScene';
import { createLatticeQuadGeometry, createLatticeSweepProgram } from './latticeLyricFilters';
import { createLatticeTimeline, stepLatticeSpring } from './latticeLyricTimeline';
import { createLatticeLyricFrameLoop } from './latticeLyricFrameLoop';
import type { LatticeLyricInput, LatticeLyricRuntime } from './types';
import { resolveSingleTrackSubtitleMode } from '../../../../utils/lyrics/alternateText';
import { isAndroidRuntime } from '../../../../platform/runtime';
import { resolveThemeFontStack, resolveThemeFontWeight, resolveThemeTranslationFontStack } from '../../../../utils/fontStacks';

// src/components/app/lattice/lyrics/createLatticeLyricRuntime.ts
interface Track {
    view: LatticeLineView;
    y: number; vy: number; scale: number; vs: number;
    alpha: number; blur: number; fromAlpha: number; fromBlur: number; elapsed: number;
    status: MonetVisibleLineEntry['status']; offset: number; leaving: boolean;
    cached: boolean;
}
const ease = cubicBezier(0.32, 0.72, 0, 1);
let initialization: Promise<unknown> = Promise.resolve();

/**
 * Device pixels per CSS pixel the canvas, its filter passes and its glyph textures are rendered at.
 *
 * Tied to the screen rather than fixed at 2: on a 1x display a fixed 2 pushed four times the
 * pixels the screen could show through every blur and edge pass per frame. Always a whole number:
 * the card is composited at camera scale, so a fractional ratio (4K at 125-175%) leaves too little
 * supersampling for that downscale and visibly softens glyph edges. Capped at 2 so a denser screen
 * never costs more than before.
 */
export const latticeLyricResolution = (devicePixelRatio: number) =>
    Math.min(2, Math.max(1, Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? Math.ceil(devicePixelRatio) : 1));

const typographySignature = (input: LatticeLyricInput): string => {
    const sub = input.subtitleTheme ?? input.theme;
    return [
        resolveThemeFontStack(input.theme),
        resolveThemeFontWeight(input.theme, 600),
        resolveThemeTranslationFontStack(sub),
        resolveThemeFontWeight(sub, 500),
        showsLatticeTranslation(input) ? '1' : '0',
        resolveSingleTrackSubtitleMode(input.subtitleContentMode ?? 'translation'),
        input.fontsEpoch,
    ].join('|');
};

// Passing boolean `true` makes Pixi release module-global pools shared with the Player renderer.
// Also explicitly drop the WebGL context and zero canvas dimensions after destroy so Android
// Adreno / Chromium GPU process releases EGL/GLES surfaces immediately instead of waiting for GC.
const destroyApplication = (app: import('pixi.js').Application) => {
    const canvas = app.canvas;
    const rendererGl = (app.renderer as { gl?: WebGLRenderingContext | WebGL2RenderingContext } | undefined)?.gl ?? null;
    app.destroy({ removeView: true }, { children: true });
    try {
        const gl = rendererGl ?? canvas.getContext('webgl2') ?? canvas.getContext('webgl');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
        // Best-effort explicit GL context release.
    }
    canvas.width = 0;
    canvas.height = 0;
};

/** Serializes creation so a canceled async mount cannot temporarily allocate a second WebGL context. */
export function createLatticeLyricRuntime(host: HTMLElement | null, initial: LatticeLyricInput,
    signal: AbortSignal, onError: (error: unknown) => void): Promise<LatticeLyricRuntime | null> {
    const pending = initialization.then(() => initialize(host, initial, signal, onError));
    initialization = pending.catch(() => undefined);
    return pending;
}

async function initialize(host: HTMLElement | null, initial: LatticeLyricInput, signal: AbortSignal,
    onError: (error: unknown) => void): Promise<LatticeLyricRuntime | null> {
    const pixi = await loadPixi();
    if (signal.aborted) return null;
    const app = new pixi.Application();
    // Glyphs are pre-antialiased by Canvas2D at 2x resolution onto axis-aligned quads; disabling WebGL
    // MSAA removes an unnecessary 4x MSAA resolve pass on every frame without softening text edges.
    // The lyric overlay is non-interactive (`pointer-events: none`): disable Pixi's EventSystem and
    // detach its target element so global document `pointermove` listeners never call
    // `getBoundingClientRect()` (forced layout) during wall drags/pinches or keep EventsTicker ticking.
    try {
        await app.init({
            preference: 'webgl',
            backgroundAlpha: 0,
            antialias: false,
            eventMode: 'none',
            eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
            width: 1,
            height: 1,
            resolution: latticeLyricResolution(window.devicePixelRatio),
            autoDensity: true,
            autoStart: false,
            sharedTicker: false,
        });
        // PixiJS v8 accepts `null` to detach all DOM/window listeners and stop EventsTicker, though its
        // `.d.ts` omits `| null` on `setTargetElement`.
        (app.renderer.events as { setTargetElement?: (element: HTMLElement | null) => void } | undefined)?.setTargetElement?.(null);
    }
    catch (error) {
        if (app.renderer) destroyApplication(app);
        else { app.ticker?.destroy(); app.stage.destroy({ children: true }); }
        throw error;
    }
    if (signal.aborted) { destroyApplication(app); return null; }
    try { return attachRuntime(pixi, app, host, initial, onError); }
    catch (error) { destroyApplication(app); throw error; }
}

/** Attaches a successfully initialized renderer; failures above this boundary release the WebGL context. */
function attachRuntime(pixi: typeof import('pixi.js'), app: import('pixi.js').Application, host: HTMLElement | null,
    initial: LatticeLyricInput, onError: (error: unknown) => void): LatticeLyricRuntime {
    const raster = createLatticeRaster(pixi);
    let input = initial, width = 1, height = 1, resolution = app.renderer.resolution, destroyed = false;
    let reportError = onError;
    let lastTypographyKey = typographySignature(input);
    let typographyBoxKey = `${lastTypographyKey}|${width}x${height}`;
    let typography = resolveLatticeTypography(input, width, height, raster.measure);
    const syncTypography = () => {
        const nextBoxKey = `${lastTypographyKey}|${width}x${height}`;
        if (nextBoxKey === typographyBoxKey) return;
        typographyBoxKey = nextBoxKey;
        typography = resolveLatticeTypography(input, width, height, raster.measure);
    };
    const stage = new pixi.Container(); stage.sortableChildren = true; app.stage.addChild(stage);
    const shared: LatticeLineSharedResources = {
        quad: createLatticeQuadGeometry(pixi),
        sweepProgram: createLatticeSweepProgram(pixi),
        stageSize: new Float32Array([1, 1]),
    };
    if (host) host.appendChild(app.canvas);
    app.canvas.setAttribute('aria-hidden', 'true');
    let timeline = createLatticeTimeline(input.lines), lastTime = input.currentTime.get();
    let lastEntries: MonetVisibleLineEntry[] | null = null;
    let pendingEntries: MonetVisibleLineEntry[] = [];
    let dirty = true;
    const staggerSecondaryLines = isAndroidRuntime();
    const tracks = new Map<string, Track>();
    const uncacheTrack = (track: Track) => {
        if (!track.cached) return;
        track.cached = false;
        track.view.setStageMapping(0, 0, 1);
        if (track.view.container.isCachedAsTexture) track.view.container.cacheAsTexture(false);
    };
    const clear = () => {
        tracks.forEach(track => { uncacheTrack(track); track.view.destroy(); });
        tracks.clear();
        lastEntries = null;
        pendingEntries = [];
        dirty = true;
    };
    const materializeEntry = (entry: MonetVisibleLineEntry): Track => {
        // Lattice draws the translation row inside its own lyric scene, not the shared bottom subtitle, so it
        // cannot stack two rows yet: the 'both' option falls back to translation only (phase 2 will add a track).
        const layout = layoutLatticeLine(entry.line, typography, Math.max(1, width - typography.padding * 2), raster.measure,
            resolveSingleTrackSubtitleMode(input.subtitleContentMode ?? 'translation') === 'romanization');
        const view = createLatticeLineView(pixi, raster, stage, entry, layout, typography, input, resolution, shared);
        const track: Track = {
            view,
            y: height * 0.46 + (entry.offset >= 0 ? 34 : -34),
            vy: 0,
            scale: 0.7,
            vs: 0,
            alpha: 0,
            blur: 5,
            fromAlpha: 0,
            fromBlur: 5,
            elapsed: 0,
            status: entry.status,
            offset: entry.offset,
            leaving: false,
            cached: false,
        };
        tracks.set(entry.key, track);
        dirty = true;
        return track;
    };
    const refreshEntries = (entries: MonetVisibleLineEntry[]) => {
        dirty = true;
        pendingEntries = [];
        for (const track of tracks.values()) {
            track.leaving = true; track.fromAlpha = track.alpha; track.fromBlur = track.blur; track.elapsed = 0;
        }
        let createdNow = 0;
        const deferred: MonetVisibleLineEntry[] = [];
        for (const entry of entries) {
            let track = tracks.get(entry.key);
            if (!track) {
                // On Android, materialize the anchor/active line immediately and stagger remaining
                // context lines at 1 line per animation frame so song switches do not stall a single
                // frame with 15-30 synchronous Canvas2D + texImage2D glyph uploads.
                if (staggerSecondaryLines && entry.offset !== 0 && createdNow >= 1) {
                    deferred.push(entry);
                    continue;
                }
                track = materializeEntry(entry);
                createdNow += 1;
            }
            if (track.status !== entry.status || track.offset !== entry.offset) {
                uncacheTrack(track);
            }
            track.status = entry.status; track.offset = entry.offset; track.leaving = false;
        }
        if (deferred.length > 0) {
            deferred.sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset));
            pendingEntries = deferred;
        }
        // Leaving tracks whose blur does not change (already defocused passed/waiting lines) keep
        // their cached texture so exit fades run as a single textured quad instead of 4 blur passes/frame.
        for (const [key, track] of tracks) {
            if (!track.leaving) continue;
            if (tracks.size > 5) { uncacheTrack(track); track.view.destroy(); tracks.delete(key); continue; }
            const tone = resolveMonetTone(track.status, track.offset);
            if (track.cached && Math.abs(track.fromBlur - tone.blur) >= 0.05) {
                uncacheTrack(track);
            }
        }
    };
    const draw = (delta: number) => {
        try {
            if (destroyed || width < 2 || height < 2) return false;
            const time = input.currentTime.get(), quiet = Boolean(input.reducedMotion || input.staticMode);
            if (time < lastTime || Math.abs(time - lastTime) > 0.75) clear();
            lastTime = time;
            const entries = timeline(time);
            if (entries !== lastEntries) {
                refreshEntries(entries);
                lastEntries = entries;
            } else if (pendingEntries.length > 0) {
                const nextEntry = pendingEntries.shift();
                if (nextEntry && !tracks.has(nextEntry.key)) {
                    materializeEntry(nextEntry);
                }
            }
            const anchor = entries.find(e => e.offset === 0);
            const anchorTrack = anchor ? tracks.get(anchor.key) : undefined;
            const room = Math.max(typography.lineHeight, height - typography.padding * 2);
            const activeHeight = anchorTrack ? Math.min(room, anchorTrack.status === 'active' ? anchorTrack.view.layout.height
                : Math.min(anchorTrack.view.layout.textHeight, typography.lineHeight * 2) * resolveMonetTone(anchorTrack.status, 0).scale) : 0;
            const anchorY = Math.max(typography.padding, height * 0.46 - activeHeight / 2);
            let moving = false;
            let hasActive = false;
            for (const [key, track] of tracks) {
                if (track.status === 'active') hasActive = true;
                const tone = resolveMonetTone(track.status, track.offset);
                const contextHeight = Math.min(track.view.layout.textHeight, typography.lineHeight * 2);
                const gap = Math.max(18, typography.fontPx * 0.49);
                let targetY = track.offset < 0 ? anchorY - contextHeight * tone.scale - gap
                    : track.offset > 0 ? anchorY + activeHeight + gap : anchorY;
                if (track.offset === 0 && track.status === 'active') targetY -= resolveLatticeLongLineOffset(track.view.layout, time, room, typography.lineHeight);
                if (track.leaving) targetY += track.offset < 0 || track.status === 'passed' ? -38 : 38;
                const sy = stepLatticeSpring(track.y, track.vy, targetY, delta, MONET_SCROLL_SPRING);
                const ss = stepLatticeSpring(track.scale, track.vs, tone.scale, delta, MONET_SCALE_SPRING);
                track.y = quiet ? targetY : sy.value; track.vy = quiet ? 0 : sy.velocity;
                track.scale = quiet ? tone.scale : ss.value; track.vs = quiet ? 0 : ss.velocity;
                track.elapsed += delta;
                const targetAlpha = track.leaving ? 0 : tone.alpha;
                const fade = quiet ? 1 : ease(Math.min(1, track.elapsed / 0.28));
                const blurFade = quiet ? 1 : ease(Math.min(1, track.elapsed / 0.32));
                track.alpha = track.fromAlpha + (targetAlpha - track.fromAlpha) * fade;
                track.blur = track.fromBlur + (tone.blur - track.fromBlur) * blurFade;
                if (track.leaving && fade === 1) { uncacheTrack(track); track.view.destroy(); tracks.delete(key); dirty = true; continue; }
                const trackMoving = !quiet && (!sy.settled || !ss.settled || track.elapsed < 0.32);
                moving ||= trackMoving;
                const { rtl, width: columnWidth } = track.view.layout;
                const pivotX = rtl ? columnWidth : 0;
                const posX = typography.padding + pivotX;
                track.view.container.pivot.x = pivotX;
                track.view.container.position.set(posX, track.y);
                track.view.container.scale.set(track.scale); track.view.container.alpha = track.alpha;
                track.view.container.zIndex = track.status === 'active' ? 4 : track.status === 'waiting' ? 2 : 1;
                if (track.leaving && track.cached) {
                    continue;
                }
                const blurEnabled = !quiet && track.blur > 0.05 && track.alpha > 0.02;
                track.view.setBlurStrength(quiet ? 0 : track.blur, blurEnabled);
                const visuallySettled = quiet || (
                    track.elapsed >= 0.32
                    && Math.abs(track.y - targetY) < 0.5
                    && Math.abs(track.scale - tone.scale) < 0.002
                );
                const canCacheContext = visuallySettled && !track.leaving && track.status !== 'active' && blurEnabled;
                if (canCacheContext) {
                    if (!track.cached) {
                        track.view.update(time, track.status, tone.baseAlpha, height, track.y, track.scale, quiet);
                        // Cache settled defocused context lines once so playback frames skip repeating their BlurFilter passes.
                        track.view.setStageMapping(posX - pivotX * track.scale, track.y, track.scale);
                        track.view.container.cacheAsTexture({ resolution: 1, antialias: false });
                        track.cached = true;
                        dirty = true;
                    }
                } else {
                    if (track.cached) uncacheTrack(track);
                    track.view.update(time, track.status, tone.baseAlpha, height, track.y, track.scale, quiet);
                }
            }
            if (dirty || moving || hasActive) {
                app.render();
                dirty = false;
            }
            return moving || pendingEntries.length > 0;
        } catch (error) { reportError(error); return false; }
    };
    const loop = createLatticeLyricFrameLoop(draw);
    let unsubscribe = input.currentTime.on('change', loop.wake);
    const runtime: LatticeLyricRuntime = {
        attach(nextHost) {
            if (!destroyed && app.canvas.parentElement !== nextHost) nextHost.appendChild(app.canvas);
        },
        setErrorHandler(handler) { reportError = handler; },
        update(next) {
            if (destroyed) return;
            const nextTypographyKey = typographySignature(next);
            const typographyChanged = nextTypographyKey !== lastTypographyKey;
            const contentChanged = next.songKey !== input.songKey || next.lines !== input.lines || typographyChanged;
            const colorChanged = !contentChanged && (
                next.theme !== input.theme
                || next.subtitleTheme !== input.subtitleTheme
                || next.keywordColoringEnabled !== input.keywordColoringEnabled
            );
            const modeChanged = next.reducedMotion !== input.reducedMotion || next.staticMode !== input.staticMode;
            const clockChanged = next.currentTime !== input.currentTime;
            if (clockChanged) { unsubscribe(); unsubscribe = next.currentTime.on('change', loop.wake); }
            if (next.fontsEpoch !== input.fontsEpoch) {
                clearMonetMeasurementCaches();
                raster.clearMeasureCache();
                raster.invalidateTextures();
                typographyBoxKey = '';
            }
            input = next;
            if (contentChanged) {
                clear();
                timeline = createLatticeTimeline(input.lines);
                lastTime = input.currentTime.get();
                if (typographyChanged) {
                    lastTypographyKey = nextTypographyKey;
                    syncTypography();
                }
            } else if (colorChanged) {
                tracks.forEach(track => {
                    uncacheTrack(track);
                    track.view.updateColors(next);
                });
                dirty = true;
            } else if (modeChanged) {
                tracks.forEach(uncacheTrack);
                dirty = true;
            }
            if (contentChanged || colorChanged || modeChanged || clockChanged || dirty) {
                loop.wake();
            }
        },
        resize(w, h, devicePixelRatio) {
            const rw = Math.max(0, Math.round(w));
            const rh = Math.max(0, Math.round(h));
            const nextResolution = latticeLyricResolution(devicePixelRatio);
            if (destroyed || (rw === width && rh === height && nextResolution === resolution)) return;
            width = rw; height = rh; resolution = nextResolution;
            shared.stageSize[0] = Math.max(1, width);
            shared.stageSize[1] = Math.max(1, height);
            app.renderer.resize(Math.max(1, width), Math.max(1, height), resolution);
            syncTypography();
            clear(); loop.wake();
        },
        setVisible(visible) { loop.setVisible(visible); },
        destroy() {
            if (destroyed) return;
            destroyed = true; unsubscribe(); loop.destroy(); clear();
            raster.destroy();
            shared.quad.destroy(true);
            destroyApplication(app);
        },
    };
    return runtime;
}
