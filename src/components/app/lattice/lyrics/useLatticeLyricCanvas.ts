import { useEffect, useRef, useState, type RefObject } from 'react';
import { motionValue } from 'framer-motion';
import { createLatticeLyricRuntime } from './createLatticeLyricRuntime';
import { startLatticeLyricSession } from './latticeLyricSession';
import type { LatticeLyricInput, LatticeLyricRuntime } from './types';
import { resolveThemeFontStack, resolveThemeTranslationFontStack, resolveThemeFontWeight } from '../../../../utils/fontStacks';
import { useDevicePixelRatio } from '../../../../hooks/useMediaQuery';
import { DEFAULT_THEME } from '../../../../services/baseThemes';
import { isLatticeLyricHostMounted } from './prewarmLatticeLyrics';
import { isAndroidRuntime } from '../../../../platform/runtime';
import { isLatticeWallScrolling, subscribeLatticeWallScrolling } from '../../../../stores/useLatticeControlsStore';

// src/components/app/lattice/lyrics/useLatticeLyricCanvas.ts
// How long the content box must hold still before the renderer is rebuilt at the new size.
const RESIZE_SETTLE_MS = 120;
// Keep a pooled WebGL lyric runtime alive across pauses and poster browsing so switching songs
// avoids cold-starting a fresh WebGL context and recompiling shaders.
const RUNTIME_REUSE_MS = 120_000;

type ParkedRuntime = { runtime: LatticeLyricRuntime; timer: ReturnType<typeof setTimeout> };
const parkedRuntimes = new WeakMap<object, ParkedRuntime>();
const parkedEntries = new Set<ParkedRuntime>();
let standbyRuntime: ParkedRuntime | null = null;
let prewarmAbort: AbortController | null = null;
let activeRuntimeCount = 0;
let pageHideBound = false;

const disposeParkedEntry = (entry: ParkedRuntime) => {
    clearTimeout(entry.timer);
    parkedEntries.delete(entry);
    if (standbyRuntime === entry) standbyRuntime = null;
    entry.runtime.destroy();
};

/** Immediately destroys any parked or prewarming WebGL lyric runtimes (used when closing Lattice). */
export const releaseParkedLatticeLyricRuntimes = (): void => {
    prewarmAbort?.abort();
    prewarmAbort = null;
    for (const entry of [...parkedEntries]) {
        disposeParkedEntry(entry);
    }
};

const bindPageHideCleanup = () => {
    if (pageHideBound || typeof window === 'undefined') return;
    pageHideBound = true;
    window.addEventListener('pagehide', releaseParkedLatticeLyricRuntimes);
};

/** Keeps one stopped runtime per playback clock so a song change can move it to the next card. */
const parkRuntime = (clock: object, runtime: LatticeLyricRuntime) => {
    bindPageHideCleanup();
    runtime.setVisible(false);
    const previous = parkedRuntimes.get(clock);
    if (previous) {
        parkedRuntimes.delete(clock);
        disposeParkedEntry(previous);
    }
    const parked: ParkedRuntime = {
        runtime,
        timer: setTimeout(() => {
            if (parkedRuntimes.get(clock) === parked) parkedRuntimes.delete(clock);
            disposeParkedEntry(parked);
        }, RUNTIME_REUSE_MS),
    };
    parkedRuntimes.set(clock, parked);
    parkedEntries.add(parked);
};

const takeParkedRuntime = (clock: object): LatticeLyricRuntime | null => {
    const parked = parkedRuntimes.get(clock);
    if (parked) {
        clearTimeout(parked.timer);
        parkedRuntimes.delete(clock);
        parkedEntries.delete(parked);
        return parked.runtime;
    }
    if (standbyRuntime) {
        const standby = standbyRuntime;
        standbyRuntime = null;
        clearTimeout(standby.timer);
        parkedEntries.delete(standby);
        return standby.runtime;
    }
    return null;
};

/**
 * Pre-initializes a single idle WebGL lyric runtime into the standby pool off the critical click
 * path when no runtime is currently active or parked.
 */
