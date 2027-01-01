import React, { useEffect, useState } from 'react';
import { Timer } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { Theme } from '../../types';
import { hasElectronMethod } from '../../platform/runtime';
import { LiveStatus, type LiveStatusPoliteness } from '../shared/LiveStatus';
import { DioramaSettingsToggle } from '../visualizer/diorama/DioramaSettingsToggle';

// src/components/command-palette/SleepTimerControl.tsx

type SleepTimerControlProps = {
    isDaylight: boolean;
    theme: Theme;
    enabled: boolean;
    hours: number;
    minutes: number;
    deadlineMs: number | null;
    queryFeedback: { isError: boolean; text: string } | null;
    onEnabledChange: (enabled: boolean) => void;
    onHoursChange: (hours: number) => void;
    onMinutesChange: (minutes: number) => void;
    onSelectPreset?: (totalMinutes: number) => void;
};

type SleepTimerAnnouncement = {
    politeness: LiveStatusPoliteness;
    text: string;
    key: string;
};

const SLEEP_TIMER_PRESET_MINUTES = [15, 30, 45, 60] as const;

const formatRemaining = (remainingMs: number) => {
    const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

// Resolves discrete state announcements from configuration/feedback only (never per-second ticks).
const resolveSleepTimerAnnouncement = (
    t: TFunction,
    params: {
        enabled: boolean;
        hours: number;
        minutes: number;
        deadlineMs: number | null;
        queryFeedback: { isError: boolean; text: string } | null;
        canQuitApp: boolean;
    },
): SleepTimerAnnouncement => {
    const { enabled, hours, minutes, deadlineMs, queryFeedback, canQuitApp } = params;
    if (queryFeedback) {
        return {
            politeness: queryFeedback.isError ? 'assertive' : 'polite',
            text: queryFeedback.text,
            key: `feedback:${queryFeedback.isError ? 'error' : 'info'}:${queryFeedback.text}`,
        };
    }
    if (!enabled) {
        return {
            politeness: 'polite',
            text: t('commandPalette.sleepTimerDisabledHint', 'Turn it on to start the timer'),
            key: 'disabled',
        };
    }
    if (hours === 0 && minutes === 0) {
        return {
            politeness: 'polite',
            text: t('commandPalette.sleepTimerZeroHint', 'Choose a duration greater than zero'),
            key: 'zero',
        };
    }
    const configuredMs = (hours * 3600 + minutes * 60) * 1000;
    return {
        politeness: 'polite',
        text: t(
            canQuitApp
                ? 'commandPalette.sleepTimerCountdownHint'
                : 'commandPalette.sleepTimerPauseCountdownHint',
            canQuitApp ? 'Closing in {{time}}' : 'Pausing playback in {{time}}',
        ).replace('{{time}}', formatRemaining(configuredMs)),
        key: `countdown:${canQuitApp ? 'quit' : 'pause'}:${hours}:${minutes}:${deadlineMs ?? ''}`,
    };
};

type NumberFieldProps = {
    isDaylight: boolean;
    label: string;
    max: number;
    value: number;
    onChange: (next: number) => void;
};

// Numeric field that blocks illegal input: everything but digits is stripped, and any value
// above `max` is refused (the field keeps its previous value).
const SleepTimerNumberField: React.FC<NumberFieldProps> = ({ isDaylight, label, max, value, onChange }) => {
    const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const digits = event.currentTarget.value.replace(/\D/g, '');
        if (digits === '') {
            onChange(0);
            return;
        }
        const next = Number(digits);
        if (next > max) {
            return;
        }
        onChange(next);
    };

    return (
        <input
            type="text"
            inputMode="numeric"
            maxLength={max > 99 ? 3 : 2}
            value={String(value)}
            onChange={handleChange}
            onFocus={(event) => event.currentTarget.select()}
            aria-label={label}
            className={`h-11 min-h-[44px] w-[72px] min-w-[68px] touch-manipulation rounded-xl border px-3 py-2 text-center text-sm font-medium tabular-nums transition-colors ${isDaylight
                ? 'border-black/15 bg-white/90 text-zinc-900'
                : 'border-white/15 bg-black/40 text-white'
                }`}
        />
    );
};

