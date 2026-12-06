import { create } from 'zustand';
import type { ProviderCollection } from '../../types/onlineMusic';

// Local UI state for the Android tablet/phone library shell and toggleable split-stage player.

export type AndroidLibraryTab = 'playlists' | 'albums' | 'recommended';
export type AndroidStageStyle = 'auto' | 'split' | 'fullscreen';

interface AndroidUiState {
    activeTab: AndroidLibraryTab;
    selectedCollection: ProviderCollection | null;
    stageStyle: AndroidStageStyle;
    useClassicGrid: boolean;
    isCookieDialogOpen: boolean;
    isQueueSheetOpen: boolean;
    isStylePickerOpen: boolean;
    isQualityPickerOpen: boolean;
    keepScreenOn: boolean;
    setActiveTab: (tab: AndroidLibraryTab) => void;
    setSelectedCollection: (collection: ProviderCollection | null) => void;
    setStageStyle: (style: AndroidStageStyle) => void;
    toggleStageStyle: (currentlySplit: boolean) => void;
    setUseClassicGrid: (enabled: boolean) => void;
    setCookieDialogOpen: (open: boolean) => void;
    setQueueSheetOpen: (open: boolean) => void;
    setStylePickerOpen: (open: boolean) => void;
    setQualityPickerOpen: (open: boolean) => void;
    setKeepScreenOn: (enabled: boolean) => void;
    closeTopOverlay: (currentView?: 'home' | 'player' | 'lattice') => boolean;
}

export const useAndroidUiStore = create<AndroidUiState>((set, get) => ({
    activeTab: 'playlists',
    selectedCollection: null,
    stageStyle: 'auto',
    useClassicGrid: false,
    isCookieDialogOpen: false,
    isQueueSheetOpen: false,
    isStylePickerOpen: false,
    isQualityPickerOpen: false,
    keepScreenOn: false,
    setActiveTab: activeTab => set({ activeTab }),
    setSelectedCollection: selectedCollection => set({ selectedCollection }),
    setStageStyle: stageStyle => set({ stageStyle }),
    toggleStageStyle: currentlySplit => set({
        stageStyle: currentlySplit ? 'fullscreen' : 'split',
    }),
    setUseClassicGrid: useClassicGrid => set({ useClassicGrid }),
    setCookieDialogOpen: isCookieDialogOpen => set({ isCookieDialogOpen }),
    setQueueSheetOpen: isQueueSheetOpen => set({ isQueueSheetOpen }),
    setStylePickerOpen: isStylePickerOpen => set({ isStylePickerOpen }),
    setQualityPickerOpen: isQualityPickerOpen => set({ isQualityPickerOpen }),
    setKeepScreenOn: keepScreenOn => set({ keepScreenOn }),
    closeTopOverlay: (currentView = 'home') => {
        const state = get();
        if (state.isCookieDialogOpen) {
            set({ isCookieDialogOpen: false });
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
        return false;
    },
}));
