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

const VALID_ANDROID_HOME_SECTIONS = new Set<AndroidHomeSection>(['folia', 'local', 'streaming']);
const VALID_ANDROID_STREAMING_SUB_TABS = new Set<AndroidStreamingSubTab>(['playlists', 'albums', 'recommended']);
const VALID_ANDROID_STAGE_STYLES = new Set<AndroidStageStyle>(['auto', 'split', 'fullscreen']);

export interface AndroidUiSessionSnapshot {
    version: 1;
    activeSection: AndroidHomeSection;
    activeTab: AndroidStreamingSubTab;
    selectedCollection: ProviderCollection | null;
    stageStyle: AndroidStageStyle;
    manualImmersiveOverride: boolean | null;
    useClassicGrid: boolean;
}

const MAX_SNAPSHOT_COLLECTION_ARTISTS = 20;

const sanitizeSnapshotMediaId = (value: unknown): string | number | null => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return null;
};

/**
 * Strips oversized or non-serializable fields from a ProviderCollection so only lightweight
 * identity and display metadata are persisted in the temporary Android shell snapshot.
 */
export const sanitizeSelectedCollectionForSnapshot = (value: unknown): ProviderCollection | null => {
    if (!value || typeof value !== 'object') return null;
    const candidate = value as Record<string, unknown>;
    const providerId = typeof candidate.providerId === 'string' ? candidate.providerId.trim() : '';
    const type = typeof candidate.type === 'string' ? candidate.type.trim() : '';
    const name = typeof candidate.name === 'string' ? candidate.name : null;
    const rawId = candidate.id;
    const id = typeof rawId === 'string'
        ? (rawId.trim().length > 0 ? rawId : null)
        : (typeof rawId === 'number' && Number.isFinite(rawId) ? rawId : null);
    if (!providerId || !type || name === null || id === null) return null;

    const sanitized: ProviderCollection = {
        providerId,
        id,
        name,
        type,
    };
    if (typeof candidate.coverUrl === 'string' && candidate.coverUrl.length > 0) {
        sanitized.coverUrl = candidate.coverUrl;
    }
    if (typeof candidate.description === 'string') {
        sanitized.description = candidate.description;
    }
    if (typeof candidate.trackCount === 'number' && Number.isFinite(candidate.trackCount)) {
        sanitized.trackCount = candidate.trackCount;
    }
    if (typeof candidate.albumCount === 'number' && Number.isFinite(candidate.albumCount)) {
        sanitized.albumCount = candidate.albumCount;
    }
    if (typeof candidate.isOwned === 'boolean') {
        sanitized.isOwned = candidate.isOwned;
    }
    if (candidate.creator && typeof candidate.creator === 'object') {
        const rawCreator = candidate.creator as Record<string, unknown>;
        const creatorId = sanitizeSnapshotMediaId(rawCreator.id);
        const nickname = typeof rawCreator.nickname === 'string' ? rawCreator.nickname.trim() : '';
        if (creatorId !== null && nickname.length > 0) {
            sanitized.creator = { id: creatorId, nickname };
        }
    }
    if (Array.isArray(candidate.artists)) {
        const artists: NonNullable<ProviderCollection['artists']> = [];
        for (const entry of candidate.artists) {
            if (artists.length >= MAX_SNAPSHOT_COLLECTION_ARTISTS) break;
            if (!entry || typeof entry !== 'object') continue;
            const rawArtist = entry as Record<string, unknown>;
            const artistId = sanitizeSnapshotMediaId(rawArtist.id);
            const artistName = typeof rawArtist.name === 'string' ? rawArtist.name.trim() : '';
            if (artistId !== null && artistName.length > 0) {
                artists.push({ id: artistId, name: artistName });
            }
        }
        if (artists.length > 0) {
            sanitized.artists = artists;
        }
    }
    if (typeof candidate.publisher === 'string') {
        sanitized.publisher = candidate.publisher;
    }
    if (typeof candidate.publishedAt === 'number' && Number.isFinite(candidate.publishedAt)) {
        sanitized.publishedAt = candidate.publishedAt;
    }
    if (typeof candidate.playCount === 'number' && Number.isFinite(candidate.playCount)) {
        sanitized.playCount = candidate.playCount;
    }
    if (typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)) {
        sanitized.updatedAt = candidate.updatedAt;
    }
    if (typeof candidate.tracksUpdatedAt === 'number' && Number.isFinite(candidate.tracksUpdatedAt)) {
        sanitized.tracksUpdatedAt = candidate.tracksUpdatedAt;
    }
    if (typeof candidate.isLiked === 'boolean') {
        sanitized.isLiked = candidate.isLiked;
    }
    if (candidate.listeningRank === 'week' || candidate.listeningRank === 'all') {
        sanitized.listeningRank = candidate.listeningRank;
    }
    if (candidate.providerData && typeof candidate.providerData === 'object') {
        const rawProviderData = candidate.providerData as Record<string, unknown>;
        const preservedProviderData: Record<string, string> = {};
        if (typeof rawProviderData.localAlbumName === 'string') {
            preservedProviderData.localAlbumName = rawProviderData.localAlbumName;
        }
        if (typeof rawProviderData.localArtistName === 'string') {
            preservedProviderData.localArtistName = rawProviderData.localArtistName;
        }
        if (Object.keys(preservedProviderData).length > 0) {
            sanitized.providerData = preservedProviderData;
        }
    }
    return sanitized;
};

