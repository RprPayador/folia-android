import type { MotionValue } from 'framer-motion';
import type { PlayerState, SongResult, ThemeMode, VisualizerMode } from '../../../types';
import type { AudioQualityPreference } from '../../../types/onlineMusic';

// Shared constants, types, formatting helpers, and fullscreen track-info layout math for the Android player overlay.

export interface AndroidPlayerOverlayProps {
    currentSong: SongResult | null;
    coverUrl: string | null;
    playerState: PlayerState;
    currentTime: MotionValue<number>;
    duration: number;
    loopMode: 'off' | 'all' | 'one';
    isLiked: boolean;
    isLocalLiked?: boolean;
    visualizerMode: VisualizerMode;
    audioQuality: AudioQualityPreference;
    playQueue: SongResult[];
    onBack: () => void;
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeek: (timeSec: number) => void;
    onToggleLoop: () => void;
    onToggleLike: () => void;
    onToggleLocalLike?: () => void;
    onToggleCloudLike?: () => void;
    onVisualizerModeChange: (mode: VisualizerMode) => void;
    onAudioQualityChange: (quality: AudioQualityPreference) => void;
    onPlaySong: (song: SongResult, queue: SongResult[]) => void;
    onOpenLattice?: () => void;
    onOpenSettings?: () => void;
    isDaylight?: boolean;
    bgMode?: ThemeMode;
    hasAiTheme?: boolean;
    hasCustomTheme?: boolean;
    isGeneratingTheme?: boolean;
    onSelectThemeMode?: (mode: ThemeMode) => void;
    onGenerateTheme?: () => unknown;
    onOpenThemePark?: () => void;
    onOpenAiSettings?: () => void;
}

/** DOM-driven lyric styles that run comfortably at 60fps with minimal GPU/thermal load on mobile devices. */
export const LIGHTWEIGHT_VISUALIZER_MODES: ReadonlySet<string> = new Set<string>([
    'monet',
    'classic',
    'cadenza',
    'partita',
    'cappella',
    'still',
    'fume',
]);

export const LARGE_ARTWORK_PX = 600;
export const HEADER_ARTWORK_PX = 256;
export const QUEUE_THUMB_PX = 96;
export const QUEUE_ROW_HEIGHT = 62;
/** Duration (ms) for the fullscreen HUD header/footer fade-out when transitioning back to split-landscape. */
export const FULLSCREEN_HUD_EXIT_MS = 220;

export const formatClock = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const whole = Math.floor(seconds);
    const min = Math.floor(whole / 60);
    const sec = whole % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
};

export const readSafeBottomPx = (): number => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
    const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--folia-safe-bottom').trim();
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

/** 控件隐去的过渡类：显示时立刻接上，隐藏时淡出并停止接指针。 */
export const hudFade = (visible: boolean): string => (visible
    ? 'pointer-events-auto opacity-100'
    : 'pointer-events-none opacity-0');

export interface FullscreenTrackInfoLayout {
    translateX: number;
    translateY: number;
    coverSizePx: number;
    containerClass: string;
    coverClass: string;
    titleClass: string;
    artistClass: string;
    discIconSize: number;
}

/**
 * Computes fullscreen player top track-info positioning and sizing:
 * - HUD visible: preserves original layout beside the Back button (`translateX: 0, translateY: 0`).
 * - HUD hidden: slides smoothly into the top-left safe corner where the hidden Back button sat;
 *   on tablets (e.g., Tab S8U) enlarges cover & typography for balanced large-screen proportion.
 */
export const resolveFullscreenTrackInfoLayout = ({
    isTablet,
    isPhoneLandscape,
    hudVisible,
}: {
    isTablet: boolean;
    isPhoneLandscape: boolean;
    hudVisible: boolean;
}): FullscreenTrackInfoLayout => {
    if (isTablet) {
        if (!hudVisible) {
            return {
                translateX: -54,
                translateY: 2,
                coverSizePx: 84,
                containerClass: 'max-w-[560px] gap-4',
                coverClass: 'h-[84px] w-[84px] rounded-2xl',
                titleClass: 'text-[22px]',
                artistClass: 'mt-1 text-[16px]',
                discIconSize: 30,
            };
        }
        return {
            translateX: 0,
            translateY: 0,
            coverSizePx: 64,
            containerClass: 'max-w-[460px] gap-3.5',
            coverClass: 'h-16 w-16 rounded-xl',
            titleClass: 'text-[18px]',
            artistClass: 'mt-0.5 text-[14px]',
            discIconSize: 24,
        };
    }

    if (isPhoneLandscape) {
        return {
            translateX: hudVisible ? 0 : -58,
            translateY: hudVisible ? 0 : -2,
            coverSizePx: hudVisible ? 44 : 40,
            containerClass: 'max-w-[420px] gap-2.5',
            coverClass: hudVisible ? 'h-11 w-11 rounded-[8px]' : 'h-10 w-10 rounded-[8px]',
            titleClass: hudVisible ? 'text-[14px]' : 'text-[13.5px]',
            artistClass: 'mt-0.5 text-[11.5px]',
            discIconSize: 18,
        };
    }

    return {
        translateX: hudVisible ? 0 : -58,
        translateY: hudVisible ? 0 : -4,
        coverSizePx: hudVisible ? 52 : 46,
        containerClass: hudVisible ? 'gap-3' : 'max-w-[280px] gap-2.5',
        coverClass: hudVisible ? 'h-[52px] w-[52px] rounded-[10px]' : 'h-[46px] w-[46px] rounded-[9px]',
        titleClass: hudVisible ? 'text-[15.5px]' : 'text-[14.5px]',
        artistClass: hudVisible ? 'mt-0.5 text-[12.5px]' : 'mt-0.5 text-[12px]',
        discIconSize: 20,
    };
};
