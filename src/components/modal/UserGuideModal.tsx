import { useCallback, useRef, type CSSProperties } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Lightbulb } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useSupportsFinePointer } from '../../hooks/useSupportsFinePointer';
import { useSettingsModalStore } from '../../stores/useSettingsModalStore';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { openCurrentPagePonder } from '../../services/ponder/pagePonderTarget';
import type { Theme } from '../../types';
import { PRIMARY_MODIFIER_LABEL } from '../../utils/platform';
import { useDialogA11y } from '../shared/useDialogA11y';
import { settingsTokens } from './settings/kit/kitTheme';

// src/components/modal/UserGuideModal.tsx
// 版本后的旧帮助轮播已由 Ponder 取代。这个门只教入口；真正的页面说明在 Ponder 里完成。

export const UserGuideModal: React.FC<{ theme?: Theme | null }> = ({ theme }) => {
    const { t } = useTranslation();
    const isOpen = useSettingsModalStore(state => state.isUserGuideModalOpen);
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const supportsFinePointer = useSupportsFinePointer();
    const isCompactHeight = useMediaQuery('(max-height: 500px)');
    const overlayInset = isCompactHeight ? 8 : 16;
    const accent = theme?.accentColor || (isDaylight ? '#18181b' : '#f4f4f5');
    const fallbackInk = theme?.primaryColor ?? (isDaylight ? '#18181b' : '#f4f4f5');
    const panelRef = useRef<HTMLDivElement>(null);

    const handleClose = useCallback(() => {
        const modal = useSettingsModalStore.getState();
        if (typeof __APP_VERSION__ !== 'undefined') {
            modal.setLastSeenGuideVersion(__APP_VERSION__);
        }
        modal.setIsUserGuideModalOpen(false);
    }, []);

    useDialogA11y({
        isOpen,
        panelRef,
        onClose: handleClose,
    });

    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    data-folia-keyboard-window="true"
                    data-testid="ponder-onboarding"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="fixed inset-0 z-[200] flex items-center justify-center bg-black/65"
                    style={{
                        '--modal-ink': `var(--text-primary, ${fallbackInk})`,
                        paddingTop: `calc(var(--folia-safe-top, 0px) + ${overlayInset}px)`,
                        paddingRight: `calc(var(--folia-safe-right, 0px) + ${overlayInset}px)`,
                        paddingBottom: `calc(var(--folia-safe-bottom, 0px) + ${overlayInset}px)`,
                        paddingLeft: `calc(var(--folia-safe-left, 0px) + ${overlayInset}px)`,
                    } as CSSProperties}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="ponder-onboarding-title"
                >
                    <motion.div
                        ref={panelRef}
                        tabIndex={-1}
                        style={{
                            outline: 'none',
                            '--text-primary': 'var(--modal-ink)',
                            ...settingsTokens(isDaylight, theme ?? undefined),
                        } as CSSProperties}
                        initial={{ scale: 0.96, opacity: 0, y: 16 }}
                        animate={{ scale: 1, opacity: 1, y: 0 }}
                        exit={{ scale: 0.96, opacity: 0 }}
                        className={`st-scroll max-h-full w-full max-w-md overflow-y-auto overscroll-contain rounded-[2rem] border border-[var(--st-line)] bg-[var(--st-win)] text-center text-[color:var(--st-t1)] shadow-2xl ${isCompactHeight ? 'p-5' : 'p-8'}`}
                    >
                        <span className={`mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-current/5 ${isCompactHeight ? 'mb-3' : 'mb-5'}`} style={{ color: accent }}>
                            <Lightbulb size={26} aria-hidden="true" />
                        </span>
                        <h2 id="ponder-onboarding-title" className="text-2xl font-bold">
                            {t('ponder.onboarding.title')}
                        </h2>
                        <p className="mx-auto mt-3 max-w-sm text-sm leading-6 text-[color:var(--st-t2)]">
                            {t(supportsFinePointer ? 'ponder.onboarding.description' : 'ponder.onboarding.touchDescription', { mod: PRIMARY_MODIFIER_LABEL })}
                        </p>

                        {supportsFinePointer && (
                            <div className="mt-7 flex items-center justify-center gap-2" aria-label={t('ponder.onboarding.shortcut', { mod: PRIMARY_MODIFIER_LABEL })}>
                                <kbd className="rounded-lg border border-[var(--st-line2)] bg-[var(--st-fill)] px-3 py-2 font-mono text-sm">{PRIMARY_MODIFIER_LABEL}</kbd>
                                <span className="text-[color:var(--st-t3)]">+</span>
                                <kbd className="rounded-lg border border-[var(--st-line2)] bg-[var(--st-fill)] px-3 py-2 font-mono text-sm">G</kbd>
                            </div>
                        )}

                        <div className={`${supportsFinePointer ? 'mt-4' : isCompactHeight ? 'mt-5' : 'mt-7'} flex flex-col items-center gap-2.5`}>
                            {/* 按钮始终在：指针判断一旦错了，没有键盘的人也能直接进入或关闭引导。 */}
                            <button
                                type="button"
                                data-testid="ponder-onboarding-open-button"
                                onClick={openCurrentPagePonder}
                                className="inline-flex min-h-11 items-center gap-2 rounded-full border px-5 py-3 text-sm font-medium transition-transform active:scale-95"
                                style={{ borderColor: accent, color: accent }}
                            >
                                <Lightbulb size={17} aria-hidden="true" />
                                {t('ponder.openPage')}
                            </button>
                            <button
                                type="button"
                                data-testid="ponder-onboarding-close-button"
                                onClick={handleClose}
                                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full px-4 py-2 text-xs font-medium text-[color:var(--st-t2)] transition-colors hover:bg-[var(--st-fill)] hover:text-[color:var(--st-t1)] active:bg-[var(--st-fill2)]"
                            >
                                {t('ui.close')}
                            </button>
                        </div>

                        <p className={`${isCompactHeight ? 'mt-4' : 'mt-6'} text-xs text-[color:var(--st-t3)]`}>{t('ponder.onboarding.required')}</p>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};
