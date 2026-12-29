import React, { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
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
import { useMediaQuery } from '../../hooks/useMediaQuery';
import type { LibraryAccountController } from '../../library/core/account/account.contract';
import type { Theme } from '../../types';
import type { OnlineProviderId } from '../../types/onlineMusic';
import {
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    type AndroidSourceAuthRefreshedEvent,
    type AndroidSourceWebLoginResult,
} from '../../platform/runtime';
import { omni } from '../../services/onlineMusic/omni';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { useSettingsKitTheme } from '../modal/settings/kit/kitTheme';
import { useDialogA11y } from '../shared/useDialogA11y';
import { copyText, readText } from '../../utils/system/clipboard';
import {
    extractSourceVerificationUrl,
    getExternalSourceLoginUrl,
    openExternalSourceLoginDetailed,
    recognizeClipboardAuthText,
    supportsSourceVerificationLink,
} from './androidSourceAuthHelpers';
import './android.css';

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
    theme?: Theme;
    onClose: () => void;
    onTriggerWebLogin?: (
        providerId: OnlineProviderId,
        options?: string | AndroidWebLoginTriggerOptions,
    ) => Promise<AndroidSourceWebLoginResult | undefined>;
    isWebLoginBusy?: boolean;
    initialBrowserRecovery?: AndroidBrowserRecoveryState | null;
    onClearBrowserRecovery?: () => void;
    initialLoginError?: string | null;
    onClearLoginError?: () => void;
}

