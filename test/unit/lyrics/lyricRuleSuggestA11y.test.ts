// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { LyricFilterPreviewRow } from '@/components/modal/lyric-filter/buildLyricFilterPreviewModel';
import type { LyricRuleSuggestion } from '@/components/modal/lyric-filter/LyricRuleSuggest';

// test/unit/lyrics/lyricRuleSuggestA11y.test.ts
// 验证共享 Popover、LyricRuleSuggest 与 LyricFilterPreviewList 的 WCAG 2.2 无障碍修复：
// - Popover 支持透传 aria-labelledby 与 aria-describedby；
// - LyricRuleSuggest 的 dialog 与 radiogroup 均通过 aria-labelledby 关联到 <h4> 标题；
// - radiogroup 内仅选中项具有 tabIndex={0}，支持四向方向键循环切换选中项并同步移动 DOM 焦点；
// - LyricFilterPreviewList 无标签行的操作提示在 group-focus-visible 下与 group-hover 对等显示。

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { Popover } from '@/components/modal/settings/kit/Popover';
import LyricRuleSuggest from '@/components/modal/lyric-filter/LyricRuleSuggest';
import LyricFilterPreviewList from '@/components/modal/lyric-filter/LyricFilterPreviewList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

const mountInWindowHost = (renderContent: (anchorRef: React.RefObject<HTMLButtonElement | null>) => React.ReactNode) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    const Harness: React.FC = () => {
        const anchorRef = React.useRef<HTMLButtonElement | null>(null);
        return React.createElement(
            'div',
            { className: 'st-window' },
            React.createElement('button', { ref: anchorRef, type: 'button' }, 'Anchor'),
            renderContent(anchorRef),
        );
    };

    act(() => {
        root!.render(React.createElement(Harness));
    });
    return host;
};

describe('Popover ARIA naming forwarding', () => {
    it('forwards aria-labelledby and aria-describedby to the portal dialog root', () => {
        const host = mountInWindowHost(anchorRef => React.createElement(
            Popover,
            {
                anchorRef,
                open: true,
                onClose: vi.fn(),
                role: 'dialog',
                'aria-labelledby': 'popover-title-id',
                'aria-describedby': 'popover-desc-id',
                children: [
                    React.createElement('h4', { key: 'title', id: 'popover-title-id' }, 'Title'),
                    React.createElement('p', { key: 'desc', id: 'popover-desc-id' }, 'Description'),
                ],
            },
        ));

        const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog!.getAttribute('aria-labelledby')).toBe('popover-title-id');
        expect(dialog!.getAttribute('aria-describedby')).toBe('popover-desc-id');
    });
});

describe('LyricRuleSuggest accessibility', () => {
    const suggestions: LyricRuleSuggestion[] = [
        { id: 'rule-1', draft: { shape: 'whole', text: 'Lyrics by Foo' }, song: 1 },
        { id: 'rule-2', draft: { shape: 'starts', text: 'Lyrics by' }, song: 2 },
        { id: 'rule-3', draft: { shape: 'contains', text: 'Lyrics' }, song: 3 },
    ];

    it('links dialog and radiogroup to the visible heading and supports roving tabindex with arrow wrapping', () => {
        const onAdd = vi.fn();
        const host = mountInWindowHost(anchorRef => React.createElement(LyricRuleSuggest, {
            anchorRef,
            open: true,
            suggestions,
            stats: () => undefined,
            hasLibrary: false,
            onAdd,
            onClose: vi.fn(),
        }));

        const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
        const heading = host.querySelector<HTMLElement>('h4');
        const radiogroup = host.querySelector<HTMLElement>('[role="radiogroup"]');

        expect(dialog).not.toBeNull();
        expect(heading).not.toBeNull();
        expect(radiogroup).not.toBeNull();
        expect(heading!.id).toBeTruthy();
        expect(dialog!.getAttribute('aria-labelledby')).toBe(heading!.id);
        expect(radiogroup!.getAttribute('aria-labelledby')).toBe(heading!.id);

        const radios = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
        expect(radios()).toHaveLength(3);
        expect(radios().map(el => el.tabIndex)).toEqual([0, -1, -1]);
        expect(radios().map(el => el.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
        expect(document.activeElement).toBe(radios()[0]);

        const pressOnActive = (key: string) => {
            act(() => {
                (document.activeElement as HTMLElement).dispatchEvent(
                    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
                );
            });
        };

        // ArrowDown -> index 1
        pressOnActive('ArrowDown');
        expect(radios().map(el => el.tabIndex)).toEqual([-1, 0, -1]);
        expect(radios().map(el => el.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
        expect(document.activeElement).toBe(radios()[1]);

        // ArrowRight -> index 2
        pressOnActive('ArrowRight');
        expect(radios().map(el => el.tabIndex)).toEqual([-1, -1, 0]);
        expect(document.activeElement).toBe(radios()[2]);

        // ArrowDown wraps -> index 0
        pressOnActive('ArrowDown');
        expect(radios().map(el => el.tabIndex)).toEqual([0, -1, -1]);
        expect(document.activeElement).toBe(radios()[0]);

        // ArrowUp wraps backwards -> index 2
        pressOnActive('ArrowUp');
        expect(radios().map(el => el.tabIndex)).toEqual([-1, -1, 0]);
        expect(document.activeElement).toBe(radios()[2]);

        // ArrowLeft -> index 1
        pressOnActive('ArrowLeft');
        expect(radios().map(el => el.tabIndex)).toEqual([-1, 0, -1]);
        expect(document.activeElement).toBe(radios()[1]);
    });
});

describe('LyricFilterPreviewList focus-visible action hint parity', () => {
    it('adds group-focus-visible visibility classes to untagged preview rows', () => {
        const rows: LyricFilterPreviewRow[] = [
            {
                index: 0,
                line: { startTime: 1, endTime: 3, words: [], fullText: 'Plain lyric line' },
                removedByFilter: false,
                rule: null,
                midSong: false,
                inStaffBlock: false,
                removedByStaff: false,
                startTime: 1,
                timeMoved: false,
            },
        ];

        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        act(() => {
            root!.render(React.createElement(LyricFilterPreviewList, {
                isLoading: false,
                rows,
                staff: {
                    verdict: 'none',
                    staffIndexes: [],
                    absorbedIndexes: [],
                    memberIndexes: [],
                    blockLineCount: 0,
                    absorbedLineCount: 0,
                    windowSeconds: 0,
                    requiredSeconds: 0,
                },
                staffPolicy: 'keep',
                ruleLabel: () => 'rule',
                pickedIndex: null,
                onPickLine: vi.fn(),
            }));
        });

        const button = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
        expect(button).not.toBeNull();
        expect(button!.className).toContain('group');

        const actionTag = button!.querySelector<HTMLElement>('[aria-hidden="true"]');
        expect(actionTag).not.toBeNull();
        expect(actionTag!.className).toContain('group-hover:translate-x-0');
        expect(actionTag!.className).toContain('group-hover:opacity-100');
        expect(actionTag!.className).toContain('group-focus-visible:translate-x-0');
        expect(actionTag!.className).toContain('group-focus-visible:opacity-100');
    });
});
