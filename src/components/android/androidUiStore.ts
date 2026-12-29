import { create } from 'zustand';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { readStoredString, setStoredString } from '../../stores/storagePrimitives';

// Local UI state for the Android tablet/phone library shell (Folia / Local / Multi-source Streaming) and split-stage player.

export type AndroidHomeSection = 'folia' | 'local' | 'streaming';
export type AndroidStreamingSubTab = 'playlists' | 'albums' | 'recommended';
/** Backwards-compatible alias for the streaming secondary tabs. */
export type AndroidLibraryTab = AndroidStreamingSubTab;
export type AndroidStageStyle = 'auto' | 'split' | 'fullscreen';
export type AndroidStreamingMultiSourceLayout = 'accordion' | 'carousel';

export const ANDROID_STREAMING_SOURCES_STORAGE_KEY = 'android_streaming_selected_sources';
export const ANDROID_STREAMING_MENU_EXPANDED_STORAGE_KEY = 'android_streaming_menu_expanded';
export const ANDROID_STREAMING_LAYOUT_STORAGE_KEY = 'android_streaming_multi_source_layout';
export const ANDROID_CLASSIC_SPLIT_FOCUS_LIST_STORAGE_KEY = 'android_classic_split_focus_list_enabled';

const readInitialClassicSplitFocusListEnabled = (): boolean => {
    const raw = readStoredString(ANDROID_CLASSIC_SPLIT_FOCUS_LIST_STORAGE_KEY);
    return raw === 'true';
};

const persistClassicSplitFocusListEnabled = (enabled: boolean): void => {
    setStoredString(ANDROID_CLASSIC_SPLIT_FOCUS_LIST_STORAGE_KEY, enabled ? 'true' : 'false');
};

const readInitialStreamingMenuExpanded = (): boolean => {
    const raw = readStoredString(ANDROID_STREAMING_MENU_EXPANDED_STORAGE_KEY);
    return raw === 'true';
};

const persistStreamingMenuExpanded = (expanded: boolean): void => {
    setStoredString(ANDROID_STREAMING_MENU_EXPANDED_STORAGE_KEY, expanded ? 'true' : 'false');
};

export const readInitialStreamingMultiSourceLayout = (): AndroidStreamingMultiSourceLayout => {
    const raw = readStoredString(ANDROID_STREAMING_LAYOUT_STORAGE_KEY);
    return raw === 'carousel' ? 'carousel' : 'accordion';
};

const persistStreamingMultiSourceLayout = (layout: AndroidStreamingMultiSourceLayout): void => {
    setStoredString(ANDROID_STREAMING_LAYOUT_STORAGE_KEY, layout);
};

const readInitialSelectedStreamingSources = (): OnlineProviderId[] | null => {
    const raw = readStoredString(ANDROID_STREAMING_SOURCES_STORAGE_KEY);
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return null;
        return parsed.filter((item): item is OnlineProviderId => typeof item === 'string' && item.trim().length > 0);
    } catch {
        return null;
    }
};

const persistSelectedStreamingSources = (sources: OnlineProviderId[]): void => {
    setStoredString(ANDROID_STREAMING_SOURCES_STORAGE_KEY, JSON.stringify(sources));
};

/**
 * Resolves the effective selected streaming source ids given persisted preferences and registered providers.
 * When the user has never customized the selection (`stored === null`), all available sources are checked by default.
 */
export const resolveSelectedStreamingSources = (
    stored: readonly OnlineProviderId[] | null,
    availableIds: readonly OnlineProviderId[],
): OnlineProviderId[] => {
    if (availableIds.length === 0) return [];
    if (stored === null) return [...availableIds];
    const availableSet = new Set(availableIds);
    return stored.filter(id => availableSet.has(id));
};

/**
 * Resolves the active streaming sub-tab, automatically hiding and falling away from `playlists`
 * when none of the selected streaming sources support playlists (e.g. Bandcamp-only mode).
 */
export const resolveEffectiveStreamingSubTab = (
    requested: AndroidStreamingSubTab,
    supportsPlaylists: boolean,
    hasAnySignedIn: boolean,
): AndroidStreamingSubTab => {
    if (requested !== 'playlists' || supportsPlaylists) return requested;
    return hasAnySignedIn ? 'albums' : 'recommended';
};

