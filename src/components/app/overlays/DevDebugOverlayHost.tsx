import React, { useMemo } from 'react';
import type { MotionValue } from 'framer-motion';
import type { DualTheme, LyricData, PlayerState, SongResult, ThemeMode } from '../../../types';
import { usePlaybackStore } from '../../../stores/usePlaybackStore';
import { useVisualizerSettingsStore } from '../../../stores/useVisualizerSettingsStore';
import { useAppViewStore } from '../../../stores/useAppViewStore';
import { buildDebugSnapshot } from '../presentation/buildDebugSnapshot';
import DevDebugOverlay, { type DevDebugSnapshot } from '../../DevDebugOverlay';

// src/components/app/overlays/DevDebugOverlayHost.tsx
// Isolates the currentLineIndex subscription and buildDebugSnapshot assembly so root App
// does not re-render on every lyric line when the developer debug overlay is closed.

type BuildDebugSnapshotParams = Parameters<typeof buildDebugSnapshot>[0];

export interface DevDebugOverlayHostProps {
    shortcutLabel: string;
    currentSong: SongResult | null;
    playerState: PlayerState;
    lyrics: LyricData | null;
    audioSrc: string | null;
    coverUrl: string | null;
    nowPlayingDebug: BuildDebugSnapshotParams['nowPlayingDebug'];
    themeMode: ThemeMode;
    activeDualTheme: DualTheme;
    currentTime: MotionValue<number>;
    lyricCurrentTime: MotionValue<number>;
    isDaylight: boolean;
    onClose: () => void;
}

const DevDebugOverlayHost: React.FC<DevDebugOverlayHostProps> = ({
    shortcutLabel,
    currentSong,
    playerState,
    lyrics,
    audioSrc,
    coverUrl,
    nowPlayingDebug,
    themeMode,
    activeDualTheme,
    currentTime,
    lyricCurrentTime,
    isDaylight,
    onClose,
}) => {
    const currentLineIndex = usePlaybackStore(state => state.currentLineIndex);
    const currentView = useAppViewStore(state => state.view);
    const visualizerMode = useVisualizerSettingsStore(state => state.visualizerMode);

    const snapshot = useMemo(() => buildDebugSnapshot({
        shortcutLabel,
        currentSong,
        currentView,
        playerState,
        visualizerMode,
        lyrics,
        currentLineIndex,
        currentTimeValue: currentTime.get(),
        audioSrc,
        coverUrl,
        nowPlayingDebug,
        themeMode,
        activeDualTheme,
    }), [
        activeDualTheme,
        audioSrc,
        coverUrl,
        currentLineIndex,
        currentSong,
        currentTime,
        currentView,
        lyrics,
        nowPlayingDebug,
        playerState,
        shortcutLabel,
        themeMode,
        visualizerMode,
    ]);

    return (
        <DevDebugOverlay
            snapshot={snapshot as unknown as DevDebugSnapshot}
            currentTime={currentTime}
            lyricCurrentTime={lyricCurrentTime}
            isDaylight={isDaylight}
            onClose={onClose}
        />
    );
};

export default React.memo(DevDebugOverlayHost);
