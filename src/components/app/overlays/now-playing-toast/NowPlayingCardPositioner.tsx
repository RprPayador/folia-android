import React from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PositionNudgeControls, type PositionNudgeBoundary } from '../../../shared/PositionNudgeControls';

// The adjustment toolbar follows the player bottom-bar editor's existing visual language.
export const NowPlayingCardPositioner: React.FC<{
    isDaylight: boolean;
    onSave: () => void;
    onCancel: () => void;
    onReset: () => void;
    onNudge?: (dx: number, dy: number, coarse?: boolean) => void;
    atBoundary?: PositionNudgeBoundary;
    currentPoint?: { x: number; y: number };
    announcementSeq?: number;
}> = ({ isDaylight, onSave, onCancel, onReset, onNudge, atBoundary, currentPoint, announcementSeq = 0 }) => {
    const { t } = useTranslation();
    const announcement = announcementSeq > 0 && currentPoint
        ? t('options.stageTrackPillPositionStatus', { x: currentPoint.x, y: currentPoint.y })
        : '';
    return (
        <div role="toolbar" aria-label={t('options.stageTrackPillReposition')}
            className={`pointer-events-auto fixed left-1/2 top-8 z-[70] flex w-max max-w-[calc(100vw-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-2xl border px-3 py-2 text-sm shadow-xl backdrop-blur-xl ${isDaylight ? 'border-black/10 bg-white/90 text-black' : 'border-white/15 bg-black/80 text-white'}`}>
            <span className="min-w-0 flex-1 select-none">{t('options.stageTrackPillPositioningHint')}</span>
            {onNudge && (
                <>
                    <span className="h-4 w-px shrink-0 opacity-20" style={{ backgroundColor: 'currentColor' }} aria-hidden="true" />
                    <PositionNudgeControls
                        axis="both"
                        onNudge={(dx, dy, coarse) => onNudge(dx, dy, coarse)}
                        disabled={atBoundary}
                        labels={{
                            left: t('options.stageTrackPillMoveLeft'),
                            up: t('options.stageTrackPillMoveUp'),
                            down: t('options.stageTrackPillMoveDown'),
                            right: t('options.stageTrackPillMoveRight'),
                        }}
                        announcement={announcement}
                        buttonClassName="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-current/10 focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-30"
                        iconSize={16}
                    />
                    <span className="h-4 w-px shrink-0 opacity-20" style={{ backgroundColor: 'currentColor' }} aria-hidden="true" />
                </>
            )}
            {[
                { action: onReset, label: t('options.stageTrackPillResetPosition'), Icon: RotateCcw },
                { action: onCancel, label: t('ui.cancel'), Icon: X },
                { action: onSave, label: t('options.save'), Icon: Check },
            ].map(({ action, label, Icon }) => (
                <button key={label} type="button" onClick={action} aria-label={label} title={label}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-current/10 focus-visible:outline focus-visible:outline-2">
                    <Icon size={16} aria-hidden="true" />
                </button>
            ))}
        </div>
    );
};
