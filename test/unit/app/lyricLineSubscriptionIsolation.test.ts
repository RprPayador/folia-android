// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import DevDebugOverlayHost from '../../../src/components/app/overlays/DevDebugOverlayHost';

// test/unit/app/lyricLineSubscriptionIsolation.test.ts
// Regression tests for isolating lyric line subscriptions out of root App:
// ensures advancing currentLineIndex does not re-render unrelated app/overlay shells
// while DevDebugOverlayHost still reflects live line indices when visible.

vi.mock('../../../src/components/DevDebugOverlay', () => ({
    default: ({ snapshot }: { snapshot: { currentLineIndex?: number } }) =>
        React.createElement(
            'div',
            { 'data-testid': 'mock-dev-debug-overlay' },
            String(snapshot.currentLineIndex ?? -1),
        ),
}));

describe('lyric line subscription isolation', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        usePlaybackStore.setState({ currentLineIndex: 0 });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it('keeps root App.tsx free of top-level currentLineIndex and useVisualizerRendererModel calls', () => {
        const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
        expect(appSource).not.toMatch(/usePlaybackStore\s*\(\s*s\s*=>\s*s\.currentLineIndex\s*\)/);
        expect(appSource).not.toMatch(/\buseVisualizerRendererModel\s*\(/);
        expect(appSource).toContain('<VisualizerHost');
        expect(appSource).toContain('handleOpenLattice');
        expect(appSource).toContain('handleOpenThemePark');
        expect(appSource).toContain('handleOpenAiSettings');
    });

    it('advancing currentLineIndex updates DevDebugOverlayHost without re-rendering sibling shell', () => {
        const siblingRenderCount = vi.fn();
        const SiblingOverlayShell = React.memo(function SiblingOverlayShell() {
            siblingRenderCount();
            return React.createElement('div', { 'data-testid': 'sibling-shell' }, 'overlay');
        });

        const hostProps = {
            shortcutLabel: 'Ctrl+Shift+D',
            currentSong: null,
            playerState: {
                isPlaying: true,
                currentTime: 10,
                duration: 180,
                volume: 1,
                playMode: 'sequence',
                isLoading: false,
                isMuted: false,
            } as unknown as React.ComponentProps<typeof DevDebugOverlayHost>['playerState'],
            lyrics: null,
            audioSrc: null,
            coverUrl: null,
            nowPlayingDebug: {
                audioSource: 'none',
                streamQuality: null,
                playbackError: null,
                queueLength: 1,
                queueIndex: 0,
            } as unknown as React.ComponentProps<typeof DevDebugOverlayHost>['nowPlayingDebug'],
            themeMode: 'auto' as React.ComponentProps<typeof DevDebugOverlayHost>['themeMode'],
            activeDualTheme: {
                day: { id: 'day', name: 'Day', colors: ['#fff', '#eee', '#ddd'] },
                night: { id: 'night', name: 'Night', colors: ['#000', '#111', '#222'] },
            } as unknown as React.ComponentProps<typeof DevDebugOverlayHost>['activeDualTheme'],
            currentTime: motionValue(10),
            lyricCurrentTime: motionValue(10),
            isDaylight: false,
            onClose: vi.fn(),
        };

        act(() => {
            root.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(SiblingOverlayShell),
                    React.createElement(DevDebugOverlayHost, hostProps),
                ),
            );
        });

        expect(siblingRenderCount).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[data-testid="mock-dev-debug-overlay"]')?.textContent).toBe('0');

        for (let line = 1; line <= 5; line += 1) {
            act(() => {
                usePlaybackStore.getState().setCurrentLineIndex(line);
            });
        }

        // Sibling shell (representing App + AndroidPlayerOverlay) must not re-render on lyric line transitions.
        expect(siblingRenderCount).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[data-testid="mock-dev-debug-overlay"]')?.textContent).toBe('5');
    });
});
