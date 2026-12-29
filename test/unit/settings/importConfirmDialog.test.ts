// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/ThemedDialog', () => ({
    default: ({
        isOpen,
        title,
        description,
        footer,
        children,
    }: {
        isOpen: boolean;
        title?: React.ReactNode;
        description?: React.ReactNode;
        footer?: React.ReactNode;
        children?: React.ReactNode;
    }) => (isOpen
        ? React.createElement(
            'div',
            { role: 'dialog' },
            React.createElement('div', { 'data-dialog-title': '' }, title),
            description ? React.createElement('div', { 'data-dialog-desc': '' }, description) : null,
            children,
            React.createElement('div', { 'data-dialog-footer': '' }, footer),
        )
        : null),
}));

vi.mock('@/components/shared/Sheet', () => ({
    SheetButton: ({
        children,
        onClick,
        disabled,
        variant,
    }: {
        children?: React.ReactNode;
        onClick?: () => void;
        disabled?: boolean;
        variant?: string;
    }) => React.createElement('button', {
        type: 'button',
        onClick,
        disabled,
        'data-variant': variant ?? 'secondary',
    }, children),
}));

import i18n from '@/i18n/config';
import ImportConfirmDialog from '@/components/modal/settings/ImportConfirmDialog';
import type { ImportPlan } from '@/utils/appearanceImportPlan';

