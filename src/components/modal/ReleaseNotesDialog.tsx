import React from 'react';
import { useTranslation } from 'react-i18next';
import { isAndroidRuntime } from '../../platform/runtime';
import { AndroidReleaseNotesContent } from '../android/AndroidReleaseNotesContent';
import { useAndroidVersionInfo } from '../android/androidVersionStore';
import { Sheet, SheetButton } from '../shared/Sheet';
import { NewFeaturesIntro } from './NewFeaturesIntro';
import { USER_GUIDE_AUTO_OPEN_VERSION } from './userGuideContent';

// src/components/modal/ReleaseNotesDialog.tsx
// The 版本更新 dialog: what the current release brought. Opened from the Help page, and by the app
// shell on the first start of a new release. On Android builds it renders Folia Android's own version
// and release notes rather than upstream desktop Severance notes.

type ReleaseNotesDialogProps = {
    isOpen: boolean;
    isDaylight: boolean;
    onClose: () => void;
};

const ReleaseNotesDialog: React.FC<ReleaseNotesDialogProps> = ({ isOpen, isDaylight, onClose }) => {
    const { t } = useTranslation();
    const androidBuild = isAndroidRuntime();
    const androidVersion = useAndroidVersionInfo();

    const title = androidBuild ? t('android.updates.releaseNotesTitle') : t('help.releaseNotes');
    const subtitle = androidBuild
        ? (androidVersion.isPreview
            ? t('android.updates.previewSubtitle', { version: androidVersion.version })
            : `Folia Android v${androidVersion.version}`)
        : (USER_GUIDE_AUTO_OPEN_VERSION ? `v${USER_GUIDE_AUTO_OPEN_VERSION}` : undefined);

    return (
        <Sheet
            isOpen={isOpen}
            onClose={onClose}
            isDaylight={isDaylight}
            size="m"
            title={title}
            // The release the notes were written for.
            subtitle={subtitle}
            footer={<SheetButton data-testid="release-notes-close" onClick={onClose}>{t('ui.close')}</SheetButton>}
        >
            <div data-testid="release-notes-dialog">
                {androidBuild ? <AndroidReleaseNotesContent /> : <NewFeaturesIntro />}
            </div>
        </Sheet>
    );
};

export default ReleaseNotesDialog;