interface AndroidUiState {
    activeSection: AndroidHomeSection;
    activeTab: AndroidStreamingSubTab;
    /** `null` means user has not customized yet -> default to all registered streaming sources. */
    selectedStreamingSources: OnlineProviderId[] | null;
    /** Persisted expand/collapse state for the Left Rail collapsible Streaming submenu. */
    isStreamingMenuExpanded: boolean;
    /** Persisted multi-source layout mode for Android Streaming tabs (`accordion` or `carousel`). */
    streamingMultiSourceLayout: AndroidStreamingMultiSourceLayout;
    /** Active expanded section id in Scheme 3 (`carousel`) full-grid sub-view; cleared by Back or tab/source changes. */
    expandedCarouselSectionId: string | null;
    /** Transient open/close state for the phone portrait collapsible Streaming dropdown panel. */
    isMobileStreamingMenuOpen: boolean;
    selectedCollection: ProviderCollection | null;
    stageStyle: AndroidStageStyle;
    /** Opt-in toggle for replacing Classic lyrics with the multi-line focus list in Android tablet split-landscape (default false). */
    classicSplitFocusListEnabled: boolean;
    useClassicGrid: boolean;
    isCookieDialogOpen: boolean;
    cookieDialogProviderId: OnlineProviderId | null;
    isQueueSheetOpen: boolean;
    isStylePickerOpen: boolean;
    isQualityPickerOpen: boolean;
    isCommandPaletteOpen: boolean;
    keepScreenOn: boolean;
    /** Optional manual fullscreen override toggled from the command palette (`null` follows view defaults). */
    manualImmersiveOverride: boolean | null;
    setActiveSection: (section: AndroidHomeSection) => void;
    setActiveTab: (tab: AndroidStreamingSubTab) => void;
    setSelectedStreamingSources: (sources: OnlineProviderId[]) => void;
    toggleStreamingSource: (providerId: OnlineProviderId, availableIds: readonly OnlineProviderId[]) => void;
    setStreamingMenuExpanded: (expanded: boolean) => void;
    toggleStreamingMenuExpanded: () => void;
    setStreamingMultiSourceLayout: (layout: AndroidStreamingMultiSourceLayout) => void;
    setExpandedCarouselSectionId: (sectionId: string | null) => void;
    setMobileStreamingMenuOpen: (open: boolean) => void;
    toggleMobileStreamingMenuOpen: () => void;
    setSelectedCollection: (collection: ProviderCollection | null) => void;
    setStageStyle: (style: AndroidStageStyle) => void;
    toggleStageStyle: (currentlySplit: boolean) => void;
    setClassicSplitFocusListEnabled: (enabled: boolean) => void;
    setUseClassicGrid: (enabled: boolean) => void;
    setCookieDialogOpen: (open: boolean, providerId?: OnlineProviderId | null) => void;
    setQueueSheetOpen: (open: boolean) => void;
    setStylePickerOpen: (open: boolean) => void;
    setQualityPickerOpen: (open: boolean) => void;
    setCommandPaletteOpen: (open: boolean) => void;
    setKeepScreenOn: (enabled: boolean) => void;
    setManualImmersiveOverride: (override: boolean | null) => void;
    closeTopOverlay: (currentView?: 'home' | 'player' | 'lattice') => boolean;
}

