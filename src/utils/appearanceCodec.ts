import { normalizeNowPlayingCardPosition, type NowPlayingCardPosition } from './nowPlayingCardPosition';
import {
    DEFAULT_CLADDAGH_TUNING,
    DEFAULT_DIORAMA_TUNING,
    DEFAULT_LATENT_BACKGROUND_TUNING,
    DEFAULT_SORA_BACKGROUND_TUNING,
    DEFAULT_MONET_BACKGROUND_TUNING,
    DEFAULT_MONET_TUNING,
    DEFAULT_NOMAND_BACKGROUND_TUNING,
    DEFAULT_PENDOLO_TUNING,
    DEFAULT_SMART_BEAT_SETTINGS,
    DEFAULT_SONNET_TUNING,
    DEFAULT_TEMPERA_TUNING,
    type BeatEffectSetting,
    type CadenzaTuning,
    type CappellaTuning,
    type CladdaghTuning,
    type ClassicTuning,
    type DioramaTuning,
    type DualTheme,
    type FumeTuning,
    type LatentBackgroundTuning,
    type LumiereTuning,
    type LyricRenderQuality,
    type MonetBackgroundTuning,
    type MonetTuning,
    type NomandBackgroundTuning,
    type PartitaTuning,
    type PendoloTuning,
    type SmartBeatMode,
    type SonnetTuning,
    type SoraBackgroundTuning,
    type SubtitleContentMode,
    type SubtitleOverlayLayout,
    type TemperaTuning,
    type Theme,
    type TiltTuning,
    type UrlBackgroundItem,
    type VisualizerBackgroundMode,
    type VisualizerMode,
} from '../types';
import type { LibraryWallSeamDirection } from './libraryWallSeamDirection';
import type { LibraryWallSeamStyle } from './libraryWallSeamStyle';
import { normalizeRandomVisualizerModes, type RandomVisualizerMode } from './randomVisualizerModes';
import { normalizeLumiereTuning } from './lumiereTuning';
import { normalizeLyricRenderQuality } from './lyricRenderQuality';

/** 配置的一层字段，按名字读写；新加的字段用它，不再往 any 上加。 */
type ConfigFields = Record<string, unknown>;

const isRecord = (value: unknown): value is ConfigFields => (
    Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);

/** 外观配置中的智能动感设置（兼容新版 mode、旧版 enabled 开关与早期轻/重拍强度）。 */
export interface AppearanceSmartBeat {
    mode?: SmartBeatMode;
    enabled?: boolean;
    effects?: Readonly<Record<string, Partial<BeatEffectSetting>>>;
    beatIntensity?: number;
    downbeatIntensity?: number;
}

/** 编解码后的外观配置强类型契约，同时兼容 Record<string, unknown> 视图以便对接导入计划与快照对比。 */
export interface AppearanceConfig {
    theme?: DualTheme | null;
    visualizerMode?: VisualizerMode;
    randomVisualizerModePerSong?: boolean;
    randomVisualizerModes?: RandomVisualizerMode[];
    visualizerBackgroundMode?: VisualizerBackgroundMode | null;
    backgroundOpacity?: number;
    useCoverColorBg?: boolean;
    disableVisualizerGeometricBackground?: boolean;
    disableVisualizerVignette?: boolean;
    staticMode?: boolean;
    visualizerOpacity?: number;
    lyricRenderQuality?: LyricRenderQuality;
    hidePlayerTranslationSubtitle?: boolean;
    showSubtitleTranslation?: boolean;
    subtitleContentMode?: SubtitleContentMode;
    subtitleOverlayLayout?: SubtitleOverlayLayout;
    subtitleOverlayBackground?: boolean;
    subtitleUpcomingLyricsBlur?: boolean;
    subtitleOverlayOpacity?: number;
    showHarmonySubtitle?: boolean;
    harmonySubtitleBackground?: boolean;
    lyricsFontStyle?: Theme['fontStyle'];
    lyricsFontScale?: number;
    lyricsFontWeight?: number | null;
    lyricsFontFallbackFamilies?: string[];
    lyricsCustomFontFamily?: string | null;
    subtitleFontInheritsLyrics?: boolean;
    subtitleFontScale?: number;
    subtitleFontStyle?: Theme['fontStyle'];
    subtitleFontWeight?: number | null;
    subtitleFontFamily?: string | null;
    subtitleFontFallbackFamilies?: string[];
    visualizerTunings?: Record<string, unknown>;
    classicTuning?: Partial<ClassicTuning>;
    cadenzaTuning?: Partial<CadenzaTuning>;
    partitaTuning?: Partial<PartitaTuning>;
    fumeTuning?: Partial<FumeTuning>;
    claddaghTuning?: Partial<CladdaghTuning>;
    cappellaTuning?: Partial<CappellaTuning>;
    tiltTuning?: Partial<TiltTuning>;
    dioramaTuning?: Partial<DioramaTuning>;
    monetBackgroundTuning?: Partial<MonetBackgroundTuning>;
    nomandBackgroundTuning?: Partial<NomandBackgroundTuning>;
    latentBackgroundTuning?: Partial<LatentBackgroundTuning>;
    soraBackgroundTuning?: Partial<SoraBackgroundTuning>;
    monetTuning?: Partial<MonetTuning>;
    pendoloTuning?: Partial<PendoloTuning>;
    sonnetTuning?: Partial<SonnetTuning>;
    smartBeat?: AppearanceSmartBeat;
    temperaTuning?: Partial<TemperaTuning>;
    lumiereTuning?: LumiereTuning;
    foliumParams?: Record<string, Record<string, unknown>>;
    urlBackgroundList?: UrlBackgroundItem[];
    urlBackgroundSelectedId?: string | null;
    songThemeAutoSwitchEnabled?: boolean;
    songThemeAutoGenerateEnabled?: boolean;
    themeGenerationSource?: 'ai' | 'cover';
    followSystemTheme?: boolean;
    aiThemeDecorationsEnabled?: boolean;
    aiThemeWordColorsEnabled?: boolean;
    aiThemeLyricsIconsEnabled?: boolean;
    stageTrackPillMode?: 'auto' | 'always' | 'never';
    stageTrackPillTimeoutSec?: number;
    stageTrackPillOnHome?: boolean;
    stageTrackPillInObs?: boolean;
    stageTrackPillPosition?: NowPlayingCardPosition | null;
    libraryWallStackEdges?: boolean;
    libraryWallSeamClear?: boolean;
    libraryWallSeamStyle?: LibraryWallSeamStyle;
    libraryWallBackdropLyrics?: boolean;
    libraryWallBackdropBlur?: boolean;
    libraryWallSeamDirection?: LibraryWallSeamDirection;
    latticeBadgeCurrentOnly?: boolean;
    playerHeaderBlur?: boolean;
    scratchpadHandleStyle?: 'strip' | 'line' | 'dot' | 'shapes';
    [key: string]: unknown;
}

/** 传入 compressConfig 的配置对象，允许完整 AppearanceConfig、局部字段或旧版本/测试构造的松散对象。 */
export type AppearanceConfigInput = AppearanceConfig | ConfigFields;

// src/utils/appearanceCodec.ts
// The shareable appearance config codec: theme + visual settings <-> the minified `folia-theme://`
// shortcode carried by config codes and by the OBS URL's cfg param. Lifted out of the settings
// subview so the OBS URL builder and the overlay parser can read it without importing a React
// component. Keep it a leaf: no store, no services, no components.

export const compressTheme = (t: Partial<Theme>) => ({
    n: t.name,
    bg: t.backgroundColor,
    pc: t.primaryColor,
    ac: t.accentColor,
    sc: t.secondaryColor,
    tfs: t.fontStyle,
    tff: t.fontFamily,
    ai: t.animationIntensity,
    wc: t.wordColors,
    li: t.lyricsIcons,
    pv: t.provider,
    tds: t.description,
});
type ThemeShortCode = Partial<ReturnType<typeof compressTheme>>;

export const decompressTheme = (code: unknown): Theme => {
    const o = (isRecord(code) ? code : {}) as ThemeShortCode;
    return {
        name: o.n || 'Imported Theme',
        backgroundColor: o.bg || '#000000',
        primaryColor: o.pc || '#ffffff',
        accentColor: o.ac || '#ffffff',
        secondaryColor: o.sc || '#888888',
        fontStyle: o.tfs || 'sans',
        fontFamily: o.tff,
        animationIntensity: o.ai || 'normal',
        wordColors: o.wc || [],
        lyricsIcons: o.li || [],
        provider: o.pv,
        description: o.tds || '',
    };
};

const compressClassic = (tuning: unknown) => {
    const t = tuning as Partial<ClassicTuning>;
    return {
        ewr: t.enableWordRotation,
        bfm: t.breathingFloatMultiplier,
        ull: t.useLegacyLayout,
        cws: t.wordSpacing,
    };
};
type ClassicShortCode = Partial<ReturnType<typeof compressClassic>>;
const decompressClassic = (code: unknown): Partial<ClassicTuning> => {
    const o = (isRecord(code) ? code : {}) as ClassicShortCode;
    return {
        enableWordRotation: o.ewr !== undefined ? o.ewr : true,
        breathingFloatMultiplier: o.bfm !== undefined ? o.bfm : 1,
        useLegacyLayout: o.ull,
        wordSpacing: o.cws,
    };
};

