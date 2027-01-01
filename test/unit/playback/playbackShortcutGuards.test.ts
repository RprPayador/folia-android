// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlaybackInteractionBridge } from '@/components/app/playback/bridges/usePlaybackInteractionBridge';
import { useAppViewStore } from '@/stores/useAppViewStore';
import { useInteractionSettingsStore } from '@/stores/useInteractionSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { PlayerState } from '@/types';

// test/unit/playback/playbackShortcutGuards.test.ts
// Verifies Space does not hijack focused buttons/links and KeyH/KeyP obey characterKeyShortcutMode without clashing with customShortcutLetter.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        isCurrentRoute: () => false,
        getSnapshot: () => ({ paused: true }),
        seek: vi.fn(),
    },
}));

vi.mock('@/services/hifi/hifiPlayback', () => ({
    isHifiRoute: () => false,
    hifiTransport: { isPaused: () => true },
}));

vi.mock('@/services/onlineMusic/externalPlayback', () => ({
    isExternalRoute: () => false,
    isExternalPaused: () => true,
    seekExternalPlayback: vi.fn(),
}));

const Harness = ({
    cyclePlayerChromeVisibilityMode,
    pausePlayback,
    resumePlayback,
}: {
    cyclePlayerChromeVisibilityMode: () => void;
    pausePlayback: () => void;
    resumePlayback: () => Promise<void>;
}) => {
    const audioRef = React.useRef<HTMLAudioElement | null>(null);
    const stageLyricsClockRef = React.useRef({
        startTimeSec: 0,
        endTimeSec: 0,
        baseTimeSec: 0,
        startedAtMs: null,
    });

    usePlaybackInteractionBridge({
        stageActiveEntryKind: 'lyrics',
        isNowPlayingStageActive: false,
        audioRef,
        stageLyricsClockRef,
        cyclePlayerChromeVisibilityMode,
        handleNextTrack: vi.fn(),
        handlePrevTrack: vi.fn(),
        navigateBackFromPlayer: vi.fn(),
        pausePlayback,
        resumePlayback,
        syncStageLyricsClock: vi.fn(),
    });

    return React.createElement(
        'div',
        null,
        React.createElement('button', { type: 'button', id: 'action-btn' }, 'Action'),
        React.createElement('a', { href: '#details', id: 'action-link' }, 'Details'),
    );
};

describe('usePlaybackInteractionBridge keyboard guards', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useAppViewStore.setState({ view: 'player', isPanelOpen: false });
        usePlaybackStore.setState({
            currentSong: { id: 'song-1', name: 'Test Song' } as never,
            activePlaybackContext: 'stage',
            audioSrc: null,
            playerState: PlayerState.PAUSED,
        });
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'enabled',
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        useAppViewStore.setState({ view: 'home', isPanelOpen: false });
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'enabled',
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
        vi.clearAllMocks();
    });

    it('lets Space activate focused buttons and links without hijacking playback', () => {
        const resumePlayback = vi.fn().mockResolvedValue(undefined);
        const pausePlayback = vi.fn();

        act(() => {
            root.render(React.createElement(Harness, {
                cyclePlayerChromeVisibilityMode: vi.fn(),
                pausePlayback,
                resumePlayback,
            }));
        });

        const button = document.getElementById('action-btn') as HTMLButtonElement;
        const link = document.getElementById('action-link') as HTMLAnchorElement;

        const buttonSpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
        button.dispatchEvent(buttonSpace);
        expect(buttonSpace.defaultPrevented).toBe(false);
        expect(resumePlayback).not.toHaveBeenCalled();

        const linkSpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
        link.dispatchEvent(linkSpace);
        expect(linkSpace.defaultPrevented).toBe(false);
        expect(resumePlayback).not.toHaveBeenCalled();

        const bodySpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
        document.body.dispatchEvent(bodySpace);
        expect(bodySpace.defaultPrevented).toBe(true);
        expect(resumePlayback).toHaveBeenCalledTimes(1);
    });

    it('routes KeyH and KeyP according to characterKeyShortcutMode and yields to customShortcutLetter', () => {
        const cycleChrome = vi.fn();

        act(() => {
            root.render(React.createElement(Harness, {
                cyclePlayerChromeVisibilityMode: cycleChrome,
                pausePlayback: vi.fn(),
                resumePlayback: vi.fn().mockResolvedValue(undefined),
            }));
        });

        // enabled: bare H and P work
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, cancelable: true }));
        expect(cycleChrome).toHaveBeenCalledTimes(1);

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true, cancelable: true }));
        expect(useAppViewStore.getState().isPanelOpen).toBe(true);

        // require-modifier: bare H/P ignored, Alt+H / Alt+P work
        useInteractionSettingsStore.setState({ characterKeyShortcutMode: 'require-modifier' });
        useAppViewStore.setState({ isPanelOpen: false });

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true, cancelable: true }));
        expect(cycleChrome).toHaveBeenCalledTimes(1);
        expect(useAppViewStore.getState().isPanelOpen).toBe(false);

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '˙', code: 'KeyH', altKey: true, bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'π', code: 'KeyP', altKey: true, bubbles: true, cancelable: true }));
        expect(cycleChrome).toHaveBeenCalledTimes(2);
        expect(useAppViewStore.getState().isPanelOpen).toBe(true);

        // customShortcutLetter yields Alt+H when user bound Alt+H to a custom command
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'require-modifier',
            customShortcutLetter: 'h',
            customShortcutCommandId: 'playback-mute',
        });
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', altKey: true, bubbles: true, cancelable: true }));
        expect(cycleChrome).toHaveBeenCalledTimes(2);

        // disabled: neither bare nor Alt works
        useInteractionSettingsStore.setState({
            characterKeyShortcutMode: 'disabled',
            customShortcutLetter: null,
            customShortcutCommandId: null,
        });
        useAppViewStore.setState({ isPanelOpen: false });
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', altKey: true, bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', altKey: true, bubbles: true, cancelable: true }));
        expect(cycleChrome).toHaveBeenCalledTimes(2);
        expect(useAppViewStore.getState().isPanelOpen).toBe(false);
    });
});
