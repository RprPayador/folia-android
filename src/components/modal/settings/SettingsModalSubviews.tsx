import React, { lazy, Suspense } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { MotionValue } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import type { DualTheme, LyricData, SongResult, Theme } from '../../../types';
import type { ThemeCacheSongKey } from '../../../services/themeCache';
import type { VisualizerSettingsSection } from '../../../stores/useSettingsModalStore';
import VisPlayground from '../../visualizer/window/VisPlayground';
import { useVisualizerTunings } from '../../visualizer/useVisualizerTunings';
import { backgroundTuningConfig, getBackgroundTunings } from '../../visualizer/tuningRegistry';
import ThemePark from '../ThemePark';
import SceneWindow from '../../scenes/settings/SceneWindow';
import LyricFilterSettingsModal from '../LyricFilterSettingsModal';
import type { LyricFilterDraft } from '../LyricFilterSettingsModal';
import GlobalLyricOffsetModal from './GlobalLyricOffsetModal';
import { AiHelpPromptModal } from '../AiHelpPromptModal';
import ReleaseNotesDialog from '../ReleaseNotesDialog';
import { useVisualizerSettingsStore, type VisualizerSettingsState } from '../../../stores/useVisualizerSettingsStore';
import { useVisualizerAssetStore } from '../../../stores/useVisualizerAssetStore';
import { useLyricSettingsStore } from '../../../stores/useLyricSettingsStore';
import { useTypographySettingsStore } from '../../../stores/useTypographySettingsStore';
import { usePlayerChromeSettingsStore } from '../../../stores/usePlayerChromeSettingsStore';
import { useThemeSettingsStore } from '../../../stores/useThemeSettingsStore';

// Renders the 8 nested subviews owned by SettingsModal and isolates visualizer/typography/lyric store subscriptions to subview boundaries.

// The mods window (installed mods and the market), loaded when it is first opened.
const ModsWindow = lazy(() => import('../../../mods/market/ModsWindow'));

type SubviewVisualizerState = Pick<
    VisualizerSettingsState,
    | 'visualizerMode'
    | 'visualizerOpacity'
    | 'visualizerBackgroundMode'
    | 'backgroundOpacity'
    | 'disableVisualizerVignette'
    | 'disableVisualizerGeometricBackground'
    | 'urlBackgroundList'
    | 'urlBackgroundSelectedId'
> & Record<string, unknown>;

const selectSubviewVisualizerState = (state: VisualizerSettingsState): SubviewVisualizerState => {
    const record = state as unknown as Record<string, unknown>;
    const selected: SubviewVisualizerState = {
        visualizerMode: state.visualizerMode,
        visualizerOpacity: state.visualizerOpacity,
        visualizerBackgroundMode: state.visualizerBackgroundMode,
        backgroundOpacity: state.backgroundOpacity,
        disableVisualizerVignette: state.disableVisualizerVignette,
        disableVisualizerGeometricBackground: state.disableVisualizerGeometricBackground,
        urlBackgroundList: state.urlBackgroundList,
        urlBackgroundSelectedId: state.urlBackgroundSelectedId,
    };
    for (const tuning of getBackgroundTunings()) {
        selected[tuning.settingsKey] = record[tuning.settingsKey];
    }
    return selected;
};

interface VisPlaygroundSubviewProps {
    theme?: Theme;
    isDaylight: boolean;
    initialVisualizerSection: VisualizerSettingsSection | null;
    onClose: () => void;
}

