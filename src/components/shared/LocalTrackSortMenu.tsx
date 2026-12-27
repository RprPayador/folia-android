import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDownAZ, ArrowUpAZ, CalendarClock, Check, ListOrdered, Type } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalSongFolderSortDirection, LocalSongFolderSortField } from '../../utils/localSongSorting';
import { useAndroidBackDismiss } from '../../hooks/useAndroidBackDismiss';

// src/components/shared/LocalTrackSortMenu.tsx
// Compact sort controls used by the local folder track list.

const FIELD_ICONS: Record<LocalSongFolderSortField, React.ComponentType<{ size?: number }>> = {
    fileName: Type,
    fileLastModified: CalendarClock,
    albumTrack: ListOrdered,
};

type LocalTrackSortMenuProps = {
    field: LocalSongFolderSortField;
    onFieldChange: (field: LocalSongFolderSortField) => void;
};

const SORT_FIELDS: readonly LocalSongFolderSortField[] = ['fileName', 'fileLastModified', 'albumTrack'];

export const LocalTrackSortMenu: React.FC<LocalTrackSortMenuProps> = ({ field, onFieldChange }) => {
    const { t } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const [focusedIndex, setFocusedIndex] = useState(() => Math.max(0, SORT_FIELDS.indexOf(field)));
    const containerRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const fieldRef = useRef(field);
    fieldRef.current = field;
    const StrategyIcon = FIELD_ICONS[field] ?? Type;

    useEffect(() => {
        if (!isOpen) return undefined;
        const closeOnOutsidePointerDown = (event: PointerEvent) => {
            if (event.target instanceof Node && containerRef.current?.contains(event.target)) {
                return;
            }
            setIsOpen(false);
        };

        document.addEventListener('pointerdown', closeOnOutsidePointerDown, true);
        return () => document.removeEventListener('pointerdown', closeOnOutsidePointerDown, true);
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return undefined;
        const initialIndex = Math.max(0, SORT_FIELDS.indexOf(fieldRef.current));
        setFocusedIndex(initialIndex);
        const target = itemRefs.current[initialIndex] ?? itemRefs.current[0];
        if (target) {
            target.focus();
            return undefined;
        }
        const frame = requestAnimationFrame(() => {
            (itemRefs.current[initialIndex] ?? itemRefs.current[0])?.focus();
        });
        return () => cancelAnimationFrame(frame);
    }, [isOpen]);

    const closeAndRestoreFocus = () => {
        setIsOpen(false);
        buttonRef.current?.focus();
    };

    useAndroidBackDismiss(isOpen, closeAndRestoreFocus);

    const focusItem = (index: number) => {
        setFocusedIndex(index);
        itemRefs.current[index]?.focus();
    };

    const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const count = SORT_FIELDS.length;
        const activeIndex = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement | null);
        const current = activeIndex >= 0 ? activeIndex : focusedIndex;
        if (event.key === 'ArrowDown') {
            focusItem((current + 1) % count);
        } else if (event.key === 'ArrowUp') {
            focusItem((current - 1 + count) % count);
        } else if (event.key === 'Home') {
            focusItem(0);
        } else if (event.key === 'End') {
            focusItem(count - 1);
        } else if (event.key === 'Escape' || event.key === 'Tab') {
            closeAndRestoreFocus();
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    };

    const handleSelectField = (nextField: LocalSongFolderSortField) => {
        onFieldChange(nextField);
        closeAndRestoreFocus();
    };

    return (
        <div
            ref={containerRef}
            data-ponder="local-track-sorting"
            className="relative shrink-0"
            // Escape, with the focus on the button or in the list, closes the list and nothing else.
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || !isOpen) return;
                event.preventDefault();
                event.stopPropagation();
                closeAndRestoreFocus();
            }}
        >
            <button
                ref={buttonRef}
                type="button"
                onClick={() => setIsOpen(current => !current)}
                aria-label={t('localMusic.sortSongs')}
                aria-haspopup="menu"
                aria-expanded={isOpen}
                title={t('localMusic.sortSongs')}
                className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                    isOpen ? 'bg-black/10 dark:bg-white/15' : 'hover:bg-black/10 dark:hover:bg-white/10'
                }`}
            >
                <StrategyIcon size={16} />
            </button>

            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0, y: -6, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -6, scale: 0.96 }}
                        transition={{ duration: 0.16, ease: 'easeOut' }}
                        role="menu"
                        aria-label={t('localMusic.sortSongs')}
                        onKeyDown={handleMenuKeyDown}
                        className="absolute right-0 top-10 z-10 w-44 rounded-2xl border p-1.5 shadow-xl backdrop-blur-2xl theme-glass-panel"
                    >
                        <SortFieldButton
                            buttonRef={node => { itemRefs.current[0] = node; }}
                            active={field === 'fileName'}
                            tabIndex={focusedIndex === 0 ? 0 : -1}
                            icon={<Type size={15} />}
                            label={t('localMusic.sortByFileName')}
                            onFocus={() => setFocusedIndex(0)}
                            onClick={() => handleSelectField('fileName')}
                        />
                        <SortFieldButton
                            buttonRef={node => { itemRefs.current[1] = node; }}
                            active={field === 'fileLastModified'}
                            tabIndex={focusedIndex === 1 ? 0 : -1}
                            icon={<CalendarClock size={15} />}
                            label={t('localMusic.sortByModifiedDate')}
                            onFocus={() => setFocusedIndex(1)}
                            onClick={() => handleSelectField('fileLastModified')}
                        />
                        <SortFieldButton
                            buttonRef={node => { itemRefs.current[2] = node; }}
                            active={field === 'albumTrack'}
                            tabIndex={focusedIndex === 2 ? 0 : -1}
                            icon={<ListOrdered size={15} />}
                            label={t('localMusic.sortByAlbumTrack')}
                            onFocus={() => setFocusedIndex(2)}
                            onClick={() => handleSelectField('albumTrack')}
                        />
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export const LocalTrackSortDirectionButton: React.FC<{
    direction: LocalSongFolderSortDirection;
    onDirectionChange: (direction: LocalSongFolderSortDirection) => void;
}> = ({ direction, onDirectionChange }) => {
    const { t } = useTranslation();
    const DirectionIcon = direction === 'asc' ? ArrowDownAZ : ArrowUpAZ;
    const nextDirection = direction === 'asc' ? 'desc' : 'asc';

    return (
        <button
            type="button"
            onClick={() => onDirectionChange(nextDirection)}
            aria-label={t('localMusic.sortDirection')}
            title={t(direction === 'asc' ? 'localMusic.sortAscending' : 'localMusic.sortDescending')}
            className="flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-black/10 dark:hover:bg-white/10"
        >
            <DirectionIcon size={16} />
        </button>
    );
};

const SortFieldButton: React.FC<{
    buttonRef?: React.Ref<HTMLButtonElement>;
    active: boolean;
    tabIndex: number;
    icon: React.ReactNode;
    label: string;
    onFocus: () => void;
    onClick: () => void;
}> = ({ buttonRef, active, tabIndex, icon, label, onFocus, onClick }) => (
    <button
        ref={buttonRef}
        type="button"
        role="menuitemradio"
        aria-checked={active}
        tabIndex={tabIndex}
        onFocus={onFocus}
        onClick={onClick}
        aria-label={label}
        className={`relative flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
            active ? 'bg-black/10 dark:bg-white/10' : 'hover:bg-black/5 dark:hover:bg-white/5'
        }`}
    >
        <span className="opacity-65">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {active && <Check size={14} className="opacity-80" />}
    </button>
);
