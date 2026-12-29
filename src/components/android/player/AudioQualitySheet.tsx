import { useId, useMemo, useRef, type FC } from 'react';
import { useTranslation } from 'react-i18next';
import type { SongResult } from '../../../types';
import type { AudioQualityPreference } from '../../../types/onlineMusic';
import { useDialogA11y } from '../../shared/useDialogA11y';
import { resolveAndroidQualityPickerState } from '../androidLikeState';
import { AndroidPlayerBottomSheet } from './AndroidPlayerBottomSheet';

// Audio quality picker bottom sheet with self-contained dialog accessibility and provider quality options.

export interface AudioQualitySheetProps {
    isOpen: boolean;
    onClose: () => void;
    isDaylight: boolean;
    isCompactLandscape: boolean;
    reduceMicroMotion: boolean;
    currentSong: SongResult | null;
    audioQuality: AudioQualityPreference;
    onAudioQualityChange: (quality: AudioQualityPreference) => void;
}

export const AudioQualitySheet: FC<AudioQualitySheetProps> = ({
    isOpen,
    onClose,
    isDaylight,
    isCompactLandscape,
    reduceMicroMotion,
    currentSong,
    audioQuality,
    onAudioQualityChange,
}) => {
    const { t } = useTranslation();
    const panelRef = useRef<HTMLDivElement>(null);
    const titleId = useId();

    useDialogA11y({
        isOpen,
        panelRef,
        onClose,
    });

    const qualityPicker = useMemo(
        () => resolveAndroidQualityPickerState(currentSong, audioQuality),
        [audioQuality, currentSong],
    );

    return (
        <AndroidPlayerBottomSheet
            isOpen={isOpen}
            sheetKey="android-quality-picker-sheet"
            testId="android-quality-sheet"
            panelRef={panelRef}
            titleId={titleId}
            title={
                qualityPicker.providerLabel
                    ? `${t('android.actions.quality')} · ${qualityPicker.providerLabel}`
                    : t('android.actions.quality')
            }
            closeLabel={t('android.actions.close')}
            onClose={onClose}
            isDaylight={isDaylight}
            isCompactLandscape={isCompactLandscape}
            reduceMicroMotion={reduceMicroMotion}
            maxWidthClass="sm:max-w-sm"
        >
            <div
                className="android-scroll android-sheet-scroll-fade min-h-0 flex-1 space-y-2.5 overflow-y-auto"
                data-testid="android-quality-options"
            >
                {qualityPicker.options.length === 0 ? (
                    <p className="android-dialog-section android-dialog-subtle rounded-[14px] border px-4 py-3 text-sm">
                        {t('android.likes.nonOnlineShort')}
                    </p>
                ) : qualityPicker.options.map(option => {
                    const active = option.id === qualityPicker.activeQuality;
                    return (
                        <button
                            key={option.id}
                            type="button"
                            aria-pressed={active}
                            data-testid={`android-quality-option-${option.id}`}
                            onClick={() => {
                                onAudioQualityChange(option.id);
                                onClose();
                            }}
                            className={`android-touch-target android-sheet-option flex w-full items-center justify-between rounded-[14px] border px-4 py-3 text-sm font-medium transition-[transform,background-color,border-color] active:scale-[0.98] ${
                                active ? 'is-active' : ''
                            }`}
                        >
                            <span>{t(option.labelKey)}</span>
                        </button>
                    );
                })}
            </div>
        </AndroidPlayerBottomSheet>
    );
};
