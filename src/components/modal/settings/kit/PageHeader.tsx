import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { isAndroidRuntime } from '../../../../platform/runtime';
import { LiveStatus } from '../../../shared/LiveStatus';
import { Tabs } from './Tabs';

// src/components/modal/settings/kit/PageHeader.tsx
// The head of a settings page: a row with its title and the close button, and under it the kit's
// Tabs, one tab for each group on the page. The tab of the group in view carries the line, which
// slides to another tab as the page scrolls; a click on a tab goes to its group. A hairline closes
// the head. A page of one group has no tabs, and a `summary` takes their place.

type PageHeaderProps = {
    title: string;
    /** The page's groups, in the order they are on the page. */
    contents: ReadonlyArray<{ id: string; label: string }>;
    /** The group in view. */
    activeId: string | null;
    onSelect: (id: string) => void;
    /** Shown in place of the tabs, e.g. how many options a search found. */
    summary?: string;
    /** Changes on consecutive identical summaries (e.g. repeated zero-result queries) so LiveStatus re-announces. */
    summaryAnnounceKey?: string | number;
    /** Set to false while a parent modal is exiting so pending live announcements are canceled immediately. */
    announceSummary?: boolean;
    closeLabel: string;
    onClose: () => void;
    /**
     * 紧凑档的关闭按钮在顶上那条导航栏的右端（搜索框右边），这里就不再画一颗。
     * 默认画，宽屏照旧。
     */
    showClose?: boolean;
    /** Android 单栏全屏态下为页眉标题、摘要与锚点页签叠加左右安全区，与顶部 SettingsCompactNav 对齐。 */
    safeHorizontal?: boolean;
};

const UNDER_ROW_PADDING = 'px-4 pt-1 md:px-8 md:pt-2';
const SUMMARY_LIVE_STATUS_DEBOUNCE_MS = 280;
const ANDROID_SAFE_HORIZONTAL_STYLE: React.CSSProperties = {
    paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)',
    paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)',
};

export const PageHeader: React.FC<PageHeaderProps> = ({ title, contents, activeId, onSelect, summary, summaryAnnounceKey, announceSummary = true, closeLabel, onClose, showClose = true, safeHorizontal = false }) => {
    const isAndroid = isAndroidRuntime();
    const hasTabs = summary === undefined && contents.length > 1;
    const horizontalStyle = safeHorizontal ? ANDROID_SAFE_HORIZONTAL_STYLE : undefined;
    const normalizedSummary = summary?.trim() ? summary : null;
    const [announcedSummary, setAnnouncedSummary] = useState<{ text: string; announceKey?: string | number } | null>(null);

    useEffect(() => {
        if (!announceSummary || normalizedSummary === null) {
            setAnnouncedSummary(null);
            return undefined;
        }
        const timer = window.setTimeout(() => {
            setAnnouncedSummary({
                text: normalizedSummary,
                announceKey: summaryAnnounceKey,
            });
        }, SUMMARY_LIVE_STATUS_DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [announceSummary, normalizedSummary, summaryAnnounceKey]);

    return (
        <header className="shrink-0">
            <div
                className={`flex items-center justify-between gap-3 pl-4 pr-3 pt-4 md:pl-8 md:pr-4 md:pt-5${hasTabs || summary !== undefined ? '' : ' border-b border-[var(--st-line)] pb-3 md:pb-4'}`}
                style={horizontalStyle}
            >
                <h2 className="min-w-0 truncate text-xl font-semibold leading-8 text-[color:var(--st-t1)]">{title}</h2>
                {showClose && (
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={closeLabel}
                        data-testid="settings-header-close"
                        className={`st-t-fast grid shrink-0 place-items-center text-[color:var(--st-t2)] transition-colors hover:bg-[var(--st-fill)] hover:text-[color:var(--st-t1)] ${isAndroid ? 'h-11 w-11 rounded-xl active:bg-[var(--st-fill2)]' : 'h-8 w-8 rounded-lg'}`}
                    >
                        <X size={isAndroid ? 20 : 16} />
                    </button>
                )}
            </div>
            {summary !== undefined && (
                <div
                    className={`border-b border-[var(--st-line)] ${UNDER_ROW_PADDING} truncate text-[13px] leading-9 text-[color:var(--st-t2)]`}
                    style={horizontalStyle}
                >
                    {summary}
                </div>
            )}
            {hasTabs && (
                <Tabs
                    contents
                    tabs={contents}
                    activeId={activeId}
                    onSelect={onSelect}
                    className={UNDER_ROW_PADDING}
                    style={horizontalStyle}
                />
            )}
            <LiveStatus
                visuallyHidden
                politeness="polite"
                atomic
                announceKey={announcedSummary?.announceKey}
                data-testid="settings-search-live-status"
            >
                {announcedSummary?.text ?? null}
            </LiveStatus>
        </header>
    );
};

export default PageHeader;
