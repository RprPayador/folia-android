import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWallChromeIdle } from '../wall/useWallChromeIdle';

// Auto-hiding return pill shown on Android when viewing Bravais classic library so it never permanently covers wall cards.

/** Idle threshold before the touch library return button fades out (4.5s, within the 4-5s UX window). */
export const TOUCH_LIBRARY_HINT_IDLE_MS = 4500;

export interface AndroidTouchLibraryReturnButtonProps {
    onReturn: () => void;
    idleMs?: number;
}

export const AndroidTouchLibraryReturnButton: React.FC<AndroidTouchLibraryReturnButtonProps> = ({
    onReturn,
    idleMs = TOUCH_LIBRARY_HINT_IDLE_MS,
}) => {
    const { t } = useTranslation();
    const [mouseHovered, setMouseHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    // Keep visible while mouse-hovered or keyboard-focused; never latch on synthetic touch hover.
    const isIdle = useWallChromeIdle(!mouseHovered && !focused, idleMs);

    return (
        <button
            type="button"
            onClick={onReturn}
            onPointerEnter={event => {
                if (event.pointerType === 'mouse') setMouseHovered(true);
            }}
            onPointerLeave={event => {
                if (event.pointerType === 'mouse') setMouseHovered(false);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            tabIndex={isIdle ? -1 : 0}
            aria-hidden={isIdle || undefined}
            data-testid="android-touch-library-return"
            data-idle={isIdle ? 'true' : 'false'}
            className={`android-touch-target fixed right-4 z-[95] inline-flex items-center rounded-full border border-white/15 bg-zinc-900/95 px-4 text-sm font-semibold text-white shadow-xl transition-opacity duration-300 ${
                isIdle ? 'pointer-events-none opacity-0' : 'pointer-events-auto opacity-100'
            }`}
            style={{
                top: 'calc(var(--folia-safe-top, 0px) + 12px)',
                right: 'calc(var(--folia-safe-right, 0px) + 16px)',
                // Own tiny compositor layer prevents Blink from squashing this top-right pill with
                // top-left `.lattice-back` into a full-viewport 1480x924 overlap layer during scroll.
                transform: 'translateZ(0)',
            }}
        >
            {t('android.actions.touchLibrary')}
        </button>
    );
};
