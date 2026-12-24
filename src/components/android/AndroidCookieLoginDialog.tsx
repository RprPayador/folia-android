import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
    ClipboardPaste,
    ExternalLink,
    Eye,
    EyeOff,
    Globe,
    KeyRound,
    Link2,
    Loader2,
    X,
} from 'lucide-react';
import type { LibraryAccountController } from '../../library/core/account/account.contract';
import type { OnlineProviderId } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { useDialogA11y } from '../shared/useDialogA11y';
import { readText } from '../../utils/system/clipboard';
import {
    extractSourceVerificationUrl,
    getExternalSourceLoginUrl,
    openExternalSourceLogin,
    recognizeClipboardAuthText,
    supportsSourceVerificationLink,
} from './androidSourceAuthHelpers';
import './android.css';

// Unified Android sign-in dialog: in-app WebView login, external browser open,
// email verification link / clipboard recognition, and masked manual Cookie fallback without logging secrets.

interface AndroidCookieLoginDialogProps {
    isOpen: boolean;
    providerId: OnlineProviderId;
    account: LibraryAccountController;
    isDaylight: boolean;
    onClose: () => void;
    onTriggerWebLogin?: (providerId: OnlineProviderId, initialUrl?: string) => Promise<void> | void;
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
    const [verifyLinkInput, setVerifyLinkInput] = useState('');
    const [showMasked, setShowMasked] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [hasError, setHasError] = useState(false);
    const [verifyLinkError, setVerifyLinkError] = useState(false);
    const [clipboardFeedback, setClipboardFeedback] = useState<string | null>(null);
    const mountedRef = useRef(true);
    const panelRef = useRef<HTMLDivElement>(null);
    const titleId = useId();

