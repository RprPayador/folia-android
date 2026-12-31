import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAndroidBackDismiss } from '../../../hooks/useAndroidBackDismiss';
import { useMenuKeyboardNav } from '../../../hooks/useMenuKeyboardNav';
import { hasBlockingAndroidBackOverlay } from '../../shared/androidBackGuards';
import { summaryOfSection } from './exploreWall';
import type { WallSection } from './wallLayout';
import './LatticeSections.css';

// src/components/app/lattice/LatticeSectionFinder.tsx
// The explore wall's way to a section: a pill beside the wall's own buttons that names the
// section the window stands in ('3/9 · heading'), and, pressed, the list of all sections in the
// page's order. Choosing one takes the wall there (useWallSections.ts). The queue wall has none.
// A press with the mouse leaves the focus where it is, as the wall's "refresh" does: the wall's
// keys are handled on .lattice-field and reach it only while the focus is inside it.

type LatticeSectionFinderProps = {
    sections: WallSection[];
    /** The section the window stands in, as its place in `sections`. */
    current: number;
    onChoose: (section: number) => void;
};

export default function LatticeSectionFinder({ sections, current, onChoose }: LatticeSectionFinderProps) {
    const { t } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const [openedByKeyboard, setOpenedByKeyboard] = useState(false);
    const menuId = useId();
    const pillRef = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    const closeMenu = useCallback(() => {
        setIsOpen(false);
        setOpenedByKeyboard(false);
    }, []);

    const openFromKeyboard = useCallback(() => {
        setOpenedByKeyboard(true);
        setIsOpen(true);
    }, []);

    const { menuKeyDown, triggerKeyDown } = useMenuKeyboardNav({
        isOpen,
        menuRef: listRef,
        triggerRef: pillRef,
        onOpen: openFromKeyboard,
        onClose: closeMenu,
        initialFocusSelector: '[aria-current="true"], .is-current',
        autoFocusOnOpen: openedByKeyboard,
        restoreFocusOnClose: true,
    });

    // A press anywhere else closes the list: on the wall it starts a drag, and the list would be in its way.
    useEffect(() => {
        if (!isOpen) return;
        const closeFromOutside = (event: PointerEvent) => {
            const target = event.target instanceof Node ? event.target : null;
            if (target && (pillRef.current?.contains(target) || listRef.current?.contains(target))) return;
            closeMenu();
        };
        window.addEventListener('pointerdown', closeFromOutside, true);
        return () => window.removeEventListener('pointerdown', closeFromOutside, true);
    }, [closeMenu, isOpen]);

    const section = sections[current];

    useAndroidBackDismiss(isOpen && Boolean(section), () => {
        if (hasBlockingAndroidBackOverlay()) return false;
        closeMenu();
        return true;
    });

    if (!section) return null;

    const position = `${current + 1}/${sections.length}`;
    const name = section.heading ? `${position} · ${section.heading}` : position;

    return (
        <>
            <button ref={pillRef} type="button" className="lattice-back lattice-sections-pill"
                aria-haspopup="menu" aria-expanded={isOpen} aria-controls={isOpen ? menuId : undefined}
                aria-label={`${t('home.latticeSections')}: ${name}`} title={t('home.latticeSections')}
                onMouseDown={event => event.preventDefault()}
                onClick={event => {
                    const fromKeyboard = event.detail === 0;
                    if (isOpen) {
                        closeMenu();
                    } else {
                        setOpenedByKeyboard(fromKeyboard);
                        setIsOpen(true);
                    }
                }}
                onKeyDown={triggerKeyDown}>
                <span className="lattice-sections-name">{name}</span>
                <ChevronDown size={16} />
            </button>
            {isOpen && (
                <div
                    ref={listRef}
                    id={menuId}
                    className="lattice-sections-list"
                    role="menu"
                    aria-label={t('home.latticeSections')}
                    onKeyDown={menuKeyDown}
                >
                    {sections.map((entry, index) => (
                        <button key={`${index}:${entry.key}`} type="button" role="menuitem"
                            aria-current={index === current ? 'true' : undefined}
                            className={index === current ? 'is-current' : ''}
                            onMouseDown={event => event.preventDefault()}
                            onClick={event => {
                                closeMenu();
                                onChoose(index);
                                if (event.detail === 0) {
                                    pillRef.current?.focus({ preventScroll: true });
                                }
                            }}>
                            <span>{String(index + 1).padStart(2, '0')}</span>
                            {/* A section without a heading is told by what it holds. */}
                            <span>{entry.heading || summaryOfSection(entry, t)}</span>
                        </button>
                    ))}
                </div>
            )}
        </>
    );
}
