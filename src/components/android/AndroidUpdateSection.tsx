import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, ExternalLink, RefreshCw, Sparkles, WifiOff } from 'lucide-react';
import {
    ANDROID_RELEASES_URL,
    ANDROID_REPO_SLUG,
    formatReleaseNotesLines,
} from '../../services/androidUpdateService';
import { openOutsideLink } from '../../utils/system/outsideLink';
import { Button, Row } from '../modal/settings/kit';
import { useAndroidVersionInfo, useAndroidVersionStore } from './androidVersionStore';

// Folia Android manual update check rows for Settings -> Help/About and General pages.

type AndroidUpdateSectionProps = {
    /** Indent status feedback rows underneath the primary check row. */
    sub?: boolean;
};

export const AndroidUpdateSection: React.FC<AndroidUpdateSectionProps> = ({ sub = false }) => {
    const { t } = useTranslation();
    const versionInfo = useAndroidVersionInfo();
    const updateStatus = useAndroidVersionStore(state => state.updateStatus);
    const latestRelease = useAndroidVersionStore(state => state.latestRelease);
    const errorCode = useAndroidVersionStore(state => state.errorCode);
    const httpStatus = useAndroidVersionStore(state => state.httpStatus);
    const checkForUpdates = useAndroidVersionStore(state => state.checkForUpdates);

    const isChecking = updateStatus === 'checking';
    const notesLines = latestRelease ? formatReleaseNotesLines(latestRelease.body, 5) : [];

    const resolveErrorMessage = (): string => {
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
            default:
                return t('android.updates.errorNetwork');
        }
    };

    const hint = versionInfo.isPreview
        ? t('android.updates.checkHintPreview', { repo: ANDROID_REPO_SLUG, version: versionInfo.version })
        : t('android.updates.checkHint', { repo: ANDROID_REPO_SLUG });

    return (
        <>
            <Row
                sub={sub}
                label={t('android.updates.checkTitle')}
                hint={hint}
            >
                <Button
                    variant="quiet"
                    icon={RefreshCw}
                    testId="android-check-updates-btn"
                    onClick={() => void checkForUpdates()}
                    disabled={isChecking}
                >
                    {isChecking ? t('android.updates.checking') : t('android.updates.checkNow')}
                </Button>
            </Row>

            {updateStatus === 'up-to-date' && latestRelease && (
                <Row
                    sub
                    testId="android-update-status-uptodate"
                    label={(
                        <span className="inline-flex items-center gap-2 text-[color:var(--st-t1)]">
                            <CheckCircle2 size={15} className="shrink-0 text-[color:var(--st-ok,var(--android-status-ok,#34d399))]" aria-hidden="true" />
                            <span>{t('android.updates.upToDate', { version: versionInfo.version, latest: latestRelease.tagName })}</span>
                        </span>
                    )}
                >
                    <Button variant="quiet" onClick={() => void openOutsideLink(latestRelease.htmlUrl)}>
                        {t('android.updates.openReleasesPage')}
                        <ExternalLink size={12} />
                    </Button>
                </Row>
            )}

            {updateStatus === 'update-available' && latestRelease && (
                <Row
                    sub
                    testId="android-update-status-available"
                    label={(
                        <span className="inline-flex items-center gap-2 font-semibold text-[color:var(--st-accent)]">
                            <Sparkles size={15} className="shrink-0" aria-hidden="true" />
                            <span>{t('android.updates.updateAvailable', { version: latestRelease.tagName })}</span>
                        </span>
                    )}
                    hint={notesLines.length > 0
                        ? notesLines.map(line => line.replace(/^•\s*/, '')).join(' · ')
                        : t('android.updates.manualDownloadNote')}
                >
                    <Button
                        variant="primary"
                        testId="android-open-release-btn"
                        onClick={() => void openOutsideLink(latestRelease.htmlUrl)}
                    >
                        {t('android.updates.viewRelease')}
                        <ExternalLink size={12} />
                    </Button>
                </Row>
            )}

            {updateStatus === 'offline' && (
                <Row
                    sub
                    testId="android-update-status-offline"
                    label={(
                        <span className="inline-flex items-center gap-2 text-[color:var(--st-t2)]">
                            <WifiOff size={15} className="shrink-0 text-[color:var(--st-warn,var(--android-warning-ink,#fcd34d))]" aria-hidden="true" />
                            <span>{t('android.updates.offline')}</span>
                        </span>
                    )}
                >
                    <Button variant="quiet" onClick={() => void checkForUpdates()}>
                        {t('android.actions.retry')}
                    </Button>
                </Row>
            )}

            {updateStatus === 'error' && (
                <Row
                    sub
                    testId="android-update-status-error"
                    label={(
                        <span className="inline-flex items-center gap-2 text-[color:var(--st-t2)]">
                            <AlertCircle size={15} className="shrink-0 text-[color:var(--st-err,var(--android-like-cloud-ink,#ef6f6f))]" aria-hidden="true" />
                            <span>{resolveErrorMessage()}</span>
                        </span>
                    )}
                >
                    <Button variant="quiet" onClick={() => void openOutsideLink(ANDROID_RELEASES_URL)}>
                        {t('android.updates.openReleasesPage')}
                        <ExternalLink size={12} />
                    </Button>
                </Row>
            )}
        </>
    );
};
