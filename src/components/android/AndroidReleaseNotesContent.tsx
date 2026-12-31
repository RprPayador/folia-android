import React from 'react';
import { useTranslation } from 'react-i18next';
import {
    ExternalLink,
    Heart,
    LayoutGrid,
    Maximize2,
    RefreshCw,
    Smartphone,
    Sparkles,
    type LucideIcon,
} from 'lucide-react';
import {
    ANDROID_RELEASES_URL,
    formatReleaseNotesLines,
} from '../../services/androidUpdateService';
import { openOutsideLink } from '../../utils/system/outsideLink';
import { AndroidUpdateLiveStatus } from './AndroidUpdateLiveStatus';
import { useAndroidVersionInfo, useAndroidVersionStore } from './androidVersionStore';

// Folia Android release notes content displayed inside ReleaseNotesDialog instead of upstream desktop Severance notes.

const ANDROID_RELEASE_CARDS: ReadonlyArray<{ id: string; icon: LucideIcon }> = [
    { id: 'adaptiveShell', icon: Smartphone },
    { id: 'posterWalls', icon: LayoutGrid },
    { id: 'immersiveLyrics', icon: Maximize2 },
    { id: 'dualLikes', icon: Heart },
];

export const AndroidReleaseNotesContent: React.FC = () => {
    const { t } = useTranslation();
    const versionInfo = useAndroidVersionInfo();
    const updateStatus = useAndroidVersionStore(state => state.updateStatus);
    const latestRelease = useAndroidVersionStore(state => state.latestRelease);
    const checkForUpdates = useAndroidVersionStore(state => state.checkForUpdates);

    const releaseNotesLines = latestRelease ? formatReleaseNotesLines(latestRelease.body, 8) : [];

    return (
        <div data-testid="android-release-notes">
            <AndroidUpdateLiveStatus />
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <span
                    data-testid="android-release-badge"
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--st-fill)] px-2.5 py-0.5 text-xs font-semibold leading-5 text-[color:var(--st-accent)]"
                >
                    <Sparkles size={13} aria-hidden="true" />
                    {versionInfo.isPreview
                        ? t('android.updates.previewLabel', { version: versionInfo.version })
                        : t('android.updates.releaseTag', { version: versionInfo.version })}
                </span>
                {versionInfo.versionCode > 0 && !versionInfo.isPreview && (
                    <span className="text-xs text-[color:var(--st-t3)]">
                        {t('android.updates.buildCode', { code: versionInfo.versionCode })}
                    </span>
                )}
            </div>

            <p className="text-[13px] leading-[21px] text-[color:var(--st-t1)]">
                {t('android.updates.intro', { version: versionInfo.version })}
            </p>

            {versionInfo.isPreview && (
                <p className="mt-2 rounded-lg bg-[var(--st-fill)] px-3 py-2 text-xs leading-5 text-[color:var(--st-t2)]">
                    {t('android.updates.previewDisclaimer', { version: versionInfo.version })}
                </p>
            )}

            <div className="st-card mt-3.5 overflow-hidden rounded-xl bg-[var(--st-card)] shadow-[0_0_0_1px_var(--st-line)]">
                {ANDROID_RELEASE_CARDS.map(({ id, icon: Icon }) => (
                    <div key={id} className="st-row relative flex gap-3.5 px-4 py-3">
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[var(--st-fill)]">
                            <Icon size={16} aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                            <div className="text-sm font-semibold leading-5">
                                {t(`android.updates.highlights.${id}.title`)}
                            </div>
                            <div className="mt-0.5 text-xs leading-[19px] text-[color:var(--st-t2)]">
                                {t(`android.updates.highlights.${id}.description`)}
                            </div>
                        </div>
                    </div>
                ))}
            </div>

            {latestRelease && (
                <div
                    data-testid="android-release-remote-notes"
                    className="mt-3.5 rounded-xl bg-[var(--st-card)] p-4 shadow-[0_0_0_1px_var(--st-line)]"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-semibold text-[color:var(--st-t1)]">
                            {latestRelease.name}
                        </div>
                        <span className="rounded-full bg-[var(--st-fill)] px-2 py-0.5 font-mono text-[11px] text-[color:var(--st-t2)]">
                            {latestRelease.tagName}
                        </span>
                    </div>
                    {releaseNotesLines.length > 0 ? (
                        <div className="mt-2 space-y-1 text-xs leading-5 text-[color:var(--st-t2)]">
                            {releaseNotesLines.map((line, idx) => (
                                <p key={idx}>{line}</p>
                            ))}
                        </div>
                    ) : (
                        <p className="mt-2 text-xs leading-5 text-[color:var(--st-t2)]">
                            {t('android.updates.noRemoteNotes')}
                        </p>
                    )}
                </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <button
                    type="button"
                    data-testid="android-release-dialog-check-btn"
                    disabled={updateStatus === 'checking'}
                    onClick={() => void checkForUpdates()}
                    className="st-t-fast inline-flex min-h-11 touch-manipulation items-center gap-1.5 rounded-lg bg-[var(--st-fill)] px-3 text-xs font-medium text-[color:var(--st-t1)] transition-[background-color,color,opacity,scale] hover:bg-[var(--st-fill2)] enabled:active:scale-[0.97] enabled:active:bg-[var(--st-fill2)] disabled:opacity-50"
                >
                    <RefreshCw size={13} className={updateStatus === 'checking' ? 'animate-spin' : undefined} />
                    <span>
                        {updateStatus === 'checking'
                            ? t('android.updates.checking')
                            : t('android.updates.checkNow')}
                    </span>
                </button>
                <button
                    type="button"
                    data-testid="android-release-dialog-open-github"
                    onClick={() => void openOutsideLink(latestRelease?.htmlUrl ?? ANDROID_RELEASES_URL)}
                    className="st-t-fast inline-flex min-h-11 touch-manipulation items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-[color:var(--st-accent)] transition-[background-color,color,opacity,scale] hover:bg-[var(--st-fill)] active:scale-[0.97] active:bg-[var(--st-fill2)]"
                >
                    <span>{t('android.updates.openReleasesPage')}</span>
                    <ExternalLink size={13} />
                </button>
            </div>
        </div>
    );
};