export const useAndroidUiStore = create<AndroidUiState>((set, get) => ({
    activeSection: 'streaming',
    activeTab: 'playlists',
    selectedStreamingSources: readInitialSelectedStreamingSources(),
    isStreamingMenuExpanded: readInitialStreamingMenuExpanded(),
    streamingMultiSourceLayout: readInitialStreamingMultiSourceLayout(),
    expandedCarouselSectionId: null,
    isMobileStreamingMenuOpen: false,
    selectedCollection: null,
    stageStyle: 'auto',
    classicSplitFocusListEnabled: readInitialClassicSplitFocusListEnabled(),
    useClassicGrid: false,
    isCookieDialogOpen: false,
    cookieDialogProviderId: null,
    isQueueSheetOpen: false,
    isStylePickerOpen: false,
    isQualityPickerOpen: false,
    isCommandPaletteOpen: false,
    keepScreenOn: false,
    manualImmersiveOverride: null,
    setActiveSection: activeSection => set({
        activeSection,
        isMobileStreamingMenuOpen: false,
        expandedCarouselSectionId: null,
    }),
    setActiveTab: activeTab => set({ activeTab, expandedCarouselSectionId: null }),
    setSelectedStreamingSources: sources => {
        const deduped = Array.from(new Set(sources));
        persistSelectedStreamingSources(deduped);
        set({ selectedStreamingSources: deduped, expandedCarouselSectionId: null });
    },
    toggleStreamingSource: (providerId, availableIds) => {
        const current = resolveSelectedStreamingSources(get().selectedStreamingSources, availableIds);
        const exists = current.includes(providerId);
        const next = exists
            ? current.filter(id => id !== providerId)
            : availableIds.filter(id => id === providerId || current.includes(id));
        persistSelectedStreamingSources(next);
        set({ selectedStreamingSources: next, expandedCarouselSectionId: null });
    },
    setStreamingMenuExpanded: isStreamingMenuExpanded => {
        persistStreamingMenuExpanded(isStreamingMenuExpanded);
        set({ isStreamingMenuExpanded });
    },
    toggleStreamingMenuExpanded: () => {
        const next = !get().isStreamingMenuExpanded;
        persistStreamingMenuExpanded(next);
        set({ isStreamingMenuExpanded: next });
    },
    setStreamingMultiSourceLayout: streamingMultiSourceLayout => {
        persistStreamingMultiSourceLayout(streamingMultiSourceLayout);
        set({ streamingMultiSourceLayout, expandedCarouselSectionId: null });
    },
    setExpandedCarouselSectionId: expandedCarouselSectionId => set({ expandedCarouselSectionId }),
    setMobileStreamingMenuOpen: isMobileStreamingMenuOpen => set({ isMobileStreamingMenuOpen }),
    toggleMobileStreamingMenuOpen: () => set(state => ({ isMobileStreamingMenuOpen: !state.isMobileStreamingMenuOpen })),
    setSelectedCollection: selectedCollection => set({ selectedCollection }),
    setStageStyle: stageStyle => set({ stageStyle }),
    toggleStageStyle: currentlySplit => set({
        stageStyle: currentlySplit ? 'fullscreen' : 'split',
    }),
    setClassicSplitFocusListEnabled: classicSplitFocusListEnabled => {
        persistClassicSplitFocusListEnabled(classicSplitFocusListEnabled);
        set({ classicSplitFocusListEnabled });
    },
    setUseClassicGrid: useClassicGrid => set({ useClassicGrid }),
    setCookieDialogOpen: (isCookieDialogOpen, providerId) => set(state => ({
        isCookieDialogOpen,
        cookieDialogProviderId: isCookieDialogOpen
            ? (providerId ?? state.cookieDialogProviderId)
            : null,
    })),
    setQueueSheetOpen: isQueueSheetOpen => set({ isQueueSheetOpen }),
    setStylePickerOpen: isStylePickerOpen => set({ isStylePickerOpen }),
    setQualityPickerOpen: isQualityPickerOpen => set({ isQualityPickerOpen }),
    setCommandPaletteOpen: isCommandPaletteOpen => set({ isCommandPaletteOpen }),
    setKeepScreenOn: keepScreenOn => set({ keepScreenOn }),
    setManualImmersiveOverride: manualImmersiveOverride => set({ manualImmersiveOverride }),
    closeTopOverlay: (currentView = 'home') => {
        const state = get();
        if (state.isCookieDialogOpen) {
            set({ isCookieDialogOpen: false, cookieDialogProviderId: null });
            return true;
        }
        if (state.isMobileStreamingMenuOpen) {
            set({ isMobileStreamingMenuOpen: false });
            return true;
        }
        if (state.isQualityPickerOpen) {
            set({ isQualityPickerOpen: false });
            return true;
        }
        if (state.isStylePickerOpen) {
            set({ isStylePickerOpen: false });
            return true;
        }
        if (state.isQueueSheetOpen) {
            set({ isQueueSheetOpen: false });
            return true;
        }
        if (currentView === 'home' && state.selectedCollection) {
            set({ selectedCollection: null });
            return true;
        }
        if (currentView === 'home' && state.expandedCarouselSectionId) {
            set({ expandedCarouselSectionId: null });
            return true;
        }
        return false;
    },
}));
