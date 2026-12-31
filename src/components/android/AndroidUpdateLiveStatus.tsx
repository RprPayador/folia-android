import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { AndroidReleaseInfo, AndroidUpdateCheckErrorCode } from '../../services/androidUpdateService';
import { LiveStatus, type LiveStatusPoliteness } from '../shared/LiveStatus';
import { useAndroidVersionInfo, useAndroidVersionStore, type AndroidUpdateStatus } from './androidVersionStore';

// src/components/android/AndroidUpdateLiveStatus.tsx
// Shared Android update error copy resolver and permanently mounted dual-channel ARIA live region
// (polite role="status" + assertive role="alert") so screen readers announce check outcomes without
// moving focus or re-announcing stale results carried across page mounts.

export interface AndroidUpdateAnnouncement {
    politeness: LiveStatusPoliteness | null;
    text: string;
}

/** Maps an Android update check error code and optional HTTP status to localized copy. */
export const resolveAndroidUpdateErrorMessage = (
    t: TFunction,
    errorCode: AndroidUpdateCheckErrorCode | null,
    httpStatus: number | null,
): string => {
    switch (errorCode) {
        case 'rate-limited':
            return t('android.updates.errorRateLimited');
        case 'timeout':
            return t('android.updates.errorTimeout');
        case 'no-releases':
            return t('android.updates.errorNoReleases');
        case 'invalid-response':
            return t('android.updates.errorInvalidResponse');
        case 'http-error':
            return t('android.updates.errorHttp', { status: httpStatus ?? 0 });
        case 'offline':
        case 'network':
        case null:
            return t('android.updates.errorNetwork');
    }
};

/** Resolves the live-region channel and announcement text for a given Android update status. */
export const resolveAndroidUpdateAnnouncement = (
    t: TFunction,
    params: {
        updateStatus: AndroidUpdateStatus;
        currentVersion: string;
        latestRelease: AndroidReleaseInfo | null;
        errorCode: AndroidUpdateCheckErrorCode | null;
        httpStatus: number | null;
    },
): AndroidUpdateAnnouncement => {
    const { updateStatus, currentVersion, latestRelease, errorCode, httpStatus } = params;
    switch (updateStatus) {
        case 'checking':
            return {
                politeness: 'polite',
                text: t('android.updates.checking'),
            };
        case 'up-to-date':
            if (!latestRelease) return { politeness: null, text: '' };
            return {
                politeness: 'polite',
                text: t('android.updates.upToDate', {
                    version: currentVersion,
                    latest: latestRelease.tagName,
                }),
            };
        case 'update-available':
            if (!latestRelease) return { politeness: null, text: '' };
            return {
                politeness: 'polite',
                text: t('android.updates.updateAvailable', {
                    version: latestRelease.tagName,
                }),
            };
        case 'offline':
            return {
                politeness: 'assertive',
                text: t('android.updates.offline'),
            };
        case 'error':
            return {
                politeness: 'assertive',
                text: resolveAndroidUpdateErrorMessage(t, errorCode, httpStatus),
            };
        case 'idle':
            return { politeness: null, text: '' };
    }
};

export const AndroidUpdateLiveStatus: React.FC = () => {
    const { t } = useTranslation();
    const versionInfo = useAndroidVersionInfo();
    const updateStatus = useAndroidVersionStore(state => state.updateStatus);
    const latestRelease = useAndroidVersionStore(state => state.latestRelease);
    const errorCode = useAndroidVersionStore(state => state.errorCode);
    const httpStatus = useAndroidVersionStore(state => state.httpStatus);
    const checkedAt = useAndroidVersionStore(state => state.checkedAt);

    const snapshotKey = [
        updateStatus,
        latestRelease?.tagName ?? '',
        errorCode ?? '',
        httpStatus ?? '',
        checkedAt ?? '',
    ].join('|');

    // Capture the store snapshot at mount so switching pages with a previously completed update
    // check in the global store does not spuriously re-announce stale results.
    const [initialSnapshotKey] = useState(snapshotKey);
    const [hasChangedSinceMount, setHasChangedSinceMount] = useState(false);

    if (!hasChangedSinceMount && snapshotKey !== initialSnapshotKey) {
        setHasChangedSinceMount(true);
    }

    const shouldAnnounce = hasChangedSinceMount || snapshotKey !== initialSnapshotKey;
    const announcement = shouldAnnounce
        ? resolveAndroidUpdateAnnouncement(t, {
            updateStatus,
            currentVersion: versionInfo.version,
            latestRelease,
            errorCode,
            httpStatus,
        })
        : { politeness: null, text: '' };

    const politeMessage = announcement.politeness === 'polite' ? announcement.text : null;
    const assertiveMessage = announcement.politeness === 'assertive' ? announcement.text : null;

    return (
        <>
            <LiveStatus
                politeness="polite"
                visuallyHidden
                announceKey={politeMessage ? snapshotKey : undefined}
                data-testid="android-update-live-polite"
            >
                {politeMessage}
            </LiveStatus>
            <LiveStatus
                politeness="assertive"
                visuallyHidden
                announceKey={assertiveMessage ? snapshotKey : undefined}
                data-testid="android-update-live-assertive"
            >
                {assertiveMessage}
            </LiveStatus>
        </>
    );
};

export default AndroidUpdateLiveStatus;
