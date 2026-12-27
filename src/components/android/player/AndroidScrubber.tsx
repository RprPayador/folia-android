import React, { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { MotionValue } from 'framer-motion';
import { formatClock } from './playerUtils';

// Touch- and keyboard-accessible playback scrubber with 4Hz MotionValue clock throttling.

/** Isolates 4Hz progress clock updates so AndroidPlayerOverlay does not re-render its whole HUD during playback. */
const ANDROID_SCRUBBER_KEY_STEP_SEC = 5;
const ANDROID_SCRUBBER_COARSE_STEP_SEC = 15;
const ANDROID_SCRUBBER_SETTLE_MS = 150;

const isAndroidScrubberSeekKey = (key: string): boolean => (
    key === 'ArrowLeft'
    || key === 'ArrowRight'
    || key === 'ArrowUp'
    || key === 'ArrowDown'
    || key === 'PageUp'
    || key === 'PageDown'
    || key === 'Home'
    || key === 'End'
);

export interface AndroidScrubberProps {
    currentTime: MotionValue<number>;
    safeDuration: number;
    onSeek: (timeSec: number) => void;
    seekLabel: string;
    compact?: boolean;
    isDaylight?: boolean;
}

export const AndroidScrubber = React.memo(function AndroidScrubber({
    currentTime,
    safeDuration,
    onSeek,
    seekLabel,
    compact = false,
    isDaylight = false,
}: AndroidScrubberProps) {
    const [displaySec, setDisplaySec] = useState(() => currentTime.get());
    const [scrubbingSec, setScrubbingSec] = useState<number | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const lastClockSyncRef = useRef(0);
    const pendingKeySeekRef = useRef<number | null>(null);
    const keySeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isPointerScrubbingRef = useRef(false);
    const pointerScrubValueRef = useRef<number | null>(null);
    const activePointerIdRef = useRef<number | null>(null);
    const windowReleaseCleanupRef = useRef<(() => void) | null>(null);

    const clearKeySeekTimer = useCallback(() => {
        if (keySeekTimerRef.current !== null) {
            clearTimeout(keySeekTimerRef.current);
            keySeekTimerRef.current = null;
        }
    }, []);

    const detachWindowPointerListeners = useCallback(() => {
        if (windowReleaseCleanupRef.current) {
            windowReleaseCleanupRef.current();
            windowReleaseCleanupRef.current = null;
        }
    }, []);

    const blurIfFocused = useCallback(() => {
        const input = inputRef.current;
        if (input && typeof document !== 'undefined' && document.activeElement === input) {
            input.blur();
        }
    }, []);

    useEffect(() => {
        setDisplaySec(currentTime.get());
        return currentTime.on('change', next => {
            const now = performance.now();
            if (now - lastClockSyncRef.current >= 250) {
                lastClockSyncRef.current = now;
                setDisplaySec(next);
            }
        });
    }, [currentTime]);

    useEffect(() => () => {
        clearKeySeekTimer();
        detachWindowPointerListeners();
    }, [clearKeySeekTimer, detachWindowPointerListeners]);

    const activeTimeSec = scrubbingSec ?? displaySec;
    const isScrubbing = scrubbingSec !== null;
    const progressPercent = safeDuration > 0 ? Math.min(100, Math.max(0, (activeTimeSec / safeDuration) * 100)) : 0;

    const commitSeek = useCallback((value: number) => {
        clearKeySeekTimer();
        detachWindowPointerListeners();
        isPointerScrubbingRef.current = false;
        pointerScrubValueRef.current = null;
        activePointerIdRef.current = null;
        pendingKeySeekRef.current = null;
        setScrubbingSec(null);
        if (Number.isFinite(value)) {
            onSeek(Math.max(0, Math.min(safeDuration || value, value)));
        }
    }, [clearKeySeekTimer, detachWindowPointerListeners, onSeek, safeDuration]);

    const finishPointerScrub = useCallback((explicitValue?: number) => {
        if (!isPointerScrubbingRef.current) return;
        const fallbackValue = pointerScrubValueRef.current ?? Number(inputRef.current?.value);
        const nextValue = explicitValue !== undefined && Number.isFinite(explicitValue)
            ? explicitValue
            : fallbackValue;
        commitSeek(nextValue);
        blurIfFocused();
    }, [blurIfFocused, commitSeek]);

    const attachWindowPointerListeners = useCallback(() => {
        if (windowReleaseCleanupRef.current || typeof window === 'undefined') return;
        const handleWindowRelease = (event: PointerEvent) => {
            if (
                activePointerIdRef.current !== null
                && typeof event.pointerId === 'number'
                && event.pointerId !== activePointerIdRef.current
            ) {
                return;
            }
            finishPointerScrub();
        };
        window.addEventListener('pointerup', handleWindowRelease);
        window.addEventListener('pointercancel', handleWindowRelease);
        windowReleaseCleanupRef.current = () => {
            window.removeEventListener('pointerup', handleWindowRelease);
            window.removeEventListener('pointercancel', handleWindowRelease);
        };
    }, [finishPointerScrub]);

    const startPointerScrub = useCallback((input: HTMLInputElement, pointerId?: number) => {
        isPointerScrubbingRef.current = true;
        pointerScrubValueRef.current = Number(input.value);
        if (typeof pointerId === 'number') {
            activePointerIdRef.current = pointerId;
        }
        attachWindowPointerListeners();
    }, [attachWindowPointerListeners]);

    const flushPendingKeySeek = useCallback(() => {
        clearKeySeekTimer();
        const pending = pendingKeySeekRef.current;
        if (pending === null) return;
        commitSeek(pending);
    }, [clearKeySeekTimer, commitSeek]);

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (!isAndroidScrubberSeekKey(event.key)) return;
        event.preventDefault();
        event.stopPropagation();

        const base = pendingKeySeekRef.current ?? activeTimeSec;
        let rawNext = base;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
            rawNext = base - ANDROID_SCRUBBER_KEY_STEP_SEC;
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            rawNext = base + ANDROID_SCRUBBER_KEY_STEP_SEC;
        } else if (event.key === 'PageDown') {
            rawNext = base - ANDROID_SCRUBBER_COARSE_STEP_SEC;
        } else if (event.key === 'PageUp') {
            rawNext = base + ANDROID_SCRUBBER_COARSE_STEP_SEC;
        } else if (event.key === 'Home') {
            rawNext = 0;
        } else if (event.key === 'End') {
            rawNext = safeDuration;
        }

        const next = Math.max(0, Math.min(safeDuration, rawNext));
        pendingKeySeekRef.current = next;
        setScrubbingSec(next);
        clearKeySeekTimer();
        keySeekTimerRef.current = setTimeout(() => {
            flushPendingKeySeek();
        }, ANDROID_SCRUBBER_SETTLE_MS);
    };

    return (
        <div className={`android-scrubber-root${isDaylight ? ' is-daylight' : ''} flex w-full items-center gap-2.5`}>
            <span
                className={`android-scrubber-time min-w-9 shrink-0 whitespace-nowrap text-right text-[11px] tabular-nums transition-colors ${
                    isScrubbing ? 'font-semibold' : 'font-medium'
                }`}
            >
                {formatClock(activeTimeSec)}
            </span>
            <div
                data-scrubbing={isScrubbing ? 'true' : 'false'}
                className={`android-scrubber relative flex h-11 min-w-0 flex-1 items-center ${compact ? '-my-1' : ''}`}
                style={{ '--android-scrubber-progress': `${progressPercent / 100}` } as CSSProperties}
            >
                <input
                    ref={inputRef}
                    type="range"
                    min={0}
                    max={Math.max(1, safeDuration)}
                    step={0.5}
                    value={Math.min(safeDuration, activeTimeSec)}
                    aria-label={seekLabel}
                    aria-valuetext={`${formatClock(activeTimeSec)} / ${formatClock(safeDuration)}`}
                    onPointerDown={event => {
                        startPointerScrub(event.currentTarget, event.pointerId);
                        if (typeof event.currentTarget.setPointerCapture === 'function' && typeof event.pointerId === 'number') {
                            try {
                                event.currentTarget.setPointerCapture(event.pointerId);
                            } catch {
                                // Synthetic events or detached inputs may reject pointer capture.
                            }
                        }
                    }}
                    onTouchStart={event => {
                        if (!isPointerScrubbingRef.current) {
                            startPointerScrub(event.currentTarget);
                        }
                    }}
                    onChange={event => {
                        const val = Number(event.target.value);
                        if (!isPointerScrubbingRef.current && pendingKeySeekRef.current === null) {
                            commitSeek(val);
                            return;
                        }
                        pointerScrubValueRef.current = val;
                        setScrubbingSec(val);
                    }}
                    onPointerUp={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onPointerCancel={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onLostPointerCapture={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onTouchEnd={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onTouchCancel={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onKeyDown={handleKeyDown}
                    onKeyUp={event => {
                        if (isAndroidScrubberSeekKey(event.key)) {
                            flushPendingKeySeek();
                        }
                    }}
                    onBlur={() => {
                        if (pendingKeySeekRef.current !== null) {
                            flushPendingKeySeek();
                            return;
                        }
                        if (isPointerScrubbingRef.current) {
                            finishPointerScrub();
                            return;
                        }
                        detachWindowPointerListeners();
                        pointerScrubValueRef.current = null;
                        activePointerIdRef.current = null;
                        setScrubbingSec(null);
                    }}
                    className="android-scrubber-input absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                />
                <div className="android-scrubber-track h-1 w-full overflow-hidden rounded-full">
                    <div className="android-scrubber-fill h-full w-full rounded-full" />
                </div>
                <div
                    aria-hidden="true"
                    className="android-scrubber-thumb-track pointer-events-none absolute inset-y-0 left-2 right-2"
                >
                    <span
                        data-testid="android-scrubber-bubble"
                        data-visible={isScrubbing ? 'true' : 'false'}
                        className="android-scrubber-bubble android-hud-pill-btn pointer-events-none absolute bottom-full right-0 mb-0.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
                    >
                        {formatClock(activeTimeSec)}
                    </span>
                    <span className="android-scrubber-thumb absolute right-0 top-1/2 h-3.5 w-3.5 rounded-full" />
                </div>
            </div>
            <span className="android-scrubber-time min-w-9 shrink-0 whitespace-nowrap text-[11px] font-medium tabular-nums">
                {formatClock(safeDuration)}
            </span>
        </div>
    );
});
