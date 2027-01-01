// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCycledPanelTab, usePlayerPanelTabShortcut } from '../../../src/hooks/usePlayerPanelTabShortcut';

// test/unit/player-panel/panelTabShortcut.test.ts
// Covers forward, reverse, wraparound, stale-tab recovery, and Alt+[/] shortcut behavior without intercepting bare Tab.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tabs = ['cover', 'controls', 'queue', 'account'] as const;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('player panel tab shortcut', () => {
    it('cycles forward and wraps to the first tab', () => {
        expect(resolveCycledPanelTab('controls', [...tabs], 1)).toBe('queue');
        expect(resolveCycledPanelTab('account', [...tabs], 1)).toBe('cover');
    });

    it('cycles backward and wraps to the last tab', () => {
        expect(resolveCycledPanelTab('queue', [...tabs], -1)).toBe('controls');
        expect(resolveCycledPanelTab('cover', [...tabs], -1)).toBe('account');
    });

    it('recovers when a source-specific current tab is no longer available', () => {
        expect(resolveCycledPanelTab('local', [...tabs], 1)).toBe('cover');
        expect(resolveCycledPanelTab('local', [...tabs], -1)).toBe('account');
    });

    it('returns null when there are no available tabs', () => {
        expect(resolveCycledPanelTab('cover', [], 1)).toBeNull();
    });

    it('does not intercept bare Tab or Shift+Tab, and cycles tabs with Alt+[ / Alt+]', () => {
        const onTabChange = vi.fn();
        function Probe() {
            usePlayerPanelTabShortcut({
                isOpen: true,
                currentTab: 'controls',
                availableTabs: [...tabs],
                onTabChange,
            });
            return null;
        }
        root = createRoot(document.createElement('div'));
        act(() => root!.render(React.createElement(Probe)));

        const bareTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', cancelable: true, bubbles: true });
        window.dispatchEvent(bareTab);
        expect(bareTab.defaultPrevented).toBe(false);
        expect(onTabChange).not.toHaveBeenCalled();

        const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(shiftTab);
        expect(shiftTab.defaultPrevented).toBe(false);
        expect(onTabChange).not.toHaveBeenCalled();

        const altNext = new KeyboardEvent('keydown', { key: '‘', code: 'BracketRight', altKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(altNext);
        expect(altNext.defaultPrevented).toBe(true);
        expect(onTabChange).toHaveBeenCalledWith('queue');

        const altPrev = new KeyboardEvent('keydown', { key: '“', code: 'BracketLeft', altKey: true, cancelable: true, bubbles: true });
        window.dispatchEvent(altPrev);
        expect(altPrev.defaultPrevented).toBe(true);
        expect(onTabChange).toHaveBeenCalledWith('cover');
    });
});
