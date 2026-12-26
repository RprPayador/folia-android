// src/stores/useHomeLayoutSettingsStore.ts
// Home surface layout: which grid style the home page uses and which tabs it offers.
//
// Split out of useSettingsUiStore.

import { create } from 'zustand';
import i18n from '../i18n/config';
import { getStoredBoolean, readStoredString, setStoredBoolean, setStoredString } from './storagePrimitives';
import { useHomeCardPositionStore } from './useHomeCardPositionStore';
import { setStatusMessage } from './useStatusMessageStore';

const HOME_LAYOUT_STYLE_KEY = 'home_layout_style';
const GRID3D_CARD_STYLE_KEY = 'grid3d_card_style';
const SHOW_HOME_TAB_PLAYLIST_KEY = 'show_home_tab_playlist';
const SHOW_HOME_TAB_RADIO_KEY = 'show_home_tab_radio';
const SHOW_HOME_TAB_ALBUMS_KEY = 'show_home_tab_albums';
const SHOW_HOME_TAB_LOCAL_KEY = 'show_home_tab_local';
const SHOW_HOME_TAB_EXPLORE_KEY = 'show_home_tab_explore';

const readStoredHomeLayoutStyle = (): 'carousel' | 'grid' => {
    const saved = readStoredString(HOME_LAYOUT_STYLE_KEY);
    if (saved === 'carousel' || saved === 'desktop') {
        setStoredString(HOME_LAYOUT_STYLE_KEY, 'grid');
    }
    return 'grid';
};

const readStoredGrid3dCardStyle = (): 'image' | 'card' => (
    readStoredString(GRID3D_CARD_STYLE_KEY) === 'image' ? 'image' : 'card'
);

export type HomeLayoutSettingsState = {
    rememberHomeCardPosition: boolean;
    handleToggleRememberHomeCardPosition: (remember: boolean) => void;
    grid3dCardStyle: 'image' | 'card';
    handleSetGrid3dCardStyle: (style: 'image' | 'card') => void;
    homeLayoutStyle: 'carousel' | 'grid';
    /** The Folia group (aggregate playlists) in the home screen's first row of tabs. */
    showHomeTabFolia: boolean;
    showHomeTabPlaylist: boolean;
    showHomeTabRadio: boolean;
    showHomeTabAlbums: boolean;
    showHomeTabLocal: boolean;
    /** Shown only where the active platform has an explore page; this hides it there too. */
    showHomeTabExplore: boolean;
    handleSetHomeLayoutStyle: (style: 'carousel' | 'grid') => void;
    handleToggleHomeTabFolia: (show: boolean) => void;
    handleToggleHomeTabPlaylist: (show: boolean) => void;
    handleToggleHomeTabRadio: (show: boolean) => void;
    handleToggleHomeTabAlbums: (show: boolean) => void;
    handleToggleHomeTabLocal: (show: boolean) => void;
    handleToggleHomeTabExplore: (show: boolean) => void;
};

export const useHomeLayoutSettingsStore = create<HomeLayoutSettingsState>((set, get) => ({
    rememberHomeCardPosition: getStoredBoolean('remember_home_card_position', true),
    handleToggleRememberHomeCardPosition: (remember) => {
        set({ rememberHomeCardPosition: remember });
        setStoredBoolean('remember_home_card_position', remember);
        if (!remember) useHomeCardPositionStore.getState().clear();
    },
    grid3dCardStyle: readStoredGrid3dCardStyle(),
    handleSetGrid3dCardStyle: (style) => {
        set({ grid3dCardStyle: style });
        setStoredString(GRID3D_CARD_STYLE_KEY, style);
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (style === 'image' ? 'cardStyleImage' : 'cardStyleCard')),
        });
    },
    homeLayoutStyle: readStoredHomeLayoutStyle(),
    showHomeTabFolia: getStoredBoolean('show_home_tab_folia', true),
    showHomeTabPlaylist: getStoredBoolean(SHOW_HOME_TAB_PLAYLIST_KEY, true),
    showHomeTabRadio: getStoredBoolean(SHOW_HOME_TAB_RADIO_KEY, true),
    showHomeTabAlbums: getStoredBoolean(SHOW_HOME_TAB_ALBUMS_KEY, true),
    showHomeTabLocal: getStoredBoolean(SHOW_HOME_TAB_LOCAL_KEY, true),
    showHomeTabExplore: getStoredBoolean(SHOW_HOME_TAB_EXPLORE_KEY, true),
    handleSetHomeLayoutStyle: () => {
        setStoredString(HOME_LAYOUT_STYLE_KEY, 'grid');
        set({ homeLayoutStyle: 'grid' });
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.homeLayoutGrid'),
        });
    },
    handleToggleHomeTabFolia: (show) => {
        set({ showHomeTabFolia: show });
        setStoredBoolean('show_home_tab_folia', show);
    },
    handleToggleHomeTabPlaylist: (show) => {
        set({ showHomeTabPlaylist: show });
        setStoredBoolean(SHOW_HOME_TAB_PLAYLIST_KEY, show);
    },
    handleToggleHomeTabRadio: (show) => {
        set({ showHomeTabRadio: show });
        setStoredBoolean(SHOW_HOME_TAB_RADIO_KEY, show);
    },
    handleToggleHomeTabAlbums: (show) => {
        set({ showHomeTabAlbums: show });
        setStoredBoolean(SHOW_HOME_TAB_ALBUMS_KEY, show);
    },
    handleToggleHomeTabLocal: (show) => {
        set({ showHomeTabLocal: show });
        setStoredBoolean(SHOW_HOME_TAB_LOCAL_KEY, show);
    },
    handleToggleHomeTabExplore: (show) => {
        set({ showHomeTabExplore: show });
        setStoredBoolean(SHOW_HOME_TAB_EXPLORE_KEY, show);
    },
}));

/**
 * The HomeLayoutSettings half of the former settings snapshot, for the surfaces that
 * legitimately edit this whole domain at once. Ordinary consumers select one field instead.
 */
export const selectHomeLayoutSettingsSnapshot = (state: HomeLayoutSettingsState) => ({
    rememberHomeCardPosition: state.rememberHomeCardPosition,
    handleToggleRememberHomeCardPosition: state.handleToggleRememberHomeCardPosition,
    grid3dCardStyle: state.grid3dCardStyle,
    handleSetGrid3dCardStyle: state.handleSetGrid3dCardStyle,
    homeLayoutStyle: state.homeLayoutStyle,
    showHomeTabFolia: state.showHomeTabFolia,
    showHomeTabPlaylist: state.showHomeTabPlaylist,
    showHomeTabRadio: state.showHomeTabRadio,
    showHomeTabAlbums: state.showHomeTabAlbums,
    showHomeTabLocal: state.showHomeTabLocal,
    showHomeTabExplore: state.showHomeTabExplore,
    handleSetHomeLayoutStyle: state.handleSetHomeLayoutStyle,
    handleToggleHomeTabFolia: state.handleToggleHomeTabFolia,
    handleToggleHomeTabPlaylist: state.handleToggleHomeTabPlaylist,
    handleToggleHomeTabRadio: state.handleToggleHomeTabRadio,
    handleToggleHomeTabAlbums: state.handleToggleHomeTabAlbums,
    handleToggleHomeTabLocal: state.handleToggleHomeTabLocal,
    handleToggleHomeTabExplore: state.handleToggleHomeTabExplore,
});