// test/unit/settings/importConfirmDialog.test.ts
// 验证外观配置导入确认弹窗的默认勾选、未变更区块折叠策略、withLinks 双向联动、
// 分组复选框三态切换与空分组隐藏、causedBy 派生副作用告警及确认按钮禁用边界。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('ImportConfirmDialog', () => {
    let container: HTMLDivElement;
    let root: Root;

    const renderDialog = (props: {
        isOpen?: boolean;
        plan: ImportPlan | null;
        isDaylight?: boolean;
        onCancel?: ReturnType<typeof vi.fn<() => void>>;
        onConfirm?: ReturnType<typeof vi.fn<(keys: string[]) => void>>;
    }) => {
        const onCancel = props.onCancel ?? vi.fn<() => void>();
        const onConfirm = props.onConfirm ?? vi.fn<(keys: string[]) => void>();
        act(() => {
            root.render(React.createElement(ImportConfirmDialog, {
                isOpen: props.isOpen ?? true,
                plan: props.plan,
                isDaylight: props.isDaylight ?? false,
                onCancel,
                onConfirm,
            }));
        });
        return { onCancel, onConfirm };
    };

    const checkboxNamed = (label: string): HTMLButtonElement => {
        const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]'))
            .find(el => el.getAttribute('aria-label') === label);
        if (!found) {
            throw new Error(`checkbox "${label}" not found`);
        }
        return found;
    };

    const buttonNamed = (text: string): HTMLButtonElement => {
        const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
            .find(el => el.textContent === text);
        if (!found) {
            throw new Error(`button "${text}" not found`);
        }
        return found;
    };

    const click = (el: Element) => {
        act(() => {
            el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('selects all non-derived changes by default and collapses unchanged section only when changes exist', () => {
        const planWithChanges: ImportPlan = {
            groups: ['visualizer'],
            changes: [
                { group: 'visualizer', key: 'visualizerOpacity', from: 0.5, to: 0.9 },
                { group: 'visualizer', key: 'smartBeat', from: false, to: true },
            ],
            unchanged: [
                { group: 'background', key: 'backgroundOpacity', from: 0.8, to: 0.8 },
            ],
        };

        const { onConfirm } = renderDialog({ plan: planWithChanges });

        expect(checkboxNamed(i18n.t('options.visualizerOpacity')).getAttribute('aria-checked')).toBe('true');
        expect(checkboxNamed(i18n.t('options.smartBeat')).getAttribute('aria-checked')).toBe('true');
        // Unchanged section starts collapsed when there are changes
        expect(container.textContent).not.toContain(i18n.t('options.backgroundOpacity'));

        click(buttonNamed(i18n.t('options.importApplySelected')));
        expect(onConfirm).toHaveBeenCalledWith(['visualizerOpacity', 'smartBeat']);

        // When there are zero changes, unchanged section is expanded by default
        const emptyPlan: ImportPlan = {
            groups: [],
            changes: [],
            unchanged: [
                { group: 'background', key: 'backgroundOpacity', from: 0.8, to: 0.8 },
            ],
        };
        renderDialog({ plan: emptyPlan });
        expect(container.textContent).toContain(i18n.t('options.importNothingToChange'));
        expect(container.textContent).toContain(i18n.t('options.backgroundOpacity'));
    });

    it('recursively synchronizes dependent and forced keys via withLinks in both directions', () => {
        const plan: ImportPlan = {
            groups: ['visualizer'],
            changes: [
                { group: 'visualizer', key: 'visualizerMode', from: 'classic', to: 'monet', forces: ['visualizerOpacity'] },
                { group: 'visualizer', key: 'visualizerOpacity', from: 0.5, to: 0.8, forces: ['smartBeat'] },
                { group: 'visualizer', key: 'smartBeat', from: false, to: true },
            ],
            unchanged: [],
        };

        const { onConfirm } = renderDialog({ plan });

        const modeBox = checkboxNamed(i18n.t('options.visualizerMode'));
        const opacityBox = checkboxNamed(i18n.t('options.visualizerOpacity'));
        const beatBox = checkboxNamed(i18n.t('options.smartBeat'));

        // Unchecking a forced leaf (smartBeat) cascades upward to uncheck visualizerOpacity and visualizerMode
        click(beatBox);
        expect(beatBox.getAttribute('aria-checked')).toBe('false');
        expect(opacityBox.getAttribute('aria-checked')).toBe('false');
        expect(modeBox.getAttribute('aria-checked')).toBe('false');

        // Re-checking visualizerMode recursively pulls in visualizerOpacity and smartBeat
        click(modeBox);
        expect(modeBox.getAttribute('aria-checked')).toBe('true');
        expect(opacityBox.getAttribute('aria-checked')).toBe('true');
        expect(beatBox.getAttribute('aria-checked')).toBe('true');

        click(buttonNamed(i18n.t('options.importApplySelected')));
        const submitted = onConfirm.mock.calls[0]?.[0] as string[];
        expect(new Set(submitted)).toEqual(new Set(['visualizerMode', 'visualizerOpacity', 'smartBeat']));
    });

    it('handles group checkbox tri-state (on/partial/off), batch toggling, and hides empty derived-only groups', () => {
        const plan: ImportPlan = {
            groups: ['visualizer', 'songTheme'],
            changes: [
                { group: 'visualizer', key: 'visualizerOpacity', from: 0.4, to: 0.9 },
                { group: 'visualizer', key: 'smartBeat', from: false, to: true },
                {
                    group: 'songTheme',
                    key: 'isCustomThemePreferred',
                    from: true,
                    to: false,
                    derived: true,
                    causedBy: ['visualizerOpacity'],
                },
            ],
            unchanged: [],
        };

        renderDialog({ plan });

        const groupBox = checkboxNamed(i18n.t('options.importGroupVisualizer'));
        const opacityBox = checkboxNamed(i18n.t('options.visualizerOpacity'));
        const beatBox = checkboxNamed(i18n.t('options.smartBeat'));

        expect(groupBox.getAttribute('aria-checked')).toBe('true');
        expect(container.textContent).toContain(i18n.t('options.importGroupSongTheme'));
        expect(container.textContent).toContain(i18n.t('options.importDerivedUnpin'));

        // Uncheck one item -> group becomes partial ('mixed') and derived-only songTheme card disappears
        click(opacityBox);
        expect(groupBox.getAttribute('aria-checked')).toBe('mixed');
        expect(container.textContent).not.toContain(i18n.t('options.importGroupSongTheme'));
        expect(container.textContent).not.toContain(i18n.t('options.importDerivedUnpin'));

        // Clicking group box in partial state checks all items in the group
        click(groupBox);
        expect(groupBox.getAttribute('aria-checked')).toBe('true');
        expect(opacityBox.getAttribute('aria-checked')).toBe('true');
        expect(beatBox.getAttribute('aria-checked')).toBe('true');
        expect(container.textContent).toContain(i18n.t('options.importGroupSongTheme'));

        // Clicking group box in 'on' state unchecks all items in the group -> 'false'
        click(groupBox);
        expect(groupBox.getAttribute('aria-checked')).toBe('false');
        expect(opacityBox.getAttribute('aria-checked')).toBe('false');
        expect(beatBox.getAttribute('aria-checked')).toBe('false');
        expect(container.textContent).not.toContain(i18n.t('options.importGroupSongTheme'));
    });

    it('toggles derived warnings and listMerged / fontUnavailable notices with triggering row selection', () => {
        const plan: ImportPlan = {
            groups: ['fonts', 'background'],
            changes: [
                {
                    group: 'fonts',
                    key: 'lyricsCustomFontFamily',
                    from: '',
                    to: 'MissingCustomFont',
                    note: 'fontUnavailable',
                },
                {
                    group: 'fonts',
                    key: 'uploadedLyricsFont',
                    from: 'custom.woff2',
                    to: null,
                    derived: true,
                    causedBy: ['lyricsCustomFontFamily'],
                },
                {
                    group: 'background',
                    key: 'urlBackgroundList',
                    from: [],
                    to: [{ id: 'bg1', url: 'https://example.com/bg.jpg' }],
                    note: 'listMerged',
                },
            ],
            unchanged: [],
        };

        renderDialog({ plan });

        expect(container.textContent).toContain(i18n.t('options.importDerivedUploadedFont'));
        expect(container.textContent).toContain(i18n.t('options.importFontUnavailable'));
        expect(container.textContent).toContain(i18n.t('options.importListMerged'));

        // Uncheck font row -> hides both uploadedLyricsFont derived warning and fontUnavailable info
        click(checkboxNamed(i18n.t('options.customFont')));
        expect(container.textContent).not.toContain(i18n.t('options.importDerivedUploadedFont'));
        expect(container.textContent).not.toContain(i18n.t('options.importFontUnavailable'));
        expect(container.textContent).toContain(i18n.t('options.importListMerged'));

        // Uncheck urlBackgroundList -> hides listMerged info
        click(checkboxNamed(i18n.t('options.importFieldUrlBackgroundList')));
        expect(container.textContent).not.toContain(i18n.t('options.importListMerged'));
    });

    it('enforces confirm button disabled boundary and wires confirm / cancel callbacks', () => {
        const selectablePlan: ImportPlan = {
            groups: ['visualizer'],
            changes: [
                { group: 'visualizer', key: 'smartBeat', from: false, to: true },
            ],
            unchanged: [],
        };

        const { onCancel, onConfirm } = renderDialog({ plan: selectablePlan });
        const confirmBtn = buttonNamed(i18n.t('options.importApplySelected'));
        const cancelBtn = buttonNamed(i18n.t('status.cancel'));

        expect(confirmBtn.disabled).toBe(false);

        // Deselecting all selectable keys disables confirm
        click(checkboxNamed(i18n.t('options.smartBeat')));
        expect(confirmBtn.disabled).toBe(true);

        // Cancel button still invokes onCancel
        click(cancelBtn);
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(onConfirm).not.toHaveBeenCalled();

        // Derived-only plan keeps confirm enabled and invokes onConfirm([])
        const derivedOnlyPlan: ImportPlan = {
            groups: ['songTheme'],
            changes: [
                { group: 'songTheme', key: 'isCustomThemePreferred', from: true, to: false, derived: true },
            ],
            unchanged: [],
        };
        const derivedCallbacks = renderDialog({ plan: derivedOnlyPlan });
        const derivedConfirm = buttonNamed(i18n.t('options.importApplySelected'));
        expect(derivedConfirm.disabled).toBe(false);
        click(derivedConfirm);
        expect(derivedCallbacks.onConfirm).toHaveBeenCalledWith([]);

        // Zero-change plan also keeps confirm enabled
        const emptyPlan: ImportPlan = { groups: [], changes: [], unchanged: [] };
        const emptyCallbacks = renderDialog({ plan: emptyPlan });
        const emptyConfirm = buttonNamed(i18n.t('options.importApplySelected'));
        expect(emptyConfirm.disabled).toBe(false);
        click(emptyConfirm);
        expect(emptyCallbacks.onConfirm).toHaveBeenCalledWith([]);
    });
});
