import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { SETTINGS_PAGES, SETTINGS_PAGE_OPTIONS } from '../pages';
import type { SettingsModalState, SettingsSubviewId } from '../../../../stores/useSettingsModalStore';
import { useSettingsAnchorList, useSettingsAnchorStore } from '../navigation/SettingsAnchorContext';
import { settingsAnchorSubview } from '../../../../utils/settingsAnchorModel';
import { buildSettingsNavGroups, findSettingsNavItem, type SettingsSectionId } from '../navigation/settingsNavModel';
import { buildSettingsSearchEntries, searchSettings, type SettingsSearchEntry } from '../navigation/settingsNavSearch';
import {
    DEFAULT_SETTINGS_SECTION,
    getAvailableSettingsSectionIds,
    isSettingsSectionSubview,
    readLastSettingsSection,
    resolveInitialSettingsSection,
    sectionForSettingsSubview,
    writeLastSettingsSection,
} from '../navigation/settingsLastSection';
import { useSettingsLanding, type SettingsLandingTarget } from '../navigation/useSettingsLanding';
import { isAndroidRuntime, isElectronRuntime } from '../../../../platform/runtime';
import { useAndroidUiStore } from '../../../android/androidUiStore';
import { useMediaQuery } from '../../../../hooks/useMediaQuery';
import { useSettingsScrollSpy } from '../../../../hooks/useSettingsScrollSpy';
import { useReducedMotionFor } from '../../../../hooks/useReducedMotionFor';

// Manages SettingsModal navigation state: active tab/section, search filtering, Android section memory isolation, scroll reset, and anchor landing.

export interface UseSettingsNavigationOptions {
    initialTab: 'help' | 'options';
    initialSubview: SettingsSubviewId | null;
    initialAnchor: SettingsModalState['initialAnchor'];
    requestSeq: number;
    isElectron: boolean;
    isAndroid: boolean;
    t: TFunction;
    language: string;
}

