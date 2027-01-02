import React, { lazy, Suspense } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { MotionValue } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import type { DualTheme, LyricData, SongResult, Theme } from '../../../types';
import type { ThemeCacheSongKey } from '../../../services/themeCache';
import type { VisualizerSettingsSection } from '../../../stores/useSettingsModalStore';
import VisPlayground from '../../visualizer/window/VisPlayground';
import { useVisualizerTunings } from '../../visualizer/useVisualizerTunings';
import { backgroundTuningConfig } from '../../visualizer/tuningRegistry';
import ThemePark from '../ThemePark';
import SceneWindow from '../../scenes/settings/SceneWindow';
import LyricFilterSettingsModal from '../LyricFilterSettingsModal';
import type { LyricFilterDraft } from '../LyricFilterSettingsModal';
import GlobalLyricOffsetModal from './GlobalLyricOffsetModal';
import { AiHelpPromptModal } from '../AiHelpPromptModal';
import ReleaseNotesDialog from '../ReleaseNotesDialog';
import { selectVisualizerSettingsSnapshot, useVisualizerSettingsStore } from '../../../stores/useVisualizerSettingsStore';
import { selectVisualizerAssetSnapshot, useVisualizerAssetStore } from '../../../stores/useVisualizerAssetStore';
import { selectLyricSettingsSnapshot, useLyricSettingsStore } from '../../../stores/useLyricSettingsStore';
import { selectTypographySettingsSnapshot, useTypographySettingsStore } from '../../../stores/useTypographySettingsStore';
import { selectPlayerChromeSettingsSnapshot, usePlayerChromeSettingsStore } from '../../../stores/usePlayerChromeSettingsStore';
import { selectThemeSettingsSnapshot, useThemeSettingsStore } from '../../../stores/useThemeSettingsStore';

// Renders the 8 nested subviews owned by SettingsModal and isolates visualizer/typography/lyric store subscriptions to subview boundaries.

