// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
    effectiveKeyCode,
    isInteractiveActivationTarget,
    matchesCharacterShortcut,
} from '../../../src/utils/keyboardTargets';

// test/unit/utils/keyboardTargets.test.ts
// Covers interactive activation target detection, unified character-key shortcut policy matching, and Semicolon key fallback.

afterEach(() => {
    document.body.replaceChildren();
});

const makeKeyEvent = (overrides: Partial<KeyboardEvent> = {}) => ({
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    target: document.body,
    ...overrides,
});

describe('isInteractiveActivationTarget', () => {
    it('recognises native interactive elements and descendants inside them', () => {
        const button = document.createElement('button');
        const span = document.createElement('span');
        button.appendChild(span);

        const link = document.createElement('a');
        link.href = '#play';

        const summary = document.createElement('summary');

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';

        const radio = document.createElement('input');
        radio.type = 'radio';

        const submit = document.createElement('input');
        submit.type = 'submit';

        expect(isInteractiveActivationTarget(button)).toBe(true);
        expect(isInteractiveActivationTarget(span)).toBe(true);
        expect(isInteractiveActivationTarget(link)).toBe(true);
        expect(isInteractiveActivationTarget(summary)).toBe(true);
        expect(isInteractiveActivationTarget(checkbox)).toBe(true);
        expect(isInteractiveActivationTarget(radio)).toBe(true);
        expect(isInteractiveActivationTarget(submit)).toBe(true);
    });

    it('recognises ARIA interactive activation roles', () => {
        for (const role of ['button', 'link', 'tab', 'checkbox', 'switch', 'menuitem', 'radio', 'option']) {
            const el = document.createElement('div');
            el.setAttribute('role', role);
            expect(isInteractiveActivationTarget(el), `role=${role}`).toBe(true);
        }
    });

    it('returns false for non-interactive elements, text inputs, anchor without href, and null', () => {
        const div = document.createElement('div');
        const textInput = document.createElement('input');
        textInput.type = 'text';
        const bareAnchor = document.createElement('a');

        expect(isInteractiveActivationTarget(null)).toBe(false);
        expect(isInteractiveActivationTarget(document.body)).toBe(false);
        expect(isInteractiveActivationTarget(div)).toBe(false);
        expect(isInteractiveActivationTarget(textInput)).toBe(false);
        expect(isInteractiveActivationTarget(bareAnchor)).toBe(false);
    });
});

describe('matchesCharacterShortcut', () => {
    it('enforces enabled, require-modifier, and disabled policies', () => {
        const bare = makeKeyEvent();
        const withAlt = makeKeyEvent({ altKey: true });
        const withCtrl = makeKeyEvent({ ctrlKey: true });
        const withMeta = makeKeyEvent({ metaKey: true });
        const withShift = makeKeyEvent({ shiftKey: true });
        const withAltShift = makeKeyEvent({ altKey: true, shiftKey: true });

        expect(matchesCharacterShortcut(bare, 'enabled')).toBe(true);
        expect(matchesCharacterShortcut(withAlt, 'enabled')).toBe(false);
        expect(matchesCharacterShortcut(withCtrl, 'enabled')).toBe(false);
        expect(matchesCharacterShortcut(withMeta, 'enabled')).toBe(false);
        expect(matchesCharacterShortcut(withShift, 'enabled')).toBe(false);
        expect(matchesCharacterShortcut(withShift, 'enabled', { allowShift: true })).toBe(true);

        expect(matchesCharacterShortcut(bare, 'require-modifier')).toBe(false);
        expect(matchesCharacterShortcut(withAlt, 'require-modifier')).toBe(true);
        expect(matchesCharacterShortcut(makeKeyEvent({ altKey: true, ctrlKey: true }), 'require-modifier')).toBe(false);
        expect(matchesCharacterShortcut(makeKeyEvent({ altKey: true, metaKey: true }), 'require-modifier')).toBe(false);
        expect(matchesCharacterShortcut(withAltShift, 'require-modifier')).toBe(false);
        expect(matchesCharacterShortcut(withAltShift, 'require-modifier', { allowShift: true })).toBe(true);

        expect(matchesCharacterShortcut(bare, 'disabled')).toBe(false);
        expect(matchesCharacterShortcut(withAlt, 'disabled')).toBe(false);
    });

    it('rejects IME composition, text entry targets, and blocking windows', () => {
        const input = document.createElement('input');
        document.body.appendChild(input);

        expect(matchesCharacterShortcut(makeKeyEvent({ isComposing: true }), 'enabled')).toBe(false);
        expect(matchesCharacterShortcut(makeKeyEvent({ target: input }), 'enabled')).toBe(false);
        expect(matchesCharacterShortcut(makeKeyEvent({ altKey: true, target: input }), 'require-modifier')).toBe(false);

        const blocker = document.createElement('div');
        blocker.setAttribute('data-folia-keyboard-window', 'true');
        document.body.appendChild(blocker);

        expect(matchesCharacterShortcut(makeKeyEvent(), 'enabled')).toBe(false);
        expect(matchesCharacterShortcut(makeKeyEvent(), 'enabled', { checkBlockingWindow: false })).toBe(true);
    });
});

describe('effectiveKeyCode colon fallback', () => {
    it('maps injected : and ; keys without code to Semicolon', () => {
        expect(effectiveKeyCode(new KeyboardEvent('keydown', { key: ':', code: '' }))).toBe('Semicolon');
        expect(effectiveKeyCode(new KeyboardEvent('keydown', { key: ';', code: '' }))).toBe('Semicolon');
    });
});
