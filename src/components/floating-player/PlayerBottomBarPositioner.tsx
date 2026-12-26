import React from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, Check, RotateCcw, X } from 'lucide-react';
import { PLAYER_BOTTOM_BAR_BASE_OFFSET_PX } from '../../utils/playerBottomBarLayout';

// src/components/floating-player/PlayerBottomBarPositioner.tsx
// 定位模式的取景框：标出底部基线能移动到哪里，并提供单指针微调 / 复位 / 确认 / 取消与无障碍状态播报。
// 只负责画面，偏移量本身由 motionSignals 的共享 MotionValue 持有。

interface PlayerBottomBarPositionerProps {
    /** 当前离散偏移量（px），仅在按钮/键盘/复位/拖拽结束时同步。 */
    currentOffsetPx: number;
    /** 当前允许的最大偏移量（px），由视口高度算出。 */
    maxOffsetPx: number;
    /** 离散调整序号，大于 0 时通过 aria-live 区域播报当前高度。 */
    announcementSeq: number;
    accentColor: string;
    isDaylight: boolean;
    onStepUp: (coarse?: boolean) => void;
    onStepDown: (coarse?: boolean) => void;
    onReset: () => void;
    onCommit: () => void;
    onCancel: () => void;
}

const PlayerBottomBarPositioner: React.FC<PlayerBottomBarPositionerProps> = ({
    currentOffsetPx,
    maxOffsetPx,
    announcementSeq,
    accentColor,
    isDaylight,
    onStepUp,
    onStepDown,
    onReset,
    onCommit,
    onCancel,
}) => {
    const { t } = useTranslation();
    const chipClass = isDaylight
        ? 'bg-white/80 border-black/10 text-black'
        : 'bg-black/60 border-white/15 text-white';
    const isAtMin = currentOffsetPx <= PLAYER_BOTTOM_BAR_BASE_OFFSET_PX;
    const isAtMax = currentOffsetPx >= maxOffsetPx;

    let announcementText = '';
    if (announcementSeq > 0) {
        if (isAtMax && maxOffsetPx > PLAYER_BOTTOM_BAR_BASE_OFFSET_PX) {
            announcementText = t('options.playerBottomBarHeightAtMax', { offset: currentOffsetPx });
        } else if (isAtMin) {
            announcementText = t('options.playerBottomBarHeightAtMin', { offset: currentOffsetPx });
        } else {
            announcementText = t('options.playerBottomBarHeightStatus', { offset: currentOffsetPx });
        }
    }

    return (
        <>
            {/*
                虚线框画的是「胶囊底边可以落在哪一段」：下沿是原始基线，上沿是半屏上限。
                固定在视口上，不随被拖动的胶囊移动，所以拖到边界时框不动、胶囊贴住框。
            */}
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="pointer-events-none fixed inset-x-4 z-50 rounded-3xl border-2 border-dashed md:inset-x-8"
                style={{
                    borderColor: accentColor,
                    opacity: 0.32,
                    bottom: PLAYER_BOTTOM_BAR_BASE_OFFSET_PX - 12,
                    height: Math.max(0, maxOffsetPx - PLAYER_BOTTOM_BAR_BASE_OFFSET_PX) + 24,
                }}
            />

            <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22, ease: 'easeOut' }}
                className="pointer-events-auto fixed left-1/2 top-8 z-[70] max-w-[calc(100vw-2rem)] -translate-x-1/2"
            >
                <div
                    data-player-positioner-toolbar="true"
                    className={`flex flex-wrap items-center justify-center gap-2 rounded-full border px-4 py-2 text-sm shadow-xl backdrop-blur-xl ${chipClass}`}
                >
                    <span className="select-none">{t('options.playerBottomBarPositioningHint')}</span>
                    <span className="h-4 w-px shrink-0 opacity-20" style={{ backgroundColor: 'currentColor' }} />
                    <button
                        type="button"
                        onClick={event => onStepUp(event.shiftKey)}
                        disabled={isAtMax}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full opacity-75 transition-opacity hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
                        title={t('options.playerBottomBarMoveUp')}
                        aria-label={t('options.playerBottomBarMoveUp')}
                    >
                        <ArrowUp size={15} />
                    </button>
                    <button
                        type="button"
                        onClick={event => onStepDown(event.shiftKey)}
                        disabled={isAtMin}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full opacity-75 transition-opacity hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
                        title={t('options.playerBottomBarMoveDown')}
                        aria-label={t('options.playerBottomBarMoveDown')}
                    >
                        <ArrowDown size={15} />
                    </button>
                    <button
                        type="button"
                        onClick={onReset}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full opacity-60 transition-opacity hover:opacity-100"
                        title={t('options.playerBottomBarReset')}
                        aria-label={t('options.playerBottomBarReset')}
                    >
                        <RotateCcw size={15} />
                    </button>
                    <button
                        type="button"
                        onClick={onCancel}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full opacity-60 transition-opacity hover:opacity-100"
                        title={t('ui.cancel')}
                        aria-label={t('ui.cancel')}
                    >
                        <X size={15} />
                    </button>
                    <button
                        type="button"
                        onClick={onCommit}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-transform hover:scale-105"
                        style={{ backgroundColor: accentColor, color: isDaylight ? '#fff' : '#000' }}
                        title={t('options.save')}
                        aria-label={t('options.save')}
                    >
                        <Check size={15} />
                    </button>
                    <span
                        role="status"
                        aria-live="polite"
                        aria-atomic="true"
                        className="sr-only"
                    >
                        {announcementText}
                    </span>
                </div>
            </motion.div>
        </>
    );
};

export default PlayerBottomBarPositioner;
