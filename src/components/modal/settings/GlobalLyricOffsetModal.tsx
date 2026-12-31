import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MotionValue } from 'framer-motion';
import { Info, RotateCcw } from 'lucide-react';
import type { LyricData } from '../../../types';
import Sheet, { SheetButton } from '../../shared/Sheet';
import GlobalLyricOffsetPreview from './GlobalLyricOffsetPreview';
import GlobalLyricOffsetRuler from './GlobalLyricOffsetRuler';
import { Button, Reveal } from './kit';
import { useLyricSettingsStore } from '../../../stores/useLyricSettingsStore';
import { clampGlobalLyricTimelineOffsetMs, GLOBAL_LYRIC_TIMELINE_OFFSET_LIMIT_MS } from '../../../stores/useLyricSettingsStore';
import { isAndroidRuntime } from '../../../platform/runtime';
import { useMediaQuery } from '../../../hooks/useMediaQuery';

// src/components/modal/settings/GlobalLyricOffsetModal.tsx
// 实验室里的“全局时间偏移”校准窗口：正在播放的歌词按草稿偏移实时推进，
// 用户对着耳机听到的声音微调 1ms / 10ms / 50ms，确认后再应用到设备级设置。

type GlobalLyricOffsetModalProps = {
    isOpen: boolean;
    isDaylight: boolean;
    lyrics: LyricData | null;
    lyricCurrentTime: MotionValue<number>;
    onClose: () => void;
};

const STEPS_MS = [50, 10, 1];

