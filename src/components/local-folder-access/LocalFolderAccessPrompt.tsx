import React, { useRef, type CSSProperties } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Check, FolderOpen, Loader2, TriangleAlert } from 'lucide-react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import type { Theme } from '../../types';
import { settingsTokens } from '../modal/settings/kit/kitTheme';
import { useDialogA11y } from '../shared/useDialogA11y';
import {
    closeLocalFolderAccessPrompt,
    reauthorizeFolder,
    useLocalFolderAccessStore,
    type LocalFolderAccessRow,
} from './localFolderAccessCheck';

// src/components/local-folder-access/LocalFolderAccessPrompt.tsx
// The last page of the start sequence, shown once when imported folders can no longer be reached
// (localFolderAccessCheck.ts): each folder is picked again in place, keeping its songs, playlists and lyrics.

export const LocalFolderAccessPrompt: React.FC<{ theme?: Theme | null }> = ({ theme }) => {
    const isOpen = useLocalFolderAccessStore(state => state.isOpen);
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const isCompactHeight = useMediaQuery('(max-height: 500px)');
    const overlayInset = isCompactHeight ? 8 : 16;
    const fallbackInk = theme?.primaryColor ?? (isDaylight ? '#18181b' : '#f4f4f5');

    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    data-folia-keyboard-window="true"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.3 }}
                    className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60"
                    style={{
                        '--modal-ink': `var(--text-primary, ${fallbackInk})`,
                        paddingTop: `calc(var(--folia-safe-top, 0px) + ${overlayInset}px)`,
                        paddingRight: `calc(var(--folia-safe-right, 0px) + ${overlayInset}px)`,
                        paddingBottom: `calc(var(--folia-safe-bottom, 0px) + ${overlayInset}px)`,
                        paddingLeft: `calc(var(--folia-safe-left, 0px) + ${overlayInset}px)`,
                    } as CSSProperties}
                >
                    <PromptPanel theme={theme} isDaylight={isDaylight} isCompactHeight={isCompactHeight} />
                </motion.div>
            )}
        </AnimatePresence>
    );
};

