import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
    AlertTriangle,
    ChevronDown,
    ClipboardPaste,
    Copy,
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
import {
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    type AndroidSourceAuthChangedEvent,
    type AndroidSourceWebLoginResult,
} from '../../utils/androidRuntime';
import { omni } from '../../services/onlineMusic/omni';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { useDialogA11y } from '../shared/useDialogA11y';
import { copyText, readText } from '../../utils/system/clipboard';
import {
    extractSourceVerificationUrl,
    getExternalSourceLoginUrl,
    openExternalSourceLoginDetailed,
    recognizeClipboardAuthText,
    supportsSourceVerificationLink,
} from './androidSourceAuthHelpers';

// Unified Android sign-in dialog: browser-locked Custom Tabs OAuth for SoundCloud,
// explicit fallback-only embedded WebView, no-browser recovery, email verification links,
// and masked manual Cookie fallback without logging secrets.

export interface AndroidWebLoginTriggerOptions {
    initialUrl?: string;
    preferEmbeddedWebView?: boolean;
}

export interface AndroidBrowserRecoveryState {
    errorCode: string;
    url: string | null;
}

interface AndroidCookieLoginDialogProps {
    isOpen: boolean;
    providerId: OnlineProviderId;
    account: LibraryAccountController;
    isDaylight: boolean;
    onClose: () => void;
    onTriggerWebLogin?: (
        providerId: OnlineProviderId,
        options?: string | AndroidWebLoginTriggerOptions,
    ) => Promise<AndroidSourceWebLoginResult | undefined>;
    isWebLoginBusy?: boolean;
    initialBrowserRecovery?: AndroidBrowserRecoveryState | null;
    onClearBrowserRecovery?: () => void;
}

