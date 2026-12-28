import { useEffect, useRef } from 'react';
import { isAndroidRuntime, registerAndroidBackHandler } from '../platform/runtime';

// src/hooks/useAndroidBackDismiss.ts
// Registers a LIFO Android hardware/gesture Back dismissal handler while an overlay is open.

/**
 * Registers `onDismiss` on the Android LIFO back stack while `enabled` is true.
 * Holds the latest callback in a ref so parent re-renders never churn stack order;
 * no-ops outside Android builds.
 */
export const useAndroidBackDismiss = (
    enabled: boolean,
    onDismiss: (() => boolean) | (() => void),
): void => {
    const onDismissRef = useRef(onDismiss);
    onDismissRef.current = onDismiss;

    useEffect(() => {
        if (!enabled || !isAndroidRuntime()) {
            return undefined;
        }
        return registerAndroidBackHandler(() => onDismissRef.current() !== false);
    }, [enabled]);
};