    useDialogA11y({
        isOpen,
        panelRef,
        onClose,
        closeDisabled: isSubmitting,
    });

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (!isOpen) {
            setCookieInput('');
            setVerifyLinkInput('');
            setShowMasked(false);
            setIsSubmitting(false);
            setHasError(false);
            setVerifyLinkError(false);
            setClipboardFeedback(null);
        }
    }, [isOpen, providerId]);

    if (!isOpen || typeof document === 'undefined') return null;

    const providerLabel = omni.getProviderLabel(providerId);
    const loginForm = omni.getLoginForm(providerId);
    const supportsWebLogin = (() => {
        try {
            return Boolean(onTriggerWebLogin && omni.confirmsLoginInBrowser(providerId));
        } catch {
            return false;
        }
    })();
    const hasExternalBrowserUrl = Boolean(getExternalSourceLoginUrl(providerId));
    const supportsVerifyLink = supportsWebLogin && supportsSourceVerificationLink(providerId);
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

    const parsedVerifyUrl = supportsVerifyLink
        ? extractSourceVerificationUrl(verifyLinkInput, providerId)
        : null;

    const handleOpenExternalBrowser = async () => {
        try {
            const opened = await openExternalSourceLogin(providerId);
            if (!opened) {
                setStatusMessage({
                    type: 'error',
                    text: t('android.cookieDialog.externalBrowserFailed', { provider: providerLabel }),
                });
            }
        } catch (error) {
            console.warn('[AndroidCookieLogin] Failed to open external browser login', error);
            setStatusMessage({
                type: 'error',
                text: t('android.cookieDialog.externalBrowserFailed', { provider: providerLabel }),
            });
        }
    };

    const handleRecognizeClipboard = async () => {
        setClipboardFeedback(null);
        setVerifyLinkError(false);
        setHasError(false);
        try {
            const text = await readText();
            if (!text || !text.trim()) {
                setClipboardFeedback(t('android.cookieDialog.clipboardEmpty'));
                return;
            }
            const recognized = recognizeClipboardAuthText(text, providerId);
            if (recognized.kind === 'verification-url') {
                setVerifyLinkInput(recognized.url);
                setClipboardFeedback(t('android.cookieDialog.clipboardLinkFound', { provider: providerLabel }));
                return;
            }
            if (recognized.kind === 'cookie') {
                setCookieInput(recognized.cookie);
                setClipboardFeedback(t('android.cookieDialog.clipboardCookieFound'));
                return;
            }
            setClipboardFeedback(t('android.cookieDialog.clipboardUnrecognized', { provider: providerLabel }));
        } catch {
            setClipboardFeedback(t('android.cookieDialog.clipboardReadDenied'));
        }
    };

    const handleOpenVerifyLinkInApp = () => {
        if (!parsedVerifyUrl) {
            setVerifyLinkError(true);
            return;
        }
        setVerifyLinkError(false);
        onClose();
        void onTriggerWebLogin?.(providerId, parsedVerifyUrl);
    };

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

    return createPortal(
        <div
            data-folia-keyboard-window="true"
            data-testid="android-cookie-login-dialog"
            data-provider-id={providerId}
            className={`android-surface-tokens${isDaylight ? ' is-daylight' : ''} android-sheet-backdrop fixed inset-0 z-[260] flex items-center justify-center`}
            style={{
                paddingTop: 'calc(var(--folia-safe-top, 0px) + 16px)',
                paddingBottom: 'calc(var(--folia-safe-bottom, 0px) + 16px)',
                paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)',
                paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)',
            }}
            onClick={onClose}
        >
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                style={{ outline: 'none' }}
                className="android-dialog-panel flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border p-5 sm:p-6"
                onClick={event => event.stopPropagation()}
            >
                <div className="flex shrink-0 items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                        <span className="android-dialog-icon-badge flex h-10 w-10 items-center justify-center rounded-[14px]">
                            <KeyRound size={19} />
                        </span>
                        <h2 id={titleId} className="text-lg font-semibold tracking-tight">{dialogTitle}</h2>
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

                <div className="android-scroll min-h-0 flex-1 overflow-y-auto pt-4">
                    {supportsWebLogin && (
                        <div
                            data-testid="android-dialog-weblogin-section"
                            className="android-dialog-section rounded-[14px] border p-3.5"
                        >
                            <p className="android-dialog-subtle text-xs leading-relaxed">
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
                                className="android-touch-target android-dialog-primary-btn mt-3 inline-flex w-full items-center justify-center gap-2 rounded-[14px] px-4 text-sm font-semibold transition-opacity disabled:opacity-40"
                            >
                                {isWebLoginBusy ? <Loader2 size={16} className="animate-spin" /> : <Globe size={16} />}
                                <span>{t('android.cookieDialog.webLoginAction', { provider: providerLabel })}</span>
                            </button>

                            {hasExternalBrowserUrl && (
                                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        data-testid={`android-dialog-external-browser-btn-${providerId}`}
                                        onClick={() => { void handleOpenExternalBrowser(); }}
                                        className="android-dialog-secondary-btn inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors"
                                    >
                                        <ExternalLink size={14} />
                                        <span>{t('android.cookieDialog.openExternalBrowser')}</span>
                                    </button>
                                </div>
                            )}

                            {hasExternalBrowserUrl && (
                                <p
                                    data-testid="android-dialog-sandbox-note"
                                    className="android-dialog-subtle mt-2.5 text-[11px] leading-relaxed"
                                >
                                    {t('android.cookieDialog.externalSandboxNote', { provider: providerLabel })}
                                </p>
                            )}
                        </div>
                    )}

                    {supportsVerifyLink && (
                        <div
                            data-testid="android-dialog-verify-link-section"
                            className="android-dialog-section mt-3 rounded-[14px] border p-3.5"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                                    <Link2 size={14} />
                                    <span>{t('android.cookieDialog.verifyLinkTitle')}</span>
                                </span>
                                <button
                                    type="button"
                                    data-testid="android-dialog-clipboard-btn"
                                    onClick={() => { void handleRecognizeClipboard(); }}
                                    className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors"
                                >
                                    <ClipboardPaste size={13} />
                                    <span>{t('android.cookieDialog.recognizeClipboard')}</span>
                                </button>
                            </div>
                            <p className="android-dialog-subtle mt-1 text-[11px] leading-relaxed">
                                {t('android.cookieDialog.verifyLinkHint', { provider: providerLabel })}
                            </p>
                            <div className="mt-2.5 flex items-center gap-2">
                                <input
                                    type="url"
                                    aria-label={t('android.cookieDialog.verifyLinkTitle')}
                                    value={verifyLinkInput}
                                    onChange={event => {
                                        setVerifyLinkInput(event.target.value);
                                        if (verifyLinkError) setVerifyLinkError(false);
                                    }}
                                    placeholder={t('android.cookieDialog.verifyLinkPlaceholder', { provider: providerLabel })}
                                    autoComplete="off"
                                    autoCorrect="off"
                                    autoCapitalize="off"
                                    spellCheck={false}
                                    data-testid="android-dialog-verify-link-input"
                                    className="android-dialog-input min-h-[44px] min-w-0 flex-1 rounded-xl border px-3 text-xs transition-colors"
                                />
                                <button
                                    type="button"
                                    disabled={!verifyLinkInput.trim() || isWebLoginBusy || isSubmitting}
                                    data-testid={`android-dialog-open-verify-link-${providerId}`}
                                    onClick={handleOpenVerifyLinkInApp}
                                    className="android-dialog-primary-btn min-h-[44px] shrink-0 rounded-xl px-3.5 text-xs font-semibold transition-opacity disabled:opacity-40"
                                >
                                    {t('android.cookieDialog.openVerifyLinkAction')}
                                </button>
                            </div>
                            {verifyLinkError && (
                                <p className="android-warning-text mt-1.5 text-[11px] font-medium">
                                    {t('android.cookieDialog.verifyLinkInvalid', { provider: providerLabel })}
                                </p>
                            )}
                            {clipboardFeedback && (
                                <p
                                    data-testid="android-dialog-clipboard-feedback"
                                    className="android-dialog-subtle mt-1.5 text-[11px]"
                                >
                                    {clipboardFeedback}
                                </p>
                            )}
                        </div>
                    )}

                    {supportsWebLogin && (
                        <div className="mt-4 flex items-center gap-3">
                            <div className="android-dialog-divider h-px flex-1" />
                            <span className="android-dialog-subtle text-xs font-medium">
                                {t('android.cookieDialog.manualDivider')}
                            </span>
                            <div className="android-dialog-divider h-px flex-1" />
                        </div>
                    )}

                    <p className="android-dialog-subtle mt-3 text-xs leading-relaxed sm:text-sm">
                        {dialogDescription}
                    </p>

                    <form onSubmit={event => { void handleSubmit(event); }} className="mt-3.5 space-y-3.5">
                        <div className="relative">
                            <input
                                type={showMasked ? 'text' : 'password'}
                                aria-label={t('android.cookieDialog.cookieInputLabel')}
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
                                className="android-dialog-input min-h-[46px] w-full rounded-[14px] border py-2.5 pl-4 pr-14 text-sm transition-colors"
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
                            <div className="android-warning-banner rounded-[14px] border px-3.5 py-2.5 text-xs font-medium sm:text-sm">
                                {t('android.cookieDialog.invalid')}
                            </div>
                        )}

                        <div className="flex items-center justify-end gap-3 pt-1">
                            <button
                                type="button"
                                onClick={onClose}
                                disabled={isSubmitting}
                                className="android-touch-target android-dialog-subtle rounded-[14px] px-4 text-sm font-medium"
                            >
                                {t('android.actions.close')}
                            </button>
                            <button
                                type="submit"
                                disabled={!cookieInput.trim() || isSubmitting}
                                className="android-touch-target android-dialog-primary-btn inline-flex items-center justify-center gap-2 rounded-[14px] px-5 text-sm font-semibold transition-opacity disabled:opacity-40"
                            >
                                {isSubmitting && <Loader2 size={16} className="animate-spin" />}
                                <span>{isSubmitting ? t('android.cookieDialog.verifying') : t('android.cookieDialog.submit')}</span>
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default AndroidCookieLoginDialog;
