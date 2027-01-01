import React, { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type { SongResult, Theme } from '../../types';
import { selectDisplaySong, usePlaybackStore } from '../../stores/usePlaybackStore';
import { getPlaybackSongKey, isStagePlaybackSong } from '../../utils/appPlaybackGuards';
import { isAndroidRuntime } from '../../platform/runtime';
import { useAndroidBackDismiss } from '../../hooks/useAndroidBackDismiss';
import { useDialogA11y } from '../shared/useDialogA11y';
import { useSafeAreaBottomPx } from '../android/androidVirtualLayout';
import { useSettingsKitTheme } from '../modal/settings/kit/kitTheme';
import { formatNoteAt, timelineMarks } from './songNotesModel';
import { writeSongComment } from './songNoteActions';
import { useSongNote } from './useSongNotesStore';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { capsuleGlassClass, capsuleGlassStyle, capsulePortalInk } from '../floating-player/capsuleGlass';
import { closeSongNotePin, useSongNotePinStore } from './songNotePin';
import './songNotes.css';

// src/components/song-notes/SongNoteProgress.tsx
// 播放条上的歌曲评论（计划 plan/music-notes-integration-plan.md「播放条」）：
// - 小点（SongNoteMarks）：正在播的这首里挂着时刻的评论，画成进度条下方的一排小点，桌面悬停出小纸条、点一下跳过去；
//   Android 端扩大透明触控热区并改为两段式：首次轻触弹出带「跳转」按钮的预览气泡（不改变进度），二次轻触或点跳转才 seek。
//   位置只随歌长和评论变（useMemo），不随播放进度重算（frontend-runtime-guardrails）。
// - 「记下这个时刻」的小框（SongNotePinHost）：按钮不在进度条上，是胶囊右侧可自定义槽位里的一个动作（songNotePin.ts）；
//   桌面端钉在按钮上方，Enter 保存 / Esc 只留刻痕 / 失焦取消；Android 端改为贴合 visualViewport 与安全区的底部输入抽屉，
//   提供显式「保存」「只留刻痕」与「不记了」触控按钮，收起键盘不丢草稿并接入 Android 返回栈。
//   框挂在 App 上、全局一份，胶囊、电台墙的槽位都用它。
// 模组的 progressLayers 也挂在 ProgressBar 上；刻痕是本体直接画的，不走 mod registry。

const ANDROID_PIN_DRAWER_BOTTOM_GAP_PX = 12;
const DESKTOP_TIP_CLOSE_GRACE_MS = 160;

/** 为挂到 document.body 的 Android 浮层透传当前生效主题变量；缺少主题上下文时按明暗模式隔离默认底色与墨色。 */
const buildAndroidPortalThemeVars = (theme: Theme | undefined, isDaylight: boolean): CSSProperties => {
    if (!theme) {
        return {
            '--bg-color': isDaylight ? '#f5f5f4' : '#070707',
            '--text-primary': capsulePortalInk(isDaylight),
        } as CSSProperties;
    }
    const vars: Record<string, string> = {};
    if (theme.backgroundColor) vars['--bg-color'] = theme.backgroundColor;
    if (theme.primaryColor) vars['--text-primary'] = theme.primaryColor;
    if (theme.secondaryColor) vars['--text-secondary'] = theme.secondaryColor;
    if (theme.accentColor) vars['--text-accent'] = theme.accentColor;
    return vars as CSSProperties;
};

/** 为桌面端挂到 document.body 的浮层在存在主题上下文时透传主题变量。 */
const buildDesktopPortalThemeVars = (theme: Theme | undefined): CSSProperties => {
    if (!theme) return {};
    const vars: Record<string, string> = {};
    if (theme.backgroundColor) vars['--bg-color'] = theme.backgroundColor;
    if (theme.primaryColor) vars['--text-primary'] = theme.primaryColor;
    if (theme.secondaryColor) vars['--text-secondary'] = theme.secondaryColor;
    if (theme.accentColor) vars['--text-accent'] = theme.accentColor;
    return vars as CSSProperties;
};

const parseCssPx = (raw: string | null | undefined): number => {
    if (!raw) return 0;
    const parsed = Number.parseFloat(raw.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

/** 读取左右安全区（px），用于 Android 预览气泡水平夹紧。 */
const readSafeAreaHorizontalPx = (): { left: number; right: number } => {
    if (typeof document === 'undefined') return { left: 0, right: 0 };
    const root = document.documentElement;
    let left = Math.max(
        parseCssPx(root.style.getPropertyValue('--android-safe-left')),
        parseCssPx(root.style.getPropertyValue('--folia-safe-left')),
    );
    let right = Math.max(
        parseCssPx(root.style.getPropertyValue('--android-safe-right')),
        parseCssPx(root.style.getPropertyValue('--folia-safe-right')),
    );
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const computed = window.getComputedStyle(root);
        left = Math.max(
            left,
            parseCssPx(computed.getPropertyValue('--android-safe-left')),
            parseCssPx(computed.getPropertyValue('--folia-safe-left')),
        );
        right = Math.max(
            right,
            parseCssPx(computed.getPropertyValue('--android-safe-right')),
            parseCssPx(computed.getPropertyValue('--folia-safe-right')),
        );
    }
    return { left, right };
};

/** 读取当前软键盘 / 视觉视口底部遮挡高度（px）。 */
const readVisualViewportBottomInset = (): number => {
    if (typeof window === 'undefined') return 0;
    const vv = window.visualViewport;
    if (!vv) return 0;
    return Math.max(0, Math.round(window.innerHeight - (vv.offsetTop + vv.height)));
};

/** 订阅 Android 软键盘与视觉视口变化，返回底部偏移量（px）。 */
const useVisualViewportBottomInset = (enabled: boolean): number => {
    const [inset, setInset] = useState<number>(() => (enabled ? readVisualViewportBottomInset() : 0));

    useLayoutEffect(() => {
        if (!enabled || typeof window === 'undefined') {
            setInset(0);
            return undefined;
        }
        const sync = () => {
            const next = readVisualViewportBottomInset();
            setInset(prev => (prev === next ? prev : next));
        };
        sync();
        const vv = window.visualViewport;
        vv?.addEventListener('resize', sync);
        vv?.addEventListener('scroll', sync);
        window.addEventListener('resize', sync);
        return () => {
            vv?.removeEventListener('resize', sync);
            vv?.removeEventListener('scroll', sync);
            window.removeEventListener('resize', sync);
        };
    }, [enabled]);

    return inset;
};

/** 正在播的这首（舞台歌不算）。 */
const usePlayingSong = (): { song: SongResult; key: string } | null => {
    const song = usePlaybackStore(selectDisplaySong);
    return useMemo(() => (song && !isStagePlaybackSong(song) ? { song, key: getPlaybackSongKey(song) } : null), [song]);
};

type SongNoteMarksProps = {
    duration: number;
    onSeek: (time: number) => void;
    disabled?: boolean;
};

export const SongNoteMarks: React.FC<SongNoteMarksProps> = memo(({ duration, onSeek, disabled = false }) => {
    const { t } = useTranslation();
    const android = isAndroidRuntime();
    const playing = usePlayingSong();
    const { comments } = useSongNote(playing?.key ?? null);
    const marks = useMemo(() => timelineMarks(comments, duration), [comments, duration]);
    // 悬停 / 聚焦（桌面）或首次轻触预览（Android）的那个点：只在进出/切换时变，不随播放进度变。小纸条挂在 body 上。
    const [tip, setTip] = useState<{ id: string; rect: DOMRect } | null>(null);
    const tipId = useId();
    const closeTimerRef = useRef<number | undefined>(undefined);
    const groupRef = useRef<HTMLDivElement>(null);
    const tipRef = useRef<HTMLDivElement>(null);
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const { theme: contextTheme } = useSettingsKitTheme();
    const androidPortalThemeVars = useMemo(
        () => buildAndroidPortalThemeVars(contextTheme, isDaylight),
        [contextTheme, isDaylight],
    );
    const desktopPortalThemeVars = useMemo(
        () => buildDesktopPortalThemeVars(contextTheme),
        [contextTheme],
    );
    const tipMark = tip ? marks.find(mark => mark.id === tip.id) : undefined;
    const tipVisible = Boolean(tip && tipMark && !disabled);

    const cancelHide = useCallback(() => {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = undefined;
    }, []);

    const hideNow = useCallback(() => {
        cancelHide();
        setTip(null);
    }, [cancelHide]);

    const scheduleHide = useCallback(() => {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = window.setTimeout(() => {
            closeTimerRef.current = undefined;
            setTip(null);
        }, DESKTOP_TIP_CLOSE_GRACE_MS);
    }, []);

    useEffect(() => cancelHide, [cancelHide]);

    useAndroidBackDismiss(android && tipVisible, () => {
        setTip(null);
    });

    // 桌面端预览气泡打开时支持按 Escape 关闭且不移走键盘焦点（WCAG 2.2 SC 1.4.13）。
    useEffect(() => {
        if (android || !tipVisible) return undefined;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            hideNow();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [android, tipVisible, hideNow]);

    // Android 端预览气泡打开时，点页面空白处收起。
    useEffect(() => {
        if (!android || !tipVisible) return undefined;
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && (groupRef.current?.contains(target) || tipRef.current?.contains(target))) {
                return;
            }
            setTip(null);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => document.removeEventListener('pointerdown', onPointerDown, true);
    }, [android, tipVisible]);

    if (marks.length === 0) return null;
    const show = (id: string) => (event: React.SyntheticEvent<HTMLButtonElement>) => {
        cancelHide();
        setTip({ id, rect: event.currentTarget.getBoundingClientRect() });
    };
    const handleMarkClick = (mark: (typeof marks)[number], event: React.MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        if (!android) {
            onSeek(mark.at);
            return;
        }
        if (tip?.id === mark.id) {
            setTip(null);
            onSeek(mark.at);
            return;
        }
        setTip({ id: mark.id, rect: event.currentTarget.getBoundingClientRect() });
    };

    const tipLeft = tip
        ? (() => {
            const { left: safeLeft, right: safeRight } = android
                ? readSafeAreaHorizontalPx()
                : { left: 0, right: 0 };
            const minLeftMargin = safeLeft + 12;
            const minRightMargin = safeRight + 12;
            const usableWidth = Math.max(0, window.innerWidth - minLeftMargin - minRightMargin);
            const half = Math.min(132, Math.floor(usableWidth / 2));
            const minCenter = minLeftMargin + half;
            const maxCenter = Math.max(minCenter, window.innerWidth - minRightMargin - half);
            return Math.max(minCenter, Math.min(maxCenter, tip.rect.left + tip.rect.width / 2));
        })()
        : 0;
    const tipBottom = tip ? Math.max(12, window.innerHeight - tip.rect.top + 12) : 0;

    return (
        <div ref={groupRef} className={`song-note-marks${android ? ' is-android' : ''}`} aria-label={t('songNotes.timeline')} role="group">
            {marks.map(mark => {
                const formattedAt = formatNoteAt(mark.at);
                const ariaLabel = `${t('songNotes.seekTo', { at: formattedAt })}${mark.text ? ` · ${mark.text}` : ''}`;
                const duplicatesLabel = ariaLabel.includes(formattedAt) && (!mark.text || ariaLabel.includes(mark.text));
                return (
                    <button
                        key={mark.id}
                        type="button"
                        className={`song-note-mark${android && tip?.id === mark.id ? ' is-previewing' : ''}`}
                        style={{ left: `${(mark.ratio * 100).toFixed(3)}%` }}
                        disabled={disabled}
                        aria-label={ariaLabel}
                        aria-describedby={!android && tipVisible && tip?.id === mark.id && !duplicatesLabel ? tipId : undefined}
                        aria-expanded={android ? tip?.id === mark.id : undefined}
                        onPointerEnter={android ? undefined : show(mark.id)}
                        onPointerLeave={android ? undefined : scheduleHide}
                        onFocus={android ? undefined : show(mark.id)}
                        onBlur={android ? undefined : hideNow}
                        // 卡在按下上：不让进度条下面那根拖动条接走这一下。
                        onPointerDown={event => event.stopPropagation()}
                        onClick={event => handleMarkClick(mark, event)}
                    />
                );
            })}
            {/* 进度条失效（定位模式等）时点收不到 pointerleave：不再画小签，免得留在屏幕上。换了歌 tipMark 就找不到了，也不画。 */}
            {tip && tipMark && !disabled && createPortal(
                android ? (
                    <div
                        ref={tipRef}
                        role="dialog"
                        aria-label={t('songNotes.timeline')}
                        data-song-note-mark-preview={tipMark.id}
                        className={`song-note-mark-tip is-interactive android-surface-tokens${isDaylight ? ' is-daylight' : ''}`}
                        style={{
                            ...androidPortalThemeVars,
                            left: tipLeft,
                            bottom: tipBottom,
                        }}
                        onPointerDown={event => event.stopPropagation()}
                    >
                        <div className="song-note-mark-tip-head">
                            <b>{formatNoteAt(tipMark.at)}</b>
                            <button
                                type="button"
                                className="song-note-mark-tip-jump"
                                data-song-note-mark-jump={tipMark.id}
                                aria-label={t('songNotes.seekTo', { at: formatNoteAt(tipMark.at) })}
                                onClick={event => {
                                    event.stopPropagation();
                                    setTip(null);
                                    onSeek(tipMark.at);
                                }}
                            >
                                {t('songNotes.pinJump')}
                            </button>
                        </div>
                        {tipMark.text && <span>{tipMark.text}</span>}
                    </div>
                ) : (
                    <span
                        id={tipId}
                        role="tooltip"
                        className={`song-note-mark-tip ${capsuleGlassClass(isDaylight)}`}
                        onPointerEnter={cancelHide}
                        onPointerLeave={scheduleHide}
                        style={{
                            ...desktopPortalThemeVars,
                            ...capsuleGlassStyle(isDaylight),
                            left: Math.max(132, Math.min(window.innerWidth - 132, tip.rect.left + tip.rect.width / 2)),
                            bottom: window.innerHeight - tip.rect.top + 12,
                        }}
                    >
                        <b>{formatNoteAt(tipMark.at)}</b>
                        {tipMark.text && <span>{tipMark.text}</span>}
                    </span>
                ),
                document.body,
            )}
        </div>
    );
});
SongNoteMarks.displayName = 'SongNoteMarks';

/** 「记下这个时刻」的小框：挂在 body 上（胶囊会裁掉溢出的东西），桌面钉在按钮上方，Android 改为底部自适应输入抽屉。 */
export const SongNotePinHost: React.FC = () => {
    const { t } = useTranslation();
    const android = isAndroidRuntime();
    const pending = useSongNotePinStore(state => state.pending);
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const { theme: contextTheme } = useSettingsKitTheme();
    const androidPortalThemeVars = useMemo(
        () => buildAndroidPortalThemeVars(contextTheme, isDaylight),
        [contextTheme, isDaylight],
    );
    const desktopPortalThemeVars = useMemo(
        () => buildDesktopPortalThemeVars(contextTheme),
        [contextTheme],
    );
    const playing = usePlayingSong();
    const [text, setText] = useState('');
    const drawerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    // 这一次已经收尾了（Enter、Esc、×）：输入框卸掉时再来的 blur 不再存一遍。
    const settledRef = useRef(false);
    const safeBottomPx = useSafeAreaBottomPx();
    const visualViewportBottomInset = useVisualViewportBottomInset(android && Boolean(pending));

    useLayoutEffect(() => {
        if (!pending) return;
        settledRef.current = false;
        setText('');
        inputRef.current?.focus({ preventScroll: true });
    }, [pending]);

    const finish = (mode: 'save' | 'mark' | 'discard', byBlur = false) => {
        if (!pending || settledRef.current) return;
        settledRef.current = true;
        const { song, at } = pending;
        closeSongNotePin(byBlur);
        if (mode === 'discard') return;
        void writeSongComment(song, mode === 'mark' ? '' : text, at);
    };
    const finishRef = useRef(finish);
    finishRef.current = finish;

    useDialogA11y({
        isOpen: android && Boolean(pending),
        panelRef: drawerRef,
        onClose: () => {
            finishRef.current('discard');
        },
    });

    // 换了歌、停了：记下的那一刻属于原来那首，照样存给它（不丢用户按下按钮的那一下），框收起来。
    const pendingKey = pending ? getPlaybackSongKey(pending.song) : null;
    const playingKey = playing?.key ?? null;
    useEffect(() => {
        if (pendingKey !== null && pendingKey !== playingKey) finishRef.current('save');
    }, [pendingKey, playingKey]);

    if (!pending) return null;

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return;
        // 别让播放页的快捷键（空格暂停、方向键快进）接走输入框里的键。
        event.stopPropagation();
        if (event.key === 'Enter') {
            event.preventDefault();
            finish('save');
        } else if (event.key === 'Escape') {
            event.preventDefault();
            finish('mark');
        }
    };

    const preserveInputFocus = (event: React.SyntheticEvent<HTMLDivElement>) => {
        const target = event.target;
        if (target === inputRef.current) return;
        if (target instanceof Element && target.closest('button')) return;
        event.preventDefault();
    };

    const label = t('songNotes.pinNow');

    if (android) {
        const bottomOffset = Math.max(visualViewportBottomInset, safeBottomPx) + ANDROID_PIN_DRAWER_BOTTOM_GAP_PX;
        return createPortal(
            <>
                <div
                    className="song-note-pin-backdrop"
                    data-song-note-pin-backdrop
                    aria-hidden="true"
                    onPointerDown={event => event.stopPropagation()}
                    onClick={event => {
                        event.stopPropagation();
                        // 已有非空草稿时避免误触遮罩直接静默丢弃；空草稿则轻触遮罩直接收起。
                        if (text.trim().length > 0) return;
                        finish('discard');
                    }}
                />
                <div
                    ref={drawerRef}
                    className={`song-note-pin-drawer android-surface-tokens${isDaylight ? ' is-daylight' : ''}`}
                    role="dialog"
                    aria-modal="true"
                    aria-label={label}
                    tabIndex={-1}
                    data-song-note-pin-drawer
                    style={{
                        ...androidPortalThemeVars,
                        bottom: bottomOffset,
                    }}
                    onPointerDown={event => {
                        event.stopPropagation();
                        preserveInputFocus(event);
                    }}
                    onMouseDown={preserveInputFocus}
                >
                    <div className="song-note-pin-popover-head">
                        <span className="song-note-pin-popover-at">{formatNoteAt(pending.at)}</span>
                        <span className="song-note-pin-popover-title">{label}</span>
                        <button
                            type="button"
                            className="song-note-pin-popover-close"
                            data-song-note-pin-action="discard"
                            title={t('songNotes.pinDiscard')}
                            aria-label={t('songNotes.pinDiscard')}
                            onClick={() => finish('discard')}
                        >
                            <X aria-hidden="true" />
                        </button>
                    </div>
                    <input
                        ref={inputRef}
                        className="song-note-pin-popover-input"
                        value={text}
                        maxLength={10_000}
                        placeholder={t('songNotes.pinPlaceholder')}
                        aria-label={label}
                        onChange={event => setText(event.target.value)}
                        onKeyDown={handleKeyDown}
                    />
                    <div className="song-note-pin-drawer-actions">
                        <button
                            type="button"
                            className="song-note-pin-drawer-btn is-secondary"
                            data-song-note-pin-action="mark"
                            onClick={() => finish('mark')}
                        >
                            {t('songNotes.pinMarkOnly')}
                        </button>
                        <button
                            type="button"
                            className="song-note-pin-drawer-btn is-primary"
                            data-song-note-pin-action="save"
                            onClick={() => finish('save')}
                        >
                            {t('songNotes.submit')}
                        </button>
                    </div>
                </div>
            </>,
            document.body,
        );
    }

    return createPortal(
        <div
            className={`song-note-pin-popover ${capsuleGlassClass(isDaylight)}`}
            role="dialog"
            aria-label={label}
            style={{
                ...desktopPortalThemeVars,
                ...capsuleGlassStyle(isDaylight),
                left: Math.max(12, Math.min(window.innerWidth - 292, pending.anchor.left + pending.anchor.width / 2 - 140)),
                bottom: Math.max(12, window.innerHeight - pending.anchor.top + 10),
            }}
            onPointerDown={event => {
                event.stopPropagation();
                preserveInputFocus(event);
            }}
            // 点框里别处（时刻、标题、内边距）不抢输入框的焦点：失焦就是取消，不能让点自己的框也算「点空白处」。
            onMouseDown={preserveInputFocus}
        >
            <div className="song-note-pin-popover-head">
                <span className="song-note-pin-popover-at">{formatNoteAt(pending.at)}</span>
                <span className="song-note-pin-popover-title">{label}</span>
                <button
                    type="button"
                    className="song-note-pin-popover-close"
                    title={t('songNotes.pinDiscard')}
                    aria-label={t('songNotes.pinDiscard')}
                    // 先于输入框的 blur：按下就算放弃。
                    onPointerDown={event => {
                        event.preventDefault();
                        finish('discard');
                    }}
                    onClick={() => finish('discard')}
                >
                    <X aria-hidden="true" />
                </button>
            </div>
            <input
                ref={inputRef}
                className="song-note-pin-popover-input"
                value={text}
                maxLength={10_000}
                placeholder={t('songNotes.pinPlaceholder')}
                aria-label={label}
                onChange={event => setText(event.target.value)}
                onKeyDown={handleKeyDown}
                onBlur={() => {
                    // 切到别的窗口也会失焦：那不是点了空白处，框留着，回来接着写。
                    if (!document.hasFocus()) return;
                    finish('discard', true);
                }}
            />
            <span className="song-note-pin-popover-hint">{t('songNotes.pinKeys')}</span>
        </div>,
        document.body,
    );
};
