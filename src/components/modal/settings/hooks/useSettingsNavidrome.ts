import { useCallback, useEffect, useRef, useState } from 'react';
import {
    clearNavidromeConfig,
    dismissNavidromeServerPreset,
    getCachedNavidromeServerProfile,
    getNavidromeConfig,
    getNavidromeConfigOrigin,
    hashPassword,
    isSameNavidromeServerIdentity,
    navidromeApi,
    refreshNavidromeServerProfile,
    saveNavidromeConfig,
    setNavidromeEnabled,
    toNavidromeErrorInfo,
} from '../../../../services/navidromeService';
import {
    fetchNavidromeServerPreset,
    markNavidromeConfigAsPresetIfMatching,
    restoreNavidromeServerPreset,
} from '../../../../services/navidromeServerPreset';
import type { NavidromeConfig, NavidromeErrorInfo, NavidromeServerProfile } from '../../../../types/navidrome';
import { useSearchNavigationStore } from '../../../../stores/useSearchNavigationStore';
import { setNavidromeEnabledState, useLibraryStore } from '../../../../stores/useLibraryStore';

// Manages Navidrome connection testing, credential persistence, Docker preset restoration, and epoch concurrency guards.

export const useSettingsNavidrome = (onToggleNavidrome?: (enabled: boolean) => void) => {
    // One truth: this used to be a second copy kept in step with App.tsx's by hand.
    const navidromeEnabled = useLibraryStore(state => state.navidromeEnabled);
    const [navidromeUrl, setNavidromeUrl] = useState('');
    const [navidromeUsername, setNavidromeUsername] = useState('');
    const [navidromePassword, setNavidromePassword] = useState('');
    const [navidromeTestStatus, setNavidromeTestStatus] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
    const [navidromeTestError, setNavidromeTestError] = useState<NavidromeErrorInfo | null>(null);
    const [navidromeConfigured, setNavidromeConfigured] = useState(false);
    const [navidromeServerProfile, setNavidromeServerProfile] = useState<NavidromeServerProfile | null>(null);
    // Docker 部署预置了凭据时，手动配置可以随时切回预置。
    const [navidromePresetAvailable, setNavidromePresetAvailable] = useState(false);
    const [navidromeUsesPreset, setNavidromeUsesPreset] = useState(false);
    const [navidromeRestoreFailed, setNavidromeRestoreFailed] = useState(false);
    const [navidromeRestoring, setNavidromeRestoring] = useState(false);
    const navidromeActionEpochRef = useRef(0);

    // Load Navidrome config on mount
    useEffect(() => {
        const config = getNavidromeConfig();
        if (config) {
            setNavidromeUrl(config.serverUrl);
            setNavidromeUsername(config.username);
            setNavidromeConfigured(true);
            setNavidromeServerProfile(getCachedNavidromeServerProfile());
            setNavidromeUsesPreset(getNavidromeConfigOrigin() === 'server');
        }

        let cancelled = false;
        void fetchNavidromeServerPreset().then((preset) => {
            if (!cancelled) setNavidromePresetAvailable(Boolean(preset));
        });
        return () => {
            cancelled = true;
            navidromeActionEpochRef.current += 1;
        };
    }, []);

    const refreshServerProfile = useCallback((config: NavidromeConfig, epoch: number) => {
        void refreshNavidromeServerProfile(config)
            .then((profile) => {
                if (epoch !== navidromeActionEpochRef.current) return;
                if (profile) setNavidromeServerProfile(profile);
            })
            .catch((error: unknown) => {
                if (epoch !== navidromeActionEpochRef.current) return;
                console.warn('[Settings] Failed to refresh Navidrome server profile:', error);
                setNavidromeServerProfile(null);
            });
    }, []);

    // Test Navidrome connection
    const testNavidromeConnection = useCallback(async () => {
        if (!navidromeUrl || !navidromeUsername || !navidromePassword) {
            setNavidromeTestError(null);
            setNavidromeTestStatus('failed');
            return;
        }

        const epoch = ++navidromeActionEpochRef.current;
        setNavidromeTestError(null);
        setNavidromeTestStatus('testing');
        const config: NavidromeConfig = {
            serverUrl: navidromeUrl.replace(/\/$/, ''), // Remove trailing slash
            username: navidromeUsername,
            passwordHash: hashPassword(navidromePassword),
        };

        const result = await navidromeApi.pingDetailed(config);
        if (epoch !== navidromeActionEpochRef.current) return;
        if (result.ok) {
            const previousConfig = getNavidromeConfig();
            // 先按手动配置立刻存下，不让预置请求挡住保存；填的正好是预置的话，预置返回后再改标。
            saveNavidromeConfig(config);
            if (!isSameNavidromeServerIdentity(previousConfig, config)) {
                setNavidromeServerProfile(null);
            }
            useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
            setNavidromeConfigured(true);
            setNavidromeUsesPreset(false);
            setNavidromeTestError(null);
            setNavidromeTestStatus('success');
            refreshServerProfile(config, epoch);
            void markNavidromeConfigAsPresetIfMatching(config).then((marked) => {
                if (epoch !== navidromeActionEpochRef.current) return;
                if (marked) setNavidromeUsesPreset(true);
            });
        } else {
            setNavidromeTestError(toNavidromeErrorInfo(result.error, 'ping'));
            setNavidromeTestStatus('failed');
        }
    }, [navidromePassword, navidromeUrl, navidromeUsername, refreshServerProfile]);

    // Toggle Navidrome enabled
    const handleToggleNavidromeEnabled = useCallback((enabled: boolean) => {
        setNavidromeEnabled(enabled);
        setNavidromeEnabledState(enabled);
        if (onToggleNavidrome) {
            onToggleNavidrome(enabled);
        }
    }, [onToggleNavidrome]);

    // Clear Navidrome config
    const handleClearNavidrome = useCallback(() => {
        navidromeActionEpochRef.current += 1;
        clearNavidromeConfig();
        useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
        dismissNavidromeServerPreset();
        setNavidromeUrl('');
        setNavidromeUsername('');
        setNavidromePassword('');
        setNavidromeConfigured(false);
        setNavidromeUsesPreset(false);
        setNavidromeServerProfile(null);
        setNavidromeTestError(null);
        setNavidromeTestStatus('idle');
        setNavidromeRestoring(false);
    }, []);

    // Drop the manual config and go back to the Docker preset
    const handleRestoreNavidromePreset = useCallback(async () => {
        if (navidromeRestoring) return;
        const epoch = ++navidromeActionEpochRef.current;
        setNavidromeRestoreFailed(false);
        setNavidromeRestoring(true);
        const config = await restoreNavidromeServerPreset().finally(() => {
            if (epoch === navidromeActionEpochRef.current) {
                setNavidromeRestoring(false);
            }
        });
        if (epoch !== navidromeActionEpochRef.current) return;
        if (!config) {
            setNavidromeRestoreFailed(true);
            return;
        }
        useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
        setNavidromeTestError(null);
        setNavidromeUrl(config.serverUrl);
        setNavidromeUsername(config.username);
        setNavidromePassword('');
        setNavidromeConfigured(true);
        setNavidromeUsesPreset(true);
        setNavidromeTestStatus('idle');
        setNavidromeServerProfile(getCachedNavidromeServerProfile());
        refreshServerProfile(config, epoch);
    }, [navidromeRestoring, refreshServerProfile]);

    return {
        navidromeConfigured,
        navidromeEnabled,
        navidromePassword,
        navidromeServerProfile,
        navidromeTestStatus,
        navidromeTestError,
        navidromeUrl,
        navidromeUsername,
        navidromeCanRestorePreset: navidromePresetAvailable && !navidromeUsesPreset,
        navidromeRestoreFailed,
        navidromeRestoring,
        navidromeUsesPreset,
        setNavidromePassword,
        setNavidromeUrl,
        setNavidromeUsername,
        testNavidromeConnection,
        handleToggleNavidromeEnabled,
        handleClearNavidrome,
        handleRestoreNavidromePreset,
    };
};