const compressCadenza = (tuning: unknown) => {
    const t = tuning as Partial<CadenzaTuning>;
    return {
        cfs: t.fontScale,
        wr: t.widthRatio,
        ma: t.motionAmount,
        gi: t.glowIntensity,
        bi: t.beamIntensity,
    };
};
type CadenzaShortCode = Partial<ReturnType<typeof compressCadenza>>;
const decompressCadenza = (code: unknown): Partial<CadenzaTuning> => {
    const o = (isRecord(code) ? code : {}) as CadenzaShortCode;
    return {
        fontScale: o.cfs !== undefined ? o.cfs : 1.12,
        widthRatio: o.wr !== undefined ? o.wr : 0.72,
        motionAmount: o.ma !== undefined ? o.ma : 1,
        glowIntensity: o.gi !== undefined ? o.gi : 1,
        beamIntensity: o.bi !== undefined ? o.bi : 0,
    };
};

const compressPartita = (tuning: unknown) => {
    const t = tuning as Partial<PartitaTuning>;
    return {
        sgl: t.showGuideLines,
        usl: t.useSemanticLayout,
        smi: t.staggerMin,
        sma: t.staggerMax,
    };
};
type PartitaShortCode = Partial<ReturnType<typeof compressPartita>>;
const decompressPartita = (code: unknown): Partial<PartitaTuning> => {
    const o = (isRecord(code) ? code : {}) as PartitaShortCode;
    return {
        showGuideLines: o.sgl !== undefined ? o.sgl : true,
        useSemanticLayout: o.usl !== undefined ? o.usl : true,
        staggerMin: o.smi !== undefined ? o.smi : 20,
        staggerMax: o.sma !== undefined ? o.sma : 100,
    };
};

const compressFume = (tuning: unknown) => {
    const t = tuning as Partial<FumeTuning>;
    return {
        hps: t.hidePrintSymbols,
        dgb: t.disableGeometricBackground,
        boo: t.backgroundObjectOpacity,
        thr: t.textHoldRatio,
        ctm: t.cameraTrackingMode,
        csp: t.cameraSpeed,
        gi: t.glowIntensity,
        hs: t.heroScale,
    };
};
type FumeShortCode = Partial<ReturnType<typeof compressFume>>;
const decompressFume = (code: unknown): Partial<FumeTuning> => {
    const o = (isRecord(code) ? code : {}) as FumeShortCode;
    return {
        hidePrintSymbols: o.hps !== undefined ? o.hps : false,
        disableGeometricBackground: o.dgb !== undefined ? o.dgb : true,
        backgroundObjectOpacity: o.boo !== undefined ? o.boo : 0.5,
        textHoldRatio: o.thr !== undefined ? o.thr : 1,
        cameraTrackingMode: o.ctm || 'smooth',
        cameraSpeed: o.csp !== undefined ? o.csp : 1,
        glowIntensity: o.gi !== undefined ? o.gi : 1,
        heroScale: o.hs !== undefined ? o.hs : 1,
    };
};

const compressCladdagh = (tuning: unknown) => {
    const t = tuning as CladdaghTuning;
    return {
        fsr: t.focusScaleRatio,
        rs: t.radiusScale,
        etd: t.ellipseTiltDeg,
        // 圆环位置与翻译（#1124）
        cpx: t.positionX,
        cpy: t.positionY,
        cst: t.showTranslation,
        cts: t.translationScale,
        ctl: t.translationLetterSpacingOffset,
    };
};
type CladdaghShortCode = Partial<ReturnType<typeof compressCladdagh>>;
// 没有这几项的旧短码：圆环在正中、不显示翻译
const decompressCladdagh = (code: unknown): Partial<CladdaghTuning> => {
    const o = code as CladdaghShortCode;
    return {
        focusScaleRatio: o.fsr !== undefined ? o.fsr : DEFAULT_CLADDAGH_TUNING.focusScaleRatio,
        radiusScale: o.rs !== undefined ? o.rs : DEFAULT_CLADDAGH_TUNING.radiusScale,
        ellipseTiltDeg: o.etd !== undefined ? o.etd : DEFAULT_CLADDAGH_TUNING.ellipseTiltDeg,
        positionX: o.cpx !== undefined ? o.cpx : DEFAULT_CLADDAGH_TUNING.positionX,
        positionY: o.cpy !== undefined ? o.cpy : DEFAULT_CLADDAGH_TUNING.positionY,
        showTranslation: o.cst !== undefined ? o.cst : DEFAULT_CLADDAGH_TUNING.showTranslation,
        translationScale: o.cts !== undefined ? o.cts : DEFAULT_CLADDAGH_TUNING.translationScale,
        translationLetterSpacingOffset: o.ctl !== undefined ? o.ctl : DEFAULT_CLADDAGH_TUNING.translationLetterSpacingOffset,
    };
};

const compressCappella = (tuning: unknown) => {
    const t = tuning as Partial<CappellaTuning>;
    return {
        sem: t.showEmoMessages,
        eps: t.emojiPackSource,
        as: t.avatarSource,
    };
};
type CappellaShortCode = Partial<ReturnType<typeof compressCappella>>;
const decompressCappella = (code: unknown): Partial<CappellaTuning> => {
    const o = (isRecord(code) ? code : {}) as CappellaShortCode;
    return {
        showEmoMessages: o.sem !== undefined ? o.sem : true,
        emojiPackSource: o.eps || 'builtin',
        avatarSource: o.as || 'cover',
    };
};

const compressTilt = (tuning: unknown) => {
    const t = tuning as Partial<TiltTuning>;
    return {
        sp: t.splitProbability,
        tsp: t.tiltStyleProbability,
        tcs: t.colorScheme,
    };
};
type TiltShortCode = Partial<ReturnType<typeof compressTilt>>;
const decompressTilt = (code: unknown): Partial<TiltTuning> => {
    const o = (isRecord(code) ? code : {}) as TiltShortCode;
    return {
        splitProbability: o.sp !== undefined ? o.sp : 0.75,
        tiltStyleProbability: o.tsp !== undefined ? o.tsp : 0.35,
        colorScheme: o.tcs || 'default',
    };
};

const compressDiorama = (tuning: unknown) => {
    const t = tuning as Partial<DioramaTuning>;
    return {
        cs: t.cameraSpeed,
        ma: t.motionAmount,
        ar: t.audioReactivity,
        gv: t.geometryVisibility ? {
            e: t.geometryVisibility.enabled,
            m: t.geometryVisibility.mode,
            s: t.geometryVisibility.strands,
            b: t.geometryVisibility.blobs,
            r: t.geometryVisibility.ribbons,
            o: t.geometryVisibility.rings,
        } : undefined,
        pd: t.particleDensity,
        psz: t.particleScale,
        pge: t.particleGlowEnabled,
        pgi: t.particleGlowIntensity,
        spa: t.showParticles,
        bpc: t.backgroundParticleCircumference,
        bpr: t.backgroundParticleRadial,
        ge: t.glowEnabled,
        gi: t.glowIntensity,
        se: t.soulEnabled,
        si: t.soulIntensity,
        sae: t.soulActiveEnabled,
        gre: t.gradientEnabled,
        gri: t.gradientIntensity,
        kce: t.keywordColoringEnabled,
    };
};
type DioramaShortCode = Partial<ReturnType<typeof compressDiorama>>;
const decompressDiorama = (code: unknown): Partial<DioramaTuning> => {
    const o = (isRecord(code) ? code : {}) as DioramaShortCode;
    return {
        cameraSpeed: o.cs !== undefined ? o.cs : DEFAULT_DIORAMA_TUNING.cameraSpeed,
        motionAmount: o.ma !== undefined ? o.ma : DEFAULT_DIORAMA_TUNING.motionAmount,
        audioReactivity: o.ar !== undefined ? o.ar : DEFAULT_DIORAMA_TUNING.audioReactivity,
        geometryVisibility: {
            enabled: o.gv?.e !== undefined ? o.gv.e : DEFAULT_DIORAMA_TUNING.geometryVisibility.enabled,
            mode: o.gv?.m !== undefined ? o.gv.m : DEFAULT_DIORAMA_TUNING.geometryVisibility.mode,
            strands: o.gv?.s !== undefined ? o.gv.s : DEFAULT_DIORAMA_TUNING.geometryVisibility.strands,
            blobs: o.gv?.b !== undefined ? o.gv.b : DEFAULT_DIORAMA_TUNING.geometryVisibility.blobs,
            ribbons: o.gv?.r !== undefined ? o.gv.r : DEFAULT_DIORAMA_TUNING.geometryVisibility.ribbons,
            rings: o.gv?.o !== undefined ? o.gv.o : DEFAULT_DIORAMA_TUNING.geometryVisibility.rings,
        },
        particleDensity: o.pd !== undefined ? o.pd : DEFAULT_DIORAMA_TUNING.particleDensity,
        particleScale: o.psz !== undefined ? o.psz : DEFAULT_DIORAMA_TUNING.particleScale,
        particleGlowEnabled: o.pge !== undefined ? o.pge : DEFAULT_DIORAMA_TUNING.particleGlowEnabled,
        particleGlowIntensity: o.pgi !== undefined ? o.pgi : DEFAULT_DIORAMA_TUNING.particleGlowIntensity,
        showParticles: o.spa !== undefined ? o.spa : DEFAULT_DIORAMA_TUNING.showParticles,
        backgroundParticleCircumference: o.bpc !== undefined ? o.bpc : DEFAULT_DIORAMA_TUNING.backgroundParticleCircumference,
        backgroundParticleRadial: o.bpr !== undefined ? o.bpr : DEFAULT_DIORAMA_TUNING.backgroundParticleRadial,
        glowEnabled: o.ge !== undefined ? o.ge : DEFAULT_DIORAMA_TUNING.glowEnabled,
        glowIntensity: o.gi !== undefined ? o.gi : DEFAULT_DIORAMA_TUNING.glowIntensity,
        soulEnabled: o.se !== undefined ? o.se : DEFAULT_DIORAMA_TUNING.soulEnabled,
        soulIntensity: o.si !== undefined ? o.si : DEFAULT_DIORAMA_TUNING.soulIntensity,
        soulActiveEnabled: o.sae !== undefined ? o.sae : DEFAULT_DIORAMA_TUNING.soulActiveEnabled,
        gradientEnabled: o.gre !== undefined ? o.gre : DEFAULT_DIORAMA_TUNING.gradientEnabled,
        gradientIntensity: o.gri !== undefined ? o.gri : DEFAULT_DIORAMA_TUNING.gradientIntensity,
        keywordColoringEnabled: o.kce !== undefined ? o.kce : DEFAULT_DIORAMA_TUNING.keywordColoringEnabled,
    };
};

