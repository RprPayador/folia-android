import { useEffect } from 'react';
import { omni } from '../../services/onlineMusic/omni';
import {
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    type AndroidPluginListenerHandle,
    type AndroidSourceAuthChangedEvent,
    type AndroidSourceAuthRefreshedEvent,
} from '../../utils/android/nativePlugin';
import {
    OUTSIDE_LINK_FAILURE_EVENT,
    type OutsideLinkFailureDetail,
} from '../../utils/system/outsideLink';
import i18n from '../../i18n/config';
import { isAccountReadVerified } from '../../components/android/androidSourceAuthHelpers';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import {
    isDuplicateAndroidEventSeq,
    type AndroidBridgeRuntime,
    type AndroidBridgeSharedRefs,
} from './bridgeContext';

// Listens for native OAuth/source-auth refresh notifications and surfaces external browser launch failures.

export interface UseAndroidSourceAuthAndLinksParams {
    runtime: AndroidBridgeRuntime;
    refs: AndroidBridgeSharedRefs;
}

export const useAndroidSourceAuthAndLinks = ({
    runtime,
    refs,
}: UseAndroidSourceAuthAndLinksParams): void => {
    // Persistent source auth listener mounted above Home so OAuth redirects and shared verification links
    // refresh account state even during cold start, when Home is hidden, or when Classic Grid is active.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;

        let disposed = false;
        let pluginHandle: AndroidPluginListenerHandle | null = null;

        const handleSourceAuthChanged = (event: AndroidSourceAuthChangedEvent | null | undefined) => {
            if (disposed || !event?.sourceId || typeof event.authenticated !== 'boolean') return;
            if (isDuplicateAndroidEventSeq(refs.handledSourceAuthSeqsRef.current, event.seq)) return;
            const isSignOut = event.authenticated === false;
            void omni.readAccount(event.sourceId, isSignOut ? 'sync' : 'sign-in')
                .then(outcome => {
                    if (disposed) return;
                    const verified = isAccountReadVerified(outcome);
                    const detail: AndroidSourceAuthRefreshedEvent = verified
                        ? {
                            ...event,
                            authenticated: true,
                            verified: true,
                            readOutcome: outcome,
                        }
                        : isSignOut
                            ? {
                                ...event,
                                authenticated: false,
                                reason: 'expired',
                                readOutcome: outcome,
                            }
                            : {
                                ...event,
                                authenticated: false,
                                verified: false,
                                readOutcome: outcome,
                            };
                    if (!verified && !isSignOut) {
                        console.warn('[AndroidBridge] Account verification did not succeed after native auth change', {
                            sourceId: event.sourceId,
                            outcome,
                        });
                    }
                    window.dispatchEvent(new CustomEvent<AndroidSourceAuthRefreshedEvent>(
                        ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
                        { detail },
                    ));
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to refresh account after native auth change', error);
                });
        };

        const onBrowserSourceAuthChanged = (event: Event) => {
            handleSourceAuthChanged((event as CustomEvent<AndroidSourceAuthChangedEvent | null>).detail);
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onBrowserSourceAuthChanged);

        const plugin = runtime.getAndroidNativePlugin();
        if (plugin) {
            void Promise.resolve(plugin.addListener('sourceAuthChanged', handleSourceAuthChanged))
                .then(handle => {
                    if (disposed) {
                        void handle.remove();
                    } else {
                        pluginHandle = handle;
                    }
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to attach sourceAuthChanged listener', error);
                });
        }

        return () => {
            disposed = true;
            window.removeEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onBrowserSourceAuthChanged);
            if (pluginHandle) {
                void pluginHandle.remove();
            }
        };
    }, [refs, runtime]);

    // Show user-facing feedback when an Android external browser link fails to launch.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;
        const onOutsideLinkFailure = (event: Event) => {
            const detail = (event as CustomEvent<OutsideLinkFailureDetail | null>).detail;
            if (!detail) return;
            if (detail.copied) {
                setStatusMessage({
                    type: 'info',
                    text: i18n.t('android.system.externalBrowserUnavailableCopied'),
                });
            } else {
                setStatusMessage({
                    type: 'error',
                    text: i18n.t('android.system.externalBrowserUnavailable'),
                });
            }
        };
        window.addEventListener(OUTSIDE_LINK_FAILURE_EVENT, onOutsideLinkFailure);
        return () => window.removeEventListener(OUTSIDE_LINK_FAILURE_EVENT, onOutsideLinkFailure);
    }, [runtime]);
};
