import { create } from 'zustand';
import { lyricCurrentTime } from './motionSignals';

// src/stores/backgroundLyricHoldStore.ts
// Whether the lyric animation and background audio polling are held: 后台节流 is in force and the
// window is minimised or hidden (or Android entered background), or the performance check is
// measuring the GPU from its own window (components/perfCheck/). Lives in src/stores/ so both
// services and components can subscribe without violating layer boundaries.

type BackgroundLyricHoldState = {
    held: boolean;
    /** The two reasons to hold, kept apart so neither lets go of the other's hold. */
    background: boolean;
    perfCheck: boolean;
};

export const useBackgroundLyricHoldStore = create<BackgroundLyricHoldState>(() => ({
    held: false,
    background: false,
    perfCheck: false,
}));

/** Sets one reason to hold; `held` is either. */
export const setLyricHoldReason = (reason: 'background' | 'perfCheck', on: boolean) => {
    const state = useBackgroundLyricHoldStore.getState();
    if (state[reason] === on) return;
    const next = { ...state, [reason]: on };
    useBackgroundLyricHoldStore.setState({ [reason]: on, held: next.background || next.perfCheck });
};

/** For the frame loop, which must not subscribe through React. */
export const isBackgroundLyricHeld = () => useBackgroundLyricHoldStore.getState().held;

// While held, lyricCurrentTime stands still and the bridge keeps what it would read here, so turning
// a lyric time into a playback position (a mod's global shortcut that seeks to a line, say) stays right.
let heldLyricTimeSec: number | null = null;

/** The bridge, every pass: what the lyric clock reads while held, or null. */
export const setHeldLyricTime = (seconds: number | null) => {
    heldLyricTimeSec = seconds;
};

/** The lyric clock as playback stands now: lyricCurrentTime, or while held what it would read. */
export const readLiveLyricTime = () => heldLyricTimeSec ?? lyricCurrentTime.get();
