import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { MotionValue, useMotionValueEvent } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { FoliumProgressButtons, FoliumProgressLayers, useFoliumProgressContext } from '../mods/folium/registries/progress';
import { getProgressFillStep, getProgressFillStepFraction } from './progressFillStep';
import { SongNoteMarks } from './song-notes/SongNoteProgress';
import { useChorusMarkerFraction } from './progressChorusMarker';

// Folium public parts (mods/README.md): `data-folium-part` marks what mod CSS may
// restyle — progress.root / track / fill / thumb / time / duration. Colors come
// in as CSS custom properties rather than inline colors, so a mod stylesheet in
// `@layer folium-mods` can override them without !important. Everything else
// about this markup is not API.
// Song notes (src/components/song-notes/) draw here too: a row of dots under the track for the playing song's timed comments
// (tips go to document.body, the capsule clips). Jotting one down is a capsule slot action (mark-moment), not a button on this bar.

const KEY_SEEK_STEP_SEC = 5;
const KEY_SEEK_COARSE_STEP_SEC = 15;
const KEY_SEEK_SETTLE_MS = 150;

const isScrubberSeekKey = (key: string): boolean => (
    key === 'ArrowLeft'
    || key === 'ArrowRight'
    || key === 'ArrowUp'
    || key === 'ArrowDown'
    || key === 'PageUp'
    || key === 'PageDown'
    || key === 'Home'
    || key === 'End'
);

interface ProgressBarProps {
    currentTime: MotionValue<number>;
    duration: number;
    onSeek: (time: number) => void;
    onSeekStart?: () => void;
    onSeekEnd?: () => void;
    primaryColor?: string;
    secondaryColor?: string;
    trackColor?: string;
    disabled?: boolean;
    edgeStyle?: 'rounded' | 'square';
    /** The collapsed floating capsule: mod buttons with hideWhenCollapsed stay out. */
    collapsed?: boolean;
    /**
     * 'line': the thin bar under the song in the compact capsule (progress-bar v3): no time labels,
     * a 3px track, and a taller invisible hit area so it can still be dragged.
     */
    variant?: 'default' | 'line';
    /** False for a bar that is not the song on screen: the chorus tick belongs to the lyrics shown. */
    chorusMarker?: boolean;
    /**
     * Optional minimum ms between non-forced playback-driven fill repaints. Used inside tiled
     * poster walls on Android so 60-120Hz progress ticks do not invalidate the whole wall layer
     * during touch scrolling; manual seeks (`bypassDrag`) and forced syncs always paint at once.
     */
    minUpdateIntervalMs?: number;
    /** Accessible name for the range input; defaults to the localized playback progress label. */
    ariaLabel?: string;
}


const formatTime = (time: number) => {
    if (!Number.isFinite(time) || time < 0) return '00:00';
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
};

