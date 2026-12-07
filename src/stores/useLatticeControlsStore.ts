import { create } from 'zustand';

// src/stores/useLatticeControlsStore.ts
// The mounted wall publishes the visibility of its current-song chrome.
type LatticeControlsState = {
    isCurrentSongPosterVisible: boolean;
    setCurrentSongPosterVisible: (visible: boolean) => void;
};

export const useLatticeControlsStore = create<LatticeControlsState>(set => ({
    isCurrentSongPosterVisible: true,
    setCurrentSongPosterVisible: visible => set(state => (
        state.isCurrentSongPosterVisible === visible
            ? state
            : { isCurrentSongPosterVisible: visible }
    )),
}));

export const setLatticeCurrentSongPosterVisible = (visible: boolean) => (
    useLatticeControlsStore.getState().setCurrentSongPosterVisible(visible)
);

// Non-reactive motion flag (zero React re-renders) so Android's PixiJS WebGL lyric canvas pauses
// GPU draw/swapbuffer flushes while the user actively drags, pinches, or coasts across Lattice.
let latticeWallScrolling = false;
const latticeWallScrollListeners = new Set<(scrolling: boolean) => void>();

/** Returns whether Lattice is currently dragging, pinching, or inertia-coasting. */
export const isLatticeWallScrolling = (): boolean => latticeWallScrolling;

/** Updates the active wall-scroll flag and notifies imperative WebGL/runtime listeners. */
export const setLatticeWallScrolling = (scrolling: boolean): void => {
    if (latticeWallScrolling === scrolling) return;
    latticeWallScrolling = scrolling;
    for (const listener of latticeWallScrollListeners) listener(scrolling);
};

/** Subscribes an imperative listener to Lattice scroll motion changes; returns unsubscribe fn. */
export const subscribeLatticeWallScrolling = (listener: (scrolling: boolean) => void): (() => void) => {
    latticeWallScrollListeners.add(listener);
    return () => {
        latticeWallScrollListeners.delete(listener);
    };
};
