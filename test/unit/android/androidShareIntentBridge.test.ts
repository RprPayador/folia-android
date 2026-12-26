// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { PlayerState } from '../../../src/types';
import { useAndroidNativeBridge } from '../../../src/hooks/useAndroidNativeBridge';
import {
    ANDROID_PENDING_SHARED_CONTENT_GLOBAL,
    ANDROID_SHARED_CONTENT_EVENT,
    type AndroidSharedContentEvent,
} from '../../../src/utils/androidRuntime';
import {
    OUTSIDE_LINK_FAILURE_EVENT,
    type OutsideLinkFailureDetail,
} from '../../../src/utils/system/outsideLink';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';
import { useSearchNavigationStore } from '../../../src/stores/useSearchNavigationStore';
import i18n from '../../../src/i18n/config';

// test/unit/android/androidShareIntentBridge.test.ts
// Verifies that useAndroidNativeBridge surfaces outside-link fallback toasts and routes
// non-verification ACTION_SEND shared links/text into the search overlay with seq deduplication.

vi.mock('../../../src/utils/androidRuntime', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        isAndroidApp: () => true,
        getAndroidNativePlugin: () => null,
    };
});

interface HarnessProps {
    currentView?: 'home' | 'player' | 'lattice';
    onNavigateHome?: () => void;
}

const BridgeHarness: React.FC<HarnessProps> = ({
    currentView = 'home',
    onNavigateHome = () => undefined,
}) => {
    const currentTime = React.useMemo(() => motionValue(0), []);
    useAndroidNativeBridge({
        currentSong: null,
        cachedCoverUrl: null,
        playerState: PlayerState.IDLE,
        duration: 0,
        currentTime,
        unknownArtistLabel: 'Unknown',
        currentView,
        isDaylight: false,
        onNavigateHome,
        onCloseOverlay: () => false,
        onPlay: () => undefined,
        onPause: () => undefined,
        onPrev: () => undefined,
        onNext: () => undefined,
        onSeek: () => undefined,
    });
    return null;
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useStatusMessageStore.setState({ message: null, held: false });
    useSearchNavigationStore.setState({ searchQuery: '', isSearchOpen: false });
    (window as unknown as Record<string, unknown>)[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] = null;
});

afterEach(() => {
    if (root) {
        act(() => {
            root?.unmount();
        });
    }
    container?.remove();
    root = null;
    container = null;
    (window as unknown as Record<string, unknown>)[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] = null;
});

describe('useAndroidNativeBridge outside-link fallback and shared content routing', () => {
    it('shows copied fallback toast when OUTSIDE_LINK_FAILURE_EVENT reports copied=true', () => {
        act(() => {
            root?.render(React.createElement(BridgeHarness));
        });

        act(() => {
            window.dispatchEvent(new CustomEvent<OutsideLinkFailureDetail>(OUTSIDE_LINK_FAILURE_EVENT, {
                detail: {
                    url: 'https://example.com/release',
                    errorCode: 'no_browser_available',
                    copied: true,
                },
            }));
        });

        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.externalBrowserUnavailableCopied'),
        });
    });

    it('shows error toast when OUTSIDE_LINK_FAILURE_EVENT reports copied=false', () => {
        act(() => {
            root?.render(React.createElement(BridgeHarness));
        });

        act(() => {
            window.dispatchEvent(new CustomEvent<OutsideLinkFailureDetail>(OUTSIDE_LINK_FAILURE_EVENT, {
                detail: {
                    url: 'https://example.com/release',
                    errorCode: 'launch_failed',
                    copied: false,
                },
            }));
        });

        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'error',
            text: i18n.t('android.system.externalBrowserUnavailable'),
        });
    });

    it('routes non-verification shared music link to search overlay, navigates home, and deduplicates by seq', () => {
        const onNavigateHome = vi.fn();
        act(() => {
            root?.render(React.createElement(BridgeHarness, {
                currentView: 'player',
                onNavigateHome,
            }));
        });

        const payload: AndroidSharedContentEvent = {
            text: '分享周杰伦的单曲《夜曲》 https://music.163.com/song?id=186016',
            url: 'https://music.163.com/song?id=186016',
            subject: '夜曲 - 周杰伦',
            queryHint: '分享周杰伦的单曲《夜曲》',
            seq: 42,
        };

        act(() => {
            window.dispatchEvent(new CustomEvent<AndroidSharedContentEvent>(ANDROID_SHARED_CONTENT_EVENT, {
                detail: payload,
            }));
        });

        expect(onNavigateHome).toHaveBeenCalledTimes(1);
        expect(useSearchNavigationStore.getState().isSearchOpen).toBe(true);
        expect(useSearchNavigationStore.getState().searchQuery).toBe('分享周杰伦的单曲《夜曲》');
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.sharedLinkReceived'),
        });

        // Re-emitting the same seq must be ignored.
        useSearchNavigationStore.setState({ searchQuery: 'changed' });
        act(() => {
            window.dispatchEvent(new CustomEvent<AndroidSharedContentEvent>(ANDROID_SHARED_CONTENT_EVENT, {
                detail: payload,
            }));
        });
        expect(useSearchNavigationStore.getState().searchQuery).toBe('changed');
        expect(onNavigateHome).toHaveBeenCalledTimes(1);
    });

    it('consumes cold-start pending shared text on mount and clears the window global', () => {
        (window as unknown as Record<string, unknown>)[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] = {
            text: 'Bohemian Rhapsody - Queen',
            url: null,
            subject: null,
            queryHint: 'Bohemian Rhapsody - Queen',
            seq: 7,
        } satisfies AndroidSharedContentEvent;

        act(() => {
            root?.render(React.createElement(BridgeHarness));
        });

        expect(useSearchNavigationStore.getState().isSearchOpen).toBe(true);
        expect(useSearchNavigationStore.getState().searchQuery).toBe('Bohemian Rhapsody - Queen');
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.sharedTextReceived'),
        });
        expect((window as unknown as Record<string, unknown>)[ANDROID_PENDING_SHARED_CONTENT_GLOBAL]).toBeNull();
    });
});
