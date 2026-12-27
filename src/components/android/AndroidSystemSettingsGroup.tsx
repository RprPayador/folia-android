import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BatteryCharging, Bell, BellRing, Share2, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import {
    ANDROID_APP_VERSION,
    ANDROID_BACKGROUND_EVENT,
    getAndroidNativePlugin,
    isCapacitorNativeAndroid,
    type AndroidBackgroundEvent,
    type AndroidSystemHealthStatus,
    type AndroidSystemSettingsTarget,
} from '../../utils/androidRuntime';
import { shareAndroidText } from '../../utils/androidShare';
import { Button, Group, Row, Status, type SettingsGroupDef } from '../modal/settings/kit';

// Android system-integration settings group: notifications, battery optimization, app permissions, health diagnostics, and native Share Sheet.

const ANDROID_SYSTEM_GROUP: SettingsGroupDef = {
    id: 'androidSystemIntegration',
    titleKey: 'android.system.groupTitle',
};

const FOLIA_ANDROID_RELEASES_URL = 'https://github.com/RprPayador/folia-android/releases';

type HealthBadgeTone = 'ok' | 'warn' | 'error';

interface NotificationHealthView {
    tone: HealthBadgeTone;
    label: string;
    steps: string | null;
    showChannelAction: boolean;
}

interface BatteryHealthView {
    tone: HealthBadgeTone;
    label: string;
    steps: string | null;
}

