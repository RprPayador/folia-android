import { loadPixi } from '../../../visualizer/pixi/loadPixi';
import type * as LatticeLyricCanvasModule from './useLatticeLyricCanvas';

// src/components/app/lattice/lyrics/prewarmLatticeLyrics.ts
let started = false;
let chunkPromise: Promise<typeof LatticeLyricCanvasModule> | null = null;
let mountedHostCount = 0;
let cancelPendingPrewarm: (() => void) | null = null;
let loadedCanvasModule: typeof LatticeLyricCanvasModule | null = null;

/**
 * Pre-imports the Lattice lyric chunk and PixiJS module graph during idle time without creating
 * a WebGL context or allocating GPU textures, avoiding cold JS parse/evaluate stalls on wall entry.
 */
export const prewarmLatticeLyricsChunk = (): void => {
    if (chunkPromise) return;
    chunkPromise = Promise.all([import('./LatticeLyrics'), import('./useLatticeLyricCanvas'), loadPixi()])
        .then(([, canvasMod]) => {
            loadedCanvasModule = canvasMod;
            return canvasMod;
        })
        .catch((error: unknown) => {
            chunkPromise = null;
            throw error;
        });
    void chunkPromise.catch(() => undefined);
};

/** Schedules `prewarmLatticeLyricsChunk()` after `delayMs` during browser idle time and returns a cancel handle. */
export const schedulePrewarmLatticeLyricsChunk = (delayMs = 400): (() => void) => {
    if (typeof window === 'undefined') return () => undefined;
    let cancelIdle: (() => void) | null = null;
    const timerId = window.setTimeout(() => {
        cancelIdle = scheduleIdle(() => {
            cancelIdle = null;
            prewarmLatticeLyricsChunk();
        });
    }, delayMs);
    return () => {
        window.clearTimeout(timerId);
        cancelIdle?.();
        cancelIdle = null;
    };
};

const scheduleIdle = (task: () => void): (() => void) => {
    if (typeof window === 'undefined') return () => undefined;
    if (typeof window.requestIdleCallback === 'function' && typeof window.cancelIdleCallback === 'function') {
        const id = window.requestIdleCallback(task, { timeout: 600 });
        return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(task, 32);
    return () => window.clearTimeout(id);
};

/** True while at least one Lattice wall host is mounted (allows parking WebGL across song switches). */
export const isLatticeLyricHostMounted = (): boolean => mountedHostCount > 0;

/**
 * Registers an active Lattice wall instance without eagerly importing the Pixi/lyric chunk.
 * Closing Lattice immediately cancels pending prewarm and destroys any parked WebGL lyric runtime.
 */
export const registerLatticeLyricWallHost = (): (() => void) => {
    mountedHostCount += 1;
    return () => {
        mountedHostCount = Math.max(0, mountedHostCount - 1);
        if (mountedHostCount === 0) {
            cancelPendingPrewarm?.();
            cancelPendingPrewarm = null;
            started = false;
            loadedCanvasModule?.releaseParkedLatticeLyricRuntimes();
        }
    };
};

/**
 * Pulls the lyric chunk, Pixi, and a standby pooled WebGL runtime in before the card opens.
 * Module imports are cached and the standby runtime is created off the critical click path,
 * eliminating cold WebGL context creation and first-shader compilation stalls on track switches.
 */
export const prewarmLatticeLyrics = () => {
    if (started || mountedHostCount === 0) return;
    started = true;
    prewarmLatticeLyricsChunk();
    const pending = chunkPromise;
    if (!pending) {
        started = false;
        return;
    }
    void pending
        .then(canvasMod => {
            loadedCanvasModule = canvasMod;
            if (mountedHostCount === 0) {
                started = false;
                return;
            }
            cancelPendingPrewarm?.();
            cancelPendingPrewarm = scheduleIdle(() => {
                cancelPendingPrewarm = null;
                if (mountedHostCount > 0) canvasMod.warmPooledLatticeLyricRuntime();
            });
        })
        .catch(() => { started = false; });
};
