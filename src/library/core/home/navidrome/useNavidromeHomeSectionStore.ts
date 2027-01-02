import { create } from 'zustand';
import { readStoredString, setStoredString } from '../../../../stores/storagePrimitives';
import { DEFAULT_NAVIDROME_HOME_SECTION, isNavidromeHomeSection, type NavidromeHomeSection } from './navidromeHomeModel';

// src/library/core/home/navidrome/useNavidromeHomeSectionStore.ts
// Navidrome 页签上次停在哪个 section（原先是 NavidromeGrid3DView 的组件状态，挂载时读一次 localStorage、
// 每次切换写回）。提到 store 后任何 suite 的首页读写同一份；localStorage 键与取值原样保留，旧的记忆不会丢。

const NAVIDROME_LAST_SECTION_KEY = 'folia_navidrome_last_section';

const readStoredSection = (): NavidromeHomeSection => {
    const saved = readStoredString(NAVIDROME_LAST_SECTION_KEY);
    return isNavidromeHomeSection(saved) ? saved : DEFAULT_NAVIDROME_HOME_SECTION;
};

const writeStoredSection = (section: NavidromeHomeSection) => {
    setStoredString(NAVIDROME_LAST_SECTION_KEY, section);
};

type NavidromeHomeSectionState = {
    section: NavidromeHomeSection;
    setSection: (section: NavidromeHomeSection) => void;
    /** 从存储重新读一遍（探针模拟重启时用）。 */
    hydrate: () => void;
};

export const useNavidromeHomeSectionStore = create<NavidromeHomeSectionState>((set, get) => ({
    section: readStoredSection(),
    setSection: (section) => {
        writeStoredSection(section);
        if (get().section !== section) set({ section });
    },
    hydrate: () => set({ section: readStoredSection() }),
}));