const VisPlaygroundSubview: React.FC<VisPlaygroundSubviewProps> = ({
    theme,
    isDaylight,
    initialVisualizerSection,
    onClose,
}) => {
    const { useCoverColorBg, staticMode } = useThemeSettingsStore(useShallow(state => ({
        useCoverColorBg: state.useCoverColorBg,
        staticMode: state.staticMode,
    })));
    const onToggleCoverColorBg = useThemeSettingsStore(state => state.handleToggleCoverColorBg);
    const transparentPlayerBackground = usePlayerChromeSettingsStore(state => state.transparentPlayerBackground);
    const {
        lyricsCustomFontFamily,
        lyricsCustomFontLabel,
        hidePlayerTranslationSubtitle,
        showSubtitleTranslation,
        subtitleContentMode,
        subtitleOverlayLayout,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        showHarmonySubtitle,
        harmonySubtitleBackground,
        lyricsFontStyle,
        lyricsFontScale,
        subtitleFontScale,
        lyricsFontWeight,
        lyricsFontFallbackFamilies,
        subtitleFontInheritsLyrics,
        subtitleFontStyle,
        subtitleFontWeight,
        subtitleFontFamily,
        subtitleFontFallbackFamilies,
    } = useTypographySettingsStore(useShallow(state => ({
        lyricsCustomFontFamily: state.lyricsCustomFont?.family ?? null,
        lyricsCustomFontLabel: state.lyricsCustomFont?.label ?? null,
        hidePlayerTranslationSubtitle: state.hidePlayerTranslationSubtitle,
        showSubtitleTranslation: state.showSubtitleTranslation,
        subtitleContentMode: state.subtitleContentMode,
        subtitleOverlayLayout: state.subtitleOverlayLayout,
        subtitleOverlayOpacity: state.subtitleOverlayOpacity,
        subtitleOverlayBackground: state.subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur: state.subtitleUpcomingLyricsBlur,
        showHarmonySubtitle: state.showHarmonySubtitle,
        harmonySubtitleBackground: state.harmonySubtitleBackground,
        lyricsFontStyle: state.lyricsFontStyle,
        lyricsFontScale: state.lyricsFontScale,
        subtitleFontScale: state.subtitleFontScale,
        lyricsFontWeight: state.lyricsFontWeight,
        lyricsFontFallbackFamilies: state.lyricsFontFallbackFamilies,
        subtitleFontInheritsLyrics: state.subtitleFontInheritsLyrics,
        subtitleFontStyle: state.subtitleFontStyle,
        subtitleFontWeight: state.subtitleFontWeight,
        subtitleFontFamily: state.subtitleFontFamily,
        subtitleFontFallbackFamilies: state.subtitleFontFallbackFamilies,
    })));
    const typographyActions = useTypographySettingsStore.getState();
    const visualizerSettings = useVisualizerSettingsStore(useShallow(selectSubviewVisualizerState));
    const visualizerActions = useVisualizerSettingsStore.getState();
    const {
        monetBackgroundImage,
        isLoadingMonetBackgroundImage,
    } = useVisualizerAssetStore(useShallow(state => ({
        monetBackgroundImage: state.monetBackgroundImage,
        isLoadingMonetBackgroundImage: state.isLoadingMonetBackgroundImage,
    })));

    return (
        <VisPlayground
            theme={theme}
            isDaylight={isDaylight}
            visualizerMode={visualizerSettings.visualizerMode}
            initialEditSection={initialVisualizerSection ?? 'visualizer'}
            visualizerOpacity={visualizerSettings.visualizerOpacity}
            staticMode={staticMode}
            backgroundConfig={{
                mode: visualizerSettings.visualizerBackgroundMode,
                transparent: transparentPlayerBackground,
                common: {
                    useCoverColorBg,
                    opacity: visualizerSettings.backgroundOpacity,
                    disableVignette: visualizerSettings.disableVisualizerVignette,
                    disableGeometricBackground: visualizerSettings.disableVisualizerGeometricBackground,
                },
                customImage: monetBackgroundImage,
                ...backgroundTuningConfig(visualizerSettings),
                url: {
                    items: visualizerSettings.urlBackgroundList,
                    selectedId: visualizerSettings.urlBackgroundSelectedId,
                },
            }}
            backgroundActions={{
                onModeChange: visualizerActions.handleSetVisualizerBackgroundMode,
                common: {
                    onCoverColorChange: onToggleCoverColorBg,
                    onOpacityChange: visualizerActions.handleSetBackgroundOpacity,
                    onDisableVignetteChange: visualizerActions.handleToggleDisableVisualizerVignette,
                    onDisableGeometricChange: visualizerActions.handleToggleDisableVisualizerGeometricBackground,
                },
                customImage: {
                    onUpload: visualizerActions.handleUploadMonetBackgroundImage,
                    onClear: visualizerActions.handleClearMonetBackgroundImage,
                    isLoading: isLoadingMonetBackgroundImage,
                },
                url: {
                    onAdd: visualizerActions.handleAddUrlBackgroundItem,
                    onUpdate: visualizerActions.handleUpdateUrlBackgroundItem,
                    onDelete: visualizerActions.handleDeleteUrlBackgroundItem,
                    onSelect: visualizerActions.handleSetUrlBackgroundSelectedId,
                },
            }}
            hideTranslationSubtitle={hidePlayerTranslationSubtitle}
            showSubtitleTranslation={showSubtitleTranslation}
            subtitleContentMode={subtitleContentMode}
            subtitleOverlayLayout={subtitleOverlayLayout}
            subtitleOverlayOpacity={subtitleOverlayOpacity}
            subtitleOverlayBackground={subtitleOverlayBackground}
            subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
            showHarmonySubtitle={showHarmonySubtitle}
            harmonySubtitleBackground={harmonySubtitleBackground}
            fontStyle={lyricsFontStyle}
            fontScale={lyricsFontScale}
            subtitleFontScale={subtitleFontScale}
            fontWeight={lyricsFontWeight}
            customFontFamily={lyricsCustomFontFamily}
            customFontLabel={lyricsCustomFontLabel}
            fontFallbackFamilies={lyricsFontFallbackFamilies}
            subtitleFontInheritsLyrics={subtitleFontInheritsLyrics}
            subtitleFontStyle={subtitleFontStyle}
            subtitleFontWeight={subtitleFontWeight}
            subtitleFontFamily={subtitleFontFamily}
            subtitleFontFallbackFamilies={subtitleFontFallbackFamilies}
            onFontStyleChange={typographyActions.handleSetLyricsFontStyle}
            onFontScaleChange={typographyActions.handleSetLyricsFontScale}
            onSubtitleFontScaleChange={typographyActions.handleSetSubtitleFontScale}
            onFontWeightChange={typographyActions.handleSetLyricsFontWeight}
            onCustomFontChange={typographyActions.handleSetLyricsCustomFont}
            onUploadCustomFont={typographyActions.handleUploadLyricsCustomFont}
            onFontFallbackFamiliesChange={typographyActions.handleSetLyricsFontFallbackFamilies}
            onSubtitleFontInheritsLyricsChange={typographyActions.handleSetSubtitleFontInheritsLyrics}
            onSubtitleFontStyleChange={typographyActions.handleSetSubtitleFontStyle}
            onSubtitleFontWeightChange={typographyActions.handleSetSubtitleFontWeight}
            onSubtitleFontFamilyChange={typographyActions.handleSetSubtitleFontFamily}
            onSubtitleFontFallbackFamiliesChange={typographyActions.handleSetSubtitleFontFallbackFamilies}
            onVisualizerModeChange={visualizerActions.handleSetVisualizerMode}
            onVisualizerOpacityChange={visualizerActions.handleSetVisualizerOpacity}
            onToggleHideTranslationSubtitle={typographyActions.handleToggleHidePlayerTranslationSubtitle}
            onToggleShowSubtitleTranslation={typographyActions.handleToggleShowSubtitleTranslation}
            onSubtitleContentModeChange={typographyActions.handleSetSubtitleContentMode}
            onSubtitleOverlayLayoutChange={typographyActions.handleSetSubtitleOverlayLayout}
            onSubtitleOverlayOpacityChange={typographyActions.handleSetSubtitleOverlayOpacity}
            onToggleSubtitleOverlayBackground={typographyActions.handleToggleSubtitleOverlayBackground}
            onToggleSubtitleUpcomingLyricsBlur={typographyActions.handleToggleSubtitleUpcomingLyricsBlur}
            onToggleShowHarmonySubtitle={typographyActions.handleToggleShowHarmonySubtitle}
            onToggleHarmonySubtitleBackground={typographyActions.handleToggleHarmonySubtitleBackground}
            onClose={onClose}
        />
    );
};