export const useSettingsNavigation = ({
    initialTab,
    initialSubview,
    initialAnchor,
    requestSeq,
    isElectron,
    isAndroid,
    t,
    language,
}: UseSettingsNavigationOptions) => {
    // Help is a page of the same window, reached from the foot of the side list.
    const [activeTab, setActiveTab] = useState<'help' | 'options'>(initialTab);
    // A bare open (no subview, no anchor) restores the last section the user entered; any named target wins.
    // On Android, AI Services has its own dedicated sidebar entry, so a bare Settings open never
    // lands on a previously remembered 'ai' section instead of general Settings.
    const [activeSettingsSection, setActiveSettingsSection] = useState<SettingsSectionId>(() => {
        const resolved = resolveInitialSettingsSection({
            initialSubview,
            hasInitialAnchor: initialAnchor !== null,
            isElectron,
            isAndroid,
        });
        return isAndroid && !initialSubview && initialAnchor === null && resolved === 'ai'
            ? 'appearance'
            : resolved;
    });
    const [searchQuery, setSearchQuery] = useState('');
    const isSearching = searchQuery.trim() !== '';
    // The group or row the dialog is asked to land on, from outside (a command, a link) or a search hit.
    const [landingTarget, setLandingTarget] = useState<SettingsLandingTarget | null>(null);
    const landingSeqRef = useRef(0);
    const contentScrollRef = useRef<HTMLDivElement>(null);

    const landOn = useCallback((id: string, groupId?: string) => {
        landingSeqRef.current += 1;
        setLandingTarget({ id, groupId, seq: landingSeqRef.current });
    }, []);

    const handleSelectSettingsSection = useCallback((section: SettingsSectionId) => {
        setActiveTab('options');
        setSearchQuery('');
        setLandingTarget(null);
        setActiveSettingsSection(section);
        writeLastSettingsSection(section, { isElectron, isAndroid });
    }, [isElectron, isAndroid]);

    const handleSelectHelp = useCallback(() => {
        setActiveTab('help');
        setSearchQuery('');
        setLandingTarget(null);
    }, []);

    const handleSearchQueryChange = useCallback((query: string) => {
        setSearchQuery(query);
        setLandingTarget(null);
    }, []);

    const handleSelectSearchHit = useCallback((hit: SettingsSearchEntry) => {
        handleSelectSettingsSection(hit.sectionId);
        if (hit.targetId) {
            landOn(hit.targetId, hit.groupId);
        }
    }, [handleSelectSettingsSection, landOn]);

    // Matches the md: split of the window: under it the categories go into the drawer the menu
    // button opens, and only that bar (menu button + search) stays on top. On Android, short
    // landscape viewports (<500px tall, e.g. 844x390) also fall back to the single-column drawer.
    const isWideSettingsLayout = useMediaQuery(
        isAndroid ? '(min-width: 768px) and (min-height: 500px)' : '(min-width: 768px)',
    );
    const isAndroidSingleColumn = isAndroid && !isWideSettingsLayout;
    const settingsAnchorStore = useSettingsAnchorStore();
    const settingsAnchors = useSettingsAnchorList(settingsAnchorStore);

    useEffect(() => {
        setActiveTab(initialTab);

        const availability = { isElectron: isElectronRuntime(), isAndroid: isAndroidRuntime() };
        const availableSections = getAvailableSettingsSectionIds(availability);
        const targetSection = sectionForSettingsSubview(initialSubview);
        if (targetSection && availableSections.includes(targetSection)) {
            // 这两个是播放页歌词区里的二级面板，关掉后应该落回它们的入口所在分区。
            setActiveSettingsSection(targetSection);
            // 只有真正进入某个分区页才记忆；二级面板和调参台不算「进入」分区。
            // On Android, the dedicated AI Services sidebar button must not hijack the general Settings
            // button's last-section memory.
            if (isSettingsSectionSubview(initialSubview) && !(availability.isAndroid && targetSection === 'ai')) {
                writeLastSettingsSection(targetSection, availability);
            }
        } else if (availability.isAndroid) {
            const remembered = readLastSettingsSection(availability);
            setActiveSettingsSection(remembered && remembered !== 'ai' ? remembered : DEFAULT_SETTINGS_SECTION);
        } else {
            setActiveSettingsSection(prev => (availableSections.includes(prev) ? prev : DEFAULT_SETTINGS_SECTION));
        }
        // requestSeq: a repeated request for the same subview is applied again (see useSettingsModalStore).
    }, [initialSubview, initialTab, requestSeq]);

    // A request for one place in the settings: show the page settingsAnchorModel puts it on, then
    // land on it. Each request has its own seq, so naming the same place again lands again.
    useEffect(() => {
        if (!initialAnchor) {
            return;
        }
        const availableSections = getAvailableSettingsSectionIds({ isElectron: isElectronRuntime(), isAndroid: isAndroidRuntime() });
        const section = sectionForSettingsSubview(settingsAnchorSubview(initialAnchor.id));
        if (section) {
            setActiveSettingsSection(availableSections.includes(section) ? section : DEFAULT_SETTINGS_SECTION);
        }
        setActiveTab('options');
        setSearchQuery('');
        // A request may name one row of the section; the section is where it lands while that row is not drawn.
        landOn(initialAnchor.rowId ?? initialAnchor.id, initialAnchor.id);
    }, [initialAnchor, landOn]);

    const settingsNavGroups = useMemo(
        () => buildSettingsNavGroups(t, { isElectron, isAndroid }),
        [t, isElectron, isAndroid],
    );
    const fallbackSettingsNavItem = findSettingsNavItem(settingsNavGroups, DEFAULT_SETTINGS_SECTION) ?? settingsNavGroups.at(0)?.items.at(0);
    const activeSettingsNavItem = findSettingsNavItem(settingsNavGroups, activeSettingsSection) ?? fallbackSettingsNavItem;
    const resolvedSettingsSection = activeSettingsNavItem ? activeSettingsNavItem.id : activeSettingsSection;
    // A category this build does not list (a desktop-only one on web) falls back to an available section.
    const ActivePage = activeSettingsNavItem ? SETTINGS_PAGES[resolvedSettingsSection] : null;
    const useClassicGrid = useAndroidUiStore(state => state.useClassicGrid);
    const searchEntries = useMemo(
        () => buildSettingsSearchEntries(settingsNavGroups, SETTINGS_PAGE_OPTIONS, t, { isElectron, isAndroid, useClassicGrid }),
        [settingsNavGroups, t, isElectron, isAndroid, useClassicGrid],
    );
    const searchHits = useMemo(
        () => searchSettings(searchEntries, searchQuery, language),
        [searchEntries, searchQuery, language],
    );

    const handleSubmitSearchQuery = useCallback(() => {
        if (searchHits.length > 0) {
            handleSelectSearchHit(searchHits[0]);
        }
    }, [searchHits, handleSelectSearchHit]);

    const prefersReducedMotion = useReducedMotionFor('settingsScroll');
    const { activeAnchorId, scrollToAnchor } = useSettingsScrollSpy({
        containerRef: contentScrollRef,
        anchors: settingsAnchors,
        enabled: activeTab === 'options' && !isSearching,
        reducedMotion: prefersReducedMotion,
    });

    // Switching page swaps the whole column; keeping the old offset would land mid-content and
    // leave the contents line marking a group that is no longer on screen.
    useEffect(() => {
        if (contentScrollRef.current) {
            contentScrollRef.current.scrollTop = 0;
        }
    }, [activeSettingsSection, activeTab, isSearching]);

    // It runs after the reset above on purpose — that reset fires on the same commit the page
    // changes on, and a scrollTop write would abort the smooth scroll a landing starts.
    const landOnGroup = useSettingsLanding(landingTarget, contentScrollRef, settingsAnchors, scrollToAnchor, prefersReducedMotion);

    return {
        activeTab,
        searchQuery,
        isSearching,
        contentScrollRef,
        isWideSettingsLayout,
        isAndroidSingleColumn,
        settingsAnchorStore,
        settingsAnchors,
        settingsNavGroups,
        activeSettingsNavItem,
        resolvedSettingsSection,
        ActivePage,
        searchHits,
        activeAnchorId,
        landOnGroup,
        handleSelectSettingsSection,
        handleSelectHelp,
        handleSearchQueryChange,
        handleSelectSearchHit,
        handleSubmitSearchQuery,
    };
};
