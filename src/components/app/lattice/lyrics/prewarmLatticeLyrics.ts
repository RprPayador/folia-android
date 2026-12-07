import { loadPixi } from '../../../visualizer/pixi/loadPixi';

// src/components/app/lattice/lyrics/prewarmLatticeLyrics.ts
let started = false;

const scheduleIdle = (task: () => void) => {
    if (typeof window === 'undefined') return;
    const idleWindow = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
    if (typeof idleWindow.requestIdleCallback === 'function') {
        idleWindow.requestIdleCallback(task, { timeout: 600 });
        return;
    }
    window.setTimeout(task, 32);
};

/**
 * Pulls the lyric chunk, Pixi, and a standby pooled WebGL runtime in before the card opens.
 * Module imports are cached and the standby runtime is created off the critical click path,
 * eliminating cold WebGL context creation and first-shader compilation stalls on track switches.
 */
export const prewarmLatticeLyrics = () => {
    if (started) return;
    started = true;
    void Promise.all([import('./LatticeLyrics'), import('./useLatticeLyricCanvas'), loadPixi()])
        .then(([, canvasMod]) => {
            scheduleIdle(() => canvasMod.warmPooledLatticeLyricRuntime());
        })
        .catch(() => { started = false; });
};