const PromptPanel: React.FC<{
    theme?: Theme | null;
    isDaylight: boolean;
    isCompactHeight: boolean;
}> = ({ theme, isDaylight, isCompactHeight }) => {
    const { t } = useTranslation();
    const rows = useLocalFolderAccessStore(state => state.rows);
    const busy = rows.some(row => row.result === 'scanning');
    const allRestored = rows.every(row => row.result === 'restored');
    const panelRef = useRef<HTMLDivElement>(null);

    useDialogA11y({
        isOpen: true,
        panelRef,
        onClose: closeLocalFolderAccessPrompt,
        closeDisabled: busy,
    });

    const accentColor = theme?.accentColor || (isDaylight ? '#3b82f6' : '#60a5fa');
    const textPrimary = 'text-[color:var(--st-t1)]';
    const textSecondary = 'text-[color:var(--st-t2)]';
    const rowClass = 'bg-[var(--st-fill)] border-[var(--st-line)]';
    const btnClass = 'bg-[var(--st-accent)] text-[color:var(--st-on-accent)] hover:opacity-90 active:opacity-80 shadow-sm';
    const secondaryBtnClass = 'bg-[var(--st-fill)] hover:bg-[var(--st-fill2)] active:bg-[var(--st-fill2)] text-[color:var(--st-t1)]';

    return (
        <motion.div
            ref={panelRef}
            tabIndex={-1}
            style={{
                outline: 'none',
                '--text-primary': 'var(--modal-ink)',
                ...settingsTokens(isDaylight, theme ?? undefined),
            } as CSSProperties}
            initial={{ scale: 0.95, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10 }}
            transition={{ type: 'spring', bounce: 0, duration: 0.5 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="local-folder-access-title"
            data-testid="local-folder-access-prompt"
            className="relative flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-[2rem] border border-[var(--st-line)] bg-[var(--st-win)] text-[color:var(--st-t1)] shadow-2xl"
        >
            <div className={`st-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain ${isCompactHeight ? 'px-5 pb-3 pt-5' : 'px-8 pb-4 pt-8'}`}>
                <div id="local-folder-access-title" className={`text-lg font-semibold ${textPrimary}`}>
                    {t('localFolderAccess.title')}
                </div>
                <div className={`mt-2 text-sm leading-relaxed ${textSecondary}`}>
                    {t('localFolderAccess.description')}
                </div>

                <ul className={`${isCompactHeight ? 'mt-3.5' : 'mt-5'} flex flex-col gap-2`}>
                    {rows.map(row => (
                        <FolderRow
                            key={row.rootFolderName}
                            row={row}
                            disabled={busy}
                            rowClass={rowClass}
                            textPrimary={textPrimary}
                            textSecondary={textSecondary}
                            accentColor={accentColor}
                            secondaryBtnClass={secondaryBtnClass}
                        />
                    ))}
                </ul>
            </div>

            <div className={`shrink-0 border-t border-[var(--st-line)] ${isCompactHeight ? 'px-5 py-3' : 'px-8 py-5'}`}>
                <div className={`text-[11px] ${textSecondary}`}>
                    {t('localFolderAccess.laterHint')}
                </div>

                <div className={`${isCompactHeight ? 'mt-2.5' : 'mt-4'} flex justify-end`}>
                    <button
                        type="button"
                        data-testid="local-folder-access-close"
                        onClick={closeLocalFolderAccessPrompt}
                        className={`inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2.5 text-sm font-medium transition-all disabled:opacity-50 ${allRestored ? btnClass : secondaryBtnClass}`}
                    >
                        {t(allRestored ? 'localFolderAccess.done' : 'localFolderAccess.later')}
                    </button>
                </div>
            </div>
        </motion.div>
    );
};

const FolderRow: React.FC<{
    row: LocalFolderAccessRow;
    disabled: boolean;
    rowClass: string;
    textPrimary: string;
    textSecondary: string;
    accentColor: string;
    secondaryBtnClass: string;
}> = ({ row, disabled, rowClass, textPrimary, textSecondary, accentColor, secondaryBtnClass }) => {
    const { t } = useTranslation();
    const restored = row.result === 'restored';
    const statusText = row.result === null || row.result === 'cancelled'
        ? t('localFolderAccess.songCount', { count: row.songCount })
        : t(`localFolderAccess.result.${row.result}`);
    const warn = row.result === 'mismatch' || row.result === 'failed' || row.result === 'retry';

    return (
        <li className={`flex items-center gap-3 rounded-2xl border px-4 py-3 ${rowClass}`} data-folder={row.rootFolderName}>
            <FolderOpen className={`h-4 w-4 shrink-0 ${textSecondary}`} />
            <div className="min-w-0 flex-1">
                <div className={`truncate text-sm font-medium ${textPrimary}`}>{row.rootFolderName}</div>
                <div className={`mt-0.5 flex items-center gap-1 text-xs ${warn ? 'text-amber-500' : textSecondary}`}>
                    {warn && <TriangleAlert className="h-3 w-3" />}
                    {statusText}
                </div>
            </div>
            {restored ? (
                <Check className="h-5 w-5 shrink-0" style={{ color: accentColor }} aria-label={t('localFolderAccess.result.restored')} />
            ) : row.result === 'scanning' ? (
                <Loader2 className={`h-5 w-5 shrink-0 animate-spin ${textSecondary}`} />
            ) : (
                <button
                    type="button"
                    disabled={disabled}
                    onClick={() => { void reauthorizeFolder(row.rootFolderName); }}
                    className={`inline-flex min-h-11 shrink-0 items-center justify-center rounded-full px-4 py-2 text-xs font-medium transition-all disabled:opacity-50 ${secondaryBtnClass}`}
                >
                    {t('localFolderAccess.pick')}
                </button>
            )}
        </li>
    );
};
