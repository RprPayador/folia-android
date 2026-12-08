import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff, Globe, KeyRound, Loader2, X } from 'lucide-react';
import type { LibraryAccountController } from '../../library/core/account/account.contract';
import type { OnlineProviderId } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';

// Masked single-device Cookie sign-in dialog for Android; validates via account.submitFormLogin without logging secrets.

interface AndroidCookieLoginDialogProps {
    isOpen: boolean;
    providerId: OnlineProviderId;
    account: LibraryAccountController;
    isDaylight: boolean;
    onClose: () => void;
    onTriggerWebLogin?: (providerId: OnlineProviderId) => Promise<void> | void;
    isWebLoginBusy?: boolean;
}

export const AndroidCookieLoginDialog: React.FC<AndroidCookieLoginDialogProps> = ({
    isOpen,
    providerId,
    account,
    isDaylight,
    onClose,
    onTriggerWebLogin,
    isWebLoginBusy = false,
}) => {
    const { t } = useTranslation();
    const [cookieInput, setCookieInput] = useState('');
    const [showMasked, setShowMasked] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [hasError, setHasError] = useState(false);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (!isOpen) {
            setCookieInput('');
            setShowMasked(false);
            setIsSubmitting(false);
            setHasError(false);
        }
    }, [isOpen]);

    if (!isOpen) return null;

    const providerLabel = omni.getProviderLabel(providerId);
    const loginForm = omni.getLoginForm(providerId);
    const supportsWebLogin = (() => {
        try {
            return Boolean(onTriggerWebLogin && omni.confirmsLoginInBrowser(providerId));
        } catch {
            return false;
        }
    })();
    const cookieField = loginForm?.fields.find(field => field.key === 'cookie') ?? loginForm?.fields[0];
    const dialogTitle = supportsWebLogin
        ? t('android.cookieDialog.webLoginTitle', {
            provider: providerLabel,
            defaultValue: providerLabel,
        })
        : t('android.cookieDialog.titleWithProvider', {
            provider: providerLabel,
            defaultValue: t('android.cookieDialog.title'),
        });
    const dialogDescription = loginForm?.noteKey
        ? t(loginForm.noteKey, { defaultValue: t('android.cookieDialog.description') })
        : t('android.cookieDialog.description');
    const inputPlaceholder = cookieField?.placeholderKey
        ? t(cookieField.placeholderKey, { defaultValue: t('android.cookieDialog.placeholder') })
        : t('android.cookieDialog.placeholder');

    const handleSubmit = async (event: React.SyntheticEvent) => {
        event.preventDefault();
        const trimmed = cookieInput.trim();
        if (!trimmed || isSubmitting) return;

        setIsSubmitting(true);
        setHasError(false);
        try {
            const completion = await account.submitFormLogin(providerId, { cookie: trimmed });
            if (!mountedRef.current) return;
            if (completion.outcome === 'refresh-failed') {
                setHasError(true);
                return;
            }
            setCookieInput('');
            onClose();
        } catch (error) {
            console.warn('[AndroidCookieLogin] Cookie sign-in validation failed', error);
            if (mountedRef.current) {
                setHasError(true);
            }
        } finally {
            if (mountedRef.current) {
                setIsSubmitting(false);
            }
        }
    };

    const panelClass = isDaylight
        ? 'bg-white text-zinc-900 border-black/10'
        : 'bg-[#121218] text-[#e4e4e7] border-white/12';
    const subtleText = isDaylight ? 'text-zinc-600' : 'text-zinc-400';
    const inputClass = isDaylight
        ? 'bg-zinc-100 text-zinc-900 border-zinc-300 focus:border-zinc-900'
        : 'bg-zinc-950 text-zinc-100 border-white/15 focus:border-white/50';
    const submitClass = isDaylight
        ? 'bg-zinc-900 text-white'
        : 'bg-white text-zinc-950';

    return (
        <div
            data-testid="android-cookie-login-dialog"
            data-provider-id={providerId}
            className="fixed inset-0 z-[260] flex items-center justify-center bg-black/70 px-4"
            role="dialog"
            aria-modal="true"
            aria-label={dialogTitle}
            onClick={onClose}
        >
            <div
                className={`w-full max-w-md rounded-3xl border p-6 shadow-2xl ${panelClass}`}
                onClick={event => event.stopPropagation()}
            >
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                        <span className={`flex h-11 w-11 items-center justify-center rounded-2xl ${isDaylight ? 'bg-zinc-900/8 text-zinc-900' : 'bg-white/10 text-white'}`}>
                            <KeyRound size={20} />
                        </span>
                        <h2 className="text-lg font-semibold tracking-tight">{dialogTitle}</h2>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={t('android.actions.close')}
                        className="android-touch-target flex items-center justify-center rounded-full opacity-75 transition-opacity hover:opacity-100"
                    >
                        <X size={20} />
                    </button>
                </div>

                {supportsWebLogin && (
                    <div
                        data-testid="android-dialog-weblogin-section"
                        className={`mt-4 rounded-2xl border p-3.5 ${isDaylight ? 'border-black/10 bg-zinc-50' : 'border-white/10 bg-white/[0.04]'}`}
                    >
                        <p className={`text-xs leading-relaxed ${subtleText}`}>
                            {t('android.cookieDialog.webLoginNote', { provider: providerLabel })}
                        </p>
                        <button
                            type="button"
                            disabled={isWebLoginBusy || isSubmitting}
                            data-testid={`android-dialog-weblogin-btn-${providerId}`}
                            onClick={() => {
                                onClose();
                                void onTriggerWebLogin?.(providerId);
                            }}
                            className={`android-touch-target mt-3 inline-flex w-full items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold transition-opacity disabled:opacity-40 ${submitClass}`}
                        >
                            {isWebLoginBusy ? <Loader2 size={16} className="animate-spin" /> : <Globe size={16} />}
                            <span>{t('android.cookieDialog.webLoginAction', { provider: providerLabel })}</span>
                        </button>
                    </div>
                )}

                {supportsWebLogin && (
                    <div className="mt-4 flex items-center gap-3">
                        <div className={`h-px flex-1 ${isDaylight ? 'bg-black/10' : 'bg-white/10'}`} />
                        <span className={`text-xs font-medium ${subtleText}`}>
                            {t('android.cookieDialog.manualDivider')}
                        </span>
                        <div className={`h-px flex-1 ${isDaylight ? 'bg-black/10' : 'bg-white/10'}`} />
                    </div>
                )}

                <p className={`mt-3 text-sm leading-relaxed ${subtleText}`}>
                    {dialogDescription}
                </p>

                <form onSubmit={event => { void handleSubmit(event); }} className="mt-4 space-y-4">
                    <div className="relative">
                        <input
                            type={showMasked ? 'text' : 'password'}
                            value={cookieInput}
                            onChange={event => {
                                setCookieInput(event.target.value);
                                if (hasError) setHasError(false);
                            }}
                            placeholder={inputPlaceholder}
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            disabled={isSubmitting}
                            className={`min-h-[48px] w-full rounded-2xl border py-3 pl-4 pr-14 text-sm outline-none transition-colors ${inputClass}`}
                        />
                        <button
                            type="button"
                            onClick={() => setShowMasked(prev => !prev)}
                            aria-label={t('android.cookieDialog.title')}
                            className="android-touch-target absolute right-0.5 top-1/2 flex -translate-y-1/2 items-center justify-center rounded-xl opacity-70 hover:opacity-100"
                        >
                            {showMasked ? <EyeOff size={18} /> : <Eye size={18} />}
                        </button>
                    </div>

                    {hasError && (
                        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/12 px-3.5 py-2.5 text-sm font-medium text-amber-300">
                            {t('android.cookieDialog.invalid')}
                        </div>
                    )}

                    <div className="flex items-center justify-end gap-3 pt-1">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={isSubmitting}
                            className={`android-touch-target rounded-2xl px-4 text-sm font-medium ${subtleText}`}
                        >
                            {t('android.actions.close')}
                        </button>
                        <button
                            type="submit"
                            disabled={!cookieInput.trim() || isSubmitting}
                            className={`android-touch-target inline-flex items-center justify-center gap-2 rounded-2xl px-5 text-sm font-semibold transition-opacity disabled:opacity-40 ${submitClass}`}
                        >
                            {isSubmitting && <Loader2 size={16} className="animate-spin" />}
                            <span>{isSubmitting ? t('android.cookieDialog.verifying') : t('android.cookieDialog.submit')}</span>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default AndroidCookieLoginDialog;
