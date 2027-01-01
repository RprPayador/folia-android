// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useExclusiveKeyLayer, type ExclusiveKeyHandler } from '../../../src/hooks/useExclusiveKeyLayer';

// test/unit/hooks/useExclusiveKeyLayer.test.ts
// Deterministic jsdom tests for capture-phase key interception in src/hooks/useExclusiveKeyLayer.ts.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type LayerHarnessProps = {
    isActive: boolean;
    onKey: ExclusiveKeyHandler;
    passThroughEscape?: boolean;
};

const LayerHarness: React.FC<LayerHarnessProps> = ({ isActive, onKey, passThroughEscape }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    useExclusiveKeyLayer({ isActive, containerRef, onKey, passThroughEscape });

    return React.createElement(
        'div',
        null,
        React.createElement(
            'div',
            { ref: containerRef, id: 'exclusive-layer' },
            React.createElement('button', { type: 'button', id: 'own-button' }, 'Own Button'),
            React.createElement('div', { id: 'own-content', tabIndex: 0 }, 'Content'),
        ),
        React.createElement('button', { type: 'button', id: 'outside-button' }, 'Outside Button'),
    );
};

describe('useExclusiveKeyLayer', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('does not attach capture listener when isActive is false', async () => {
        const onKey = vi.fn(() => true);
        const childListener = vi.fn();

        await act(async () => {
            root.render(React.createElement(LayerHarness, { isActive: false, onKey }));
        });

        const ownContent = document.getElementById('own-content');
        ownContent?.addEventListener('keydown', childListener);

        const event = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
        ownContent?.dispatchEvent(event);

        expect(onKey).not.toHaveBeenCalled();
        expect(childListener).toHaveBeenCalledTimes(1);
        expect(event.defaultPrevented).toBe(false);
    });

    it('passes through Ctrl/Alt/Meta combos, Tab, and isComposing events without stopping propagation', async () => {
        const onKey = vi.fn(() => true);
        const childListener = vi.fn();

        await act(async () => {
            root.render(React.createElement(LayerHarness, { isActive: true, onKey }));
        });

        const ownContent = document.getElementById('own-content');
        ownContent?.addEventListener('keydown', childListener);

        const passThroughEvents = [
            new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'f', altKey: true, bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'r', metaKey: true, bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'a', isComposing: true, bubbles: true, cancelable: true }),
        ];

        for (const event of passThroughEvents) {
            ownContent?.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(false);
        }

        expect(onKey).not.toHaveBeenCalled();
        expect(childListener).toHaveBeenCalledTimes(passThroughEvents.length);
    });

    it('stops propagation of plain keys in capture phase and prevents default for handled or printable keys', async () => {
        const onKey = vi.fn((key: string) => key === 'Escape');
        const childListener = vi.fn();

        await act(async () => {
            root.render(React.createElement(LayerHarness, { isActive: true, onKey }));
        });

        const ownContent = document.getElementById('own-content');
        ownContent?.addEventListener('keydown', childListener);

        // Printable single-character key: stopped and defaultPrevented even if onKey returns false.
        const printable = new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true });
        ownContent?.dispatchEvent(printable);
        expect(childListener).not.toHaveBeenCalled();
        expect(onKey).toHaveBeenCalledWith('x', printable);
        expect(printable.defaultPrevented).toBe(true);

        // Handled non-printable key (Escape -> onKey returns true): stopped and defaultPrevented.
        const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        ownContent?.dispatchEvent(escapeEvent);
        expect(childListener).not.toHaveBeenCalled();
        expect(onKey).toHaveBeenCalledWith('Escape', escapeEvent);
        expect(escapeEvent.defaultPrevented).toBe(true);

        // Unhandled non-printable key (ArrowDown -> onKey returns false): stopped, but not defaultPrevented.
        const arrowEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
        ownContent?.dispatchEvent(arrowEvent);
        expect(childListener).not.toHaveBeenCalled();
        expect(onKey).toHaveBeenCalledWith('ArrowDown', arrowEvent);
        expect(arrowEvent.defaultPrevented).toBe(false);
    });

    it('preserves native Enter and Space activation on own buttons inside container, but intercepts outside buttons', async () => {
        const onKey = vi.fn(() => true);

        await act(async () => {
            root.render(React.createElement(LayerHarness, { isActive: true, onKey }));
        });

        const ownButton = document.getElementById('own-button');
        const outsideButton = document.getElementById('outside-button');

        const ownEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        const ownSpace = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
        ownButton?.dispatchEvent(ownEnter);
        ownButton?.dispatchEvent(ownSpace);
        expect(onKey).not.toHaveBeenCalled();
        expect(ownEnter.defaultPrevented).toBe(false);
        expect(ownSpace.defaultPrevented).toBe(false);

        const outsideEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        outsideButton?.dispatchEvent(outsideEnter);
        expect(onKey).toHaveBeenCalledTimes(1);
        expect(onKey).toHaveBeenCalledWith('Enter', outsideEnter);
        expect(outsideEnter.defaultPrevented).toBe(true);
    });

    it('blocks repeated Enter and Escape keydowns with preventDefault without calling onKey', async () => {
        const onKey = vi.fn(() => true);

        await act(async () => {
            root.render(React.createElement(LayerHarness, { isActive: true, onKey }));
        });

        const ownContent = document.getElementById('own-content');
        const repeatEnter = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
        const repeatEscape = new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true });

        ownContent?.dispatchEvent(repeatEnter);
        ownContent?.dispatchEvent(repeatEscape);

        expect(onKey).not.toHaveBeenCalled();
        expect(repeatEnter.defaultPrevented).toBe(true);
        expect(repeatEscape.defaultPrevented).toBe(true);
    });

    it('lets Escape propagate when passThroughEscape is enabled', async () => {
        const onKey = vi.fn(() => true);
        const childListener = vi.fn();

        await act(async () => {
            root.render(React.createElement(LayerHarness, { isActive: true, onKey, passThroughEscape: true }));
        });

        const ownContent = document.getElementById('own-content');
        ownContent?.addEventListener('keydown', childListener);

        const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        ownContent?.dispatchEvent(escapeEvent);

        expect(onKey).not.toHaveBeenCalled();
        expect(childListener).toHaveBeenCalledTimes(1);
        expect(escapeEvent.defaultPrevented).toBe(false);
    });
});
