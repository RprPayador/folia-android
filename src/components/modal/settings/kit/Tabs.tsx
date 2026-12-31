import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { AlertCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useRovingTablist } from '../../../../hooks/useRovingTablist';
import { kitTransition, useKitReducedMotion } from './motion';

// src/components/modal/settings/kit/Tabs.tsx
// A strip of text tabs, closed by a hairline. The chosen tab carries a line in the accent colour,
// which slides to a new choice. A tab can carry a small alert badge: something on it needs attention. One
// action can sit at the strip's right end. Tabs that do not fit scroll sideways; the action stays,
// and the chosen tab is kept in sight.
//
// Keyboard: left, right, Home and End move between tabs, choose it, and go round. Tab reaches the
// chosen tab only, as in any tab list; with `contents` nothing is called a tab list, so there Tab
// reaches every tab.

/** How far from the strip's left edge a tab that was out of view is brought to. */
const TAB_REVEAL_INSET = 32;

type TabsProps = {
    tabs: ReadonlyArray<{ id: string; label: string; dot?: boolean }>;
    /** The chosen tab. */
    activeId: string | null;
    onSelect: (id: string) => void;
    /** One action at the right end. It brings its own space to the edge. */
    action?: React.ReactNode;
    /**
     * The tabs are the parts of one page, not views that take each other's place: the chosen one is
     * said as the place the page is at, and nothing is called a tab.
     */
    contents?: boolean;
    /** What the tabs choose, for a screen reader. */
    label?: string;
    /** Optional base id to pair tab aria-controls with an external tabpanel id. */
    idPrefix?: string;
    /** Tab spacing density: default preserves standard settings pages; compact fits dense toolbars. */
    density?: 'default' | 'compact';
    /** The padding around the tabs. */
    className?: string;
    /** Optional inline styles (e.g. Android safe-area horizontal padding) applied to the tab strip. */
    style?: React.CSSProperties;
};

