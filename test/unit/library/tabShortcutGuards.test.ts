// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useGrid3DTabKeys } from '../../../src/library/suites/grid/home/useGrid3DTabKeys';
import { useLibraryTuiHomePageKeys } from '../../../src/library/suites/tui/useLibraryTuiHomeKeyboard';

// test/unit/library/tabShortcutGuards.test.ts
// Verifies Grid3D and TUI home keyboard hooks do not hijack bare Tab / Shift+Tab and cycle tabs with Alt+[ / Alt+].

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('useGrid3DTabKeys', () => {
    it('leaves bare Tab and Shift+Tab to native focus order and cycles with Alt+[ / Alt+]', () => {
        const onCycleTab = vi.fn();
        function Probe() {
            useGrid3DTabKeys({ isActive: true, onCycleTab });
            return null;
        }
        root = createRoot(document.createElement('div'));
        act(() => root!.render(React.createElement(Probe)));

        const bareTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', cancelable: true, bubbles: true });
        window.dispatchEvent(bareTab);
        expect(bareTab.defaultPrevented).toBe(false);
        expect(onCycleTab).not.toHaveBeenCalled();

        const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(shiftTab);
        expect(shiftTab.defaultPrevented).toBe(false);
        expect(onCycleTab).not.toHaveBeenCalled();

        const altRight = new KeyboardEvent('keydown', { key: '‘', code: 'BracketRight', altKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(altRight);
        expect(altRight.defaultPrevented).toBe(true);
        expect(onCycleTab).toHaveBeenCalledWith(1);

        const altLeft = new KeyboardEvent('keydown', { key: '“', code: 'BracketLeft', altKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(altLeft);
        expect(altLeft.defaultPrevented).toBe(true);
        expect(onCycleTab).toHaveBeenCalledWith(-1);
    });

    it('yields Alt+[/] to text inputs and blocking windows', () => {
        const onCycleTab = vi.fn();
        function Probe() {
            useGrid3DTabKeys({ isActive: true, onCycleTab });
            return null;
        }
        root = createRoot(document.createElement('div'));
        act(() => root!.render(React.createElement(Probe)));

        const input = document.createElement('input');
        document.body.appendChild(input);
        const inInput = new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', altKey: true, cancelable: true, bubbles: true });
        input.dispatchEvent(inInput);
        expect(onCycleTab).not.toHaveBeenCalled();

        const blocker = document.createElement('div');
        blocker.setAttribute('data-folia-keyboard-window', 'true');
        document.body.appendChild(blocker);
        const withBlocker = new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', altKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(withBlocker);
        expect(onCycleTab).not.toHaveBeenCalled();
    });
});

describe('useLibraryTuiHomePageKeys', () => {
    it('leaves bare Tab to native focus order, cycles sections with Alt+[ / Alt+], and keeps F6 for sources', () => {
        const onCycleSection = vi.fn();
        const onCycleSource = vi.fn();
        function Probe() {
            useLibraryTuiHomePageKeys({
                isActive: true,
                isPromptOpen: false,
                onCycleSection,
                onCycleSource,
            });
            return null;
        }
        root = createRoot(document.createElement('div'));
        act(() => root!.render(React.createElement(Probe)));

        const bareTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', cancelable: true, bubbles: true });
        window.dispatchEvent(bareTab);
        expect(bareTab.defaultPrevented).toBe(false);
        expect(onCycleSection).not.toHaveBeenCalled();

        const altRight = new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', altKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(altRight);
        expect(altRight.defaultPrevented).toBe(true);
        expect(onCycleSection).toHaveBeenCalledWith(1);

        const altLeft = new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', altKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(altLeft);
        expect(altLeft.defaultPrevented).toBe(true);
        expect(onCycleSection).toHaveBeenCalledWith(-1);

        const f6 = new KeyboardEvent('keydown', { key: 'F6', code: 'F6', cancelable: true, bubbles: true });
        window.dispatchEvent(f6);
        expect(f6.defaultPrevented).toBe(true);
        expect(onCycleSource).toHaveBeenCalledWith(1);
    });
});