export const warmPooledLatticeLyricRuntime = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (activeRuntimeCount > 0 || standbyRuntime !== null || parkedEntries.size > 0 || prewarmAbort !== null) return;
    bindPageHideCleanup();
    const controller = new AbortController();
    prewarmAbort = controller;
    const dummyInput: LatticeLyricInput = {
        songKey: '__prewarm__',
        lines: [],
        currentLineIndex: -1,
        currentTime: motionValue(0),
        theme: DEFAULT_THEME,
        keywordColoringEnabled: true,
        reducedMotion: false,
        fontsEpoch: 0,
    };
    void createLatticeLyricRuntime(null, dummyInput, controller.signal, () => undefined)
        .then(runtime => {
            if (prewarmAbort === controller) prewarmAbort = null;
            if (!runtime) return;
            if (controller.signal.aborted || activeRuntimeCount > 0 || standbyRuntime !== null || parkedEntries.size > 0) {
                runtime.destroy();
                return;
            }
            runtime.setVisible(false);
            const parked: ParkedRuntime = {
                runtime,
                timer: setTimeout(() => {
                    disposeParkedEntry(parked);
                }, RUNTIME_REUSE_MS),
            };
            standbyRuntime = parked;
            parkedEntries.add(parked);
        })
        .catch(() => {
            if (prewarmAbort === controller) prewarmAbort = null;
        });
};

