import { lazy, type ComponentType } from 'react';
import type { SettingsOptionDef } from '../kit';
import type { SettingsSectionId } from '../navigation/settingsNavModel';
import * as ai from './AiServicePage';
import * as appearance from './AppearancePage';
import * as developer from './DeveloperPage';
import { DESKTOP_PAGE_OPTIONS, MODS_PAGE_OPTIONS, REMOTE_PAGE_OPTIONS } from './electronOnlyPageOptions';
import * as general from './GeneralPage';
import * as graphics from './GraphicsPage';
import * as home from './HomePage';
import * as integration from './IntegrationPage';
import * as interaction from './InteractionPage';
import * as lyrics from './LyricsPage';
import * as playback from './PlaybackPage';
import * as player from './PlayerPage';
import * as sources from './SourcesPage';
import * as storage from './StoragePage';

// src/components/modal/settings/pages/index.ts
// The page of every settings category. A category in settingsNavModel without an entry here does
// not compile.

type PageModule = { default: ComponentType; OPTIONS: readonly SettingsOptionDef[] };

// Desktop-only (electronOnly without androidSupported) pages are lazy-loaded so Android builds
// do not statically pull their component trees into the main bundle.
const DesktopPage = lazy(() => import('./DesktopPage'));
const RemotePage = lazy(() => import('./RemotePage'));
const ModsPage = lazy(() => import('./ModsPage'));

/** Each category's page entry. Its component and its options are paired in one place, so the two cannot drift. */
const PAGE_MODULES: Record<SettingsSectionId, PageModule> = {
    appearance,
    ai,
    player,
    home,
    playback,
    lyrics,
    sources,
    general,
    interaction,
    integration,
    storage,
    desktop: { default: DesktopPage, OPTIONS: DESKTOP_PAGE_OPTIONS },
    remote: { default: RemotePage, OPTIONS: REMOTE_PAGE_OPTIONS },
    graphics,
    mods: { default: ModsPage, OPTIONS: MODS_PAGE_OPTIONS },
    developer,
};

const fromPages = <T>(read: (page: PageModule) => T) => (
    Object.fromEntries(Object.entries(PAGE_MODULES).map(([section, page]) => [section, read(page)])) as Record<SettingsSectionId, T>
);

/** What the dialog draws for a category. */
export const SETTINGS_PAGES: Record<SettingsSectionId, ComponentType> = fromPages(page => page.default);

/** The options each page declares, which is what the settings search can find on it. */
export const SETTINGS_PAGE_OPTIONS: Record<SettingsSectionId, readonly SettingsOptionDef[]> = fromPages(page => page.OPTIONS);
