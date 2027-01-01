import React, { useEffect, useState } from 'react';
import { FolderOpen, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SheetButton } from '../shared/Sheet';
import { LiveStatus } from '../shared/LiveStatus';
import ThemedDialog from '../shared/ThemedDialog';
import { getElectronMethod } from '../../platform/runtime';

// src/components/modal/LegacyModelsPrompt.tsx
// Asks once whether to delete the old automix models in the folder an earlier version (up to 0.7.20)
// let the listener choose (模型目录). The models ship with the app now and those files are never read
// again; the app's own download folder is cleaned without asking (electron/main.cjs), but this one is
// the listener's, so it is theirs to say.
//
// Mounted once at app level and self-contained: it asks the main process a few seconds after start,
// and draws nothing unless there is something there. Delete and "keep them" both end it for good (the
// setting is cleared); closing the dialog leaves it for the next launch. Opening the folder leaves the
// dialog up, so the answer can follow a look.

/** After startup's own work; the answer is a few stats, but nothing about it is urgent. */
const CHECK_DELAY_MS = 8000;

interface LegacyModels {
    dir: string;
    count: number;
    bytes: number;
}

const LegacyModelsPrompt: React.FC<{ isDaylight: boolean }> = ({ isDaylight }) => {
    const { t } = useTranslation();
    const [found, setFound] = useState<LegacyModels | null>(null);
    const [busy, setBusy] = useState(false);
    const [failedCount, setFailedCount] = useState(0);
    const failed = failedCount > 0;

    useEffect(() => {
        const check = getElectronMethod('checkLegacyModels');
        if (!check) return undefined;
        let left = false;
        const timer = setTimeout(() => {
            check()
                .then((answer) => { if (!left && answer) setFound(answer); })
                .catch(error => console.warn('[Models] could not look for old models', error));
        }, CHECK_DELAY_MS);
        return () => {
            left = true;
            clearTimeout(timer);
        };
    }, []);

    if (!found) return null;

    const resolve = async (action: 'delete' | 'dismiss') => {
        setBusy(true);
        const answer = await getElectronMethod('resolveLegacyModels')?.(action).catch(() => ({ ok: false }));
        setBusy(false);
        if (answer?.ok) setFound(null);
        else setFailedCount(count => count + 1);
    };

    return (
        <ThemedDialog
            isOpen
            onClose={() => setFound(null)}
            isDaylight={isDaylight}
            title={t('options.legacyModelsTitle')}
            description={t('options.legacyModelsDesc', {
                files: found.count,
                size: `${Math.max(1, Math.round(found.bytes / 1048576))} MB`,
                dir: found.dir,
            })}
            size="s"
            footerNote={(
                /* Left and quieter: leaving them is an answer too, and also ends the prompt. */
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => void resolve('dismiss')}
                    className="st-t-fast inline-flex min-h-8 touch-manipulation items-center text-[13px] text-[color:var(--st-t2)] underline transition-colors hover:text-[color:var(--st-t1)] active:opacity-75 disabled:cursor-not-allowed disabled:opacity-40"
                >
                    {t('options.legacyModelsKeep')}
                </button>
            )}
            footer={(
                <>
                    <SheetButton
                        disabled={busy}
                        onClick={() => void getElectronMethod('openLegacyModelsFolder')?.()}
                    >
                        <FolderOpen size={14} />
                        {t('options.legacyModelsOpen')}
                    </SheetButton>
                    <SheetButton
                        variant="danger"
                        disabled={busy}
                        onClick={() => void resolve('delete')}
                    >
                        <Trash2 size={14} />
                        {t('options.legacyModelsDelete')}
                    </SheetButton>
                </>
            )}
        >
            <LiveStatus
                as="p"
                politeness="assertive"
                visuallyHidden={!failed}
                announceKey={failed ? failedCount : undefined}
                className={failed ? 'mt-3 text-sm text-[color:var(--st-err)]' : undefined}
            >
                {failed ? t('options.legacyModelsFailed') : null}
            </LiveStatus>
        </ThemedDialog>
    );
};

export default LegacyModelsPrompt;
