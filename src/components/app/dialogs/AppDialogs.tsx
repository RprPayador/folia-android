import React, { lazy, Suspense, useDeferredValue, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'framer-motion';
import LyricMatchDialog from '../../modal/lyric-match/LyricMatchDialog';
import UnavailableReplacementDialog from '../../modal/UnavailableReplacementDialog';
import SettingsModal from '../../modal/SettingsModal';
import ConfirmDialog from '../../shared/ConfirmDialog';
import type { AppDialogsModel } from './buildAppDialogsModel';
import { StatusToast } from './StatusToast';
import { countRender } from '../../../dev/renderCount';
import { isAndroidRuntime } from '../../../platform/runtime';

const PerfCheckOffer = lazy(() => import('../../perfCheck/PerfCheckOffer'));

// Centralized app-level dialog and toast renderer for the player shell.
type AppDialogsProps = {
    model: AppDialogsModel;
};

const AppDialogs: React.FC<AppDialogsProps> = ({ model }) => {
    countRender('AppDialogs');
    const { statusToast, lyricMatchDialog, unavailableReplacementDialog, settingsDialog, wallpaperEntryConfirmDialog } = model;
    // Capture the active element synchronously before inert is committed to the home surface and
    // before useDeferredValue mounts SettingsModal.
    const isSettingsOpen = settingsDialog != null;
    const settingsOpenerRef = useRef<HTMLElement | null>(null);
    const wasSettingsOpenRef = useRef(false);
    if (isSettingsOpen && !wasSettingsOpenRef.current) {
        settingsOpenerRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
    }
    wasSettingsOpenRef.current = isSettingsOpen;
    // The settings window is the largest tree the app mounts at a click. Read deferred, it is
    // rendered in slices between frames rather than in the click's own task, which held every frame
    // (the panel closing, the picture) until all of it was built. Closing is not deferred: the
    // window leaves with the click.
    const isSettingsShown = useDeferredValue(isSettingsOpen);

    const isErrorToast = statusToast?.type === 'error';
    const politeToast = statusToast && !isErrorToast ? statusToast : null;
    const assertiveToast = statusToast && isErrorToast ? statusToast : null;

    return (
        <>
            {createPortal(
                <div className="status-toast-portal pointer-events-none fixed inset-x-0 top-[30px] z-[210] grid justify-items-center px-4">
                    <div
                        className="pointer-events-none col-start-1 row-start-1 grid w-full justify-items-center"
                        data-testid="status-live-polite"
                        role="status"
                        aria-live="polite"
                        aria-atomic="false"
                    >
                        <AnimatePresence>
                            {politeToast && <StatusToast key={politeToast.toastKey} toast={politeToast} />}
                        </AnimatePresence>
                    </div>
                    <div
                        className="pointer-events-none col-start-1 row-start-1 grid w-full justify-items-center"
                        data-testid="status-live-assertive"
                        role="alert"
                        aria-live="assertive"
                        aria-atomic="false"
                    >
                        <AnimatePresence>
                            {assertiveToast && <StatusToast key={assertiveToast.toastKey} toast={assertiveToast} />}
                        </AnimatePresence>
                    </div>
                </div>,
                document.body,
            )}

            {lyricMatchDialog && <LyricMatchDialog {...lyricMatchDialog} />}
            {unavailableReplacementDialog && <UnavailableReplacementDialog {...unavailableReplacementDialog} />}
            {wallpaperEntryConfirmDialog && <ConfirmDialog {...wallpaperEntryConfirmDialog} />}
            {/* The performance check's offer on the first automix / 智能动感 switch-on, and its chosen settings. */}
            {!isAndroidRuntime() && (
                <Suspense fallback={null}>
                    <PerfCheckOffer />
                </Suspense>
            )}
            <AnimatePresence>
                {isSettingsShown && settingsDialog && <SettingsModal {...settingsDialog} returnFocusRef={settingsOpenerRef} />}
            </AnimatePresence>
        </>
    );
};

export default React.memo(AppDialogs);