const compressMonetBackground = (tuning: unknown) => {
    const t = tuning as Partial<MonetBackgroundTuning>;
    return {
        mbs: t.backgroundSource,
        mbl: t.backgroundLayout,
        mbb: t.backgroundBlurPx,
        mbo: t.backgroundOverlayOpacity,
        mbg: t.backgroundGrayscale,
        mbsat: t.backgroundSaturation,
        mbw: t.backgroundWash,
        mbh: t.backgroundHalfPaneOffsetX,
        mbwcm: t.backgroundWashColorMode,
        mbwcc: t.backgroundWashCustomColor,
        mbde: t.backgroundDriftEnabled,
        mbds: t.backgroundDriftStrength,
        mbse: t.backgroundStreaksEnabled,
    };
};
type MonetBackgroundShortCode = Partial<ReturnType<typeof compressMonetBackground>>;
const decompressMonetBackground = (code: unknown): Partial<MonetBackgroundTuning> => {
    const o = (isRecord(code) ? code : {}) as MonetBackgroundShortCode;
    return {
        backgroundSource: o.mbs || DEFAULT_MONET_BACKGROUND_TUNING.backgroundSource,
        backgroundLayout: o.mbl || DEFAULT_MONET_BACKGROUND_TUNING.backgroundLayout,
        backgroundBlurPx: o.mbb !== undefined ? o.mbb : DEFAULT_MONET_BACKGROUND_TUNING.backgroundBlurPx,
        backgroundOverlayOpacity: o.mbo !== undefined ? o.mbo : DEFAULT_MONET_BACKGROUND_TUNING.backgroundOverlayOpacity,
        backgroundGrayscale: o.mbg !== undefined ? o.mbg : DEFAULT_MONET_BACKGROUND_TUNING.backgroundGrayscale,
        backgroundSaturation: o.mbsat !== undefined ? o.mbsat : DEFAULT_MONET_BACKGROUND_TUNING.backgroundSaturation,
        backgroundWash: o.mbw !== undefined ? o.mbw : DEFAULT_MONET_BACKGROUND_TUNING.backgroundWash,
        backgroundHalfPaneOffsetX: o.mbh !== undefined ? o.mbh : DEFAULT_MONET_BACKGROUND_TUNING.backgroundHalfPaneOffsetX,
        backgroundWashColorMode: o.mbwcm || DEFAULT_MONET_BACKGROUND_TUNING.backgroundWashColorMode,
        backgroundWashCustomColor: o.mbwcc || DEFAULT_MONET_BACKGROUND_TUNING.backgroundWashCustomColor,
        backgroundDriftEnabled: o.mbde !== undefined ? o.mbde : DEFAULT_MONET_BACKGROUND_TUNING.backgroundDriftEnabled,
        backgroundDriftStrength: o.mbds !== undefined ? o.mbds : DEFAULT_MONET_BACKGROUND_TUNING.backgroundDriftStrength,
        backgroundStreaksEnabled: o.mbse !== undefined ? o.mbse : DEFAULT_MONET_BACKGROUND_TUNING.backgroundStreaksEnabled,
    };
};

const compressNomandBackground = (tuning: unknown) => {
    const t = tuning as Partial<NomandBackgroundTuning>;
    return {
        is: t.imageSource,
        ...(t.effect !== undefined ? { e: t.effect } : {}),
        dt: t.ditheringType,
        s: t.size,
        cs: t.colorSteps,
        oc: t.originalColors,
        i: t.inverted,
        ...(t.flutedGlassSize !== undefined ? { fgs: t.flutedGlassSize } : {}),
        ...(t.flutedGlassDistortion !== undefined ? { fgd: t.flutedGlassDistortion } : {}),
        ...(t.flutedGlassBlur !== undefined ? { fgb: t.flutedGlassBlur } : {}),
        ...(t.paperTextureContrast !== undefined ? { ptc: t.paperTextureContrast } : {}),
        ...(t.paperTextureRoughness !== undefined ? { ptr: t.paperTextureRoughness } : {}),
        ...(t.paperTextureFiber !== undefined ? { ptf: t.paperTextureFiber } : {}),
        ...(t.halftoneDotsSize !== undefined ? { hds: t.halftoneDotsSize } : {}),
        ...(t.halftoneDotsRadius !== undefined ? { hdr: t.halftoneDotsRadius } : {}),
        ...(t.halftoneDotsContrast !== undefined ? { hdc: t.halftoneDotsContrast } : {}),
        ...(t.halftoneDotsOriginalColors !== undefined ? { hdoc: t.halftoneDotsOriginalColors } : {}),
        ...(t.halftoneDotsInverted !== undefined ? { hdi: t.halftoneDotsInverted } : {}),
        ...(t.lensDistortionSpread !== undefined ? { lds: t.lensDistortionSpread } : {}),
        ...(t.lensDistortionBulge !== undefined ? { ldb: t.lensDistortionBulge } : {}),
        ...(t.lensDistortionDispersion !== undefined ? { ldd: t.lensDistortionDispersion } : {}),
        oe: t.overlayEnabled,
        oo: t.overlayOpacity,
    };
};
type NomandBackgroundShortCode = Partial<ReturnType<typeof compressNomandBackground>>;
const decompressNomandBackground = (code: unknown): Partial<NomandBackgroundTuning> => {
    const o = (isRecord(code) ? code : {}) as NomandBackgroundShortCode;
    return {
        imageSource: o.is || DEFAULT_NOMAND_BACKGROUND_TUNING.imageSource,
        ...(o.e !== undefined ? { effect: o.e } : {}),
        ditheringType: o.dt === '2x2' || o.dt === '4x4' || o.dt === '8x8'
            ? o.dt
            : DEFAULT_NOMAND_BACKGROUND_TUNING.ditheringType,
        size: o.s !== undefined ? o.s : DEFAULT_NOMAND_BACKGROUND_TUNING.size,
        colorSteps: o.cs !== undefined ? o.cs : DEFAULT_NOMAND_BACKGROUND_TUNING.colorSteps,
        originalColors: o.oc !== undefined ? o.oc : DEFAULT_NOMAND_BACKGROUND_TUNING.originalColors,
        inverted: o.i !== undefined ? o.i : DEFAULT_NOMAND_BACKGROUND_TUNING.inverted,
        ...(o.fgs !== undefined ? { flutedGlassSize: o.fgs } : {}),
        ...(o.fgd !== undefined ? { flutedGlassDistortion: o.fgd } : {}),
        ...(o.fgb !== undefined ? { flutedGlassBlur: o.fgb } : {}),
        ...(o.ptc !== undefined ? { paperTextureContrast: o.ptc } : {}),
        ...(o.ptr !== undefined ? { paperTextureRoughness: o.ptr } : {}),
        ...(o.ptf !== undefined ? { paperTextureFiber: o.ptf } : {}),
        ...(o.hds !== undefined ? { halftoneDotsSize: o.hds } : {}),
        ...(o.hdr !== undefined ? { halftoneDotsRadius: o.hdr } : {}),
        ...(o.hdc !== undefined ? { halftoneDotsContrast: o.hdc } : {}),
        ...(o.hdoc !== undefined ? { halftoneDotsOriginalColors: o.hdoc } : {}),
        ...(o.hdi !== undefined ? { halftoneDotsInverted: o.hdi } : {}),
        ...(o.lds !== undefined ? { lensDistortionSpread: o.lds } : {}),
        ...(o.ldb !== undefined ? { lensDistortionBulge: o.ldb } : {}),
        ...(o.ldd !== undefined ? { lensDistortionDispersion: o.ldd } : {}),
        overlayEnabled: o.oe !== undefined ? o.oe : DEFAULT_NOMAND_BACKGROUND_TUNING.overlayEnabled,
        overlayOpacity: o.oo !== undefined ? o.oo : DEFAULT_NOMAND_BACKGROUND_TUNING.overlayOpacity,
    };
};