/** Observes the local content box (not transformed screen bounds) and owns all external subscriptions. */
export function useLatticeLyricCanvas(hostRef: RefObject<HTMLDivElement | null>, input: LatticeLyricInput | null) {
    const runtimeRef = useRef<LatticeLyricRuntime | null>(null);
    const latest = useRef(input); latest.current = input;
    const devicePixelRatio = useDevicePixelRatio();
    const density = useRef(devicePixelRatio); density.current = devicePixelRatio;
    // The host's last observed content box, kept outside the session effect so a density change
    // can resize the live runtime without restarting the session.
    const box = useRef({ width: 0, height: 0 });
    const [ready, setReady] = useState(false);
    const [failedKey, setFailedKey] = useState<string | null>(null);
    const songKey = input?.songKey;
    const enabled = Boolean(input?.lines.some(line => line.fullText.trim()) && failedKey !== songKey);

    useEffect(() => {
        const host = hostRef.current, initial = latest.current;
        if (!host || !initial || !enabled) {
            setReady(false);
            return;
        }
        let active = true;
        const androidWall = isAndroidRuntime();
        // On desktop, seed initial viewport visibility synchronously so an attached runtime renders
        // on the next frame; on Android, skip synchronous getBoundingClientRect/clientWidth reads
        // inside mount effects (which force a ~40ms layout on song switch) and let ResizeObserver +
        // IntersectionObserver deliver the exact box cleanly after Blink's own layout pass.
        let intersecting = true;
        if (androidWall) {
            box.current = { width: 0, height: 0 };
        } else {
            const initialRect = host.getBoundingClientRect();
            intersecting = initialRect.width > 0
                && initialRect.height > 0
                && initialRect.bottom > 0
                && initialRect.right > 0
                && initialRect.top < window.innerHeight
                && initialRect.left < window.innerWidth;
            box.current = { width: Math.round(host.clientWidth), height: Math.round(host.clientHeight) };
        }
        let pendingResize: ReturnType<typeof setTimeout> | null = null;
        const pauseDuringWallScroll = androidWall;
        let wallScrolling = pauseDuringWallScroll && isLatticeWallScrolling();
        const visible = () => intersecting && !document.hidden && !wallScrolling;
        const onVisibility = () => runtimeRef.current?.setVisible(visible());
        const unsubscribeWallScroll = pauseDuringWallScroll
            ? subscribeLatticeWallScrolling(nextScrolling => {
                wallScrolling = nextScrolling;
                onVisibility();
            })
            : null;
        const onFailure = (error: unknown) => {
            if (!active) return;
            console.warn('[Lattice lyrics] Falling back to the song title', error);
            runtimeRef.current?.destroy(); runtimeRef.current = null;
            setReady(false); setFailedKey(latest.current?.songKey ?? initial.songKey);
        };
        activeRuntimeCount++;
        const session = startLatticeLyricSession(signal => {
            const parked = takeParkedRuntime(initial.currentTime);
            if (!parked) setReady(false);
            return parked ?? createLatticeLyricRuntime(host, initial, signal, onFailure);
        }, runtime => {
            runtimeRef.current = runtime;
            runtime.attach(host);
            runtime.setErrorHandler(onFailure);
            // Resize before pushing the new song input so an attach at a changed box size clears once.
            if (box.current.width > 0 && box.current.height > 0) {
                runtime.resize(box.current.width, box.current.height, density.current);
            }
            if (latest.current) runtime.update(latest.current);
            runtime.setVisible(visible());
            setReady(true);
        }, onFailure);
        // A runtime resize reallocates the renderer, re-measures the typography and re-rasterizes
        // every line. Expansion springs the card's width and height, so this box changes on every
        // frame of it; applying each one would rebuild the whole scene 60 times a second. CSS keeps
        // the canvas stretched at its old resolution until the box holds still.
        const resize = new ResizeObserver(entries => {
            const rect = entries[0]?.contentRect;
            if (!rect) return;
            const nextW = Math.round(rect.width);
            const nextH = Math.round(rect.height);
            if (nextW === box.current.width && nextH === box.current.height) return;
            const wasEmpty = box.current.width <= 0 || box.current.height <= 0;
            box.current = { width: nextW, height: nextH };
            if (wasEmpty && nextW > 0 && nextH > 0) {
                if (pendingResize !== null) {
                    clearTimeout(pendingResize);
                    pendingResize = null;
                }
                runtimeRef.current?.resize(nextW, nextH, density.current);
                return;
            }
            if (pendingResize !== null) clearTimeout(pendingResize);
            pendingResize = setTimeout(() => {
                pendingResize = null;
                runtimeRef.current?.resize(box.current.width, box.current.height, density.current);
            }, RESIZE_SETTLE_MS);
        });
        resize.observe(host);
        const intersection = new IntersectionObserver(entries => {
            intersecting = entries[0]?.isIntersecting ?? false; onVisibility();
        });
        intersection.observe(host);
        document.addEventListener('visibilitychange', onVisibility);
        const onContextLost = (event: Event) => { event.preventDefault(); onFailure(new Error('WebGL context lost')); };
        host.addEventListener('webglcontextlost', onContextLost, true);
        return () => {
            active = false;
            activeRuntimeCount = Math.max(0, activeRuntimeCount - 1);
            resize.disconnect(); intersection.disconnect();
            unsubscribeWallScroll?.();
            if (pendingResize !== null) clearTimeout(pendingResize);
            document.removeEventListener('visibilitychange', onVisibility);
            host.removeEventListener('webglcontextlost', onContextLost, true);
            const released = session.release();
            const clock = latest.current?.currentTime ?? initial.currentTime;
            // Only park for instant song-switch reuse while a Lattice wall host is still mounted;
            // when Lattice itself unmounts, destroy WebGL immediately so Graphics PSS drops cleanly.
            if (released && runtimeRef.current === released && isLatticeLyricHostMounted()) parkRuntime(clock, released);
            else released?.destroy();
            runtimeRef.current = null;
        };
    }, [hostRef, enabled]);

    useEffect(() => { if (input) runtimeRef.current?.update(input); }, [input]);
    // Dragging the window onto a display of another density: same box, different pixel budget.
    useEffect(() => { runtimeRef.current?.resize(box.current.width, box.current.height, devicePixelRatio); }, [devicePixelRatio]);
    const primaryFontSpec = input
        ? `${resolveThemeFontWeight(input.theme, 600)} 36px ${resolveThemeFontStack(input.theme)}`
        : '';
    const subtitleTheme = input ? (input.subtitleTheme ?? input.theme) : null;
    const translationFontSpec = subtitleTheme
        ? `${resolveThemeFontWeight(subtitleTheme, 500)} 18px ${resolveThemeTranslationFontStack(subtitleTheme)}`
        : '';
    useEffect(() => {
        if (!primaryFontSpec || !translationFontSpec || !document.fonts) return;
        // Trigger custom-face loading only when the font stack/weight actually changes, not on cover palette color updates.
        void Promise.all([
            document.fonts.load(primaryFontSpec, '国Agyp'),
            document.fonts.load(translationFontSpec, '国Agyp'),
        ]).catch(() => undefined);
    }, [primaryFontSpec, translationFontSpec]);
    return ready && enabled;
}