export const AndroidCookieLoginDialog: React.FC<AndroidCookieLoginDialogProps> = ({
    isOpen,
    providerId,
    account,
    isDaylight,
    theme: themeProp,
    onClose,
    onTriggerWebLogin,
    isWebLoginBusy = false,
    initialBrowserRecovery = null,
    onClearBrowserRecovery,
    initialLoginError = null,
    onClearLoginError,
}) => {
    const { t } = useTranslation();
    const { theme: contextTheme } = useSettingsKitTheme();
    const activeTheme = themeProp ?? contextTheme;
    const portalThemeVars = useMemo((): CSSProperties => {
        if (!activeTheme) return {};
        const vars: Record<string, string> = {};
        if (activeTheme.backgroundColor) vars['--bg-color'] = activeTheme.backgroundColor;
        if (activeTheme.primaryColor) vars['--text-primary'] = activeTheme.primaryColor;
        if (activeTheme.secondaryColor) vars['--text-secondary'] = activeTheme.secondaryColor;
        if (activeTheme.accentColor) vars['--text-accent'] = activeTheme.accentColor;
        return vars as CSSProperties;
    }, [activeTheme]);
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
    const isCompactHeight = useMediaQuery('(max-height: 500px)');
    const overlayInset = isCompactHeight ? 8 : 16;
    const titleId = useId();
    const formId = useId();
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
        if (isOpen && initialLoginError) {
            setOauthError(initialLoginError);
        }
    }, [isOpen, initialLoginError]);

    useEffect(() => {
        if (isOpen && (browserRecovery || verifyLinkError || clipboardFeedback)) {
            setFallbackExpanded(true);
        }
    }, [isOpen, browserRecovery, verifyLinkError, clipboardFeedback]);

    useEffect(() => {
        if (!isOpen) return;
        const onNativeSourceAuthRefreshed = (event: Event) => {
            const detail = (event as CustomEvent<AndroidSourceAuthRefreshedEvent>).detail;
            if (!detail || detail.sourceId !== providerId) return;
            if (detail.authenticated && detail.verified !== false) {
                setBrowserRecovery(null);
                setRecoveryCopyFeedback(null);
                setOauthError(null);
                onClearBrowserRecovery?.();
                onClearLoginError?.();
                onClose();
                return;
            }
            if (detail.reason === 'expired') {
                return;
            }
            if (detail.verified === false) {
                setOauthError(t('android.streaming.webLoginFailed', {
                    provider: omni.getProviderLabel(providerId),
                }));
            }
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onNativeSourceAuthRefreshed);
        return () => window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onNativeSourceAuthRefreshed);
    }, [isOpen, onClearBrowserRecovery, onClearLoginError, onClose, providerId, t]);

    if (!isOpen || typeof document === 'undefined') return null;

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
        onClearLoginError?.();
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
        onClearLoginError?.();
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
        onClearLoginError?.();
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
        setOauthError(null);
        onClearLoginError?.();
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

    const dialog = (
        <div
            data-folia-keyboard-window="true"
            data-testid="android-cookie-login-dialog"
            data-provider-id={providerId}
            className={`android-surface-tokens${isDaylight ? ' is-daylight' : ''} android-sheet-backdrop fixed inset-0 z-[260] flex items-center justify-center`}
            style={{
                ...portalThemeVars,
                paddingTop: `calc(var(--folia-safe-top, 0px) + ${overlayInset}px)`,
                paddingBottom: `calc(var(--folia-safe-bottom, 0px) + ${overlayInset}px)`,
                paddingLeft: `calc(var(--folia-safe-left, 0px) + ${overlayInset}px)`,
                paddingRight: `calc(var(--folia-safe-right, 0px) + ${overlayInset}px)`,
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
                className={`android-dialog-panel flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-2xl border ${isCompactHeight ? 'p-4' : 'p-5 sm:p-6'}`}
                onClick={event => event.stopPropagation()}
            >
                <div className="flex shrink-0 items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                        <span className="android-dialog-icon-badge flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px]">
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

                <div className={`android-scroll min-h-0 flex-1 overflow-y-auto ${isCompactHeight ? 'pt-3' : 'pt-4'}`}>
                    {supportsWebLogin && (
                        <div
                            data-testid="android-dialog-weblogin-section"
                            className="android-dialog-section rounded-[14px] border p-3.5"
                        >
                            <p className="android-dialog-subtle text-xs leading-relaxed">
                                {isSoundCloud
                                    ? t('android.cookieDialog.soundcloudOAuthNote', { provider: providerLabel })
                                    : t('android.cookieDialog.webLoginNote', { provider: providerLabel })}
                            </p>
                            <button
                                type="button"
                                disabled={isWebLoginBusy || isSubmitting}
                                data-testid={`android-dialog-weblogin-btn-${providerId}`}
                                onClick={() => { void handleTriggerPrimaryWebLogin(); }}
                                className="android-touch-target android-dialog-primary-btn mt-3 inline-flex w-full items-center justify-center gap-2 rounded-[14px] px-4 py-2.5 text-sm font-semibold leading-snug transition-opacity disabled:opacity-40"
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
                                    className="android-warning-banner mt-3 flex items-start gap-2 rounded-xl border p-3 text-xs font-medium"
                                >
                                    <AlertTriangle size={15} aria-hidden="true" className="android-warning-text mt-0.5 shrink-0" />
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
                                        className="android-warning-banner mt-3 rounded-xl border p-3 text-xs"
                                    >
                                        <div className="flex items-start gap-2">
                                            <AlertTriangle size={15} aria-hidden="true" className="android-warning-text mt-0.5 shrink-0" />
                                            <div className="min-w-0 flex-1 space-y-1.5">
                                                <p className="font-semibold">
                                                    {isOAuthNotConfigured
                                                        ? t('android.cookieDialog.oauthNotConfiguredTitle')
                                                        : t('android.cookieDialog.noBrowserTitle')}
                                                </p>
                                                <p className="text-[11px] leading-relaxed">
                                                    {isOAuthNotConfigured
                                                        ? t('android.cookieDialog.oauthNotConfiguredDescription', { provider: providerLabel })
                                                        : t('android.cookieDialog.noBrowserDescription', { provider: providerLabel })}
                                                </p>
                                                {!isOAuthNotConfigured && browserRecovery.url && (
                                                    <button
                                                        type="button"
                                                        data-testid="android-dialog-copy-recovery-url-btn"
                                                        onClick={() => { void handleCopyRecoveryUrl(); }}
                                                        className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold leading-snug transition-colors"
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
                                                        className={recoveryCopyFeedback ? 'android-warning-text text-[11px] font-medium' : 'sr-only !mt-0'}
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
                                        className="android-dialog-secondary-btn inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold leading-snug transition-colors"
                                    >
                                        <ExternalLink size={14} className="shrink-0" />
                                        <span>{t('android.cookieDialog.openExternalBrowser')}</span>
                                    </button>
                                </div>
                            )}

                            {!isSoundCloud && hasExternalBrowserUrl && (
                                <p
                                    data-testid="android-dialog-sandbox-note"
                                    className="android-dialog-subtle mt-2.5 text-[11px] leading-relaxed"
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
                            className="android-dialog-section mt-3 rounded-[14px] border"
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
                                    aria-hidden="true"
                                    className={`shrink-0 transition-transform ${fallbackExpanded ? 'rotate-180' : ''}`}
                                />
                            </summary>
                            <div className="space-y-3 border-t border-[var(--android-hairline)] px-3.5 pb-3.5 pt-3">
                                {hasExternalBrowserUrl && (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            type="button"
                                            data-testid={`android-dialog-external-browser-btn-${providerId}`}
                                            onClick={() => { void handleOpenExternalBrowser(); }}
                                            className="android-dialog-secondary-btn inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold leading-snug transition-colors"
                                        >
                                            <ExternalLink size={14} className="shrink-0" />
                                            <span>{t('android.cookieDialog.openExternalBrowser')}</span>
                                        </button>
                                    </div>
                                )}

                                <div
                                    data-testid="android-dialog-embedded-webview-fallback"
                                    className="android-warning-banner rounded-xl border p-3"
                                >
                                    <div className="android-warning-text flex items-center gap-1.5 text-[11px] font-semibold">
                                        <AlertTriangle size={13} aria-hidden="true" className="shrink-0" />
                                        <span>{t('android.cookieDialog.soundcloudWebViewFallbackBadge')}</span>
                                    </div>
                                    <p className="android-dialog-subtle mt-1 text-[11px] leading-relaxed">
                                        {t('android.cookieDialog.soundcloudWebViewFallbackNote')}
                                    </p>
                                    <button
                                        type="button"
                                        disabled={isWebLoginBusy || isSubmitting}
                                        data-testid={`android-dialog-embedded-webview-btn-${providerId}`}
                                        onClick={handleTriggerEmbeddedWebViewFallback}
                                        className="android-dialog-secondary-btn mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold leading-snug transition-colors disabled:opacity-40"
                                    >
                                        <Globe size={14} aria-hidden="true" className="shrink-0" />
                                        <span>{t('android.cookieDialog.soundcloudWebViewFallbackAction')}</span>
                                    </button>
                                </div>

                                {hasExternalBrowserUrl && (
                                    <p
                                        data-testid="android-dialog-sandbox-note"
                                        className="android-dialog-subtle text-[11px] leading-relaxed"
                                    >
                                        {t('android.cookieDialog.externalSandboxNote', { provider: providerLabel })}
                                    </p>
                                )}

                                {supportsVerifyLink && (
                                    <div
                                        data-testid="android-dialog-verify-link-section"
                                        className="android-dialog-section rounded-xl border p-3"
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
                                                className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold leading-snug transition-colors"
                                            >
                                                <ClipboardPaste size={13} aria-hidden="true" className="shrink-0" />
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
                                                className="android-dialog-input min-h-[44px] min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs transition-colors"
                                            />
                                            <button
                                                type="button"
                                                disabled={!verifyLinkInput.trim() || isWebLoginBusy || isSubmitting}
                                                data-testid={`android-dialog-open-verify-link-${providerId}`}
                                                onClick={handleOpenVerifyLinkInApp}
                                                className="android-dialog-primary-btn min-h-[44px] shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold leading-snug transition-opacity disabled:opacity-40"
                                            >
                                                {t('android.cookieDialog.openVerifyLinkAction')}
                                            </button>
                                        </div>
                                        {verifyLinkError && (
                                            <p
                                                id={verifyLinkErrorId}
                                                role="alert"
                                                className="android-warning-text mt-1.5 text-[11px] font-medium"
                                            >
                                                {t('android.cookieDialog.verifyLinkInvalid', { provider: providerLabel })}
                                            </p>
                                        )}
                                        <p
                                            role="status"
                                            aria-live="polite"
                                            aria-atomic="true"
                                            data-testid="android-dialog-clipboard-feedback"
                                            className={clipboardFeedback ? 'android-dialog-subtle mt-1.5 text-[11px]' : 'sr-only'}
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
                            className="android-dialog-section mt-3 rounded-[14px] border p-3.5"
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
                                    className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold leading-snug transition-colors"
                                >
                                    <ClipboardPaste size={13} aria-hidden="true" className="shrink-0" />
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
                                    className="android-dialog-input min-h-[44px] min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs transition-colors"
                                />
                                <button
                                    type="button"
                                    disabled={!verifyLinkInput.trim() || isWebLoginBusy || isSubmitting}
                                    data-testid={`android-dialog-open-verify-link-${providerId}`}
                                    onClick={handleOpenVerifyLinkInApp}
                                    className="android-dialog-primary-btn min-h-[44px] shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold leading-snug transition-opacity disabled:opacity-40"
                                >
                                    {t('android.cookieDialog.openVerifyLinkAction')}
                                </button>
                            </div>
                            {verifyLinkError && (
                                <p
                                    id={verifyLinkErrorId}
                                    role="alert"
                                    className="android-warning-text mt-1.5 text-[11px] font-medium"
                                >
                                    {t('android.cookieDialog.verifyLinkInvalid', { provider: providerLabel })}
                                </p>
                            )}
                            <p
                                role="status"
                                aria-live="polite"
                                aria-atomic="true"
                                data-testid="android-dialog-clipboard-feedback"
                                className={clipboardFeedback ? 'android-dialog-subtle mt-1.5 text-[11px]' : 'sr-only'}
                            >
                                {clipboardFeedback ?? ''}
                            </p>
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

                    <form id={formId} onSubmit={event => { void handleSubmit(event); }} className="mt-3.5 space-y-3.5">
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
                                className="android-dialog-input min-h-[46px] w-full rounded-[14px] border py-2.5 pl-3 pr-12 text-sm transition-colors placeholder:text-xs sm:pl-4 sm:pr-14 sm:placeholder:text-sm"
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
                                className="android-warning-banner rounded-[14px] border px-3.5 py-2.5 text-xs font-medium sm:text-sm"
                            >
                                {t('android.cookieDialog.invalid')}
                            </div>
                        )}
                    </form>
                </div>

                <div
                    data-testid="android-cookie-login-footer"
                    className={`flex shrink-0 items-center justify-end gap-3 border-t border-[var(--android-hairline)] ${isCompactHeight ? 'mt-3 pt-3' : 'mt-4 pt-3.5'}`}
                >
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
                        form={formId}
                        disabled={!cookieInput.trim() || isSubmitting}
                        className="android-touch-target android-dialog-primary-btn inline-flex items-center justify-center gap-2 rounded-[14px] px-5 text-sm font-semibold transition-opacity disabled:opacity-40"
                    >
                        {isSubmitting && <Loader2 size={16} className="shrink-0 animate-spin" />}
                        <span>{isSubmitting ? t('android.cookieDialog.verifying') : t('android.cookieDialog.submit')}</span>
                    </button>
                </div>
            </div>
        </div>
    );

    return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
};

export default AndroidCookieLoginDialog;