const compressLatentBackground = (tuning: unknown) => {
    const t = tuning as Partial<LatentBackgroundTuning>;
    return {
        dm: t.displayMode,
        cs: t.colorSource,
        dopv: t.dynamicOnlyInPlayer,
        ebr: t.enhancedBeatResponse,
        ds: t.ditheringSpeed,
        das: t.ditheringAudioSpeed,
        dz: t.ditheringSize,
        dop: t.ditheringOpacity,
        ms: t.meshSpeed,
        mas: t.meshAudioSpeed,
        md: t.meshDistortion,
        mw: t.meshSwirl,
        oe: t.overlayEnabled,
        oo: t.overlayOpacity,
    };
};
type LatentBackgroundShortCode = Partial<ReturnType<typeof compressLatentBackground>>;
const decompressLatentBackground = (code: unknown): Partial<LatentBackgroundTuning> => {
    const o = (isRecord(code) ? code : {}) as LatentBackgroundShortCode;
    return {
        displayMode: o.dm || DEFAULT_LATENT_BACKGROUND_TUNING.displayMode,
        colorSource: o.cs || DEFAULT_LATENT_BACKGROUND_TUNING.colorSource,
        dynamicOnlyInPlayer: o.dopv !== undefined
            ? o.dopv
            : DEFAULT_LATENT_BACKGROUND_TUNING.dynamicOnlyInPlayer,
        enhancedBeatResponse: o.ebr !== undefined
            ? o.ebr
            : DEFAULT_LATENT_BACKGROUND_TUNING.enhancedBeatResponse,
        ditheringSpeed: o.ds !== undefined ? o.ds : DEFAULT_LATENT_BACKGROUND_TUNING.ditheringSpeed,
        ditheringAudioSpeed: o.das !== undefined ? o.das : DEFAULT_LATENT_BACKGROUND_TUNING.ditheringAudioSpeed,
        ditheringSize: o.dz !== undefined ? o.dz : DEFAULT_LATENT_BACKGROUND_TUNING.ditheringSize,
        ditheringOpacity: o.dop !== undefined ? o.dop : DEFAULT_LATENT_BACKGROUND_TUNING.ditheringOpacity,
        meshSpeed: o.ms !== undefined ? o.ms : DEFAULT_LATENT_BACKGROUND_TUNING.meshSpeed,
        meshAudioSpeed: o.mas !== undefined ? o.mas : DEFAULT_LATENT_BACKGROUND_TUNING.meshAudioSpeed,
        meshDistortion: o.md !== undefined ? o.md : DEFAULT_LATENT_BACKGROUND_TUNING.meshDistortion,
        meshSwirl: o.mw !== undefined ? o.mw : DEFAULT_LATENT_BACKGROUND_TUNING.meshSwirl,
        overlayEnabled: o.oe !== undefined ? o.oe : DEFAULT_LATENT_BACKGROUND_TUNING.overlayEnabled,
        overlayOpacity: o.oo !== undefined ? o.oo : DEFAULT_LATENT_BACKGROUND_TUNING.overlayOpacity,
    };
};

const compressSoraBackground = (tuning: unknown) => {
    const t = tuning as Partial<SoraBackgroundTuning>;
    return {
        bl: t.blank,
    };
};
type SoraBackgroundShortCode = Partial<ReturnType<typeof compressSoraBackground>>;
const decompressSoraBackground = (code: unknown): Partial<SoraBackgroundTuning> => {
    const o = (isRecord(code) ? code : {}) as SoraBackgroundShortCode;
    return {
        blank: o.bl !== undefined ? o.bl : DEFAULT_SORA_BACKGROUND_TUNING.blank,
    };
};

const compressMonet = (tuning: unknown) => {
    const t = tuning as MonetTuning;
    return {
        kce: t.keywordColoringEnabled,
        msd: t.showDescription,
        mav: t.showAudioVisualization,
        mas: t.audioStyle,
        mfs: t.fontScale,
        mps: t.portraitSource,
        pox: t.portraitOffsetX,
        mpy: t.portraitStyle,
        mpdh: t.showPortraitDragHanger,
        // 镜像、自定义描述、描述与拖动按钮的三态显示（#1124）
        mmir: t.mirrorLayout,
        mcd: t.customDescription,
        mdv: t.descriptionVisibility,
        mhv: t.portraitHangerVisibility,
    };
};
type MonetShortCode = Partial<ReturnType<typeof compressMonet>>;
const decompressMonet = (code: unknown): Partial<MonetTuning> => {
    const o = code as MonetShortCode;
    return {
        keywordColoringEnabled: o.kce !== undefined ? o.kce : DEFAULT_MONET_TUNING.keywordColoringEnabled,
        showDescription: o.msd !== undefined ? o.msd : DEFAULT_MONET_TUNING.showDescription,
        showAudioVisualization: o.mav !== undefined ? o.mav : DEFAULT_MONET_TUNING.showAudioVisualization,
        audioStyle: o.mas || DEFAULT_MONET_TUNING.audioStyle,
        fontScale: o.mfs !== undefined ? o.mfs : DEFAULT_MONET_TUNING.fontScale,
        portraitSource: o.mps || DEFAULT_MONET_TUNING.portraitSource,
        portraitOffsetX: o.pox !== undefined ? o.pox : DEFAULT_MONET_TUNING.portraitOffsetX,
        portraitStyle: o.mpy || DEFAULT_MONET_TUNING.portraitStyle,
        showPortraitDragHanger: o.mpdh !== undefined ? o.mpdh : DEFAULT_MONET_TUNING.showPortraitDragHanger,
        mirrorLayout: o.mmir !== undefined ? o.mmir : DEFAULT_MONET_TUNING.mirrorLayout,
        customDescription: o.mcd !== undefined ? o.mcd : DEFAULT_MONET_TUNING.customDescription,
        // 旧短码只有开关：开是自动隐藏，关是隐藏（monet/tuning.ts 的 resolveMonetChromeVisibility 补齐）
        descriptionVisibility: o.mdv,
        portraitHangerVisibility: o.mhv,
    };
};

const compressPendolo = (tuning: unknown) => {
    const t = tuning as Partial<PendoloTuning>;
    return {
        sgd: t.showGearDecor,
        scg: t.showCenterGradient,
        sco: t.showCoverOnWatchFace,
        elg: t.enableLineGlow,
    };
};
type PendoloShortCode = Partial<ReturnType<typeof compressPendolo>>;
const decompressPendolo = (code: unknown): Partial<PendoloTuning> => {
    const o = (isRecord(code) ? code : {}) as PendoloShortCode;
    return {
        showGearDecor: o.sgd || DEFAULT_PENDOLO_TUNING.showGearDecor,
        showCenterGradient: o.scg !== undefined ? o.scg : DEFAULT_PENDOLO_TUNING.showCenterGradient,
        showCoverOnWatchFace: o.sco !== undefined ? o.sco : DEFAULT_PENDOLO_TUNING.showCoverOnWatchFace,
        enableLineGlow: o.elg !== undefined ? o.elg : DEFAULT_PENDOLO_TUNING.enableLineGlow,
    };
};

