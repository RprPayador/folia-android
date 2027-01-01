import { useEffect, useRef, type RefObject } from 'react';
import { useInteractionSettingsStore } from '../../../stores/useInteractionSettingsStore';
import { usePonderStore } from '../../../stores/usePonderStore';
import type { PonderTargetId } from '../../../types/ponder';
import { effectiveKeyCode, hasBlockingWindow, matchesCharacterShortcut } from '../../../utils/keyboardTargets';
import type { PonderHoldProgressRefs } from './ponderHoldProgress';
import { usePonderHold } from './usePonderHold';
import { useTextEntryFocus } from './useTextEntryFocus';

// src/components/ponder/hold/usePonderHoldToEnter.ts
// 组件级入口：悬停某个组件后长按 G。
//
// 计时、取消、吃键和进度反馈在 usePonderHold 里，和 Ctrl+G 那条页面级入口共用同一份 ——
// 两条路看起来必须完全一样。这里只说这条入口自己的事。
//
// 返回「此刻按住 G 会不会打开悬停着的那一课」，提示胶囊照它出现：胶囊不许诺一个按了没用的键。
//
// @note 长按 G 只属于非文本控件。输入框（包括命令面板搜索框）必须继续正常输入 g；
// 页面级入口由 Ctrl+G 承担，因此这里不需要再从文本输入中抢走可打印字符。

const BLOCKING_WINDOW_SELECTOR = '[data-folia-keyboard-window="true"]';

type PonderHoldRefs = PonderHoldProgressRefs & {
    hoveredElementRef: RefObject<Element | null>;
};

export const usePonderHoldToEnter = ({
    hoveredElementRef,
    wipeRef,
    labelRef,
    holdLabelRef,
    cellRef,
}: PonderHoldRefs): boolean => {
    const hoveredTargetId = usePonderStore(state => state.hoveredTargetId);
    const characterKeyShortcutMode = useInteractionSettingsStore(state => state.characterKeyShortcutMode);
    const customShortcutLetter = useInteractionSettingsStore(state => state.customShortcutLetter);
    const customShortcutCommandId = useInteractionSettingsStore(state => state.customShortcutCommandId);
    const heldTargetRef = useRef<PonderTargetId | null>(null);
    const isTyping = useTextEntryFocus();
    const isBlockedByCustomShortcut = characterKeyShortcutMode === 'require-modifier'
        && customShortcutLetter === 'g'
        && Boolean(customShortcutCommandId);
    const isShortcutAvailable = characterKeyShortcutMode !== 'disabled' && !isBlockedByCustomShortcut;

    useEffect(() => {
        if (hoveredTargetId && isShortcutAvailable) {
            // 提示一出现就把教程层那个 chunk 预热，400ms 按满时通常已经就绪。
            void import('../PonderStage');
        }
    }, [hoveredTargetId, isShortcutAvailable]);

    usePonderHold({
        enabled: Boolean(hoveredTargetId) && isShortcutAvailable,
        resetKey: `${hoveredTargetId ?? ''}:${characterKeyShortcutMode}`,
        accepts: event => {
            if (effectiveKeyCode(event) !== 'KeyG') {
                return false;
            }
            if (!matchesCharacterShortcut(event, characterKeyShortcutMode, { checkBlockingWindow: false })) {
                return false;
            }
            const insideBlocking = Boolean(hoveredElementRef.current?.closest(BLOCKING_WINDOW_SELECTOR));
            return insideBlocking || !hasBlockingWindow();
        },
        releasedBy: event => (
            effectiveKeyCode(event) === 'KeyG'
            || (characterKeyShortcutMode === 'require-modifier' && event.key === 'Alt')
        ),
        onPress: () => {
            heldTargetRef.current = hoveredTargetId;
        },
        onFull: () => {
            const heldTargetId = heldTargetRef.current;
            // 按满的这一刻再确认一次：这 400ms 里指针可能已经移开了。
            if (heldTargetId && usePonderStore.getState().hoveredTargetId === heldTargetId) {
                usePonderStore.getState().openPonder(heldTargetId);
            }
        },
        refs: { wipeRef, labelRef, holdLabelRef, cellRef },
    });

    return Boolean(hoveredTargetId) && isShortcutAvailable && !isTyping;
};

export default usePonderHoldToEnter;
