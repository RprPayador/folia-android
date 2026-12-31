import React, { useEffect } from 'react';
import { UserGuideModal } from '../../src/components/modal/UserGuideModal';
import { useSettingsModalStore } from '../../src/stores/useSettingsModalStore';
import type { ProbeDefinition } from './definition';

// dev/probes/userGuideModal.probe.tsx
// Mounts UserGuideModal in isolation so Playwright component tests can verify safe-area padding,
// >= 44px touch hitboxes, hit-testing, and Escape / folia-android-back dismissal across viewports
// (UserGuideModal is intentionally trimmed from VITE_ANDROID_APP=true production bundles).

const UserGuideModalProbe: React.FC = () => {
    const isOpen = useSettingsModalStore(state => state.isUserGuideModalOpen);

    useEffect(() => {
        useSettingsModalStore.getState().setIsUserGuideModalOpen(true);
        return () => {
            useSettingsModalStore.getState().setIsUserGuideModalOpen(false);
        };
    }, []);

    return (
        <div className="min-h-screen bg-zinc-950 p-6 text-zinc-100">
            <button
                type="button"
                data-testid="probe-reopen-user-guide"
                onClick={() => useSettingsModalStore.getState().setIsUserGuideModalOpen(true)}
                className="min-h-11 rounded-lg border border-zinc-700 px-4 py-2 text-sm"
            >
                Reopen UserGuideModal ({isOpen ? 'open' : 'closed'})
            </button>
            <UserGuideModal />
        </div>
    );
};

const probe: ProbeDefinition = {
    id: 'userGuideModal',
    title: 'UserGuideModal 安全区与触控热区',
    description: '验证 UserGuideModal 在非零安全区与三种视口下的边界、>= 44px 触控热区及关闭路径',
    Component: UserGuideModalProbe,
};

export default probe;