const GlobalLyricOffsetModal: React.FC<GlobalLyricOffsetModalProps> = ({
    isOpen,
    isDaylight,
    lyrics,
    lyricCurrentTime,
    onClose,
}) => {
    const { t } = useTranslation();
    const isAndroid = isAndroidRuntime();
    const isCompactHeight = useMediaQuery('(max-height: 500px)');
    const isNarrowViewport = useMediaQuery('(max-width: 420px)');
    const isCompactLandscape = isAndroid && isCompactHeight;
    const isNarrowPortrait = !isCompactLandscape && isNarrowViewport;
    const appliedOffsetMs = useLyricSettingsStore(state => state.globalLyricTimelineOffsetMs);
    const setGlobalOffsetMs = useLyricSettingsStore(state => state.handleSetGlobalLyricTimelineOffsetMs);
    const [draftOffsetMs, setDraftOffsetMs] = useState(appliedOffsetMs);
    const [isNoteOpen, setIsNoteOpen] = useState(false);

    useEffect(() => {
        if (isOpen) {
            setDraftOffsetMs(appliedOffsetMs);
            setIsNoteOpen(false);
        }
    }, [appliedOffsetMs, isOpen]);

    const adjust = (deltaMs: number) => {
        setDraftOffsetMs(previous => clampGlobalLyricTimelineOffsetMs(previous + deltaMs));
    };

    const handleApply = () => {
        setGlobalOffsetMs(draftOffsetMs);
        onClose();
    };

    const isDirty = draftOffsetMs !== appliedOffsetMs;
    const hintText = draftOffsetMs === 0
        ? t('globalLyricOffset.neutralHint')
        : draftOffsetMs > 0
            ? t('globalLyricOffset.laterHint')
            : t('globalLyricOffset.earlierHint');
    const formattedOffset = draftOffsetMs > 0 ? `+${draftOffsetMs}` : draftOffsetMs;

    return (
        <Sheet
            isOpen={isOpen}
            onClose={onClose}
            isDaylight={isDaylight}
            size="m"
            title={t('globalLyricOffset.title')}
            subtitle={t('globalLyricOffset.subtitle')}
            headerActions={(
                <Button variant="quiet" icon={Info} tip={t('options.settingsRowDetails')} onClick={() => setIsNoteOpen(open => !open)} />
            )}
            footerNote={isDirty ? t('globalLyricOffset.pendingApply', { applied: appliedOffsetMs }) : undefined}
            footer={(
                <>
                    <SheetButton onClick={onClose}>{t('ui.cancel')}</SheetButton>
                    <SheetButton variant="primary" disabled={!isDirty} onClick={handleApply}>
                        {t('globalLyricOffset.apply')}
                    </SheetButton>
                </>
            )}
        >
            <Reveal when={isNoteOpen}>
                <p className="pb-3 text-xs leading-[19px] text-[color:var(--st-t2)]">{t('globalLyricOffset.description')}</p>
            </Reveal>

            {isCompactLandscape ? (
                <div data-compact-landscape="true" className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                        <GlobalLyricOffsetPreview
                            lyrics={lyrics}
                            lyricCurrentTime={lyricCurrentTime}
                            draftDeltaMs={draftOffsetMs - appliedOffsetMs}
                            draftOffsetMs={draftOffsetMs}
                            compact
                        />
                    </div>
                    <div className="flex min-w-[152px] max-w-[46%] shrink-0 flex-col items-end justify-center">
                        <div className="flex items-baseline justify-end gap-1">
                            <span className="text-[28px] font-semibold leading-8 tabular-nums">
                                {formattedOffset}
                            </span>
                            <span className="text-xs text-[color:var(--st-t2)]">ms</span>
                        </div>
                        <div className="mt-0.5 max-w-full line-clamp-2 break-words text-right text-[11px] leading-4 text-[color:var(--st-t2)]">
                            {hintText}
                        </div>
                    </div>
                </div>
            ) : (
                <>
                    <GlobalLyricOffsetPreview
                        lyrics={lyrics}
                        lyricCurrentTime={lyricCurrentTime}
                        draftDeltaMs={draftOffsetMs - appliedOffsetMs}
                        draftOffsetMs={draftOffsetMs}
                    />

                    <div className="mt-[18px] flex items-baseline justify-center gap-1.5">
                        <span className="text-[40px] font-semibold leading-[48px] tabular-nums">
                            {formattedOffset}
                        </span>
                        <span className="text-sm text-[color:var(--st-t2)]">ms</span>
                    </div>
                    <div className="mt-0.5 text-center text-xs leading-[18px] text-[color:var(--st-t2)]">
                        {hintText}
                    </div>
                </>
            )}

            <div className={isCompactLandscape ? 'mt-2' : 'mt-3.5'}>
                <GlobalLyricOffsetRuler
                    valueMs={draftOffsetMs}
                    limitMs={GLOBAL_LYRIC_TIMELINE_OFFSET_LIMIT_MS}
                    ariaLabel={t('globalLyricOffset.title')}
                    compact={isCompactLandscape}
                    onChange={(nextMs) => setDraftOffsetMs(clampGlobalLyricTimelineOffsetMs(nextMs))}
                />
            </div>

            {isNarrowPortrait ? (
                <div data-narrow-stepper="true" className="mt-2.5 flex flex-col items-center gap-2">
                    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5">
                        <div data-stepper-group="negative" className="flex flex-nowrap items-center gap-1.5">
                            {STEPS_MS.map(step => (
                                <Button key={`minus-${step}`} onClick={() => adjust(-step)}>-{step}</Button>
                            ))}
                        </div>
                        <div data-stepper-group="positive" className="flex flex-nowrap items-center gap-1.5">
                            {[...STEPS_MS].reverse().map(step => (
                                <Button key={`plus-${step}`} onClick={() => adjust(step)}>+{step}</Button>
                            ))}
                        </div>
                    </div>
                    <div data-stepper-group="reset" className="flex items-center justify-center">
                        <Button
                            icon={RotateCcw}
                            tip={t('globalLyricOffset.reset')}
                            disabled={draftOffsetMs === 0}
                            onClick={() => setDraftOffsetMs(0)}
                        />
                    </div>
                </div>
            ) : (
                <div className={`${isCompactLandscape ? 'mt-2' : 'mt-2.5'} flex flex-wrap items-center justify-center gap-1.5`}>
                    {STEPS_MS.map(step => (
                        <Button key={`minus-${step}`} onClick={() => adjust(-step)}>-{step}</Button>
                    ))}
                    <Button
                        icon={RotateCcw}
                        tip={t('globalLyricOffset.reset')}
                        disabled={draftOffsetMs === 0}
                        onClick={() => setDraftOffsetMs(0)}
                    />
                    {[...STEPS_MS].reverse().map(step => (
                        <Button key={`plus-${step}`} onClick={() => adjust(step)}>+{step}</Button>
                    ))}
                </div>
            )}
        </Sheet>
    );
};

export default GlobalLyricOffsetModal;
