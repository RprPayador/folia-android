import { useEffect, useRef, type RefObject } from 'react';
import { useInteractionSettingsStore } from '../stores/useInteractionSettingsStore';
import { usePonderStore } from '../stores/usePonderStore';
import { effectiveKeyCode, isInteractiveActivationTarget, isTextEntryTarget, matchesCharacterShortcut } from '../utils/keyboardTargets';
import type { PonderTimelineControls } from '../components/ponder/usePonderTimeline';

// src/hooks/usePonderSessionKeys.ts
// 教程开着时的键盘：Esc 退出、←/→ 跳关键帧、[ ] 换场景（受单字符快捷键策略约束）、空格暂停。
//
// capture 阶段接管，并对不认识的裸键阻断传递到底下的应用，但放行已聚焦的交互控件（按钮、链接等）
// 的 Space / Enter 激活与文本输入目标，不阻断键盘无障碍操作。

type UsePonderSessionKeysParams = {
    isActive: boolean;
    sceneCount: number;
    controlsRef: RefObject<PonderTimelineControls | null>;
    /** 任意一次会话内按键。自动续播的读条用它取消。 */
    onAnyKey?: () => void;
};

export const usePonderSessionKeys = ({ isActive, sceneCount, controlsRef, onAnyKey }: UsePonderSessionKeysParams) => {
    // 走 ref 而不是进依赖数组：回调每次渲染都是新函数，进去会让这个监听反复解绑重绑。
    const onAnyKeyRef = useRef(onAnyKey);
    onAnyKeyRef.current = onAnyKey;

    useEffect(() => {
        if (!isActive || typeof window === 'undefined') {
            return;
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            const code = effectiveKeyCode(event);
            // 浏览器/系统级组合键放过，Tab 放过：接管键盘不等于把无障碍焦点也锁死。
            if (event.ctrlKey || event.metaKey || code === 'Tab') {
                return;
            }

            const store = usePonderStore.getState();
            const mode = useInteractionSettingsStore.getState().characterKeyShortcutMode;

            // [ / ] 换场景受单字符快捷键策略约束（在 require-modifier 模式下响应 Alt+[ / Alt+]）。
            if (code === 'BracketLeft' || code === 'BracketRight') {
                if (matchesCharacterShortcut(event, mode, { checkBlockingWindow: false })) {
                    onAnyKeyRef.current?.();
                    store.stepScene(code === 'BracketLeft' ? -1 : 1, sceneCount);
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    return;
                }
                if (event.altKey || isInteractiveActivationTarget(event.target) || isTextEntryTarget(event.target)) {
                    return;
                }
                event.stopImmediatePropagation();
                return;
            }

            if (event.altKey) {
                return;
            }

            const interactiveTarget = isInteractiveActivationTarget(event.target);
            // 焦点位于教学层内的按钮、链接等交互控件上时，放行 Space / Enter 原生激活。
            if ((code === 'Space' || code === 'Enter') && interactiveTarget) {
                onAnyKeyRef.current?.();
                return;
            }

            // 「按了键」这件事要在分发之前先报出去。自动续播的读条靠它取消，而下面
            // 认不出的键会被 stopImmediatePropagation 吃掉 —— 在外面再挂一个监听是收不到的。
            onAnyKeyRef.current?.();

            const controls = controlsRef.current;

            switch (code) {
                case 'Escape':
                    store.closePonder();
                    break;
                case 'ArrowLeft':
                    if (controls) {
                        controls.seekPrevKeyframe();
                        store.setPaused(true);
                    }
                    break;
                case 'ArrowRight':
                    if (controls) {
                        controls.seekNextKeyframe();
                        store.setPaused(true);
                    }
                    break;
                case 'Space':
                    if (controls) {
                        store.setPaused(controls.toggle());
                    }
                    break;
                default:
                    if (interactiveTarget || isTextEntryTarget(event.target)) {
                        return;
                    }
                    // 自己不认的键也要吃掉，别让它落到教程层底下的应用上。
                    // 不 preventDefault：这里没有任何要抑制的浏览器默认行为。
                    event.stopImmediatePropagation();
                    return;
            }

            event.preventDefault();
            event.stopImmediatePropagation();
        };

        window.addEventListener('keydown', handleKeyDown, { capture: true });
        return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
    }, [isActive, sceneCount, controlsRef]);
};

export default usePonderSessionKeys;