interface ThemeParkSubviewProps {
    themeParkInitialTheme: DualTheme;
    isDaylight: boolean;
    onSaveCustomTheme: (dualTheme: DualTheme) => void;
    onSaveAiTheme: (dualTheme: DualTheme, song: SongResult | null, songKey: ThemeCacheSongKey | null) => void;
    onClose: () => void;
}

const ThemeParkSubview: React.FC<ThemeParkSubviewProps> = ({
    themeParkInitialTheme,
    isDaylight,
    onSaveCustomTheme,
    onSaveAiTheme,
    onClose,
}) => {
    const { useCoverColorBg, staticMode } = useThemeSettingsStore(useShallow(state => ({
        useCoverColorBg: state.useCoverColorBg,
        staticMode: state.staticMode,
    })));
    const {
        showSubtitleTranslation,
        subtitleContentMode,
        subtitleOverlayLayout,
        lyricsFontStyle,
        lyricsFontScale,
        lyricsFontWeight,
        lyricsCustomFontFamily,
    } = useTypographySettingsStore(useShallow(state => ({
        showSubtitleTranslation: state.showSubtitleTranslation,
        subtitleContentMode: state.subtitleContentMode,
        subtitleOverlayLayout: state.subtitleOverlayLayout,
        lyricsFontStyle: state.lyricsFontStyle,
        lyricsFontScale: state.lyricsFontScale,
        lyricsFontWeight: state.lyricsFontWeight,
        lyricsCustomFontFamily: state.lyricsCustomFont?.family ?? null,
    })));
    const visualizerSettings = useVisualizerSettingsStore(useShallow(selectSubviewVisualizerState));
    const visualizerTunings = useVisualizerTunings();
    const {
        cappellaCustomEmojiImages,
        cappellaCustomAvatarImages,
        monetBackgroundImage,
        monetPortraitImage,
    } = useVisualizerAssetStore(useShallow(state => ({
        cappellaCustomEmojiImages: state.cappellaCustomEmojiImages,
        cappellaCustomAvatarImages: state.cappellaCustomAvatarImages,
        monetBackgroundImage: state.monetBackgroundImage,
        monetPortraitImage: state.monetPortraitImage,
    })));

    return (
        <ThemePark
            initialTheme={themeParkInitialTheme}
            isDaylight={isDaylight}
            visualizerMode={visualizerSettings.visualizerMode}
            visualizerTunings={visualizerTunings}
            staticMode={staticMode}
            visualizerOpacity={visualizerSettings.visualizerOpacity}
            backgroundConfig={{
                mode: visualizerSettings.visualizerBackgroundMode,
                common: {
                    useCoverColorBg,
                    opacity: visualizerSettings.backgroundOpacity,
                    disableVignette: visualizerSettings.disableVisualizerVignette,
                    disableGeometricBackground: visualizerSettings.disableVisualizerGeometricBackground,
                },
                customImage: monetBackgroundImage,
                ...backgroundTuningConfig(visualizerSettings),
                url: {
                    items: visualizerSettings.urlBackgroundList,
                    selectedId: visualizerSettings.urlBackgroundSelectedId,
                },
            }}
            cappellaCustomEmojiImages={cappellaCustomEmojiImages}
            cappellaCustomAvatarImages={cappellaCustomAvatarImages}
            monetPortraitImage={monetPortraitImage}
            showSubtitleTranslation={showSubtitleTranslation}
            subtitleContentMode={subtitleContentMode}
            subtitleOverlayLayout={subtitleOverlayLayout}
            lyricsFontStyle={lyricsFontStyle}
            lyricsFontScale={lyricsFontScale}
            lyricsFontWeight={lyricsFontWeight}
            lyricsCustomFontFamily={lyricsCustomFontFamily}
            onSaveCustomTheme={onSaveCustomTheme}
            onSaveAiTheme={onSaveAiTheme}
            onClose={onClose}
        />
    );
};

