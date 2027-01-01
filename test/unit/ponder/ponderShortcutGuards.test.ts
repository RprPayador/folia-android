// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePonderSessionKeys } from '@/hooks/usePonderSessionKeys';
import { usePonderHoldToEnter } from '@/components/ponder/hold/usePonderHoldToEnter';
import { useInteractionSettingsStore } from '@/stores/useInteractionSettingsStore';
import { usePonderStore } from '@/stores/usePonderStore';
import type { PonderTimelineControls } from '@/components/ponder/usePonderTimeline';

// test/unit/ponder/ponderShortcutGuards.test.ts
// Verifies usePonderSessionKeys, usePonderHoldToEnter, and characterKeyShortcutMode persistence in useInteractionSettingsStore.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('usePonderSessionKeys keyboard guards', () => {
    let container: HTMLDivElement;
    let root: Root;

    const SessionHarness = ({
        controls,
        onAnyKey,
    }: {
        controls: PonderTimelineControls;
        onAnyKey: () => void;
    }) => {
        const controlsRef = React.useRef<PonderTimelineControls | null>(controls);
        usePonderSessionKeys({
            isActive: true,
            sceneCount: 3,
            controlsRef,
            onAnyKey,
        });
        return React.createElement('button', { type: 'button', id: 'ponder-btn' }, 'Next');
    };

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'enabled',
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
        usePonderStore.setState({
            session: { targetId: 'player-bar', sceneIndex: 0 },
            isPaused: false,
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        usePonderStore.setState({
            session: null,
            isPaused: false,
        });
        vi.clearAllMocks();
    });

    it('lets Space and Enter activate focused buttons inside the tutorial layer without toggling timeline pause', () => {
        const toggle = vi.fn(() => true);
        const onAnyKey = vi.fn();
        const controls: PonderTimelineControls = {
            toggle,
            seekPrevKeyframe: vi.fn(),
            seekNextKeyframe: vi.fn(),
            restart: vi.fn(),
            isCompleted: () => false,
            seekToTick: vi.fn(),
        };

        act(() => {
            root.render(React.createElement(SessionHarness, { controls, onAnyKey }));
        });

        const btn = document.getElementById('ponder-btn') as HTMLButtonElement;
        btn.focus();

        const btnSpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
        btn.dispatchEvent(btnSpace);
        expect(btnSpace.defaultPrevented).toBe(false);
        expect(toggle).not.toHaveBeenCalled();

        const btnEnter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
        btn.dispatchEvent(btnEnter);
        expect(btnEnter.defaultPrevented).toBe(false);
        expect(toggle).not.toHaveBeenCalled();

        // Space on body still toggles timeline
        const bodySpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
        document.body.dispatchEvent(bodySpace);
        expect(bodySpace.defaultPrevented).toBe(true);
        expect(toggle).toHaveBeenCalledTimes(1);
    });

    it('routes [ and ] scene stepping through characterKeyShortcutMode', () => {
        const controls: PonderTimelineControls = {
            toggle: vi.fn(() => true),
            seekPrevKeyframe: vi.fn(),
            seekNextKeyframe: vi.fn(),
            restart: vi.fn(),
            isCompleted: () => false,
            seekToTick: vi.fn(),
        };

        act(() => {
            root.render(React.createElement(SessionHarness, { controls, onAnyKey: vi.fn() }));
        });

        // enabled: bare ] advances scene
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', bubbles: true, cancelable: true }));
        expect(usePonderStore.getState().session?.sceneIndex).toBe(1);

        // require-modifier: bare ] ignored, Alt+] advances
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'require-modifier' });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', bubbles: true, cancelable: true }));
        expect(usePonderStore.getState().session?.sceneIndex).toBe(1);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', altKey: true, bubbles: true, cancelable: true }));
        expect(usePonderStore.getState().session?.sceneIndex).toBe(2);

        // disabled: neither bare nor Alt advances
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'disabled' });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', bubbles: true, cancelable: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', altKey: true, bubbles: true, cancelable: true }));
        expect(usePonderStore.getState().session?.sceneIndex).toBe(2);
    });
});

describe('usePonderHoldToEnter and store persistence', () => {
    let container: HTMLDivElement;
    let root: Root;
    let visible = false;

    const HoldHarness = () => {
        const hoveredElementRef = React.useRef<Element | null>(document.body);
        const wipeRef = React.useRef<HTMLSpanElement | null>(null);
        const labelRef = React.useRef<HTMLSpanElement | null>(null);
        const holdLabelRef = React.useRef<HTMLSpanElement | null>(null);
        const cellRef = React.useRef<HTMLSpanElement | null>(null);

        visible = usePonderHoldToEnter({
            hoveredElementRef,
            wipeRef,
            labelRef,
            holdLabelRef,
            cellRef,
        });
        return React.createElement('div', { 'data-visible': String(visible) });
    };

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        visible = false;
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'enabled',
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
        usePonderStore.setState({
            hoveredTargetId: 'player-bar',
            session: null,
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        usePonderStore.setState({
            hoveredTargetId: null,
            session: null,
        });
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'enabled',
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
    });

    it('hides cursor hold hint in disabled mode and when Alt+G is claimed by customShortcutLetter', () => {
        act(() => {
            root.render(React.createElement(HoldHarness));
        });
        expect(visible).toBe(true);

        act(() => {
            useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'require-modifier' });
        });
        expect(visible).toBe(true);

        act(() => {
            useInteractionSettingsStore.setState({
                characterKeyShortcutMode: 'require-modifier',
                customShortcutLetter: 'g',
                customShortcutCommandId: 'playback-mute',
            });
        });
        expect(visible).toBe(false);

        act(() => {
            useInteractionSettingsStore.setState({
                characterKeyShortcutMode: 'disabled',
                customShortcutLetter: null,
                customShortcutCommandId: null,
            });
        });
        expect(visible).toBe(false);
    });

    it('persists characterKeyShortcutMode in localStorage via setCharacterKeyShortcutMode', () => {
        useInteractionSettingsStore.getState().setCharacterKeyShortcutMode('require-modifier');
        expect(useInteractionSettingsStore.getState().characterKeyShortcutMode).toBe('require-modifier');
        expect(window.localStorage.getItem('character_key_shortcut_mode')).toBe('require-modifier');

        useInteractionSettingsStore.getState().setCharacterKeyShortcutMode('disabled');
        expect(useInteractionSettingsStore.getState().characterKeyShortcutMode).toBe('disabled');
        expect(window.localStorage.getItem('character_key_shortcut_mode')).toBe('disabled');

        useInteractionSettingsStore.getState().setCharacterKeyShortcutMode('enabled');
        expect(window.localStorage.getItem('character_key_shortcut_mode')).toBe('enabled');
    });
});