/** Alias preserved for callers importing the PR #301 sanitizer symbol name. */
export const sanitizeAndroidSessionCollection = sanitizeSelectedCollectionForSnapshot;

/** Parses and strictly validates a persisted Android UI session snapshot; returns null on corruption. */
export const parseAndroidUiSessionSnapshot = (raw: string | null): AndroidUiSessionSnapshot | null => {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object') return null;
        const record = parsed as Record<string, unknown>;
        if (record.version !== 1 && record.v !== 1) return null;
        if (typeof record.activeSection !== 'string' || !VALID_ANDROID_HOME_SECTIONS.has(record.activeSection as AndroidHomeSection)) {
            return null;
        }
        if (typeof record.activeTab !== 'string' || !VALID_ANDROID_STREAMING_SUB_TABS.has(record.activeTab as AndroidStreamingSubTab)) {
            return null;
        }
        if (typeof record.stageStyle !== 'string' || !VALID_ANDROID_STAGE_STYLES.has(record.stageStyle as AndroidStageStyle)) {
            return null;
        }
        if (record.manualImmersiveOverride !== null && typeof record.manualImmersiveOverride !== 'boolean') {
            return null;
        }
        if (record.useClassicGrid !== undefined && typeof record.useClassicGrid !== 'boolean') {
            return null;
        }
        const selectedCollection = record.selectedCollection === null || record.selectedCollection === undefined
            ? null
            : sanitizeSelectedCollectionForSnapshot(record.selectedCollection);
        return {
            version: 1,
            activeSection: record.activeSection as AndroidHomeSection,
            activeTab: record.activeTab as AndroidStreamingSubTab,
            selectedCollection,
            stageStyle: record.stageStyle as AndroidStageStyle,
            manualImmersiveOverride: record.manualImmersiveOverride,
            useClassicGrid: record.useClassicGrid === true,
        };
    } catch {
        return null;
    }
};

export const readAndroidUiSessionSnapshot = (): AndroidUiSessionSnapshot | null => {
    const raw = readStoredString(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = parseAndroidUiSessionSnapshot(raw);
    if (!parsed) {
        removeStoredKey(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY);
        return null;
    }
    return parsed;
};

/** Clears any persisted Android UI shell session snapshot (e.g. on fresh cold start or corruption). */
export const clearAndroidUiSessionSnapshot = (): void => {
    removeStoredKey(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY);
};

const persistAndroidUiSessionSnapshot = (state: Pick<
    AndroidUiSessionSnapshot,
    'activeSection' | 'activeTab' | 'selectedCollection' | 'stageStyle' | 'manualImmersiveOverride' | 'useClassicGrid'
>): void => {
    if (!isAndroidRuntime()) return;
    const snapshot: AndroidUiSessionSnapshot = {
        version: 1,
        activeSection: state.activeSection,
        activeTab: state.activeTab,
        selectedCollection: sanitizeSelectedCollectionForSnapshot(state.selectedCollection),
        stageStyle: state.stageStyle,
        manualImmersiveOverride: state.manualImmersiveOverride,
        useClassicGrid: state.useClassicGrid,
    };
    setStoredString(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
};

/** Restores the lightweight Android UI shell snapshot when Activity recreation is detected. */
export const restoreAndroidUiSessionSnapshot = (): AndroidUiSessionSnapshot | null => {
    const snapshot = readAndroidUiSessionSnapshot();
    if (!snapshot) return null;
    useAndroidUiStore.setState({
        activeSection: snapshot.activeSection,
        activeTab: snapshot.activeTab,
        selectedCollection: snapshot.selectedCollection,
        stageStyle: snapshot.stageStyle,
        manualImmersiveOverride: snapshot.manualImmersiveOverride,
        useClassicGrid: snapshot.useClassicGrid,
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
    restoreSessionSnapshot: () => boolean;
    closeTopOverlay: (currentView?: 'home' | 'player' | 'lattice') => boolean;
}

export const useAndroidUiStore = create<AndroidUiState>((set, get) => ({
    activeSection: 'streaming',
    activeTab: 'playlists',
    selectedStreamingSources: readInitialSelectedStreamingSources(),
    isStreamingMenuExpanded: readInitialStreamingMenuExpanded(),
    streamingMultiSourceLayout: readInitialStreamingMultiSourceLayout(),
    expandedCarouselSectionId: null,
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
    setUseClassicGrid: useClassicGrid => {
        set({ useClassicGrid });
        persistAndroidUiSessionSnapshot(get());
    },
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
    restoreSessionSnapshot: () => restoreAndroidUiSessionSnapshot() !== null,
    closeTopOverlay: (currentView = 'home') => {
        const state = get();
        if (state.isCookieDialogOpen) {
            set({ isCookieDialogOpen: false, cookieDialogProviderId: null });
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
