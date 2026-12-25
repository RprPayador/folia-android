import React from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import type { SearchKind, SearchSource } from '../../../stores/useSearchNavigationStore';
import { useReducedMotionFor } from '../../../hooks/useReducedMotionFor';
import { useRovingTablist } from '../../../hooks/useRovingTablist';
import { omni } from '../../../services/onlineMusic/omni';

// src/components/app/search/SearchTabs.tsx
// 搜索页的两排页签：来源（下面一道色条滑过去）与种类（大字，前面一个实心方块滑过去）。只有一种可搜时不画种类那排。

const KIND_LABEL_KEYS: Record<SearchKind, string> = {
    song: 'search.kindSong',
    album: 'search.kindAlbum',
    playlist: 'search.kindPlaylist',
};

const MARK_SPRING = { type: 'spring', stiffness: 420, damping: 34 } as const;

export const useSearchSourceLabel = () => {
    const { t } = useTranslation();
    return (source: SearchSource) => {
        if (source === 'local') return t('search.sourceLocal');
        if (source === 'navidrome') return t('search.sourceNavidrome');
        return omni.getProviderLabel(source);
    };
};

type SearchTabsProps = {
    sources: SearchSource[];
    source: SearchSource;
    kinds: SearchKind[];
    kind: SearchKind;
    onSelectSource: (source: SearchSource) => void;
    onSelectKind: (kind: SearchKind) => void;
    kindTabsIdPrefix?: string;
};

const SearchTabs: React.FC<SearchTabsProps> = ({ sources, source, kinds, kind, onSelectSource, onSelectKind, kindTabsIdPrefix }) => {
    const { t } = useTranslation();
    const getSourceLabel = useSearchSourceLabel();
    const calm = useReducedMotionFor('uiMicroMotion');
    const transition = calm ? { duration: 0 } : MARK_SPRING;
    const kindTablist = useRovingTablist<SearchKind>({
        tabs: kinds.map(item => ({ id: item })),
        activeId: kind,
        onSelect: (next) => {
            if (next !== kind) onSelectKind(next);
        },
        orientation: 'horizontal',
        idPrefix: kindTabsIdPrefix,
    });

    return (
        <div className="search-tabs">
            <nav className="search-sources" aria-label={t('search.sources')}>
                {sources.map(item => (
                    <button
                        type="button"
                        key={item}
                        data-testid={`search-source-tab-${item}`}
                        onClick={() => {
                            if (item !== source) onSelectSource(item);
                        }}
                        className={`search-source ${item === source ? 'is-active' : ''}`}
                        aria-current={item === source ? 'true' : undefined}
                    >
                        {getSourceLabel(item)}
                        {item === source && (
                            <motion.span layoutId="search-source-mark" className="search-source-mark" transition={transition} />
                        )}
                    </button>
                ))}
            </nav>

            {kinds.length > 1 && (
                <div className="search-kinds" {...kindTablist.tablistProps} aria-label={t('search.kinds')}>
                    {kinds.map((item, index) => (
                        <button
                            type="button"
                            key={item}
                            {...kindTablist.getTabProps(item)}
                            data-testid={`search-kind-tab-${item}`}
                            onClick={() => {
                                if (item !== kind) onSelectKind(item);
                            }}
                            className={`search-kind ${item === kind ? 'is-active' : ''}`}
                        >
                            {item === kind && (
                                <motion.span layoutId="search-kind-mark" className="search-kind-mark" transition={transition} />
                            )}
                            <span className="search-kind-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                            <span className="search-kind-label">{t(KIND_LABEL_KEYS[item])}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
};

export default SearchTabs;