interface LyricFilterSettingsSubviewProps {
    isDaylight: boolean;
    currentSongTitle?: string | null;
    loadLyricFilterPreview: () => Promise<LyricData | null>;
    onClose: () => void;
    onSave: (draft: LyricFilterDraft) => Promise<void> | void;
}

const LyricFilterSettingsSubview: React.FC<LyricFilterSettingsSubviewProps> = ({
    isDaylight,
    currentSongTitle,
    loadLyricFilterPreview,
    onClose,
    onSave,
}) => {
    const {
        lyricLineRules,
        lyricStaffPolicy,
        lyricStaffMinDwellSeconds,
        lyricStaffAbsorbMode,
        lyricStaffPattern,
    } = useLyricSettingsStore(useShallow(state => ({
        lyricLineRules: state.lyricLineRules,
        lyricStaffPolicy: state.lyricStaffPolicy,
        lyricStaffMinDwellSeconds: state.lyricStaffMinDwellSeconds,
        lyricStaffAbsorbMode: state.lyricStaffAbsorbMode,
        lyricStaffPattern: state.lyricStaffPattern,
    })));

    return (
        <LyricFilterSettingsModal
            isOpen
            isDaylight={isDaylight}
            currentSongTitle={currentSongTitle}
            initialRules={lyricLineRules}
            initialStaffPolicy={lyricStaffPolicy}
            initialStaffMinDwellSeconds={lyricStaffMinDwellSeconds}
            initialStaffAbsorbMode={lyricStaffAbsorbMode}
            initialStaffPattern={lyricStaffPattern}
            loadPreviewLyrics={loadLyricFilterPreview}
            onClose={onClose}
            onSave={onSave}
        />
    );
};

