import { create } from 'zustand';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { isAndroidRuntime } from '../../platform/runtime';
import { readStoredString, removeStoredKey, setStoredString } from '../../stores/storagePrimitives';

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
export const ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY = 'android_ui_session_snapshot_v1';

export interface AndroidUiSessionSnapshot {
    version: 1;
    activeSection: AndroidHomeSection;
    activeTab: AndroidStreamingSubTab;
    selectedCollection: ProviderCollection | null;
    stageStyle: AndroidStageStyle;
    manualImmersiveOverride: boolean | null;
}

const VALID_HOME_SECTIONS = new Set<AndroidHomeSection>(['folia', 'local', 'streaming']);
const VALID_STREAMING_SUB_TABS = new Set<AndroidStreamingSubTab>(['playlists', 'albums', 'recommended']);
const VALID_STAGE_STYLES = new Set<AndroidStageStyle>(['auto', 'split', 'fullscreen']);

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Whitelists lightweight serializable fields from a ProviderCollection so Activity recreation
 * snapshots remain small, schema-safe, and free of non-serializable or unbounded nested blobs.
 */
export const sanitizeAndroidSessionCollection = (value: unknown): ProviderCollection | null => {
    if (!value || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    if (typeof raw.providerId !== 'string' || raw.providerId.trim().length === 0) return null;
    if (typeof raw.name !== 'string') return null;
    if (typeof raw.type !== 'string' || raw.type.trim().length === 0) return null;
    const id = raw.id;
    if (typeof id !== 'string' && !isFiniteNumber(id)) return null;
    if (typeof id === 'string' && id.trim().length === 0) return null;

    const sanitized: ProviderCollection = {
        providerId: raw.providerId,
        id,
        name: raw.name,
        type: raw.type,
    };
    if (typeof raw.coverUrl === 'string') sanitized.coverUrl = raw.coverUrl;
    if (typeof raw.description === 'string') sanitized.description = raw.description;
    if (isFiniteNumber(raw.trackCount)) sanitized.trackCount = raw.trackCount;
    if (isFiniteNumber(raw.albumCount)) sanitized.albumCount = raw.albumCount;
    if (typeof raw.isOwned === 'boolean') sanitized.isOwned = raw.isOwned;
    if (isFiniteNumber(raw.publishedAt)) sanitized.publishedAt = raw.publishedAt;
    if (typeof raw.publisher === 'string') sanitized.publisher = raw.publisher;
    if (isFiniteNumber(raw.playCount)) sanitized.playCount = raw.playCount;
    if (isFiniteNumber(raw.updatedAt)) sanitized.updatedAt = raw.updatedAt;
    if (isFiniteNumber(raw.tracksUpdatedAt)) sanitized.tracksUpdatedAt = raw.tracksUpdatedAt;
    if (typeof raw.isLiked === 'boolean') sanitized.isLiked = raw.isLiked;
    if (raw.listeningRank === 'week' || raw.listeningRank === 'all') {
        sanitized.listeningRank = raw.listeningRank;
    }
    return sanitized;
};

/** Parses and strictly validates a persisted Android UI session snapshot; returns null on corruption. */
export const parseAndroidUiSessionSnapshot = (raw: string | null): AndroidUiSessionSnapshot | null => {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object') return null;
        const record = parsed as Record<string, unknown>;
        if (record.version !== 1) return null;
        if (typeof record.activeSection !== 'string' || !VALID_HOME_SECTIONS.has(record.activeSection as AndroidHomeSection)) {
            return null;
        }
        if (typeof record.activeTab !== 'string' || !VALID_STREAMING_SUB_TABS.has(record.activeTab as AndroidStreamingSubTab)) {
            return null;
        }
        if (typeof record.stageStyle !== 'string' || !VALID_STAGE_STYLES.has(record.stageStyle as AndroidStageStyle)) {
            return null;
        }
        const manualImmersiveOverride = record.manualImmersiveOverride === null || typeof record.manualImmersiveOverride === 'boolean'
            ? record.manualImmersiveOverride
            : null;
        const selectedCollection = record.selectedCollection === null || record.selectedCollection === undefined
            ? null
            : sanitizeAndroidSessionCollection(record.selectedCollection);
        return {
            version: 1,
            activeSection: record.activeSection as AndroidHomeSection,
            activeTab: record.activeTab as AndroidStreamingSubTab,
            selectedCollection,
            stageStyle: record.stageStyle as AndroidStageStyle,
            manualImmersiveOverride,
        };
    } catch {
        return null;
    }
};

const persistAndroidUiSessionSnapshot = (state: {
    activeSection: AndroidHomeSection;
    activeTab: AndroidStreamingSubTab;
    selectedCollection: ProviderCollection | null;
    stageStyle: AndroidStageStyle;
    manualImmersiveOverride: boolean | null;
}): void => {
    if (!isAndroidRuntime()) return;
    const snapshot: AndroidUiSessionSnapshot = {
        version: 1,
        activeSection: state.activeSection,
        activeTab: state.activeTab,
        selectedCollection: sanitizeAndroidSessionCollection(state.selectedCollection),
        stageStyle: state.stageStyle,
        manualImmersiveOverride: state.manualImmersiveOverride,
    };
    setStoredString(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
};

/** Clears any persisted Android UI shell session snapshot (e.g. on fresh cold start or corruption). */
export const clearAndroidUiSessionSnapshot = (): void => {
    removeStoredKey(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY);
};

/** Restores the lightweight Android UI shell snapshot when Activity recreation is detected. */
export const restoreAndroidUiSessionSnapshot = (): AndroidUiSessionSnapshot | null => {
    const raw = readStoredString(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const snapshot = parseAndroidUiSessionSnapshot(raw);
    if (!snapshot) {
        clearAndroidUiSessionSnapshot();
        return null;
    }
    useAndroidUiStore.setState({
        activeSection: snapshot.activeSection,
        activeTab: snapshot.activeTab,
        selectedCollection: snapshot.selectedCollection,
        stageStyle: snapshot.stageStyle,
        manualImmersiveOverride: snapshot.manualImmersiveOverride,
        isMobileStreamingMenuOpen: false,
        expandedCarouselSectionId: null,
    });
    return snapshot;
};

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
    setActiveSection: activeSection => {
        set({
            activeSection,
            isMobileStreamingMenuOpen: false,
            expandedCarouselSectionId: null,
        });
        persistAndroidUiSessionSnapshot(get());
    },
    setActiveTab: activeTab => {
        set({ activeTab, expandedCarouselSectionId: null });
        persistAndroidUiSessionSnapshot(get());
    },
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
    setSelectedCollection: selectedCollection => {
        set({ selectedCollection });
        persistAndroidUiSessionSnapshot(get());
    },
    setStageStyle: stageStyle => {
        set({ stageStyle });
        persistAndroidUiSessionSnapshot(get());
    },
    toggleStageStyle: currentlySplit => {
        set({
            stageStyle: currentlySplit ? 'fullscreen' : 'split',
        });
        persistAndroidUiSessionSnapshot(get());
    },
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
    setManualImmersiveOverride: manualImmersiveOverride => {
        set({ manualImmersiveOverride });
        persistAndroidUiSessionSnapshot(get());
    },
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
            persistAndroidUiSessionSnapshot(get());
            return true;
        }
        if (currentView === 'home' && state.expandedCarouselSectionId) {
            set({ expandedCarouselSectionId: null });
            return true;
        }
        return false;
    },
}));