const ProgressBar: React.FC<ProgressBarProps> = ({
    currentTime,
    duration,
    onSeek,
    onSeekStart,
    onSeekEnd,
    primaryColor = 'white',
    secondaryColor = 'rgba(255,255,255,0.5)',
    trackColor = 'rgba(255,255,255,0.1)',
    disabled = false,
    edgeStyle = 'rounded',
    collapsed = false,
    variant = 'default',
    chorusMarker = true,
    minUpdateIntervalMs = 0,
    ariaLabel,
}) => {
    const { t } = useTranslation();
    const resolvedAriaLabel = ariaLabel ?? t('android.actions.seekProgress');
    const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const isLine = variant === 'line';
    const progressRef = useRef<HTMLDivElement>(null);
    const thumbRef = useRef<HTMLDivElement>(null);
    const timeRef = useRef<HTMLSpanElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const isDraggingRef = useRef(false);
    const pendingKeySeekRef = useRef<number | null>(null);
    const keySeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastDisplayedSecondRef = useRef<number | null>(null);
    const lastInputSecondRef = useRef<number | null>(null);
    const trackDeviceWidthRef = useRef(0);
    const lastFillStepRef = useRef<number | null>(null);
    const lastFillPaintAtRef = useRef(0);
    const chorusFraction = useChorusMarkerFraction(duration, chorusMarker);

    const clearKeySeekTimer = useCallback(() => {
        if (keySeekTimerRef.current !== null) {
            clearTimeout(keySeekTimerRef.current);
            keySeekTimerRef.current = null;
        }
    }, []);

    // Keeps continuous progress on the compositor while coarse values update only when needed.
    const updateUI = useCallback((value: number, force = false, syncInput = true, bypassDrag = false) => {
        if (!bypassDrag && isDraggingRef.current) return;

        const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0;
        const clampedValue = safeDuration > 0 ? Math.min(safeValue, safeDuration) : safeValue;
        const displayedSecond = Math.floor(clampedValue);

        // Nothing is painted without a duration, and that is the fix for the flash at the start of
        // a blend: the app switches to the incoming track the moment the overlap begins, but its
        // duration arrives a beat later - automix logs the same gap as `no duration for this track
        // yet`. Treating unknown as zero drew one frame of empty bar and then snapped back, which
        // reads as the bar being re-created. Holding the last fill for those few frames is the only
        // honest option: the fraction is genuinely unknown until the denominator exists.
        // The capsule sits on a backdrop blur, so every clip-path write repaints it. A 4-minute song
        // moves the edge about two device pixels a second, so the fill is written only when its edge
        // reaches the next quarter device pixel instead of on every frame.
        const deviceWidth = trackDeviceWidthRef.current;
        const step = safeDuration > 0 ? getProgressFillStep(clampedValue / safeDuration, deviceWidth) : null;
        const fillMoved = force || step === null || step !== lastFillStepRef.current;
        if (progressRef.current && safeDuration > 0 && fillMoved) {
            const now = minUpdateIntervalMs > 0
                ? (typeof performance !== 'undefined' ? performance.now() : Date.now())
                : 0;
            const suspendedByPan = minUpdateIntervalMs > 0
                && !force
                && !bypassDrag
                && Boolean(progressRef.current.closest('.is-interacting'));
            const throttled = minUpdateIntervalMs > 0
                && !force
                && !bypassDrag
                && (now - lastFillPaintAtRef.current) < minUpdateIntervalMs;
            if (!suspendedByPan && !throttled) {
                lastFillStepRef.current = step;
                if (minUpdateIntervalMs > 0) lastFillPaintAtRef.current = now;
                const progress = step === null
                    ? Math.min(1, clampedValue / safeDuration)
                    : getProgressFillStepFraction(step, deviceWidth);
                const hiddenPercent = ((1 - progress) * 100).toFixed(4);
                progressRef.current.style.clipPath = edgeStyle === 'square'
                    ? `inset(0 ${hiddenPercent}% 0 0)`
                    : `inset(0 ${hiddenPercent}% 0 0 round 999px)`;
                // The thumb is invisible unless a mod styles it. Its full-width carrier moves by
                // translateX (percent of its own width = the track), so this stays compositor-only.
                if (thumbRef.current) {
                    thumbRef.current.style.transform = `translateX(${(progress * 100).toFixed(4)}%)`;
                }
            }
        }

        if (timeRef.current && (force || lastDisplayedSecondRef.current !== displayedSecond)) {
            timeRef.current.textContent = formatTime(clampedValue);
            lastDisplayedSecondRef.current = displayedSecond;
        }

        if (inputRef.current && (force || lastInputSecondRef.current !== displayedSecond)) {
            if (syncInput) {
                inputRef.current.value = clampedValue.toString();
            }
            inputRef.current.setAttribute('aria-valuetext', `${formatTime(clampedValue)} / ${formatTime(safeDuration)}`);
            lastInputSecondRef.current = displayedSecond;
        }
    }, [safeDuration, edgeStyle, minUpdateIntervalMs]);

    const flushPendingKeySeek = useCallback(() => {
        clearKeySeekTimer();
        const pending = pendingKeySeekRef.current;
        if (pending === null) return;
        pendingKeySeekRef.current = null;
        isDraggingRef.current = false;
        updateUI(pending, true);
        onSeek(pending);
        onSeekEnd?.();
    }, [clearKeySeekTimer, onSeek, onSeekEnd, updateUI]);

    useEffect(() => {
        if (!disabled) return;
        clearKeySeekTimer();
        pendingKeySeekRef.current = null;
        isDraggingRef.current = false;
    }, [clearKeySeekTimer, disabled]);

    useEffect(() => () => {
        clearKeySeekTimer();
    }, [clearKeySeekTimer]);

    useLayoutEffect(() => {
        updateUI(currentTime.get(), true);
    }, [currentTime, updateUI]);

    useMotionValueEvent(currentTime, 'change', (latest: number) => {
        updateUI(latest);
    });

    // Tracks the fill's width in device pixels for the quarter-pixel steps; a resize repaints once.
    useLayoutEffect(() => {
        const fill = progressRef.current;
        if (!fill || typeof ResizeObserver === 'undefined') return;
        // device-pixel-content-box also fires when the window moves to a screen with another scale.
        const observer = new ResizeObserver(([entry]) => {
            const deviceWidth = entry?.devicePixelContentBoxSize?.[0]?.inlineSize
                ?? fill.getBoundingClientRect().width * (window.devicePixelRatio || 1);
            if (deviceWidth === trackDeviceWidthRef.current) return;
            trackDeviceWidthRef.current = deviceWidth;
            updateUI(currentTime.get(), true);
        });
        try {
            observer.observe(fill, { box: 'device-pixel-content-box' });
        } catch {
            observer.observe(fill);
        }
        return () => observer.disconnect();
    }, [currentTime, updateUI]);

    const handleInput = (e: React.FormEvent<HTMLInputElement>) => {
        if (disabled) {
            return;
        }
        const val = Number(e.currentTarget.value);
        updateUI(val, false, false, true);
        // iOS Safari bug: 点击的时候触发 pointerup 事件会早于 input 事件，导致点击失效
        // chromium：pointerdown → input → pointerup
        // iOS Safari：pointerdown → pointerup → input （why?）
        // 这里补偿一次 onSeek 进行适配
        if (!isDraggingRef.current && pendingKeySeekRef.current === null) {
            onSeek(val);
        }
    };

    const handleSeekStart = (e: React.PointerEvent<HTMLInputElement>) => {
        if (disabled) return;
        clearKeySeekTimer();
        pendingKeySeekRef.current = null;
        isDraggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        onSeekStart?.();
    };

    const handleSeekEnd = (e: React.PointerEvent<HTMLInputElement>) => {
        if (disabled) return;
        const value = Number(e.currentTarget.value);
        isDraggingRef.current = false;
        updateUI(value, true);
        onSeek(value);
        onSeekEnd?.();
    };

    const handleSeekCancel = () => {
        clearKeySeekTimer();
        pendingKeySeekRef.current = null;
        isDraggingRef.current = false;
        updateUI(currentTime.get(), true);
        onSeekEnd?.();
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (disabled || !isScrubberSeekKey(e.key)) return;
        e.preventDefault();
        e.stopPropagation();

        const currentInputVal = Number(e.currentTarget.value);
        const base = pendingKeySeekRef.current
            ?? (Number.isFinite(currentInputVal) ? currentInputVal : currentTime.get());

        let rawNext = base;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            rawNext = base - KEY_SEEK_STEP_SEC;
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            rawNext = base + KEY_SEEK_STEP_SEC;
        } else if (e.key === 'PageDown') {
            rawNext = base - KEY_SEEK_COARSE_STEP_SEC;
        } else if (e.key === 'PageUp') {
            rawNext = base + KEY_SEEK_COARSE_STEP_SEC;
        } else if (e.key === 'Home') {
            rawNext = 0;
        } else if (e.key === 'End') {
            rawNext = safeDuration;
        }

        const next = Math.max(0, Math.min(safeDuration, rawNext));
        if (pendingKeySeekRef.current === null) {
            isDraggingRef.current = true;
            onSeekStart?.();
        }
        pendingKeySeekRef.current = next;
        updateUI(next, true, true, true);
        clearKeySeekTimer();
        keySeekTimerRef.current = setTimeout(() => {
            flushPendingKeySeek();
        }, KEY_SEEK_SETTLE_MS);
    };

    const handleKeyUp = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (disabled || !isScrubberSeekKey(e.key)) return;
        flushPendingKeySeek();
    };

    const handleBlur = () => {
        if (pendingKeySeekRef.current !== null) {
            flushPendingKeySeek();
        }
    };

    const foliumCtx = useFoliumProgressContext({
        currentTime,
        duration,
        onSeek,
        disabled,
        colors: { fill: primaryColor, track: trackColor, text: secondaryColor },
    });

    const initialValueText = `${formatTime(currentTime.get())} / ${formatTime(safeDuration)}`;

    return (
        <div
            className={`flex items-center w-full select-none ${isLine ? 'gap-2' : 'gap-3'}`}
            data-folium-part="progress.root"
            style={{
                '--folium-progress-fill': primaryColor,
                '--folium-progress-track': trackColor,
                '--folium-progress-text': secondaryColor,
            } as React.CSSProperties}
        >
            <FoliumProgressButtons slot="progress.leading" ctx={foliumCtx} collapsed={collapsed} />

            <span
                ref={timeRef}
                className={`text-[10px] font-mono font-medium opacity-60 w-8 text-right text-[var(--folium-progress-text)] ${isLine ? 'hidden' : ''}`}
                data-folium-part="progress.time"
            >
                00:00
            </span>

            <div
                className={`relative flex-1 flex items-center group bg-[var(--folium-progress-track)] ${isLine ? 'h-[3px]' : 'h-1.5'} ${edgeStyle === 'rounded' ? 'rounded-sm md:rounded-full' : ''} ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                data-folium-part="progress.track"
            >
                <input
                    ref={inputRef}
                    type="range"
                    min={0} max={duration || 100}
                    step={0.1}
                    disabled={disabled}
                    defaultValue={0}
                    aria-label={resolvedAriaLabel}
                    aria-valuetext={initialValueText}
                    onPointerDown={handleSeekStart}
                    onPointerUp={handleSeekEnd}
                    onPointerCancel={handleSeekCancel}
                    onKeyDown={handleKeyDown}
                    onKeyUp={handleKeyUp}
                    onBlur={handleBlur}
                    onInput={handleInput}
                    onChange={() => { }} // React requires this
                    onClick={(e) => e.stopPropagation()}
                    className={`peer absolute z-10 w-full opacity-0 ${isLine ? 'inset-x-0 -top-1.5 h-[calc(100%+12px)]' : 'inset-0 h-full'} ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                />
                <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute -inset-x-1 -inset-y-1.5 opacity-0 transition-opacity peer-focus-visible:opacity-100 ring-2 ring-[var(--folium-progress-fill)] ${edgeStyle === 'rounded' ? 'rounded-full' : 'rounded-sm'}`}
                />
                <div
                    ref={progressRef}
                    className={`absolute top-0 left-0 h-full pointer-events-none bg-[var(--folium-progress-fill)] ${edgeStyle === 'rounded' ? 'rounded-sm md:rounded-full' : ''}`}
                    data-folium-part="progress.fill"
                    style={{
                        width: '100%',
                        clipPath: edgeStyle === 'square'
                            ? 'inset(0 100% 0 0)'
                            : 'inset(0 100% 0 0 round 999px)',
                        willChange: 'clip-path',
                    }}
                />
                {chorusFraction !== null && (
                    // The chorus start: a thin tick in the fill colour that stands a little proud of
                    // the track, so it shows ahead of the fill and its ends still show once filled.
                    <div
                        className={`absolute top-1/2 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full pointer-events-none bg-[var(--folium-progress-fill)] opacity-50 ${isLine ? 'h-[7px]' : 'h-2.5'}`}
                        style={{ left: `${(chorusFraction * 100).toFixed(3)}%` }}
                        data-chorus-marker=""
                    />
                )}
                <div
                    ref={thumbRef}
                    className="absolute inset-0 pointer-events-none peer-focus-visible:[&_[data-folium-part='progress.thumb']]:opacity-100"
                    style={{ transform: 'translateX(0%)', willChange: 'transform' }}
                >
                    <div
                        className="absolute top-1/2 left-0 w-3 h-3 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 bg-[var(--folium-progress-fill)]"
                        data-folium-part="progress.thumb"
                    />
                </div>
                <SongNoteMarks duration={duration} onSeek={onSeek} disabled={disabled} />
                <FoliumProgressLayers ctx={foliumCtx} />
            </div>

            <span
                className={`text-[10px] font-mono font-medium opacity-60 w-8 text-[var(--folium-progress-text)] ${isLine ? 'hidden' : ''}`}
                data-folium-part="progress.duration"
            >
                {formatTime(duration)}
            </span>

            <FoliumProgressButtons slot="progress.trailing" ctx={foliumCtx} collapsed={collapsed} />
        </div>
    );
};

export default ProgressBar;
