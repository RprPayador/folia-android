import { useId, useMemo, useRef, type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { Palette, Sparkles } from 'lucide-react';
import type { SongResult, ThemeMode, VisualizerMode } from '../../../types';
import { VISUALIZER_REGISTRY, getVisualizerModeLabel } from '../../visualizer/registry';
import { useDialogA11y } from '../../shared/useDialogA11y';
import { AndroidPlayerBottomSheet } from './AndroidPlayerBottomSheet';
import { LIGHTWEIGHT_VISUALIZER_MODES } from './playerUtils';

// Lyric style and AI/custom theme picker bottom sheet with self-contained dialog accessibility.

interface StyleOptionItem {
    mode: VisualizerMode;
    label: string;
}

const StyleGroupSection: FC<{
    title: string;
    styles: ReadonlyArray<StyleOptionItem>;
    visualizerMode: VisualizerMode;
    onSelectMode: (mode: VisualizerMode) => void;
}> = ({ title, styles, visualizerMode, onSelectMode }) => (
    <div className="space-y-2">
        <div className="android-dialog-subtle text-xs font-semibold tracking-wide">{title}</div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {styles.map(style => {
                const active = style.mode === visualizerMode;
                return (
                    <button
                        key={style.mode}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onSelectMode(style.mode)}
                        className={`android-touch-target android-sheet-option rounded-[14px] border px-3 py-2.5 text-sm font-medium transition-[transform,background-color,border-color] active:scale-95 ${
                            active ? 'is-active' : ''
                        }`}
                    >
                        {style.label}
                    </button>
                );
            })}
        </div>
    </div>
);

const ClassicSplitFocusToggleSection: FC<{
    enabled: boolean;
    onToggle: () => void;
}> = ({ enabled, onToggle }) => {
    const { t } = useTranslation();
    return (
        <div
            data-testid="android-classic-split-focus-section"
            className="android-dialog-section rounded-[14px] border p-3"
        >
            <button
                type="button"
                role="switch"
                aria-checked={enabled}
                data-testid="android-classic-split-focus-toggle"
                onClick={onToggle}
                className={`android-touch-target android-sheet-switch-row flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-[transform,background-color,border-color] active:scale-[0.99] ${
                    enabled ? 'is-active' : ''
                }`}
            >
                <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">
                        {t('android.playback.classicSplitFocusList')}
                    </div>
                    <p className="android-dialog-subtle mt-0.5 text-xs leading-snug">
                        {t('android.playback.classicSplitFocusListDesc')}
                    </p>
                </div>
                <span
                    aria-hidden="true"
                    className={`android-sheet-switch-track inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                        enabled ? 'justify-end' : 'justify-start'
                    }`}
                >
                    <span className="android-sheet-switch-thumb h-5 w-5 rounded-full shadow-sm" />
                </span>
            </button>
        </div>
    );
};

interface PlayerThemeSectionProps {
    compact: boolean;
    currentSong: SongResult | null;
    bgMode: ThemeMode;
    hasAiTheme: boolean;
    hasCustomTheme: boolean;
    isGeneratingTheme: boolean;
    onClose: () => void;
    onSelectThemeMode?: (mode: ThemeMode) => void;
    onGenerateTheme?: () => unknown;
    onOpenThemePark?: () => void;
    onOpenAiSettings?: () => void;
}