export const AndroidSystemSettingsGroup: React.FC = () => {
    const { t } = useTranslation();
    const isNativeAndroid = isCapacitorNativeAndroid();
    const [health, setHealth] = useState<AndroidSystemHealthStatus | null>(null);
    const requestSeqRef = useRef(0);

    const refreshHealthStatus = useCallback(async () => {
        const plugin = getAndroidNativePlugin();
        if (!plugin?.getSystemHealthStatus) {
            return;
        }
        const seq = requestSeqRef.current + 1;
        requestSeqRef.current = seq;
        try {
            const snapshot = await plugin.getSystemHealthStatus();
            if (requestSeqRef.current === seq) {
                setHealth(snapshot);
            }
        } catch (error) {
            console.warn('[AndroidSystem] Failed to query Android system health status', error);
        }
    }, []);

    useEffect(() => {
        if (!isNativeAndroid) {
            return;
        }
        void refreshHealthStatus();

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                void refreshHealthStatus();
            }
        };
        const onWindowFocus = () => {
            void refreshHealthStatus();
        };
        const onBackgroundChanged = (event: Event) => {
            const detail = (event as CustomEvent<AndroidBackgroundEvent | undefined>).detail;
            if (detail?.background === false) {
                void refreshHealthStatus();
            }
        };

        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('focus', onWindowFocus);
        window.addEventListener(ANDROID_BACKGROUND_EVENT, onBackgroundChanged);
        return () => {
            requestSeqRef.current += 1;
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('focus', onWindowFocus);
            window.removeEventListener(ANDROID_BACKGROUND_EVENT, onBackgroundChanged);
        };
    }, [isNativeAndroid, refreshHealthStatus]);

    const openSystemTarget = async (target: AndroidSystemSettingsTarget) => {
        const plugin = getAndroidNativePlugin();
        if (plugin?.openAppSettings) {
            try {
                await plugin.openAppSettings({ target });
                return;
            } catch (error) {
                console.warn('[AndroidSystem] Failed to open Android system settings', error);
            }
        }
        setStatusMessage({
            type: 'info',
            text: t('android.system.nativeOnlyHint'),
        });
    };

    const handleShareApp = async () => {
        const shareBody = t('android.system.shareAppText', {
            version: ANDROID_APP_VERSION,
            url: FOLIA_ANDROID_RELEASES_URL,
        });
        const outcome = await shareAndroidText(shareBody, 'Folia Android');
        if (outcome === 'clipboard') {
            setStatusMessage({ type: 'success', text: t('android.system.shareCopiedFallback') });
        } else if (outcome === 'failed') {
            setStatusMessage({ type: 'error', text: t('android.system.shareFailed') });
        }
    };

    const notificationHealth: NotificationHealthView | null = (() => {
        if (!health) return null;
        if (!health.notificationPermissionGranted) {
            return {
                tone: 'error',
                label: t('android.system.health.notificationsPermissionDenied'),
                steps: t('android.system.health.notificationsPermissionSteps'),
                showChannelAction: false,
            };
        }
        if (!health.notificationsEnabled) {
            return {
                tone: 'error',
                label: t('android.system.health.notificationsDisabled'),
                steps: t('android.system.health.notificationsDisabledSteps'),
                showChannelAction: false,
            };
        }
        if (health.mediaChannelMuted) {
            return {
                tone: 'warn',
                label: t('android.system.health.mediaChannelMuted'),
                steps: t('android.system.health.mediaChannelMutedSteps'),
                showChannelAction: true,
            };
        }
        return {
            tone: 'ok',
            label: t('android.system.health.notificationsOk'),
            steps: null,
            showChannelAction: false,
        };
    })();

    const batteryHealth: BatteryHealthView | null = (() => {
        if (!health) return null;
        if (!health.hasBatteryRestriction) {
            return {
                tone: 'ok',
                label: t('android.system.health.batteryOk'),
                steps: null,
            };
        }
        const reasons: string[] = [];
        if (health.backgroundRestricted) {
            reasons.push(t('android.system.health.batteryRestricted'));
        }
        if (!health.ignoringBatteryOptimizations) {
            reasons.push(t('android.system.health.batteryOptimized'));
        }
        if (health.powerSaveMode) {
            reasons.push(t('android.system.health.batteryPowerSave'));
        }
        return {
            tone: health.backgroundRestricted ? 'error' : 'warn',
            label: reasons.join(' · '),
            steps: t('android.system.health.batterySteps'),
        };
    })();

    return (
        <Group
            def={ANDROID_SYSTEM_GROUP}
            foot={!isNativeAndroid ? t('android.system.webPreviewFoot') : undefined}
        >
            <Row
                testId="android-system-notifications-row"
                label={t('android.system.notificationsLabel')}
                hint={t('android.system.notificationsDesc')}
                below={notificationHealth?.steps ? (
                    <div
                        data-testid="android-system-notifications-guidance"
                        className="rounded-lg bg-[var(--st-fill)] px-3 py-2 text-xs leading-[18px] text-[color:var(--st-t2)]"
                    >
                        {notificationHealth.steps}
                    </div>
                ) : undefined}
            >
                {notificationHealth && (
                    <Status tone={notificationHealth.tone}>
                        {notificationHealth.label}
                    </Status>
                )}
                {notificationHealth?.showChannelAction && (
                    <Button
                        testId="android-open-notification-channel-btn"
                        icon={BellRing}
                        onClick={() => void openSystemTarget('notification_channel')}
                    >
                        {t('android.system.health.openMediaChannelAction')}
                    </Button>
                )}
                <Button
                    testId="android-open-notifications-btn"
                    icon={Bell}
                    onClick={() => void openSystemTarget('notifications')}
                >
                    {t('android.system.openAction')}
                </Button>
            </Row>
            <Row
                testId="android-system-battery-row"
                label={t('android.system.batteryLabel')}
                hint={t('android.system.batteryDesc')}
                below={batteryHealth?.steps ? (
                    <div
                        data-testid="android-system-battery-guidance"
                        className="rounded-lg bg-[var(--st-fill)] px-3 py-2 text-xs leading-[18px] text-[color:var(--st-t2)]"
                    >
                        {batteryHealth.steps}
                    </div>
                ) : undefined}
            >
                {batteryHealth && (
                    <Status tone={batteryHealth.tone}>
                        {batteryHealth.label}
                    </Status>
                )}
                <Button
                    testId="android-open-battery-btn"
                    icon={BatteryCharging}
                    onClick={() => void openSystemTarget('battery')}
                >
                    {t('android.system.openAction')}
                </Button>
            </Row>
            <Row
                testId="android-system-app-info-row"
                label={t('android.system.appDetailsLabel')}
                hint={t('android.system.appDetailsDesc')}
            >
                <Button
                    testId="android-open-app-details-btn"
                    icon={Smartphone}
                    onClick={() => void openSystemTarget('app')}
                >
                    {t('android.system.openAction')}
                </Button>
            </Row>
            <Row
                testId="android-system-share-row"
                label={t('android.system.shareAppLabel')}
                hint={t('android.system.shareAppDesc')}
            >
                <Button
                    testId="android-share-app-btn"
                    icon={Share2}
                    onClick={() => void handleShareApp()}
                >
                    {t('android.system.shareAction')}
                </Button>
            </Row>
        </Group>
    );
};

export default AndroidSystemSettingsGroup;