export interface SettingsModalSubviewsProps {
    theme?: Theme;
    isDaylight: boolean;
    initialVisualizerSection: VisualizerSettingsSection | null;
    themeParkInitialTheme: DualTheme;
    currentSongTitle?: string | null;
    currentLyrics: LyricData | null;
    lyricCurrentTime: MotionValue<number>;
    loadLyricFilterPreview: () => Promise<LyricData | null>;
    onSaveLyricFilterPattern: (draft: LyricFilterDraft) => Promise<void> | void;
    onSaveCustomTheme: (dualTheme: DualTheme) => void;
    onSaveAiTheme: (dualTheme: DualTheme, song: SongResult | null, songKey: ThemeCacheSongKey | null) => void;
    showVisPlayground: boolean;
    showThemePark: boolean;
    showSceneWindow: boolean;
    showModsWindow: boolean;
    showLyricFilterSettings: boolean;
    showGlobalLyricOffset: boolean;
    showAiHelpPrompt: boolean;
    showReleaseNotes: boolean;
    onCloseVisPlayground: () => void;
    onCloseThemePark: () => void;
    onDismissThemePark: () => void;
    onCloseSceneWindow: () => void;
    onCloseModsWindow: () => void;
    onCloseLyricFilterSettings: () => void;
    onCloseGlobalLyricOffset: () => void;
    onCloseAiHelpPrompt: () => void;
    onCloseReleaseNotes: () => void;
}

export const SettingsModalSubviews: React.FC<SettingsModalSubviewsProps> = ({
    theme,
    isDaylight,
    initialVisualizerSection,
    themeParkInitialTheme,
    currentSongTitle,
    currentLyrics,
    lyricCurrentTime,
    loadLyricFilterPreview,
    onSaveLyricFilterPattern,
    onSaveCustomTheme,
    onSaveAiTheme,
    showVisPlayground,
    showThemePark,
    showSceneWindow,
    showModsWindow,
    showLyricFilterSettings,
    showGlobalLyricOffset,
    showAiHelpPrompt,
    showReleaseNotes,
    onCloseVisPlayground,
    onCloseThemePark,
    onDismissThemePark,
    onCloseSceneWindow,
    onCloseModsWindow,
    onCloseLyricFilterSettings,
    onCloseGlobalLyricOffset,
    onCloseAiHelpPrompt,
    onCloseReleaseNotes,
}) => (
    <>
        <AnimatePresence>
            {showVisPlayground && (
                <VisPlaygroundSubview
                    theme={theme}
                    isDaylight={isDaylight}
                    initialVisualizerSection={initialVisualizerSection}
                    onClose={onCloseVisPlayground}
                />
            )}
        </AnimatePresence>
        <AnimatePresence>
            {showThemePark && (
                <ThemeParkSubview
                    themeParkInitialTheme={themeParkInitialTheme}
                    isDaylight={isDaylight}
                    onSaveCustomTheme={(dualTheme) => {
                        onSaveCustomTheme(dualTheme);
                        onDismissThemePark();
                    }}
                    onSaveAiTheme={(dualTheme, song, songKey) => {
                        onSaveAiTheme(dualTheme, song, songKey);
                        onDismissThemePark();
                    }}
                    onClose={onCloseThemePark}
                />
            )}
        </AnimatePresence>
        <AnimatePresence>
            {showSceneWindow && (
                <SceneWindow
                    isDaylight={isDaylight}
                    theme={theme}
                    onClose={onCloseSceneWindow}
                />
            )}
        </AnimatePresence>
        <AnimatePresence>
            {showModsWindow && (
                <Suspense fallback={null}>
                    <ModsWindow
                        isDaylight={isDaylight}
                        theme={theme ?? null}
                        onClose={onCloseModsWindow}
                    />
                </Suspense>
            )}
        </AnimatePresence>

        {showLyricFilterSettings && (
            <LyricFilterSettingsSubview
                isDaylight={isDaylight}
                currentSongTitle={currentSongTitle}
                loadLyricFilterPreview={loadLyricFilterPreview}
                onClose={onCloseLyricFilterSettings}
                onSave={onSaveLyricFilterPattern}
            />
        )}
        <GlobalLyricOffsetModal
            isOpen={showGlobalLyricOffset}
            isDaylight={isDaylight}
            lyrics={currentLyrics}
            lyricCurrentTime={lyricCurrentTime}
            onClose={onCloseGlobalLyricOffset}
        />
        <AiHelpPromptModal
            isOpen={showAiHelpPrompt}
            isDaylight={isDaylight}
            onClose={onCloseAiHelpPrompt}
        />
        <ReleaseNotesDialog
            isOpen={showReleaseNotes}
            isDaylight={isDaylight}
            onClose={onCloseReleaseNotes}
        />
    </>
);