const PlayerThemeSection: FC<PlayerThemeSectionProps> = ({
    compact,
    currentSong,
    bgMode,
    hasAiTheme,
    hasCustomTheme,
    isGeneratingTheme,
    onClose,
    onSelectThemeMode,
    onGenerateTheme,
    onOpenThemePark,
    onOpenAiSettings,
}) => {
    const { t } = useTranslation();
    return (
        <div
            data-testid="android-player-theme-section"
            className={`android-dialog-section rounded-[14px] border ${compact ? 'space-y-2 p-2.5' : 'space-y-2.5 p-3.5'}`}
        >
            <div className="flex items-center justify-between gap-2">
                <span className="android-dialog-subtle inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide">
                    <Palette size={14} />
                    {t('android.ai.playerThemeTitle')}
                </span>
                {onOpenAiSettings && (
                    <button
                        type="button"
                        data-testid="android-player-ai-settings-btn"
                        onClick={() => {
                            onClose();
                            onOpenAiSettings();
                        }}
                        className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center rounded-xl border px-3 text-xs font-medium"
                    >
                        {t('options.settingsPageAi')}
                    </button>
                )}
            </div>
            {onSelectThemeMode && (
                <div className="grid grid-cols-3 gap-1.5">
                    {([
                        { id: 'default', label: t('options.themePresetsDefault'), disabled: false },
                        { id: 'ai', label: t('ui.aiTheme'), disabled: !hasAiTheme },
                        { id: 'custom', label: t('options.customTheme'), disabled: !hasCustomTheme },
                    ] as const).map(item => (
                        <button
                            key={item.id}
                            type="button"
                            disabled={item.disabled}
                            aria-pressed={bgMode === item.id}
                            onClick={() => onSelectThemeMode(item.id)}
                            className={`android-sheet-option min-h-[44px] rounded-xl border px-2 text-xs font-medium transition-[transform,background-color,border-color] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                                bgMode === item.id ? 'is-active' : ''
                            }`}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            )}
            <div className={`grid gap-2 ${compact ? 'grid-cols-1' : 'grid-cols-2'}`}>
                {onGenerateTheme && (
                    <button
                        type="button"
                        data-testid="android-player-generate-theme-btn"
                        disabled={!currentSong || isGeneratingTheme}
                        onClick={() => void onGenerateTheme()}
                        className="android-dialog-primary-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition-transform active:scale-95 disabled:opacity-50"
                    >
                        <Sparkles size={14} className={isGeneratingTheme ? 'animate-spin' : undefined} />
                        <span className="truncate">
                            {isGeneratingTheme ? t('status.generatingTheme') : t('android.ai.generateAction')}
                        </span>
                    </button>
                )}
                {onOpenThemePark && (
                    <button
                        type="button"
                        data-testid="android-player-theme-park-btn"
                        onClick={() => {
                            onClose();
                            onOpenThemePark();
                        }}
                        className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-medium active:scale-95"
                    >
                        <Palette size={14} />
                        <span className="truncate">{t('options.openThemePark')}</span>
                    </button>
                )}
            </div>
        </div>
    );
};

export interface LyricStyleSheetProps {
    isOpen: boolean;
    onClose: () => void;
    isDaylight: boolean;
    isCompactLandscape: boolean;
    reduceMicroMotion: boolean;
    canSplitLandscape: boolean;
    visualizerMode: VisualizerMode;
    onVisualizerModeChange: (mode: VisualizerMode) => void;
    classicSplitFocusListEnabled: boolean;
    onToggleClassicSplitFocusList: () => void;
    currentSong: SongResult | null;
    bgMode: ThemeMode;
    hasAiTheme: boolean;
    hasCustomTheme: boolean;
    isGeneratingTheme: boolean;
    onSelectThemeMode?: (mode: ThemeMode) => void;
    onGenerateTheme?: () => unknown;
    onOpenThemePark?: () => void;
    onOpenAiSettings?: () => void;
}

export const LyricStyleSheet: FC<LyricStyleSheetProps> = ({
    isOpen,
    onClose,
    isDaylight,
    isCompactLandscape,
    reduceMicroMotion,
    canSplitLandscape,
    visualizerMode,
    onVisualizerModeChange,
    classicSplitFocusListEnabled,
    onToggleClassicSplitFocusList,
    currentSong,
    bgMode,
    hasAiTheme,
    hasCustomTheme,
    isGeneratingTheme,
    onSelectThemeMode,
    onGenerateTheme,
    onOpenThemePark,
    onOpenAiSettings,
}) => {
    const { t } = useTranslation();
    const panelRef = useRef<HTMLDivElement>(null);
    const titleId = useId();

    useDialogA11y({
        isOpen,
        panelRef,
        onClose,
    });

    const { lightweightStyles, visualEngineStyles } = useMemo(() => {
        const all = VISUALIZER_REGISTRY.map(entry => ({
            mode: entry.mode,
            label: getVisualizerModeLabel(entry.mode, t),
        }));
        return {
            lightweightStyles: all.filter(item => LIGHTWEIGHT_VISUALIZER_MODES.has(item.mode)),
            visualEngineStyles: all.filter(item => !LIGHTWEIGHT_VISUALIZER_MODES.has(item.mode)),
        };
    }, [t]);

    const hasThemeSection = Boolean(onGenerateTheme || onOpenThemePark || onSelectThemeMode);
    const showClassicSplitFocusToggle = canSplitLandscape && visualizerMode === 'classic';
    const useDualColumnStyleSheet = isCompactLandscape && hasThemeSection;

    const handleSelectStyleMode = (mode: VisualizerMode) => {
        onVisualizerModeChange(mode);
        onClose();
    };

    return (
        <AndroidPlayerBottomSheet
            isOpen={isOpen}
            sheetKey="android-style-picker-sheet"
            testId="android-lyric-style-sheet"
            panelRef={panelRef}
            titleId={titleId}
            title={t('android.actions.lyricStyle')}
            closeLabel={t('android.actions.close')}
            onClose={onClose}
            isDaylight={isDaylight}
            isCompactLandscape={isCompactLandscape}
            reduceMicroMotion={reduceMicroMotion}
            maxWidthClass={useDualColumnStyleSheet ? 'sm:max-w-2xl' : 'sm:max-w-lg'}
        >
            {useDualColumnStyleSheet ? (
                <div
                    data-testid="android-lyric-style-body"
                    data-layout="landscape-dual"
                    className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] gap-3 overflow-hidden"
                >
                    <div className="android-scroll android-sheet-scroll-fade min-h-0 overflow-y-auto pr-1">
                        <PlayerThemeSection
                            compact={true}
                            currentSong={currentSong}
                            bgMode={bgMode}
                            hasAiTheme={hasAiTheme}
                            hasCustomTheme={hasCustomTheme}
                            isGeneratingTheme={isGeneratingTheme}
                            onClose={onClose}
                            onSelectThemeMode={onSelectThemeMode}
                            onGenerateTheme={onGenerateTheme}
                            onOpenThemePark={onOpenThemePark}
                            onOpenAiSettings={onOpenAiSettings}
                        />
                    </div>
                    <div className="android-scroll android-sheet-scroll-fade min-h-0 space-y-3 overflow-y-auto pr-1">
                        {showClassicSplitFocusToggle && (
                            <ClassicSplitFocusToggleSection
                                enabled={classicSplitFocusListEnabled}
                                onToggle={onToggleClassicSplitFocusList}
                            />
                        )}
                        <StyleGroupSection
                            title={t('android.meta.styleLightweight')}
                            styles={lightweightStyles}
                            visualizerMode={visualizerMode}
                            onSelectMode={handleSelectStyleMode}
                        />
                        <StyleGroupSection
                            title={t('android.meta.styleVisualEngine')}
                            styles={visualEngineStyles}
                            visualizerMode={visualizerMode}
                            onSelectMode={handleSelectStyleMode}
                        />
                    </div>
                </div>
            ) : (
                <div
                    data-testid="android-lyric-style-body"
                    data-layout="stacked"
                    className="android-scroll android-sheet-scroll-fade min-h-0 flex-1 space-y-5 overflow-y-auto pr-1"
                >
                    {hasThemeSection && (
                        <PlayerThemeSection
                            compact={false}
                            currentSong={currentSong}
                            bgMode={bgMode}
                            hasAiTheme={hasAiTheme}
                            hasCustomTheme={hasCustomTheme}
                            isGeneratingTheme={isGeneratingTheme}
                            onClose={onClose}
                            onSelectThemeMode={onSelectThemeMode}
                            onGenerateTheme={onGenerateTheme}
                            onOpenThemePark={onOpenThemePark}
                            onOpenAiSettings={onOpenAiSettings}
                        />
                    )}
                    {showClassicSplitFocusToggle && (
                        <ClassicSplitFocusToggleSection
                            enabled={classicSplitFocusListEnabled}
                            onToggle={onToggleClassicSplitFocusList}
                        />
                    )}
                    <StyleGroupSection
                        title={t('android.meta.styleLightweight')}
                        styles={lightweightStyles}
                        visualizerMode={visualizerMode}
                        onSelectMode={handleSelectStyleMode}
                    />
                    <StyleGroupSection
                        title={t('android.meta.styleVisualEngine')}
                        styles={visualEngineStyles}
                        visualizerMode={visualizerMode}
                        onSelectMode={handleSelectStyleMode}
                    />
                </div>
            )}
        </AndroidPlayerBottomSheet>
    );
};
