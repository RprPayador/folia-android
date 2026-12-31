import { useRef, type FC, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useDialogA11y } from '../../shared/useDialogA11y';

// Shared bottom-sheet shell unifying backdrop, drag handle, safe-area inset, and landscape height cap across player sheets.

export interface AndroidPlayerBottomSheetProps {
    isOpen: boolean;
    sheetKey: string;
    testId: string;
    dragHandleTestId?: string;
    panelRef?: RefObject<HTMLDivElement | null>;
    titleId: string;
    title: ReactNode;
    closeLabel: string;
    onClose: () => void;
    isDaylight: boolean;
    isCompactLandscape: boolean;
    reduceMicroMotion: boolean;
    maxWidthClass?: string;
    children: ReactNode;
}

/** Shared bottom-sheet chrome unifying drag handle, padding, safe-area inset, and landscape height cap across player sheets. */
export const AndroidPlayerBottomSheet: FC<AndroidPlayerBottomSheetProps> = ({
    isOpen,
    sheetKey,
    testId,
    dragHandleTestId = 'android-sheet-drag-handle',
    panelRef,
    titleId,
    title,
    closeLabel,
    onClose,
    isDaylight,
    isCompactLandscape,
    reduceMicroMotion,
    maxWidthClass = 'sm:max-w-lg',
    children,
}) => {
    const internalPanelRef = useRef<HTMLDivElement>(null);
    const resolvedPanelRef = panelRef ?? internalPanelRef;

    useDialogA11y({
        isOpen,
        panelRef: resolvedPanelRef,
        onClose,
    });

    const backdropTransition = { duration: reduceMicroMotion ? 0 : 0.2, ease: 'easeOut' as const };
    const panelTransition = { duration: reduceMicroMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] as const };
    const maxHeightClass = isCompactLandscape
        ? 'max-h-[min(88dvh,calc(100dvh-1rem))]'
        : 'max-h-[min(78dvh,calc(100dvh-2rem))]';

    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    key={sheetKey}
                    data-folia-keyboard-window="true"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={backdropTransition}
                    className={`android-surface-tokens${isDaylight ? ' is-daylight' : ''} pointer-events-auto fixed inset-0 z-30 flex items-end justify-center pl-[var(--folia-safe-left,0px)] pr-[var(--folia-safe-right,0px)] sm:items-center sm:py-4 sm:pl-[calc(var(--folia-safe-left,0px)+1rem)] sm:pr-[calc(var(--folia-safe-right,0px)+1rem)]`}
                >
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-hidden="true"
                        className="android-sheet-backdrop absolute inset-0 border-0 p-0"
                        onClick={onClose}
                    />
                    <motion.div
                        ref={resolvedPanelRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={titleId}
                        tabIndex={-1}
                        data-testid={testId}
                        initial={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 28 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
                        transition={panelTransition}
                        className={`android-sheet-panel relative z-10 flex ${maxHeightClass} w-full ${maxWidthClass} flex-col overflow-hidden rounded-t-2xl border px-5 pt-2 sm:rounded-2xl`}
                        style={{ outline: 'none', paddingBottom: 'calc(var(--folia-safe-bottom, 0px) + 16px)' }}
                    >
                        <div className="flex shrink-0 justify-center pb-2 pt-0.5" aria-hidden="true">
                            <span
                                data-testid={dragHandleTestId}
                                className="android-dialog-divider h-1 w-9 rounded-full"
                            />
                        </div>
                        <div className="flex shrink-0 items-center justify-between pb-2">
                            <h3 id={titleId} className="text-base font-bold sm:text-lg">
                                {title}
                            </h3>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label={closeLabel}
                                className="android-touch-target flex items-center justify-center rounded-full transition-transform active:scale-90"
                            >
                                <X size={20} />
                            </button>
                        </div>
                        {children}
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};
