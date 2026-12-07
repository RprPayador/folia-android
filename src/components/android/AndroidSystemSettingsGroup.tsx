import React from 'react';
import { BatteryCharging, Bell, Share2, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { ANDROID_APP_VERSION, getAndroidNativePlugin, isCapacitorNativeAndroid } from '../../utils/androidRuntime';
import { shareAndroidText } from '../../utils/androidShare';
import { Button, Group, Row, type SettingsGroupDef } from '../modal/settings/kit';

// Android system-integration settings group: notifications, battery optimization, app permissions, and native Share Sheet.

const ANDROID_SYSTEM_GROUP: SettingsGroupDef = {
    id: 'androidSystemIntegration',
    titleKey: 'android.system.groupTitle',
};

const FOLIA_ANDROID_RELEASES_URL = 'https://github.com/RprPayador/folia-android/releases';

export const AndroidSystemSettingsGroup: React.FC = () => {
    const { t } = useTranslation();
    const isNativeAndroid = isCapacitorNativeAndroid();

    const openSystemTarget = async (target: 'notifications' | 'battery' | 'app') => {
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

    return (
        <Group
            def={ANDROID_SYSTEM_GROUP}
            foot={!isNativeAndroid ? t('android.system.webPreviewFoot') : undefined}
        >
            <Row
                testId="android-system-notifications-row"
                label={t('android.system.notificationsLabel')}
                hint={t('android.system.notificationsDesc')}
            >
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
            >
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