const SleepTimerControl: React.FC<SleepTimerControlProps> = ({
    isDaylight,
    theme,
    enabled,
    hours,
    minutes,
    deadlineMs,
    queryFeedback,
    onEnabledChange,
    onHoursChange,
    onMinutesChange,
    onSelectPreset,
}) => {
    const { t } = useTranslation();
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        if (!enabled || deadlineMs === null) {
            return;
        }
        setNowMs(Date.now());
        const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [deadlineMs, enabled]);

    const remainingMs = enabled && deadlineMs !== null ? Math.max(0, deadlineMs - nowMs) : null;
    const canQuitApp = hasElectronMethod('quitApp');
    const timerHint = !enabled
        ? t('commandPalette.sleepTimerDisabledHint', 'Turn it on to start the timer')
        : hours === 0 && minutes === 0
            ? t('commandPalette.sleepTimerZeroHint', 'Choose a duration greater than zero')
            : t(
                canQuitApp
                    ? 'commandPalette.sleepTimerCountdownHint'
                    : 'commandPalette.sleepTimerPauseCountdownHint',
                canQuitApp ? 'Closing in {{time}}' : 'Pausing playback in {{time}}',
            )
                .replace('{{time}}', formatRemaining(remainingMs ?? (hours * 3600 + minutes * 60) * 1000));
    const hint = queryFeedback?.text ?? timerHint;
    const isRunningCountdown = enabled && (hours > 0 || minutes > 0) && !queryFeedback;
    const hintToneClass = queryFeedback?.isError
        ? (isDaylight ? 'text-red-700 font-medium' : 'text-red-300 font-medium')
        : isRunningCountdown
            ? (isDaylight ? 'text-zinc-800 font-medium' : 'text-zinc-100 font-medium')
            : (isDaylight ? 'text-zinc-600' : 'text-zinc-300');
    const currentTotalMinutes = hours * 60 + minutes;
    const announcement = resolveSleepTimerAnnouncement(t, {
        enabled,
        hours,
        minutes,
        deadlineMs,
        queryFeedback,
        canQuitApp,
    });
    const snapshotKey = announcement.key;

    // Capture the initial state snapshot so opening the panel does not spuriously announce static copy.
    const [initialSnapshotKey] = useState(snapshotKey);
    const [hasChangedSinceMount, setHasChangedSinceMount] = useState(false);

    if (!hasChangedSinceMount && snapshotKey !== initialSnapshotKey) {
        setHasChangedSinceMount(true);
    }

    const shouldAnnounce = hasChangedSinceMount || snapshotKey !== initialSnapshotKey;
    const politeMessage = shouldAnnounce && announcement.politeness === 'polite' ? announcement.text : null;
    const assertiveMessage = shouldAnnounce && announcement.politeness === 'assertive' ? announcement.text : null;

    const handlePresetClick = (presetMinutes: number) => {
        if (onSelectPreset) {
            onSelectPreset(presetMinutes);
            return;
        }
        onHoursChange(Math.floor(presetMinutes / 60));
        onMinutesChange(presetMinutes % 60);
        onEnabledChange(true);
    };

    return (
        <div
            data-testid="sleep-timer-control"
            className="flex min-h-0 w-full flex-1 flex-col items-center justify-center px-3 py-3 sm:px-4 sm:py-5"
        >
            <div className="w-full max-w-lg px-2 py-2 sm:px-6 sm:py-4">
                <div className="mb-4 flex items-center justify-between gap-3 sm:mb-5">
                    <div className="flex min-w-0 items-center gap-3">
                        <Timer size={22} className="shrink-0" style={{ color: theme.accentColor }} />
                        <div className="min-w-0">
                            <div className="text-sm font-medium">{t('commandPalette.sleepTimerTitle', 'Sleep timer')}</div>
                            <div
                                data-testid="sleep-timer-hint"
                                data-hint-state={queryFeedback?.isError ? 'error' : isRunningCountdown ? 'countdown' : 'idle'}
                                className={`mt-0.5 max-w-[300px] truncate text-xs tabular-nums ${hintToneClass}`}
                            >
                                {hint}
                            </div>
                        </div>
                    </div>
                    <label
                        data-testid="sleep-timer-toggle-hitbox"
                        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer touch-manipulation items-center justify-center"
                    >
                        <DioramaSettingsToggle
                            checked={enabled}
                            label={t('commandPalette.sleepTimerTitle', 'Sleep timer')}
                            onChange={onEnabledChange}
                            theme={theme}
                            isDaylight={isDaylight}
                        />
                    </label>
                </div>

                <div className="flex items-center justify-center gap-3">
                    <SleepTimerNumberField
                        isDaylight={isDaylight}
                        label={t('commandPalette.sleepTimerHoursLabel', 'Hours')}
                        max={999}
                        value={hours}
                        onChange={onHoursChange}
                    />
                    <span className={`text-sm font-semibold ${isDaylight ? 'text-zinc-600' : 'text-zinc-300'}`}>h</span>
                    <SleepTimerNumberField
                        isDaylight={isDaylight}
                        label={t('commandPalette.sleepTimerMinutesLabel', 'Minutes')}
                        max={59}
                        value={minutes}
                        onChange={onMinutesChange}
                    />
                    <span className={`text-sm font-semibold ${isDaylight ? 'text-zinc-600' : 'text-zinc-300'}`}>min</span>
                </div>

                <div
                    data-testid="sleep-timer-presets"
                    className="mt-4 grid grid-cols-4 gap-2 sm:mt-5"
                >
                    {SLEEP_TIMER_PRESET_MINUTES.map((presetMinutes) => {
                        const isSelected = enabled && currentTotalMinutes === presetMinutes;
                        return (
                            <button
                                key={presetMinutes}
                                type="button"
                                data-sleep-timer-preset={presetMinutes}
                                aria-pressed={isSelected}
                                onClick={() => handlePresetClick(presetMinutes)}
                                className={`flex min-h-[44px] min-w-[44px] touch-manipulation items-center justify-center rounded-xl border px-2 py-2 text-xs font-medium tabular-nums transition-colors ${
                                    isSelected
                                        ? (isDaylight ? 'bg-black/10 text-zinc-950' : 'bg-white/15 text-white')
                                        : (isDaylight
                                            ? 'border-black/12 bg-black/[0.04] text-zinc-800 hover:bg-black/[0.08]'
                                            : 'border-white/12 bg-white/[0.06] text-zinc-100 hover:bg-white/[0.12]')
                                }`}
                                style={isSelected ? { borderColor: theme.accentColor } : undefined}
                            >
                                {t('commandPalette.sleepTimerPresetMinutes', '{{minutes}} min').replace('{{minutes}}', String(presetMinutes))}
                            </button>
                        );
                    })}
                </div>
            </div>
            <LiveStatus
                politeness="polite"
                visuallyHidden
                announceKey={politeMessage ? snapshotKey : undefined}
                data-testid="sleep-timer-live-polite"
            >
                {politeMessage}
            </LiveStatus>
            <LiveStatus
                politeness="assertive"
                visuallyHidden
                announceKey={assertiveMessage ? snapshotKey : undefined}
                data-testid="sleep-timer-live-assertive"
            >
                {assertiveMessage}
            </LiveStatus>
        </div>
    );
};

export default SleepTimerControl;