// The mods window (installed mods and the market), loaded when it is first opened.
const ModsWindow = lazy(() => import('../../../mods/market/ModsWindow'));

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
    const {
        useCoverColorBg,
        staticMode,
        handleToggleCoverColorBg: onToggleCoverColorBg,
    } = useThemeSettingsStore(useShallow(selectThemeSettingsSnapshot));
    const { transparentPlayerBackground } = usePlayerChromeSettingsStore(useShallow(selectPlayerChromeSettingsSnapshot));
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
        handleToggleHidePlayerTranslationSubtitle: onToggleHidePlayerTranslationSubtitle,
        handleToggleShowSubtitleTranslation: onToggleShowSubtitleTranslation,
        handleSetSubtitleContentMode: onSubtitleContentModeChange,
        handleSetSubtitleOverlayLayout: onSubtitleOverlayLayoutChange,
        handleSetSubtitleOverlayOpacity: setSubtitleOverlayOpacity,
        handleToggleSubtitleOverlayBackground: onToggleSubtitleOverlayBackground,
        handleToggleSubtitleUpcomingLyricsBlur: onToggleSubtitleUpcomingLyricsBlur,
        handleToggleShowHarmonySubtitle: onToggleShowHarmonySubtitle,
        handleToggleHarmonySubtitleBackground: onToggleHarmonySubtitleBackground,
        handleSetLyricsFontStyle: onLyricsFontStyleChange,
        handleSetLyricsFontScale: onLyricsFontScaleChange,
        handleSetSubtitleFontScale: onSubtitleFontScaleChange,
        handleSetLyricsFontWeight: onLyricsFontWeightChange,
        handleSetLyricsCustomFont: onLyricsCustomFontChange,
        handleUploadLyricsCustomFont: onLyricsCustomFontUpload,
        handleSetLyricsFontFallbackFamilies: onLyricsFontFallbackFamiliesChange,
        handleSetSubtitleFontInheritsLyrics: onSubtitleFontInheritsLyricsChange,
        handleSetSubtitleFontStyle: onSubtitleFontStyleChange,
        handleSetSubtitleFontWeight: onSubtitleFontWeightChange,
        handleSetSubtitleFontFamily: onSubtitleFontFamilyChange,
        handleSetSubtitleFontFallbackFamilies: onSubtitleFontFallbackFamiliesChange,
    } = useTypographySettingsStore(useShallow(selectTypographySettingsSnapshot));
    const visualizerSettings = useVisualizerSettingsStore(useShallow(selectVisualizerSettingsSnapshot));
    const {
        monetBackgroundImage,
        isLoadingMonetBackgroundImage,
    } = useVisualizerAssetStore(useShallow(selectVisualizerAssetSnapshot));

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
                onModeChange: visualizerSettings.handleSetVisualizerBackgroundMode,
                common: {
                    onCoverColorChange: onToggleCoverColorBg,
                    onOpacityChange: visualizerSettings.handleSetBackgroundOpacity,
                    onDisableVignetteChange: visualizerSettings.handleToggleDisableVisualizerVignette,
                    onDisableGeometricChange: visualizerSettings.handleToggleDisableVisualizerGeometricBackground,
                },
                customImage: {
                    onUpload: visualizerSettings.handleUploadMonetBackgroundImage,
                    onClear: visualizerSettings.handleClearMonetBackgroundImage,
                    isLoading: isLoadingMonetBackgroundImage,
                },
                url: {
                    onAdd: visualizerSettings.handleAddUrlBackgroundItem,
                    onUpdate: visualizerSettings.handleUpdateUrlBackgroundItem,
                    onDelete: visualizerSettings.handleDeleteUrlBackgroundItem,
                    onSelect: visualizerSettings.handleSetUrlBackgroundSelectedId,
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
            onFontStyleChange={onLyricsFontStyleChange}
            onFontScaleChange={onLyricsFontScaleChange}
            onSubtitleFontScaleChange={onSubtitleFontScaleChange}
            onFontWeightChange={onLyricsFontWeightChange}
            onCustomFontChange={onLyricsCustomFontChange}
            onUploadCustomFont={onLyricsCustomFontUpload}
            onFontFallbackFamiliesChange={onLyricsFontFallbackFamiliesChange}
            onSubtitleFontInheritsLyricsChange={onSubtitleFontInheritsLyricsChange}
            onSubtitleFontStyleChange={onSubtitleFontStyleChange}
            onSubtitleFontWeightChange={onSubtitleFontWeightChange}
            onSubtitleFontFamilyChange={onSubtitleFontFamilyChange}
            onSubtitleFontFallbackFamiliesChange={onSubtitleFontFallbackFamiliesChange}
            onVisualizerModeChange={visualizerSettings.handleSetVisualizerMode}
            onVisualizerOpacityChange={visualizerSettings.handleSetVisualizerOpacity}
            onToggleHideTranslationSubtitle={onToggleHidePlayerTranslationSubtitle}
            onToggleShowSubtitleTranslation={onToggleShowSubtitleTranslation}
            onSubtitleContentModeChange={onSubtitleContentModeChange}
            onSubtitleOverlayLayoutChange={onSubtitleOverlayLayoutChange}
            onSubtitleOverlayOpacityChange={setSubtitleOverlayOpacity}
            onToggleSubtitleOverlayBackground={onToggleSubtitleOverlayBackground}
            onToggleSubtitleUpcomingLyricsBlur={onToggleSubtitleUpcomingLyricsBlur}
            onToggleShowHarmonySubtitle={onToggleShowHarmonySubtitle}
            onToggleHarmonySubtitleBackground={onToggleHarmonySubtitleBackground}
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
    const {
        useCoverColorBg,
        staticMode,
    } = useThemeSettingsStore(useShallow(selectThemeSettingsSnapshot));
    const {
        showSubtitleTranslation,
        subtitleContentMode,
        subtitleOverlayLayout,
        lyricsFontStyle,
        lyricsFontScale,
        lyricsFontWeight,
        lyricsCustomFontFamily,
    } = useTypographySettingsStore(useShallow(selectTypographySettingsSnapshot));
    const visualizerSettings = useVisualizerSettingsStore(useShallow(selectVisualizerSettingsSnapshot));
    const visualizerTunings = useVisualizerTunings();
    const {
        cappellaCustomEmojiImages,
        cappellaCustomAvatarImages,
        monetBackgroundImage,
        monetPortraitImage,
    } = useVisualizerAssetStore(useShallow(selectVisualizerAssetSnapshot));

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
}) => {
    const {
        lyricLineRules,
        lyricStaffPolicy,
        lyricStaffMinDwellSeconds,
        lyricStaffAbsorbMode,
        lyricStaffPattern,
    } = useLyricSettingsStore(useShallow(selectLyricSettingsSnapshot));

    return (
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

            <LyricFilterSettingsModal
                isOpen={showLyricFilterSettings}
                isDaylight={isDaylight}
                currentSongTitle={currentSongTitle}
                initialRules={lyricLineRules}
                initialStaffPolicy={lyricStaffPolicy}
                initialStaffMinDwellSeconds={lyricStaffMinDwellSeconds}
                initialStaffAbsorbMode={lyricStaffAbsorbMode}
                initialStaffPattern={lyricStaffPattern}
                loadPreviewLyrics={loadLyricFilterPreview}
                onClose={onCloseLyricFilterSettings}
                onSave={onSaveLyricFilterPattern}
            />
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
};
