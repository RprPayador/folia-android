import { useMemo, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { PlayerState, type Theme } from '../../../../types';
import { lyricCurrentTime } from '../../../../stores/motionSignals';
import {
    selectDisplayLyrics,
    selectDisplayPlayerState,
    selectDisplaySong,
    selectIsShowingTail,
    usePlaybackStore,
} from '../../../../stores/usePlaybackStore';
import { useThemeSettingsStore } from '../../../../stores/useThemeSettingsStore';
import { useTypographySettingsStore } from '../../../../stores/useTypographySettingsStore';
import { NO_LYRIC_LINES } from '../../../../utils/lyrics/noLyricLines';
import { useBackgroundLyricHoldStore } from '../../backgroundThrottling/backgroundLyricHoldStore';
import { useShownTheme } from '../../../visualizer/useShownTheme';
import { useVisualizerTunings } from '../../../visualizer/useVisualizerTunings';
import LatticeLyricsProvider from './LatticeLyricsProvider';
import type { LatticeLyricSource } from './types';

// src/components/app/lattice/lyrics/LatticeLyricsHost.tsx
// Builds LatticeLyricSource and lyricKeywordColoringEnabled inside the mounted Lattice subtree
// so root App never subscribes to currentLineIndex or visualizer tunings on Lattice's behalf.

export interface LatticeLyricsHostProps {
    theme: Theme;
    subtitleTheme: Theme;
    hideTranslationSubtitle: boolean;
    songKey: string;
    children: ReactNode;
}

export default function LatticeLyricsHost({
    theme,
    subtitleTheme,
    hideTranslationSubtitle,
    songKey,
    children,
}: LatticeLyricsHostProps) {
    const currentLineIndex = usePlaybackStore(state => state.currentLineIndex);
    const displaySong = usePlaybackStore(selectDisplaySong);
    const displayLyrics = usePlaybackStore(selectDisplayLyrics);
    const displayPlayerState = usePlaybackStore(selectDisplayPlayerState);
    const isShowingTail = usePlaybackStore(selectIsShowingTail);
    const backgroundLyricHeld = useBackgroundLyricHoldStore(state => state.held);
    const staticMode = useThemeSettingsStore(state => state.staticMode);
    const typography = useTypographySettingsStore(useShallow(state => ({
        showSubtitleTranslation: state.showSubtitleTranslation,
        subtitleContentMode: state.subtitleContentMode,
        showHarmonySubtitle: state.showHarmonySubtitle,
        harmonySubtitleBackground: state.harmonySubtitleBackground,
    })));
    const visualizerTunings = useVisualizerTunings();

    const liveThemes = useMemo(() => ({ theme, subtitleTheme }), [theme, subtitleTheme]);
    const shownThemes = useShownTheme(liveThemes, isShowingTail, displaySong?.id);

    const source = useMemo<LatticeLyricSource>(() => ({
        currentTime: lyricCurrentTime,
        currentLineIndex,
        lines: displayLyrics?.lines || NO_LYRIC_LINES,
        theme: shownThemes.theme,
        subtitleTheme: shownThemes.subtitleTheme,
        showSubtitleTranslation: typography.showSubtitleTranslation,
        hideTranslationSubtitle,
        subtitleContentMode: typography.subtitleContentMode,
        showHarmonySubtitle: typography.showHarmonySubtitle,
        harmonySubtitleBackground: typography.harmonySubtitleBackground,
        paused: displayPlayerState !== PlayerState.PLAYING || backgroundLyricHeld,
        staticMode,
    }), [
        backgroundLyricHeld,
        currentLineIndex,
        displayLyrics,
        displayPlayerState,
        hideTranslationSubtitle,
        shownThemes.subtitleTheme,
        shownThemes.theme,
        staticMode,
        typography.harmonySubtitleBackground,
        typography.showHarmonySubtitle,
        typography.showSubtitleTranslation,
        typography.subtitleContentMode,
    ]);

    return (
        <LatticeLyricsProvider
            source={source}
            songKey={songKey}
            keywordColoringEnabled={visualizerTunings.monet.keywordColoringEnabled}
        >
            {children}
        </LatticeLyricsProvider>
    );
}
