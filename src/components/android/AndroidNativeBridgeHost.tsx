import React from 'react';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { useAndroidNativeBridge, type UseAndroidNativeBridgeOptions } from '../../hooks/useAndroidNativeBridge';

// Viewless memoized host that isolates useAndroidNativeBridge store subscriptions from App root re-renders.

export type AndroidNativeBridgeHostProps = Omit<UseAndroidNativeBridgeOptions, 'isPlaybackHydrated'> & {
    isPlaybackHydrated?: boolean;
};

const AndroidNativeBridgeHostInner = ({
    isPlaybackHydrated,
    ...options
}: AndroidNativeBridgeHostProps) => {
    const sessionStateHydrated = usePlaybackStore(state => state.sessionStateHydrated);
    useAndroidNativeBridge({
        ...options,
        isPlaybackHydrated: isPlaybackHydrated ?? sessionStateHydrated,
    });
    return null;
};

export const AndroidNativeBridgeHost = React.memo(AndroidNativeBridgeHostInner);

export default AndroidNativeBridgeHost;