export const Tabs: React.FC<TabsProps> = ({ tabs, activeId, onSelect, action, contents, label, idPrefix, density = 'default', className = '', style }) => {
    const { t } = useTranslation();
    const reduced = useKitReducedMotion();
    const stripRef = useRef<HTMLDivElement>(null);
    const activeRef = useRef<HTMLButtonElement>(null);
    const [overflow, setOverflow] = useState({ left: false, right: false });
    const id = useId();
    // One line per set of tabs: it slides between the tabs of a set, not over from the last set's tab.
    const markId = `${id}${tabs[0]?.id ?? ''}`;
    const roving = useRovingTablist({
        tabs,
        activeId,
        onSelect,
        orientation: 'horizontal',
        idPrefix,
    });

    const updateOverflow = useCallback(() => {
        const strip = stripRef.current;
        if (!strip) {
            return;
        }
        const left = strip.scrollLeft > 1;
        const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
        setOverflow(prev => (prev.left === left && prev.right === right ? prev : { left, right }));
    }, []);

    // Before the paint, so the strip is never seen at its old place.
    useLayoutEffect(() => {
        const strip = stripRef.current;
        const tab = activeRef.current;
        if (!strip) {
            return;
        }
        const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth);
        if (tab && maxScroll > 0) {
            const tabLeft = tab.offsetLeft;
            const tabRight = tabLeft + tab.offsetWidth;
            const visibleLeft = strip.scrollLeft + TAB_REVEAL_INSET;
            const visibleRight = strip.scrollLeft + strip.clientWidth - TAB_REVEAL_INSET;
            if (tabLeft < visibleLeft || tabRight > visibleRight) {
                const centered = tabLeft - (strip.clientWidth - tab.offsetWidth) / 2;
                strip.scrollLeft = Math.max(0, Math.min(maxScroll, centered));
            }
        }
        updateOverflow();
    }, [activeId, tabs, updateOverflow]);

    useEffect(() => {
        const strip = stripRef.current;
        if (!strip) {
            return;
        }
        updateOverflow();
        strip.addEventListener('scroll', updateOverflow, { passive: true });
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateOverflow) : null;
        observer?.observe(strip);
        return () => {
            strip.removeEventListener('scroll', updateOverflow);
            observer?.disconnect();
        };
    }, [updateOverflow]);

    // Contents mode uses the same arrow/Home/End keys on its buttons without declaring a tablist role.
    const handleContentsKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey || tabs.length === 0) {
            return;
        }
        const at = Array.from(event.currentTarget.children).indexOf(document.activeElement as Element);
        if (at < 0) {
            return;
        }
        let next = -1;
        if (event.key === 'ArrowRight') next = (at + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') next = (at - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        if (next < 0) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        (event.currentTarget.children[next] as HTMLElement).focus();
        onSelect(tabs[next].id);
    };

    let stripStyle = style;
    let actionStyle: React.CSSProperties | undefined;
    if (style !== undefined && action !== undefined) {
        const {
            paddingLeft,
            paddingRight,
            paddingInlineStart,
            paddingInlineEnd,
            ...restStyle
        } = style;
        const nextStripStyle: React.CSSProperties = { ...restStyle };
        if (paddingLeft !== undefined) nextStripStyle.paddingLeft = paddingLeft;
        if (paddingInlineStart !== undefined) nextStripStyle.paddingInlineStart = paddingInlineStart;
        stripStyle = Object.keys(nextStripStyle).length > 0 ? nextStripStyle : undefined;

        const nextActionStyle: React.CSSProperties = { ...restStyle };
        if (paddingRight !== undefined) nextActionStyle.paddingRight = paddingRight;
        if (paddingInlineEnd !== undefined) nextActionStyle.paddingInlineEnd = paddingInlineEnd;
        actionStyle = Object.keys(nextActionStyle).length > 0 ? nextActionStyle : undefined;
    }

    const isCompact = density === 'compact';
    const stripGapClass = isCompact ? 'gap-1.5' : 'gap-3 md:gap-[22px]';
    const stripTrailingPadClass = !isCompact && action === undefined ? 'max-md:pr-6' : '';

    return (
        <div className="flex border-b border-[var(--st-line)]">
            <div className="relative flex min-w-0 flex-1">
                {/* layoutScroll: the line is measured inside a strip that may be scrolled sideways. */}
                <motion.div
                    ref={stripRef}
                    layoutScroll
                    role={contents ? undefined : 'tablist'}
                    aria-label={label}
                    aria-orientation={contents ? undefined : 'horizontal'}
                    data-density={density}
                    data-can-scroll-left={overflow.left ? 'true' : 'false'}
                    data-can-scroll-right={overflow.right ? 'true' : 'false'}
                    onKeyDown={contents ? handleContentsKeyDown : roving.tablistProps.onKeyDown}
                    className={`st-tabs-strip relative flex min-w-0 flex-1 ${stripGapClass} ${stripTrailingPadClass} overflow-x-auto [scrollbar-width:none] ${className}`.trim()}
                    style={stripStyle}
                >
                    {tabs.map((tab) => {
                        const current = tab.id === activeId;
                        const tabProps = contents ? undefined : roving.getTabProps(tab.id);
                        return (
                            <button
                                key={tab.id}
                                ref={current ? activeRef : undefined}
                                type="button"
                                // The mark is a line and a colour; assistive tech and tests need the state said out loud.
                                id={tabProps?.id}
                                role={tabProps?.role}
                                aria-selected={tabProps?.['aria-selected']}
                                aria-controls={tabProps?.['aria-controls']}
                                aria-current={contents && current ? 'true' : undefined}
                                tabIndex={contents ? 0 : tabProps?.tabIndex}
                                onClick={() => onSelect(tab.id)}
                                className={`st-tab-btn st-focus-inside st-t-fast relative -mx-1 h-9 shrink-0 whitespace-nowrap rounded-md px-1 text-[13px] transition-colors hover:text-[color:var(--st-t1)] ${current ? 'text-[color:var(--st-t1)]' : 'text-[color:var(--st-t2)]'}`}
                            >
                                {tab.label}
                                {tab.dot && (
                                    <>
                                        <AlertCircle
                                            size={12}
                                            aria-hidden="true"
                                            className="ml-1.5 inline-block shrink-0 align-middle text-[color:var(--st-warn)]"
                                        />
                                        <span className="sr-only"> {t('a11y.tabNeedsAttention')}</span>
                                    </>
                                )}
                                {current && (
                                    // One line shared by the tabs: framer-motion moves it to the new one,
                                    // and only when the choice changes.
                                    <motion.span
                                        layoutId={markId}
                                        layoutDependency={activeId}
                                        transition={kitTransition('move', reduced)}
                                        className="absolute inset-x-1 bottom-0 h-0.5 bg-[var(--st-accent)]"
                                        style={{ borderTopLeftRadius: 2, borderTopRightRadius: 2 }}
                                    />
                                )}
                            </button>
                        );
                    })}
                </motion.div>
                {overflow.left && (
                    <span
                        aria-hidden="true"
                        data-tabs-fade="left"
                        className="pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-gradient-to-r from-[var(--st-win)] via-[var(--st-win)]/80 to-transparent md:w-6"
                    />
                )}
                {overflow.right && (
                    <span
                        aria-hidden="true"
                        data-tabs-fade="right"
                        className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-[var(--st-win)] via-[var(--st-win)]/80 to-transparent md:w-7"
                    />
                )}
            </div>
            {/* On the line of the tabs, whatever padding the strip has above them. */}
            {action !== undefined && (
                <div className={`st-tabs-action flex h-9 shrink-0 items-center self-end ${isCompact ? 'pl-2' : 'pl-3'}`} style={actionStyle}>
                    {action}
                </div>
            )}
        </div>
    );
};

export default Tabs;