const compressSonnet = (tuning: unknown) => {
    const t = tuning as Partial<SonnetTuning>;
    return {
        ci: t.cameraIntensity,
        tm: t.typographyMotion,
        md: t.mgDensity,
        sot: t.showOnlyText,
        sg: t.showGuide,
        sbm: t.showBackgroundMg,
        sfg: t.showFixedGeo,
        sgdt: t.showGiantDecorativeText,
        sbd: t.showBackgroundDecor,
        et: t.enableTransitions,
        ofm: t.outerFrameMode,
        tr: t.textureResolution,
        ppe: t.postProcessEnabled,
        ppg: t.postProcessGrain,
        ppc: t.postProcessContrast,
        ppr: t.postProcessRgbShift,
        pph: t.postProcessHalftone,
        ppv: t.postProcessVignette,
        ppld: t.postProcessLensDistortion,
        pplx: t.postProcessLensDispersion,
    };
};
type SonnetShortCode = Partial<ReturnType<typeof compressSonnet>>;
const decompressSonnet = (code: unknown): Partial<SonnetTuning> => {
    const o = (isRecord(code) ? code : {}) as SonnetShortCode;
    return {
        cameraIntensity: o.ci !== undefined ? o.ci : DEFAULT_SONNET_TUNING.cameraIntensity,
        typographyMotion: o.tm !== undefined ? o.tm : DEFAULT_SONNET_TUNING.typographyMotion,
        mgDensity: o.md !== undefined ? o.md : DEFAULT_SONNET_TUNING.mgDensity,
        showOnlyText: o.sot !== undefined ? o.sot : DEFAULT_SONNET_TUNING.showOnlyText,
        showGuide: o.sg !== undefined ? o.sg : DEFAULT_SONNET_TUNING.showGuide,
        showBackgroundMg: o.sbm !== undefined ? o.sbm : DEFAULT_SONNET_TUNING.showBackgroundMg,
        showFixedGeo: o.sfg !== undefined ? o.sfg : DEFAULT_SONNET_TUNING.showFixedGeo,
        showGiantDecorativeText: o.sgdt !== undefined ? o.sgdt : DEFAULT_SONNET_TUNING.showGiantDecorativeText,
        showBackgroundDecor: o.sbd !== undefined ? o.sbd : DEFAULT_SONNET_TUNING.showBackgroundDecor,
        enableTransitions: o.et !== undefined ? o.et : DEFAULT_SONNET_TUNING.enableTransitions,
        outerFrameMode: o.ofm !== undefined ? o.ofm : DEFAULT_SONNET_TUNING.outerFrameMode,
        textureResolution: o.tr !== undefined ? o.tr : DEFAULT_SONNET_TUNING.textureResolution,
        postProcessEnabled: o.ppe !== undefined ? o.ppe : DEFAULT_SONNET_TUNING.postProcessEnabled,
        postProcessGrain: o.ppg !== undefined ? o.ppg : DEFAULT_SONNET_TUNING.postProcessGrain,
        postProcessContrast: o.ppc !== undefined ? o.ppc : DEFAULT_SONNET_TUNING.postProcessContrast,
        postProcessRgbShift: o.ppr !== undefined ? o.ppr : DEFAULT_SONNET_TUNING.postProcessRgbShift,
        postProcessHalftone: o.pph !== undefined ? o.pph : DEFAULT_SONNET_TUNING.postProcessHalftone,
        postProcessVignette: o.ppv !== undefined ? o.ppv : DEFAULT_SONNET_TUNING.postProcessVignette,
        postProcessLensDistortion: o.ppld !== undefined ? o.ppld : DEFAULT_SONNET_TUNING.postProcessLensDistortion,
        postProcessLensDispersion: o.pplx !== undefined ? o.pplx : DEFAULT_SONNET_TUNING.postProcessLensDispersion,
    };
};

// 智能动感模式 is one setting for every visualizer, not a Sonnet tuning, so it has its own key. Its
// mode is `md` ('off' | 'cached' | 'on'); `on` is the one switch a build before the modes reads
// (toStoredSmartBeat), and a config from such a build has only it. Each effect's setting is
// `[on ? 1 : 0, strength]`, with its part strengths after for an effect that has them
// (`[on, strength, { part: strength }]`); a config from before effects had their own carries the shared
// 轻拍 / 重拍 pair (`bi` / `dbi`). Both legacy forms are passed on for the store to fold
// (resolveSmartBeatSettings).
type SmartBeatEffectShortCode =
    | [0 | 1, number | undefined]
    | [0 | 1, number | undefined, Record<string, number>];
interface SmartBeatShortCode {
    md?: SmartBeatMode;
    on?: boolean;
    ef?: Record<string, SmartBeatEffectShortCode | Partial<BeatEffectSetting>>;
    bi?: number;
    dbi?: number;
}
const compressSmartBeat = (tuning: unknown) => {
    const t = (isRecord(tuning) ? tuning : {}) as AppearanceSmartBeat;
    return {
        ...(t.mode !== undefined ? { md: t.mode } : {}),
        on: t.enabled ?? t.mode === 'on',
        ef: Object.fromEntries(Object.entries(t.effects ?? {}).map(([id, e]): [string, SmartBeatEffectShortCode] => [
            id,
            e.parts ? [e.on ? 1 : 0, e.strength, e.parts] : [e.on ? 1 : 0, e.strength],
        ])),
    };
};
const decompressSmartBeat = (code: unknown): AppearanceSmartBeat => {
    const o = (isRecord(code) ? code : {}) as SmartBeatShortCode;
    return {
        ...(o.md !== undefined ? { mode: o.md } : {}),
        enabled: o.on !== undefined ? o.on : DEFAULT_SMART_BEAT_SETTINGS.mode === 'on',
        ...(isRecord(o.ef)
            ? {
                effects: Object.fromEntries(Object.entries(o.ef).map(([id, e]): [string, Partial<BeatEffectSetting>] => [
                    id,
                    Array.isArray(e)
                        ? {
                            on: e[0] === 1,
                            strength: e[1],
                            ...(isRecord(e[2]) ? { parts: e[2] } : {}),
                        }
                        : e,
                ])),
            }
            : {}),
        ...(o.bi !== undefined ? { beatIntensity: o.bi } : {}),
        ...(o.dbi !== undefined ? { downbeatIntensity: o.dbi } : {}),
    };
};

const compressTempera = (tuning: unknown) => {
    const t = tuning as Partial<TemperaTuning>;
    return {
        ci: t.cameraIntensity,
        gm: t.glyphMotion,
        wll: t.wholeLineLyrics,
        gss: t.glyphSettleStretch,
        dof: t.depthOfField,
        dpn: t.depthPan,
        gd: t.glyphDepth,
        cm: t.colorMode,
        sb: t.showBlocks,
        sd: t.showDecor,
        scm: t.showCornerMarks,
        ti: t.textInversion,
        li: t.layerImages,
        lid: t.layerImageDepth,
        lif: t.layerImageFrequency,
        et: t.enableTransitions,
        tr: t.textureResolution,
        ppe: t.postProcessEnabled,
        pptc: t.postProcessTextureCompression,
        ppg: t.postProcessGrain,
        ppc: t.postProcessContrast,
        ppr: t.postProcessRgbShift,
        ppv: t.postProcessVignette,
        ppld: t.postProcessLensDistortion,
    };
};
type TemperaShortCode = Partial<ReturnType<typeof compressTempera>>;
const decompressTempera = (code: unknown): Partial<TemperaTuning> => {
    const o = (isRecord(code) ? code : {}) as TemperaShortCode;
    return {
        cameraIntensity: o.ci !== undefined ? o.ci : DEFAULT_TEMPERA_TUNING.cameraIntensity,
        glyphMotion: o.gm !== undefined ? o.gm : DEFAULT_TEMPERA_TUNING.glyphMotion,
        wholeLineLyrics: o.wll !== undefined ? o.wll : DEFAULT_TEMPERA_TUNING.wholeLineLyrics,
        glyphSettleStretch: o.gss !== undefined ? o.gss : DEFAULT_TEMPERA_TUNING.glyphSettleStretch,
        depthOfField: o.dof !== undefined ? o.dof : DEFAULT_TEMPERA_TUNING.depthOfField,
        depthPan: o.dpn !== undefined ? o.dpn : DEFAULT_TEMPERA_TUNING.depthPan,
        glyphDepth: o.gd !== undefined ? o.gd : DEFAULT_TEMPERA_TUNING.glyphDepth,
        colorMode: o.cm !== undefined ? o.cm : DEFAULT_TEMPERA_TUNING.colorMode,
        showBlocks: o.sb !== undefined ? o.sb : DEFAULT_TEMPERA_TUNING.showBlocks,
        showDecor: o.sd !== undefined ? o.sd : DEFAULT_TEMPERA_TUNING.showDecor,
        showCornerMarks: o.scm !== undefined ? o.scm : DEFAULT_TEMPERA_TUNING.showCornerMarks,
        textInversion: o.ti !== undefined ? o.ti : DEFAULT_TEMPERA_TUNING.textInversion,
        layerImages: o.li !== undefined ? o.li : DEFAULT_TEMPERA_TUNING.layerImages,
        layerImageDepth: o.lid !== undefined ? o.lid : DEFAULT_TEMPERA_TUNING.layerImageDepth,
        layerImageFrequency: o.lif !== undefined ? o.lif : DEFAULT_TEMPERA_TUNING.layerImageFrequency,
        enableTransitions: o.et !== undefined ? o.et : DEFAULT_TEMPERA_TUNING.enableTransitions,
        textureResolution: o.tr !== undefined ? o.tr : DEFAULT_TEMPERA_TUNING.textureResolution,
        postProcessEnabled: o.ppe !== undefined ? o.ppe : DEFAULT_TEMPERA_TUNING.postProcessEnabled,
        postProcessTextureCompression: o.pptc !== undefined
            ? o.pptc
            : DEFAULT_TEMPERA_TUNING.postProcessTextureCompression,
        postProcessGrain: o.ppg !== undefined ? o.ppg : DEFAULT_TEMPERA_TUNING.postProcessGrain,
        postProcessContrast: o.ppc !== undefined ? o.ppc : DEFAULT_TEMPERA_TUNING.postProcessContrast,
        postProcessRgbShift: o.ppr !== undefined ? o.ppr : DEFAULT_TEMPERA_TUNING.postProcessRgbShift,
        postProcessVignette: o.ppv !== undefined ? o.ppv : DEFAULT_TEMPERA_TUNING.postProcessVignette,
        postProcessLensDistortion: o.ppld !== undefined ? o.ppld : DEFAULT_TEMPERA_TUNING.postProcessLensDistortion,
    };
};

