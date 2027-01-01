// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RemoteExportTab from '@/components/remote/RemoteExportTab';
import type { RemoteExportChoices } from '@/components/remote/useRemoteExportChoices';
import { idleVideoExportState, VIDEO_EXPORT_PRESETS, type VideoExportState } from '@/types/videoExport';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const labels: Record<string, string> = {
        'remote.preparing': 'Preparing',
        'remote.startingSoon': 'Starting',
        'remote.recording': 'Recording',
        'remote.rendering': 'Rendering',
        'remote.saving': 'Saving...',
        'remote.saved': 'Saved',
        'remote.error': 'Error',
        'remote.landscape': 'Landscape',
        'remote.portrait': 'Portrait',
        'remote.stopAndSave': 'Stop & save',
        'remote.cancel': 'Cancel',
        'remote.rowRange': 'Range',
        'remote.rowSize': 'Size',
        'remote.rowBackground': 'Background',
        'remote.exportFullSong': 'Full song',
        'remote.exportFromHere': 'From here',
        'remote.startRecording': 'Start recording',
        'remote.startRendering': 'Start rendering',
        'remote.exportOpaque': 'Opaque',
        'remote.exportTransparent': 'Transparent',
        'remote.opaqueNote': 'With sound',
    };
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => labels[key] ?? key,
            i18n: { language: 'en' },
        }),
    };
});

vi.mock('@/hooks/useVideoExportFfmpegStatus', () => ({
    useVideoExportFfmpegStatus: () => ({
        status: {
            available: false,
            source: null,
            path: null,
            version: null,
            formats: [],
            manualPath: null,
            manualProblem: null,
            checked: [],
        },
        loading: false,
        refresh: vi.fn(),
    }),
}));

// test/unit/remote/remoteExportLiveStatus.test.ts
// Verifies RemoteExportTab keeps countdown/progress visual-only while announcing discrete export phases once.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const createChoices = (): RemoteExportChoices => ({
    presets: VIDEO_EXPORT_PRESETS,
    selectedPreset: VIDEO_EXPORT_PRESETS[1],
    selectPreset: vi.fn(),
    saveCustomSize: vi.fn(),
    startMode: 'from-start',
    setStartMode: vi.fn(),
    background: 'opaque',
    setBackground: vi.fn(),
    alphaFormat: 'prores',
    setAlphaFormat: vi.fn(),
});

const makeExportState = (overrides: Partial<VideoExportState> = {}): VideoExportState => ({
    ...idleVideoExportState(),
    ...overrides,
});

describe('RemoteExportTab LiveStatus', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    const renderTab = (exportState: VideoExportState) => {
        act(() => {
            root.render(
                React.createElement(RemoteExportTab, {
                    exportState,
                    choices: createChoices(),
                    startDisabled: false,
                    onOpenSize: vi.fn(),
                }),
            );
        });
    };

    it('keeps a permanently mounted LiveStatus, removes aria-live from .remote-sheet__status, and announces each phase once', () => {
        renderTab(makeExportState({ status: 'idle' }));

        const liveRegion = container.querySelector('[data-testid="remote-export-live-status"]');
        expect(liveRegion).not.toBeNull();
        expect(liveRegion?.getAttribute('role')).toBe('status');
        expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
        expect(liveRegion?.className).toContain('sr-only');
        expect(liveRegion?.textContent).toBe('');

        // preparing
        renderTab(makeExportState({ status: 'preparing' }));
        expect(container.querySelector('[data-testid="remote-export-live-status"]')).toBe(liveRegion);
        const statusBox = container.querySelector('.remote-sheet__status');
        expect(statusBox).not.toBeNull();
        expect(statusBox?.getAttribute('aria-live')).toBeNull();
        expect(liveRegion?.textContent).toBe('Preparing');

        // countdown: 3 -> 2 -> 1 updates visual hero without mutating LiveStatus child node
        renderTab(makeExportState({ status: 'countdown', countdown: 3 }));
        expect(container.querySelector('.remote-sheet__hero')?.textContent).toContain('3');
        expect(liveRegion?.textContent).toBe('Starting');
        const countdownChild = liveRegion?.firstElementChild;
        expect(countdownChild).not.toBeNull();

        renderTab(makeExportState({ status: 'countdown', countdown: 2 }));
        expect(container.querySelector('.remote-sheet__hero')?.textContent).toContain('2');
        expect(liveRegion?.textContent).toBe('Starting');
        expect(liveRegion?.firstElementChild).toBe(countdownChild);

        renderTab(makeExportState({ status: 'countdown', countdown: 1 }));
        expect(container.querySelector('.remote-sheet__hero')?.textContent).toContain('1');
        expect(liveRegion?.textContent).toBe('Starting');
        expect(liveRegion?.firstElementChild).toBe(countdownChild);

        // recording: progress increments update visual hero without mutating LiveStatus child node
        renderTab(makeExportState({ status: 'recording', kind: 'window', progress: 0.1 }));
        expect(container.querySelector('.remote-sheet__hero')?.textContent).toContain('10%');
        expect(liveRegion?.textContent).toBe('Recording');
        const recordingChild = liveRegion?.firstElementChild;
        expect(recordingChild).not.toBeNull();
        expect(recordingChild).not.toBe(countdownChild);

        for (const progress of [0.25, 0.5, 0.75, 0.99]) {
            renderTab(makeExportState({ status: 'recording', kind: 'window', progress }));
            expect(container.querySelector('.remote-sheet__hero')?.textContent).toContain(`${Math.round(progress * 100)}%`);
            expect(liveRegion?.textContent).toBe('Recording');
            expect(liveRegion?.firstElementChild).toBe(recordingChild);
        }

        // finalizing
        renderTab(makeExportState({ status: 'finalizing' }));
        expect(liveRegion?.textContent).toBe('Saving...');

        // done (returns to non-busy layout while keeping the exact same LiveStatus node mounted)
        renderTab(makeExportState({ status: 'done' }));
        expect(container.querySelector('[data-testid="remote-export-live-status"]')).toBe(liveRegion);
        expect(liveRegion?.textContent).toBe('Saved');
    });

    it('announces rendering for alpha exports and delegates error announcements to the visible role="alert" node', () => {
        renderTab(makeExportState({ status: 'idle', kind: 'alpha' }));
        const liveRegion = container.querySelector('[data-testid="remote-export-live-status"]');
        expect(liveRegion?.textContent).toBe('');

        renderTab(makeExportState({ status: 'recording', kind: 'alpha', progress: 0.2 }));
        expect(liveRegion?.textContent).toBe('Rendering');
        const renderingChild = liveRegion?.firstElementChild;

        renderTab(makeExportState({ status: 'recording', kind: 'alpha', progress: 0.6 }));
        expect(container.querySelector('.remote-sheet__hero')?.textContent).toContain('60%');
        expect(liveRegion?.firstElementChild).toBe(renderingChild);

        renderTab(makeExportState({ status: 'error', kind: 'alpha', error: 'ffmpeg exited with code 1' }));
        expect(liveRegion?.textContent).toBe('');
        const errorAlert = container.querySelector('[role="alert"]');
        expect(errorAlert).not.toBeNull();
        expect(errorAlert?.textContent).toContain('ffmpeg exited with code 1');
    });
});
