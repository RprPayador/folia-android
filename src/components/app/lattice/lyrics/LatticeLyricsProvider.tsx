import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { LatticeLyricSource } from './types';

// src/components/app/lattice/lyrics/LatticeLyricsProvider.tsx
export type LatticeLyricContext = LatticeLyricSource & { songKey: string; keywordColoringEnabled: boolean };
const Context = createContext<LatticeLyricContext | null>(null);
// Separate context for the screen-reader line index so line advances never re-render the Pixi canvas
// host or harmony overlay, both of which follow the `currentTime` MotionValue directly.
const LineIndexContext = createContext<number>(-1);
export const useLatticeLyrics = () => useContext(Context);
export const useLatticeLyricLineIndex = () => useContext(LineIndexContext);

export default function LatticeLyricsProvider({ source, songKey, keywordColoringEnabled, children }: {
    source: LatticeLyricSource; songKey: string; keywordColoringEnabled: boolean; children: ReactNode;
}) {
    // Select explicitly: the source may structurally contain global font scales and player-only showText.
    const { currentTime, currentLineIndex, lines, theme, subtitleTheme, showSubtitleTranslation,
        hideTranslationSubtitle, subtitleContentMode, showHarmonySubtitle, harmonySubtitleBackground, paused, staticMode } = source;
    const value = useMemo(() => ({ currentTime, currentLineIndex: -1, lines, theme, subtitleTheme,
        showSubtitleTranslation, hideTranslationSubtitle, subtitleContentMode, showHarmonySubtitle, harmonySubtitleBackground,
        paused, staticMode, songKey, keywordColoringEnabled }),
    [currentTime, lines, theme, subtitleTheme, showSubtitleTranslation,
        hideTranslationSubtitle, subtitleContentMode, showHarmonySubtitle, harmonySubtitleBackground,
        paused, staticMode, songKey, keywordColoringEnabled]);
    return (
        <Context.Provider value={value}>
            <LineIndexContext.Provider value={currentLineIndex}>
                {children}
            </LineIndexContext.Provider>
        </Context.Provider>
    );
}