// 绘光：短键只在短码里出现；解压后统一走 normalizeLumiereTuning 钳制和补默认值。
const LUMIERE_SHORT_KEYS = {
    lightIntensity: 'li',
    audioResponse: 'ar',
    fogDensity: 'fd',
    darkField: 'df',
    moteAmount: 'ma',
    bloom: 'bl',
    textBloom: 'tb',
    unlitOpacity: 'uo',
    windowNeighbors: 'wn',
    decay: 'dc',
    echo: 'ec',
    fogOctaves: 'fo',
    lineArt: 'la',
    frontBokeh: 'fb',
    trails: 'tr',
    hideTrails: 'ht',
    seamlessTransitions: 'st',
    overlayFrame: 'of',
    textOnly: 'txo',
    keywordColors: 'kc',
    themeIcons: 'thi',
    themeColorMix: 'tcm',
    renderQuality: 'rq',
} as const;
const compressLumiere = (tuning: unknown): ConfigFields => {
    const t: ConfigFields = isRecord(tuning) ? tuning : {};
    return Object.fromEntries(
        Object.entries(LUMIERE_SHORT_KEYS).map(([key, short]) => [short, t[key]]),
    );
};
const decompressLumiere = (code: unknown): LumiereTuning => {
    const o = isRecord(code) ? code : undefined;
    return normalizeLumiereTuning(Object.fromEntries(
        Object.entries(LUMIERE_SHORT_KEYS).map(([key, short]) => [key, o?.[short]]),
    ));
};

interface MinifiedAppearanceConfig {
    t?: { l?: unknown; d?: unknown };
    vm?: VisualizerMode;
    rvms?: boolean;
    rvm?: unknown;
    vbm?: VisualizerBackgroundMode | null;
    bo?: number;
    ccb?: boolean;
    dvgb?: boolean;
    dvv?: boolean;
    stm?: boolean;
    vo?: number;
    lrq?: unknown;
    hpts?: boolean;
    sst?: boolean;
    scm?: SubtitleContentMode;
    sovl?: SubtitleOverlayLayout;
    sob?: boolean;
    sulb?: boolean;
    soo?: number;
    shs?: boolean;
    hsb?: boolean;
    lfs?: Theme['fontStyle'];
    lfn?: number;
    lfw?: number | null;
    lff?: string[];
    lcf?: string | null;
    sfi?: boolean;
    sfsz?: number;
    sfs?: Theme['fontStyle'];
    sfw?: number | null;
    sff?: string | null;
    sfff?: string[];
    vt?: Record<string, unknown>;
    ct?: unknown;
    cat?: unknown;
    pt?: unknown;
    ft?: unknown;
    clt?: unknown;
    cpt?: unknown;
    tt?: unknown;
    dot?: unknown;
    mbt?: unknown;
    nbt?: unknown;
    lbt?: unknown;
    sbt?: unknown;
    mt?: unknown;
    pdt?: unknown;
    snt?: unknown;
    smb?: unknown;
    tmp?: unknown;
    lmt?: unknown;
    fp?: Record<string, Record<string, unknown>>;
    ubl?: UrlBackgroundItem[];
    ubid?: string | null;
    stas?: boolean;
    stag?: boolean;
    tgs?: 'ai' | 'cover';
    fst?: boolean;
    atd?: boolean;
    atwc?: boolean;
    atli?: boolean;
    stp?: 'auto' | 'always' | 'never';
    stpt?: number;
    stph?: boolean;
    stpo?: boolean;
    stpp?: unknown;
    lwse?: boolean;
    lwsc?: boolean;
    lwss?: LibraryWallSeamStyle;
    lwbl?: boolean;
    lwbb?: boolean;
    lwsd?: LibraryWallSeamDirection;
    lbco?: boolean;
    phb?: boolean;
    sphs?: 'strip' | 'line' | 'dot' | 'shapes';
}

export const compressConfig = (config: AppearanceConfigInput): string => {
    const minified: ConfigFields = {};
    if (isRecord(config.theme)) {
        minified.t = {
            l: compressTheme(isRecord(config.theme.light) ? config.theme.light : {}),
            d: compressTheme(isRecord(config.theme.dark) ? config.theme.dark : {}),
        };
    }
    if (config.visualizerMode) minified.vm = config.visualizerMode;
    if (config.randomVisualizerModePerSong !== undefined) minified.rvms = config.randomVisualizerModePerSong;
    if (config.randomVisualizerModes !== undefined) minified.rvm = normalizeRandomVisualizerModes(config.randomVisualizerModes);
    if (config.visualizerBackgroundMode) minified.vbm = config.visualizerBackgroundMode;
    if (config.backgroundOpacity !== undefined) minified.bo = config.backgroundOpacity;
    if (config.useCoverColorBg !== undefined) minified.ccb = config.useCoverColorBg;
    if (config.disableVisualizerGeometricBackground !== undefined) minified.dvgb = config.disableVisualizerGeometricBackground;
    if (config.disableVisualizerVignette !== undefined) minified.dvv = config.disableVisualizerVignette;
    if (config.staticMode !== undefined) minified.stm = config.staticMode;
    if (config.visualizerOpacity !== undefined) minified.vo = config.visualizerOpacity;
    if (config.lyricRenderQuality !== undefined) minified.lrq = config.lyricRenderQuality;
    if (config.hidePlayerTranslationSubtitle !== undefined) minified.hpts = config.hidePlayerTranslationSubtitle;
    if (config.showSubtitleTranslation !== undefined) minified.sst = config.showSubtitleTranslation;
    if (config.subtitleContentMode !== undefined) minified.scm = config.subtitleContentMode;
    if (config.subtitleOverlayLayout !== undefined) minified.sovl = config.subtitleOverlayLayout;
    if (config.subtitleOverlayBackground !== undefined) minified.sob = config.subtitleOverlayBackground;
    if (config.subtitleUpcomingLyricsBlur !== undefined) minified.sulb = config.subtitleUpcomingLyricsBlur;
    if (config.subtitleOverlayOpacity !== undefined) minified.soo = config.subtitleOverlayOpacity;
    if (config.showHarmonySubtitle !== undefined) minified.shs = config.showHarmonySubtitle;
    if (config.harmonySubtitleBackground !== undefined) minified.hsb = config.harmonySubtitleBackground;
    if (config.lyricsFontStyle) minified.lfs = config.lyricsFontStyle;
    if (config.lyricsFontScale !== undefined) minified.lfn = config.lyricsFontScale;
    if (config.lyricsFontWeight !== undefined) minified.lfw = config.lyricsFontWeight;
    if (Array.isArray(config.lyricsFontFallbackFamilies) && config.lyricsFontFallbackFamilies.length) minified.lff = config.lyricsFontFallbackFamilies;
    if (config.lyricsCustomFontFamily) minified.lcf = config.lyricsCustomFontFamily;
    if (config.subtitleFontInheritsLyrics !== undefined) minified.sfi = config.subtitleFontInheritsLyrics;
    if (config.subtitleFontScale !== undefined) minified.sfsz = config.subtitleFontScale;
    if (config.subtitleFontStyle) minified.sfs = config.subtitleFontStyle;
    if (config.subtitleFontWeight !== undefined) minified.sfw = config.subtitleFontWeight;
    if (config.subtitleFontFamily) minified.sff = config.subtitleFontFamily;
    if (Array.isArray(config.subtitleFontFallbackFamilies) && config.subtitleFontFallbackFamilies.length) minified.sfff = config.subtitleFontFallbackFamilies;

    if (config.visualizerTunings) minified.vt = config.visualizerTunings;
    // Frozen: the 13 lyric-style tunings below predate the visualizerTunings bundle, which carries any
    // new style. Do not add a lyric style here.
    if (config.classicTuning) minified.ct = compressClassic(config.classicTuning);
    if (config.cadenzaTuning) minified.cat = compressCadenza(config.cadenzaTuning);
    if (config.partitaTuning) minified.pt = compressPartita(config.partitaTuning);
    if (config.fumeTuning) minified.ft = compressFume(config.fumeTuning);
    if (config.claddaghTuning) minified.clt = compressCladdagh(config.claddaghTuning);
    if (config.cappellaTuning) minified.cpt = compressCappella(config.cappellaTuning);
    if (config.tiltTuning) minified.tt = compressTilt(config.tiltTuning);
    if (config.dioramaTuning) minified.dot = compressDiorama(config.dioramaTuning);
    if (config.monetBackgroundTuning) minified.mbt = compressMonetBackground(config.monetBackgroundTuning);
    if (config.nomandBackgroundTuning) minified.nbt = compressNomandBackground(config.nomandBackgroundTuning);
    if (config.latentBackgroundTuning) minified.lbt = compressLatentBackground(config.latentBackgroundTuning);
    if (config.soraBackgroundTuning) minified.sbt = compressSoraBackground(config.soraBackgroundTuning);
    if (config.monetTuning) minified.mt = compressMonet(config.monetTuning);
    if (config.pendoloTuning) minified.pdt = compressPendolo(config.pendoloTuning);
    if (config.sonnetTuning) minified.snt = compressSonnet(config.sonnetTuning);
    if (config.smartBeat) minified.smb = compressSmartBeat(config.smartBeat);
    if (config.temperaTuning) minified.tmp = compressTempera(config.temperaTuning);
    if (config.lumiereTuning) minified.lmt = compressLumiere(config.lumiereTuning);
    // Folium param values are already plain JSON keyed by scope; stored as-is.
    if (config.foliumParams) minified.fp = config.foliumParams;
    if (config.urlBackgroundList) minified.ubl = config.urlBackgroundList;
    if (config.urlBackgroundSelectedId) minified.ubid = config.urlBackgroundSelectedId;
    if (config.songThemeAutoSwitchEnabled !== undefined) minified.stas = config.songThemeAutoSwitchEnabled;
    if (config.songThemeAutoGenerateEnabled !== undefined) minified.stag = config.songThemeAutoGenerateEnabled;
    if (config.themeGenerationSource !== undefined) minified.tgs = config.themeGenerationSource;
    if (config.followSystemTheme !== undefined) minified.fst = config.followSystemTheme;
    if (config.aiThemeDecorationsEnabled !== undefined) minified.atd = config.aiThemeDecorationsEnabled;
    if (config.aiThemeWordColorsEnabled !== undefined) minified.atwc = config.aiThemeWordColorsEnabled;
    if (config.aiThemeLyricsIconsEnabled !== undefined) minified.atli = config.aiThemeLyricsIconsEnabled;
    if (config.stageTrackPillMode !== undefined) minified.stp = config.stageTrackPillMode;
    if (config.stageTrackPillTimeoutSec !== undefined) minified.stpt = config.stageTrackPillTimeoutSec;
    if (config.stageTrackPillOnHome !== undefined) minified.stph = config.stageTrackPillOnHome;
    if (config.stageTrackPillInObs !== undefined) minified.stpo = config.stageTrackPillInObs;
    if (config.stageTrackPillPosition !== undefined) minified.stpp = normalizeNowPlayingCardPosition(config.stageTrackPillPosition);
    if (config.libraryWallStackEdges !== undefined) minified.lwse = config.libraryWallStackEdges;
    if (config.libraryWallSeamClear !== undefined) minified.lwsc = config.libraryWallSeamClear;
    if (config.libraryWallSeamStyle !== undefined) minified.lwss = config.libraryWallSeamStyle;
    if (config.libraryWallBackdropLyrics !== undefined) minified.lwbl = config.libraryWallBackdropLyrics;
    if (config.libraryWallBackdropBlur !== undefined) minified.lwbb = config.libraryWallBackdropBlur;
    if (config.libraryWallSeamDirection !== undefined) minified.lwsd = config.libraryWallSeamDirection;
    if (config.latticeBadgeCurrentOnly !== undefined) minified.lbco = config.latticeBadgeCurrentOnly;
    if (config.playerHeaderBlur !== undefined) minified.phb = config.playerHeaderBlur;
    if (config.scratchpadHandleStyle !== undefined) minified.sphs = config.scratchpadHandleStyle;

    const jsonStr = JSON.stringify(minified);
    const bytes = new TextEncoder().encode(jsonStr);
    const binaryString = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
    const base64 = btoa(binaryString);
    return `folia-theme://${base64}`;
};