export const AndroidCookieLoginDialog: React.FC<AndroidCookieLoginDialogProps> = ({
    isOpen,
    providerId,
    account,
    isDaylight,
    onClose,
    onTriggerWebLogin,
    isWebLoginBusy = false,
    initialBrowserRecovery = null,
    onClearBrowserRecovery,
}) => {
    const { t } = useTranslation();
    const [cookieInput, setCookieInput] = useState('');
    const [verifyLinkInput, setVerifyLinkInput] = useState('');
    const [showMasked, setShowMasked] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [hasError, setHasError] = useState(false);
    const [verifyLinkError, setVerifyLinkError] = useState(false);
    const [clipboardFeedback, setClipboardFeedback] = useState<string | null>(null);
    const [browserRecovery, setBrowserRecovery] = useState<AndroidBrowserRecoveryState | null>(null);
    const [recoveryCopyFeedback, setRecoveryCopyFeedback] = useState<string | null>(null);
    const [oauthError, setOauthError] = useState<string | null>(null);
    const [fallbackExpanded, setFallbackExpanded] = useState(false);
    const mountedRef = useRef(true);
    const panelRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const verifyLinkErrorId = useId();
    const cookieErrorId = useId();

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
            setBrowserRecovery(null);
            setRecoveryCopyFeedback(null);
            setOauthError(null);
            setFallbackExpanded(false);
        }
    }, [isOpen, providerId]);

    useEffect(() => {
        if (isOpen && initialBrowserRecovery) {
            setBrowserRecovery(initialBrowserRecovery);
            setRecoveryCopyFeedback(null);
        }
    }, [isOpen, initialBrowserRecovery]);

    useEffect(() => {
        if (isOpen && (browserRecovery || verifyLinkError || clipboardFeedback)) {
            setFallbackExpanded(true);
        }
    }, [isOpen, browserRecovery, verifyLinkError, clipboardFeedback]);

    useEffect(() => {
        if (!isOpen) return;
        const onNativeSourceAuthRefreshed = (event: Event) => {
            const detail = (event as CustomEvent<AndroidSourceAuthChangedEvent>).detail;
            if (!detail?.authenticated || detail.sourceId !== providerId) return;
            setBrowserRecovery(null);
            setRecoveryCopyFeedback(null);
            setOauthError(null);
            onClearBrowserRecovery?.();
            onClose();
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onNativeSourceAuthRefreshed);
        return () => window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onNativeSourceAuthRefreshed);
    }, [isOpen, onClearBrowserRecovery, onClose, providerId]);

    if (!isOpen) return null;

    const isSoundCloud = providerId === 'soundcloud';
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
        setBrowserRecovery(null);
        setRecoveryCopyFeedback(null);
        setOauthError(null);
        onClearBrowserRecovery?.();
        try {
            const launch = await openExternalSourceLoginDetailed(providerId);
            if (!launch.launched) {
                const fallbackUrl = launch.url || getExternalSourceLoginUrl(providerId);
                if (launch.errorCode === 'no_browser_available' || fallbackUrl) {
                    setBrowserRecovery({
                        errorCode: launch.errorCode || 'no_browser_available',
                        url: fallbackUrl,
                    });
                }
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

    const handleTriggerPrimaryWebLogin = async () => {
        setBrowserRecovery(null);
        setRecoveryCopyFeedback(null);
        setOauthError(null);
        onClearBrowserRecovery?.();
        if (!isSoundCloud) {
            onClose();
            void onTriggerWebLogin?.(providerId);
            return;
        }
        const result = await onTriggerWebLogin?.(providerId);
        if (!mountedRef.current) return;
        if (result && result.status === 'failed' && result.errorCode === 'not_configured') {
            setBrowserRecovery({
                errorCode: 'not_configured',
                url: null,
            });
            return;
        }
        if (result && result.status === 'failed' && (result.errorCode === 'no_browser_available' || result.url)) {
            setBrowserRecovery({
                errorCode: result.errorCode || 'no_browser_available',
                url: result.url ?? getExternalSourceLoginUrl(providerId),
            });
            return;
        }
        if (result && result.status === 'failed') {
            const errorKey = result.errorCode === 'token_exchange_failed'
                ? 'android.cookieDialog.oauthTokenExchangeFailed'
                : result.errorCode === 'not_configured'
                    ? 'android.cookieDialog.oauthNotConfigured'
                    : 'android.cookieDialog.oauthFailed';
            setOauthError(t(errorKey, { provider: providerLabel }));
            return;
        }
        if (result?.status === 'authenticated') {
            onClose();
        }
    };

    const handleTriggerEmbeddedWebViewFallback = () => {
        setBrowserRecovery(null);
        setRecoveryCopyFeedback(null);
        setOauthError(null);
        onClearBrowserRecovery?.();
        onClose();
        void onTriggerWebLogin?.(providerId, { preferEmbeddedWebView: true });
    };

    const handleCopyRecoveryUrl = async () => {
        const targetUrl = browserRecovery?.url || getExternalSourceLoginUrl(providerId);
        if (!targetUrl) return;
        try {
            await copyText(targetUrl, { label: `${providerLabel} OAuth URL` });
            if (mountedRef.current) {
                setRecoveryCopyFeedback(t('android.cookieDialog.noBrowserCopied'));
            }
        } catch {
            if (mountedRef.current) {
                setRecoveryCopyFeedback(t('android.cookieDialog.noBrowserCopyFailed'));
            }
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

    const panelClass = isDaylight
        ? 'bg-white text-zinc-900 border-black/10'
        : 'bg-[#121218] text-[#e4e4e7] border-white/12';
    const surfaceClass = isDaylight
        ? 'border-black/10 bg-zinc-50'
        : 'border-white/10 bg-white/[0.04]';
    const subtleText = isDaylight ? 'text-zinc-600' : 'text-zinc-400';
    const inputClass = isDaylight
        ? 'bg-zinc-100 text-zinc-900 border-zinc-300 focus:border-zinc-900'
        : 'bg-zinc-950 text-zinc-100 border-white/15 focus:border-white/50';
    const submitClass = isDaylight
        ? 'bg-zinc-900 text-white'
        : 'bg-white text-zinc-950';
    const secondaryBtnClass = isDaylight
        ? 'border-black/12 bg-white text-zinc-800 hover:bg-zinc-100'
        : 'border-white/15 bg-white/[0.06] text-zinc-100 hover:bg-white/[0.12]';
    const recoveryBoxClass = isDaylight
        ? 'border-amber-600/35 bg-amber-50 text-amber-900'
        : 'border-amber-500/40 bg-amber-500/12 text-amber-200';
    const recoveryIconClass = isDaylight ? 'text-amber-700' : 'text-amber-400';
    const recoveryTitleClass = isDaylight ? 'text-amber-900' : 'text-amber-300';
    const recoveryBodyClass = isDaylight ? 'text-amber-900' : 'text-amber-100/90';
    const recoveryCopyBtnClass = isDaylight
        ? 'border-amber-700/30 bg-amber-100 text-amber-900 hover:bg-amber-200'
        : 'border-amber-400/40 bg-amber-400/20 text-amber-100 hover:bg-amber-400/30';
    const recoveryFeedbackClass = isDaylight ? 'text-amber-800' : 'text-amber-200';
    const webViewFallbackBadgeClass = isDaylight ? 'text-amber-800' : 'text-amber-400';
    const verifyLinkErrorClass = isDaylight ? 'text-amber-800' : 'text-amber-400';
    const cookieErrorBannerClass = isDaylight
        ? 'border-amber-600/35 bg-amber-50 text-amber-900'
        : 'border-amber-500/40 bg-amber-500/12 text-amber-300';

    const dialog = (
        <div
            data-folia-keyboard-window="true"
            data-testid="android-cookie-login-dialog"
            data-provider-id={providerId}
            className="fixed inset-0 z-[260] flex items-center justify-center bg-black/70 px-4 py-6"
            onClick={onClose}
        >
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                style={{ outline: 'none' }}
                className={`max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl border p-5 shadow-2xl sm:p-6 ${panelClass}`}
                onClick={event => event.stopPropagation()}
            >
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${isDaylight ? 'bg-zinc-900/8 text-zinc-900' : 'bg-white/10 text-white'}`}>
                            <KeyRound size={19} className="shrink-0" />
                        </span>
                        <h2 id={titleId} className="text-lg font-semibold tracking-tight">{dialogTitle}</h2>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={t('android.actions.close')}
                        className="android-touch-target flex items-center justify-center rounded-full opacity-75 transition-opacity hover:opacity-100"
                    >
                        <X size={20} className="shrink-0" />
                    </button>
                </div>

                {supportsWebLogin && (
                    <div
                        data-testid="android-dialog-weblogin-section"
                        className={`mt-4 rounded-2xl border p-3.5 ${surfaceClass}`}
                    >
                        <p className={`text-xs leading-relaxed ${subtleText}`}>
                            {isSoundCloud
                                ? t('android.cookieDialog.soundcloudOAuthNote', { provider: providerLabel })
                                : t('android.cookieDialog.webLoginNote', { provider: providerLabel })}
                        </p>
                        <button
                            type="button"
                            disabled={isWebLoginBusy || isSubmitting}
                            data-testid={`android-dialog-weblogin-btn-${providerId}`}
                            onClick={() => { void handleTriggerPrimaryWebLogin(); }}
                            className={`android-touch-target mt-3 inline-flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-semibold leading-snug transition-opacity disabled:opacity-40 ${submitClass}`}
                        >
                            {isWebLoginBusy ? <Loader2 size={16} className="shrink-0 animate-spin" /> : <Globe size={16} className="shrink-0" />}
                            <span>
                                {isSoundCloud
                                    ? t('android.cookieDialog.soundcloudOAuthAction', { provider: providerLabel })
                                    : t('android.cookieDialog.webLoginAction', { provider: providerLabel })}
                            </span>
                        </button>

                        {oauthError && (
                            <div
                                data-testid="android-dialog-oauth-error"
                                role="alert"
                                className={`mt-3 flex items-start gap-2 rounded-xl border p-3 text-xs font-medium ${cookieErrorBannerClass}`}
                            >
                                <AlertTriangle size={15} aria-hidden="true" className={`mt-0.5 shrink-0 ${recoveryIconClass}`} />
                                <p className="min-w-0 flex-1 leading-relaxed">{oauthError}</p>
                            </div>
                        )}

                        {browserRecovery && (() => {
                            const isOAuthNotConfigured = browserRecovery.errorCode === 'not_configured';
                            return (
                                <div
                                    role="alert"
                                    data-testid={
                                        isOAuthNotConfigured
                                            ? 'android-dialog-oauth-not-configured'
                                            : 'android-dialog-no-browser-recovery'
                                    }
                                    className={`mt-3 rounded-xl border p-3 text-xs ${recoveryBoxClass}`}
                                >
                                    <div className="flex items-start gap-2">
                                        <AlertTriangle size={15} aria-hidden="true" className={`mt-0.5 shrink-0 ${recoveryIconClass}`} />
                                        <div className="min-w-0 flex-1 space-y-1.5">
                                            <p className={`font-semibold ${recoveryTitleClass}`}>
                                                {isOAuthNotConfigured
                                                    ? t('android.cookieDialog.oauthNotConfiguredTitle')
                                                    : t('android.cookieDialog.noBrowserTitle')}
                                            </p>
                                            <p className={`text-[11px] leading-relaxed ${recoveryBodyClass}`}>
                                                {isOAuthNotConfigured
                                                    ? t('android.cookieDialog.oauthNotConfiguredDescription', { provider: providerLabel })
                                                    : t('android.cookieDialog.noBrowserDescription', { provider: providerLabel })}
                                            </p>
                                            {!isOAuthNotConfigured && browserRecovery.url && (
                                                <button
                                                    type="button"
                                                    data-testid="android-dialog-copy-recovery-url-btn"
                                                    onClick={() => { void handleCopyRecoveryUrl(); }}
                                                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold leading-snug transition-colors ${recoveryCopyBtnClass}`}
                                                >
                                                    <Copy size={14} aria-hidden="true" className="shrink-0" />
                                                    <span>{t('android.cookieDialog.noBrowserCopyAction')}</span>
                                                </button>
                                            )}
                                            {!isOAuthNotConfigured && (
                                                <p
                                                    role="status"
                                                    aria-live="polite"
                                                    aria-atomic="true"
                                                    data-testid="android-dialog-copy-recovery-feedback"
                                                    className={recoveryCopyFeedback ? `text-[11px] ${recoveryFeedbackClass}` : 'sr-only !mt-0'}
                                                >
                                                    {recoveryCopyFeedback ?? ''}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}

                        {!isSoundCloud && hasExternalBrowserUrl && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    data-testid={`android-dialog-external-browser-btn-${providerId}`}
                                    onClick={() => { void handleOpenExternalBrowser(); }}
                                    className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold leading-snug transition-colors ${secondaryBtnClass}`}
                                >
                                    <ExternalLink size={14} className="shrink-0" />
                                    <span>{t('android.cookieDialog.openExternalBrowser')}</span>
                                </button>
                            </div>
                        )}

                        {!isSoundCloud && hasExternalBrowserUrl && (
                            <p
                                data-testid="android-dialog-sandbox-note"
                                className={`mt-2.5 text-[11px] leading-relaxed ${subtleText}`}
                            >
                                {t('android.cookieDialog.externalSandboxNote', { provider: providerLabel })}
                            </p>
                        )}
                    </div>
                )}

                {supportsWebLogin && isSoundCloud && (
                    <details
                        open={fallbackExpanded}
                        data-testid="android-dialog-fallback-disclosure"
                        className={`mt-3 rounded-2xl border ${surfaceClass}`}
                    >
                        <summary
                            data-testid="android-dialog-fallback-summary"
                            onClick={event => {
                                event.preventDefault();
                                setFallbackExpanded(prev => !prev);
                            }}
                            className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-semibold leading-snug [&::-webkit-details-marker]:hidden"
                        >
                            <span>{t('android.cookieDialog.moreFallbackOptions')}</span>
                            <ChevronDown
                                size={16}
                                className={`shrink-0 transition-transform ${fallbackExpanded ? 'rotate-180' : ''}`}
                            />
                        </summary>
                        <div className={`space-y-3 border-t px-3.5 pb-3.5 pt-3 ${isDaylight ? 'border-black/10' : 'border-white/10'}`}>
                            {hasExternalBrowserUrl && (
                                <div className="flex flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        data-testid={`android-dialog-external-browser-btn-${providerId}`}
                                        onClick={() => { void handleOpenExternalBrowser(); }}
                                        className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold leading-snug transition-colors ${secondaryBtnClass}`}
                                    >
                                        <ExternalLink size={14} className="shrink-0" />
                                        <span>{t('android.cookieDialog.openExternalBrowser')}</span>
                                    </button>
                                </div>
                            )}

                            <div
                                data-testid="android-dialog-embedded-webview-fallback"
                                className={`rounded-xl border border-amber-500/25 p-3 ${isDaylight ? 'bg-amber-50/80' : 'bg-amber-500/[0.06]'}`}
                            >
                                <div className={`flex items-center gap-1.5 text-[11px] font-semibold ${webViewFallbackBadgeClass}`}>
                                    <AlertTriangle size={13} aria-hidden="true" className="shrink-0" />
                                    <span>{t('android.cookieDialog.soundcloudWebViewFallbackBadge')}</span>
                                </div>
                                <p className={`mt-1 text-[11px] leading-relaxed ${subtleText}`}>
                                    {t('android.cookieDialog.soundcloudWebViewFallbackNote')}
                                </p>
                                <button
                                    type="button"
                                    disabled={isWebLoginBusy || isSubmitting}
                                    data-testid={`android-dialog-embedded-webview-btn-${providerId}`}
                                    onClick={handleTriggerEmbeddedWebViewFallback}
                                    className={`mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold leading-snug transition-colors disabled:opacity-40 ${secondaryBtnClass}`}
                                >
                                    <Globe size={14} aria-hidden="true" className="shrink-0" />
                                    <span>{t('android.cookieDialog.soundcloudWebViewFallbackAction')}</span>
                                </button>
                            </div>

                            {hasExternalBrowserUrl && (
                                <p
                                    data-testid="android-dialog-sandbox-note"
                                    className={`text-[11px] leading-relaxed ${subtleText}`}
                                >
                                    {t('android.cookieDialog.externalSandboxNote', { provider: providerLabel })}
                                </p>
                            )}

                            {supportsVerifyLink && (
                                <div
                                    data-testid="android-dialog-verify-link-section"
                                    className={`rounded-xl border p-3 ${surfaceClass}`}
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                                            <Link2 size={14} aria-hidden="true" className="shrink-0" />
                                            <span>{t('android.cookieDialog.verifyLinkTitle')}</span>
                                        </span>
                                        <button
                                            type="button"
                                            data-testid="android-dialog-clipboard-btn"
                                            onClick={() => { void handleRecognizeClipboard(); }}
                                            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px] font-semibold leading-snug transition-colors ${secondaryBtnClass}`}
                                        >
                                            <ClipboardPaste size={12} aria-hidden="true" className="shrink-0" />
                                            <span>{t('android.cookieDialog.recognizeClipboard')}</span>
                                        </button>
                                    </div>
                                    <p className={`mt-1 text-[11px] leading-relaxed ${subtleText}`}>
                                        {t('android.cookieDialog.verifyLinkHint', { provider: providerLabel })}
                                    </p>
                                    <div className="mt-2.5 flex items-center gap-2">
                                        <input
                                            type="url"
                                            aria-label={t('android.cookieDialog.verifyLinkTitle')}
                                            aria-invalid={verifyLinkError ? 'true' : undefined}
                                            aria-describedby={verifyLinkError ? verifyLinkErrorId : undefined}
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
                                            className={`min-h-[44px] min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs transition-colors ${inputClass}`}
                                        />
                                        <button
                                            type="button"
                                            disabled={!verifyLinkInput.trim() || isWebLoginBusy || isSubmitting}
                                            data-testid={`android-dialog-open-verify-link-${providerId}`}
                                            onClick={handleOpenVerifyLinkInApp}
                                            className={`min-h-[44px] shrink-0 rounded-xl px-3 py-2 text-xs font-semibold leading-snug transition-opacity disabled:opacity-40 ${submitClass}`}
                                        >
                                            {t('android.cookieDialog.openVerifyLinkAction')}
                                        </button>
                                    </div>
                                    {verifyLinkError && (
                                        <p
                                            id={verifyLinkErrorId}
                                            role="alert"
                                            className={`mt-1.5 text-[11px] font-medium ${verifyLinkErrorClass}`}
                                        >
                                            {t('android.cookieDialog.verifyLinkInvalid', { provider: providerLabel })}
                                        </p>
                                    )}
                                    <p
                                        role="status"
                                        aria-live="polite"
                                        aria-atomic="true"
                                        data-testid="android-dialog-clipboard-feedback"
                                        className={clipboardFeedback ? `mt-1.5 text-[11px] ${subtleText}` : 'sr-only'}
                                    >
                                        {clipboardFeedback ?? ''}
                                    </p>
                                </div>
                            )}
                        </div>
                    </details>
                )}

                {!isSoundCloud && supportsVerifyLink && (
                    <div
                        data-testid="android-dialog-verify-link-section"
                        className={`mt-3 rounded-2xl border p-3.5 ${surfaceClass}`}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                                <Link2 size={14} className="shrink-0" />
                                <span>{t('android.cookieDialog.verifyLinkTitle')}</span>
                            </span>
                            <button
                                type="button"
                                data-testid="android-dialog-clipboard-btn"
                                onClick={() => { void handleRecognizeClipboard(); }}
                                className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px] font-semibold leading-snug transition-colors ${secondaryBtnClass}`}
                            >
                                <ClipboardPaste size={12} className="shrink-0" />
                                <span>{t('android.cookieDialog.recognizeClipboard')}</span>
                            </button>
                        </div>
                        <p className={`mt-1 text-[11px] leading-relaxed ${subtleText}`}>
                            {t('android.cookieDialog.verifyLinkHint', { provider: providerLabel })}
                        </p>
                        <div className="mt-2.5 flex items-center gap-2">
                            <input
                                type="url"
                                aria-label={t('android.cookieDialog.verifyLinkTitle')}
                                aria-invalid={verifyLinkError ? 'true' : undefined}
                                aria-describedby={verifyLinkError ? verifyLinkErrorId : undefined}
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
                                className={`min-h-[44px] min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs transition-colors ${inputClass}`}
                            />
                            <button
                                type="button"
                                disabled={!verifyLinkInput.trim() || isWebLoginBusy || isSubmitting}
                                data-testid={`android-dialog-open-verify-link-${providerId}`}
                                onClick={handleOpenVerifyLinkInApp}
                                className={`min-h-[44px] shrink-0 rounded-xl px-3 py-2 text-xs font-semibold leading-snug transition-opacity disabled:opacity-40 ${submitClass}`}
                            >
                                {t('android.cookieDialog.openVerifyLinkAction')}
                            </button>
                        </div>
                        {verifyLinkError && (
                            <p
                                id={verifyLinkErrorId}
                                role="alert"
                                className={`mt-1.5 text-[11px] font-medium ${verifyLinkErrorClass}`}
                            >
                                {t('android.cookieDialog.verifyLinkInvalid', { provider: providerLabel })}
                            </p>
                        )}
                        <p
                            role="status"
                            aria-live="polite"
                            aria-atomic="true"
                            data-testid="android-dialog-clipboard-feedback"
                            className={clipboardFeedback ? `mt-1.5 text-[11px] ${subtleText}` : 'sr-only'}
                        >
                            {clipboardFeedback ?? ''}
                        </p>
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

                <p className={`mt-3 text-xs leading-relaxed sm:text-sm ${subtleText}`}>
                    {dialogDescription}
                </p>

                <form onSubmit={event => { void handleSubmit(event); }} className="mt-3.5 space-y-3.5">
                    <div className="relative">
                        <input
                            type={showMasked ? 'text' : 'password'}
                            aria-label={t('android.cookieDialog.cookieInputLabel')}
                            aria-invalid={hasError ? 'true' : undefined}
                            aria-describedby={hasError ? cookieErrorId : undefined}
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
                            className={`min-h-[46px] w-full rounded-2xl border py-2.5 pl-4 pr-14 text-sm transition-colors ${inputClass}`}
                        />
                        <button
                            type="button"
                            onClick={() => setShowMasked(prev => !prev)}
                            aria-label={showMasked ? t('android.cookieDialog.hideCookie') : t('android.cookieDialog.showCookie')}
                            aria-pressed={showMasked}
                            className="android-touch-target absolute right-0.5 top-1/2 flex -translate-y-1/2 items-center justify-center rounded-xl opacity-70 hover:opacity-100"
                        >
                            {showMasked ? <EyeOff size={18} aria-hidden="true" className="shrink-0" /> : <Eye size={18} aria-hidden="true" className="shrink-0" />}
                        </button>
                    </div>

                    {hasError && (
                        <div
                            id={cookieErrorId}
                            role="alert"
                            className={`rounded-2xl border px-3.5 py-2.5 text-xs font-medium sm:text-sm ${cookieErrorBannerClass}`}
                        >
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
                            {isSubmitting && <Loader2 size={16} className="shrink-0 animate-spin" />}
                            <span>{isSubmitting ? t('android.cookieDialog.verifying') : t('android.cookieDialog.submit')}</span>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );

    return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
};

export default AndroidCookieLoginDialog;
