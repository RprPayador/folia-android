// @vitest-environment jsdom
import React, { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionConfigContext } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MotionConfigRoot } from '@/components/MotionConfigRoot';
import { MOTION_SURFACE_IDS, useMotionSettingsStore } from '@/stores/useMotionSettingsStore';

// test/unit/components/motionConfigRoot.test.ts
// Verifies that MotionConfigRoot reactively maps useMotionSettingsStore's uiMicroMotion
// resolution onto Framer Motion's MotionConfig reducedMotion prop ("always" vs "never").

const baseMotionState = {
    reducedMotionSurfaces: Object.fromEntries(
        MOTION_SURFACE_IDS.map(surface => [surface, false]),
    ) as Record<(typeof MOTION_SURFACE_IDS)[number], boolean>,
    followSystemReducedMotion: true,
    systemPrefersReducedMotion: false,
};

describe('MotionConfigRoot', () => {
    let container: HTMLDivElement;
    let root: Root;
    let observed: string | undefined;

    const Probe: React.FC = () => {
        observed = useContext(MotionConfigContext).reducedMotion;
        return null;
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        localStorage.clear();
        useMotionSettingsStore.setState({ ...baseMotionState });
        observed = undefined;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        act(() => {
            root.render(React.createElement(MotionConfigRoot, null, React.createElement(Probe)));
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        useMotionSettingsStore.setState({ ...baseMotionState });
        localStorage.clear();
    });

    it('sets reducedMotion="never" when OS reduced motion is off', () => {
        expect(observed).toBe('never');
    });

    it('reactively switches to reducedMotion="always" when OS reduced motion is enabled', () => {
        act(() => {
            useMotionSettingsStore.setState({
                followSystemReducedMotion: true,
                systemPrefersReducedMotion: true,
            });
        });
        expect(observed).toBe('always');
    });

    it('switches back to reducedMotion="never" when user opts out of following OS reduced motion', () => {
        act(() => {
            useMotionSettingsStore.setState({
                followSystemReducedMotion: true,
                systemPrefersReducedMotion: true,
            });
        });
        expect(observed).toBe('always');

        act(() => {
            useMotionSettingsStore.getState().handleToggleFollowSystemReducedMotion(false);
        });
        expect(localStorage.getItem('reduce_motion_follow_system')).toBe('false');
        expect(observed).toBe('never');
    });

    it('sets reducedMotion="always" when uiMicroMotion is individually reduced', () => {
        act(() => {
            useMotionSettingsStore.getState().handleToggleReducedMotionSurface('uiMicroMotion', true);
        });
        expect(observed).toBe('always');
    });
});