/**
 * Decodes and restores a configuration object from either raw JSON or a compressed base64 string starting with 'folia-theme://'.
 */
export const decompressConfig = (str: string): AppearanceConfig => {
    let parsed: unknown = null;
    const trimmed = str.trim();
    const isCompressedShortcode = trimmed.startsWith('folia-theme://');
    if (isCompressedShortcode) {
        const base64 = trimmed.slice('folia-theme://'.length);
        const binaryString = atob(base64);
        const bytes = Uint8Array.from(binaryString, char => char.charCodeAt(0));
        const jsonStr = new TextDecoder().decode(bytes);
        parsed = JSON.parse(jsonStr);
    } else {
        parsed = JSON.parse(trimmed);
    }

    if (!isRecord(parsed)) {
        throw new Error('Invalid format');
    }

    const raw = parsed as MinifiedAppearanceConfig;
    const isMinified = isCompressedShortcode
        || raw.t !== undefined
        || raw.vm !== undefined
        || raw.rvms !== undefined
        || raw.rvm !== undefined
        || raw.ccb !== undefined
        || raw.dvgb !== undefined
        || raw.dvv !== undefined
        || raw.stm !== undefined
        || raw.soo !== undefined
        || raw.ct !== undefined
        || raw.cat !== undefined
        || raw.dot !== undefined
        || raw.nbt !== undefined
        || raw.lbt !== undefined
        || raw.hpts !== undefined
        || raw.sst !== undefined
        || raw.sob !== undefined
        || raw.shs !== undefined
        || raw.hsb !== undefined
        || raw.lfw !== undefined
        || raw.sfw !== undefined
        || raw.lff !== undefined
        || raw.sfi !== undefined
        || raw.pdt !== undefined
        || raw.snt !== undefined
        || raw.smb !== undefined
        || raw.fst !== undefined
        || raw.atd !== undefined
        || raw.atwc !== undefined
        || raw.atli !== undefined
        // The now playing card's three keys. Listed like the rest so a hand-written JSON that only
        // carries the card is still recognised as the minified shape rather than falling through to
        // the long-name branch, where none of them is a valid key.
        || raw.stp !== undefined
        || raw.stpt !== undefined
        || raw.stph !== undefined
        || raw.stpp !== undefined
        || raw.stpo !== undefined
        // The bravais wall's collection stack edges, info strip and backdrop, for the same reason.
        || raw.lwse !== undefined
        || raw.lwsc !== undefined
        || raw.lwss !== undefined
        || raw.lwbl !== undefined
        || raw.lwbb !== undefined
        || raw.lwsd !== undefined
        // Numbering only the playing song on both tile walls (#930), for the same reason.
        || raw.lbco !== undefined
        || raw.phb !== undefined
        // The scratchpad side tab's resting look, for the same reason.
        || raw.sphs !== undefined;
    if (isMinified) {
        const decompressed: AppearanceConfig = {};
        if (raw.t) {
            decompressed.theme = {
                light: decompressTheme(raw.t.l),
                dark: decompressTheme(raw.t.d),
            };
        }
        if (raw.vm) decompressed.visualizerMode = raw.vm;
        if (raw.rvms !== undefined) decompressed.randomVisualizerModePerSong = raw.rvms;
        if (raw.rvm !== undefined) decompressed.randomVisualizerModes = normalizeRandomVisualizerModes(raw.rvm);
        if (raw.vbm) decompressed.visualizerBackgroundMode = raw.vbm;
        if (raw.bo !== undefined) decompressed.backgroundOpacity = raw.bo;
        if (raw.ccb !== undefined) decompressed.useCoverColorBg = raw.ccb;
        if (raw.dvgb !== undefined) decompressed.disableVisualizerGeometricBackground = raw.dvgb;
        if (raw.dvv !== undefined) decompressed.disableVisualizerVignette = raw.dvv;
        if (raw.stm !== undefined) decompressed.staticMode = raw.stm;
        if (raw.vo !== undefined) decompressed.visualizerOpacity = raw.vo;
        if (raw.lrq !== undefined) decompressed.lyricRenderQuality = normalizeLyricRenderQuality(raw.lrq);
        if (raw.hpts !== undefined) decompressed.hidePlayerTranslationSubtitle = raw.hpts;
        if (raw.sst !== undefined) decompressed.showSubtitleTranslation = raw.sst;
        if (raw.scm !== undefined) decompressed.subtitleContentMode = raw.scm;
        if (raw.sovl !== undefined) decompressed.subtitleOverlayLayout = raw.sovl;
        if (raw.sob !== undefined) decompressed.subtitleOverlayBackground = raw.sob;
        if (raw.sulb !== undefined) decompressed.subtitleUpcomingLyricsBlur = raw.sulb;
        if (raw.soo !== undefined) decompressed.subtitleOverlayOpacity = raw.soo;
        if (raw.shs !== undefined) decompressed.showHarmonySubtitle = raw.shs;
        if (raw.hsb !== undefined) decompressed.harmonySubtitleBackground = raw.hsb;
        if (raw.lfs) decompressed.lyricsFontStyle = raw.lfs;
        if (raw.lfn !== undefined) decompressed.lyricsFontScale = raw.lfn;
        if (raw.lfw !== undefined) decompressed.lyricsFontWeight = raw.lfw;
        if (raw.lff) decompressed.lyricsFontFallbackFamilies = raw.lff;
        if (raw.lcf) decompressed.lyricsCustomFontFamily = raw.lcf;
        if (raw.sfi !== undefined) decompressed.subtitleFontInheritsLyrics = raw.sfi;
        if (raw.sfsz !== undefined) decompressed.subtitleFontScale = raw.sfsz;
        if (raw.sfs) decompressed.subtitleFontStyle = raw.sfs;
        if (raw.sfw !== undefined) decompressed.subtitleFontWeight = raw.sfw;
        if (raw.sff) decompressed.subtitleFontFamily = raw.sff;
        if (raw.sfff) decompressed.subtitleFontFallbackFamilies = raw.sfff;

        // Frozen: the 13 lyric-style tunings below predate the visualizerTunings bundle, which carries any
        // new style. Do not add a lyric style here.
        if (raw.ct) decompressed.classicTuning = decompressClassic(raw.ct);
        if (raw.vt) decompressed.visualizerTunings = raw.vt;
        if (raw.cat) decompressed.cadenzaTuning = decompressCadenza(raw.cat);
        if (raw.pt) decompressed.partitaTuning = decompressPartita(raw.pt);
        if (raw.ft) decompressed.fumeTuning = decompressFume(raw.ft);
        if (raw.clt) decompressed.claddaghTuning = decompressCladdagh(raw.clt);
        if (raw.cpt) decompressed.cappellaTuning = decompressCappella(raw.cpt);
        if (raw.tt) decompressed.tiltTuning = decompressTilt(raw.tt);
        if (raw.dot) decompressed.dioramaTuning = decompressDiorama(raw.dot);
        if (raw.mbt) decompressed.monetBackgroundTuning = decompressMonetBackground(raw.mbt);
        if (raw.nbt) decompressed.nomandBackgroundTuning = decompressNomandBackground(raw.nbt);
        if (raw.lbt) decompressed.latentBackgroundTuning = decompressLatentBackground(raw.lbt);
        if (raw.sbt) decompressed.soraBackgroundTuning = decompressSoraBackground(raw.sbt);
        if (raw.mt) decompressed.monetTuning = decompressMonet(raw.mt);
        if (raw.pdt) decompressed.pendoloTuning = decompressPendolo(raw.pdt);
        if (raw.snt) decompressed.sonnetTuning = decompressSonnet(raw.snt);
        if (raw.smb) decompressed.smartBeat = decompressSmartBeat(raw.smb);
        if (raw.tmp) decompressed.temperaTuning = decompressTempera(raw.tmp);
        if (raw.lmt) decompressed.lumiereTuning = decompressLumiere(raw.lmt);
        if (raw.fp) decompressed.foliumParams = raw.fp;
        if (raw.ubl) decompressed.urlBackgroundList = raw.ubl;
        if (raw.ubid) decompressed.urlBackgroundSelectedId = raw.ubid;
        if (raw.stas !== undefined) decompressed.songThemeAutoSwitchEnabled = raw.stas;
        if (raw.stag !== undefined) decompressed.songThemeAutoGenerateEnabled = raw.stag;
        if (raw.tgs !== undefined) decompressed.themeGenerationSource = raw.tgs;
        if (raw.fst !== undefined) decompressed.followSystemTheme = raw.fst;
        if (raw.atd !== undefined) decompressed.aiThemeDecorationsEnabled = raw.atd;
        if (raw.atwc !== undefined) decompressed.aiThemeWordColorsEnabled = raw.atwc;
        if (raw.atli !== undefined) decompressed.aiThemeLyricsIconsEnabled = raw.atli;
        if (raw.stp !== undefined) decompressed.stageTrackPillMode = raw.stp;
        if (raw.stpt !== undefined) decompressed.stageTrackPillTimeoutSec = raw.stpt;
        if (raw.stph !== undefined) decompressed.stageTrackPillOnHome = raw.stph;
        if (raw.stpo !== undefined) decompressed.stageTrackPillInObs = raw.stpo;
        if (raw.stpp !== undefined) decompressed.stageTrackPillPosition = normalizeNowPlayingCardPosition(raw.stpp);
        if (raw.lwse !== undefined) decompressed.libraryWallStackEdges = raw.lwse;
        if (raw.lwsc !== undefined) decompressed.libraryWallSeamClear = raw.lwsc;
        if (raw.lwss !== undefined) decompressed.libraryWallSeamStyle = raw.lwss;
        if (raw.lwbl !== undefined) decompressed.libraryWallBackdropLyrics = raw.lwbl;
        if (raw.lwbb !== undefined) decompressed.libraryWallBackdropBlur = raw.lwbb;
        if (raw.lwsd !== undefined) decompressed.libraryWallSeamDirection = raw.lwsd;
        if (raw.lbco !== undefined) decompressed.latticeBadgeCurrentOnly = raw.lbco;
        if (raw.phb !== undefined) decompressed.playerHeaderBlur = raw.phb;
        if (raw.sphs !== undefined) decompressed.scratchpadHandleStyle = raw.sphs;

        return decompressed;
    } else {
        // Frozen: the 13 lyric-style tunings in this list predate the visualizerTunings bundle, which carries any
        // new style. Do not add a lyric style here.
        const validKeys = [
            'theme', 'visualizerMode', 'randomVisualizerModePerSong', 'randomVisualizerModes', 'visualizerBackgroundMode', 'backgroundOpacity',
            'useCoverColorBg', 'disableVisualizerGeometricBackground', 'disableVisualizerVignette', 'staticMode',
            'visualizerOpacity', 'lyricRenderQuality', 'hidePlayerTranslationSubtitle', 'showSubtitleTranslation', 'subtitleContentMode',
            'subtitleOverlayLayout', 'subtitleOverlayBackground', 'subtitleUpcomingLyricsBlur', 'subtitleOverlayOpacity',
            'showHarmonySubtitle', 'harmonySubtitleBackground',
            'lyricsFontStyle', 'lyricsFontScale', 'lyricsFontWeight', 'lyricsFontFallbackFamilies',
            'subtitleFontInheritsLyrics', 'subtitleFontScale', 'subtitleFontStyle', 'subtitleFontWeight', 'subtitleFontFamily',
            'subtitleFontFallbackFamilies', 'visualizerTunings', 'classicTuning',
            'cadenzaTuning', 'partitaTuning', 'fumeTuning', 'claddaghTuning', 'cappellaTuning',
            'tiltTuning', 'dioramaTuning', 'monetBackgroundTuning', 'nomandBackgroundTuning', 'latentBackgroundTuning', 'soraBackgroundTuning', 'monetTuning',
            'pendoloTuning', 'sonnetTuning', 'smartBeat', 'temperaTuning', 'lumiereTuning', 'foliumParams',
            'urlBackgroundList', 'urlBackgroundSelectedId',
            'songThemeAutoSwitchEnabled', 'songThemeAutoGenerateEnabled', 'themeGenerationSource', 'followSystemTheme',
            'aiThemeDecorationsEnabled', 'aiThemeWordColorsEnabled', 'aiThemeLyricsIconsEnabled',
            'stageTrackPillMode', 'stageTrackPillTimeoutSec', 'stageTrackPillOnHome', 'stageTrackPillPosition',
            'stageTrackPillInObs',
            'libraryWallStackEdges',
            'libraryWallSeamClear', 'libraryWallSeamStyle', 'libraryWallBackdropLyrics', 'libraryWallBackdropBlur',
            'libraryWallSeamDirection',
            'latticeBadgeCurrentOnly',
            'playerHeaderBlur',
            'scratchpadHandleStyle',
        ];
        const hasValidKey = validKeys.some(k => parsed[k] !== undefined);
        if (!hasValidKey) {
            throw new Error('Invalid visual settings configuration');
        }
        if (parsed.randomVisualizerModes !== undefined) {
            parsed.randomVisualizerModes = normalizeRandomVisualizerModes(parsed.randomVisualizerModes);
        }
        if (parsed.stageTrackPillPosition !== undefined) {
            parsed.stageTrackPillPosition = normalizeNowPlayingCardPosition(parsed.stageTrackPillPosition);
        }
        return parsed;
    }
};

export const readSavedCustomTheme = (): DualTheme | undefined => {
    if (typeof window === 'undefined') return undefined;
    const saved = localStorage.getItem('custom_dual_theme');
    if (!saved) return undefined;
    try {
        return JSON.parse(saved) as DualTheme;
    } catch {
        return undefined;
    }
};
