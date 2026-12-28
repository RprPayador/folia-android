// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricData, SongResult } from '@/types';
import type { GenerateAIThemeOptions, GenerateAIThemeResult } from '@/hooks/useThemeController';
import {
    recordAndroidNetworkState,
    resetAndroidNetworkStateForTests,
} from '@/services/androidNetworkState';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSongThemeAutoGeneration } from '@/hooks/useSongThemeAutoGeneration';

// test/unit/theme/useSongThemeAutoGeneration.test.ts
// Verifies Android metered/data-saver network policy gating and unmetered recovery in useSongThemeAutoGeneration.

const mockGetCachedThemeStateForSong = vi.hoisted(() => vi.fn(async () => ({ kind: 'none' as const })));

vi.mock('@/services/themeCache', () => ({
    getCachedThemeStateForSong: mockGetCachedThemeStateForSong,
}));

const testSong = {
    id: 4041,
    name: 'Network Policy Track',
} as SongResult;

const testLyrics = {
    lines: [{ fullText: 'sample lyric line' }],
} as LyricData;

type GenerateAIThemeFn = (
    lyrics: LyricData | null,
    currentSong: SongResult | null,
    options?: GenerateAIThemeOptions,
) => Promise<GenerateAIThemeResult>;

type HarnessProps = {
    enabled?: boolean;
    isLyricsLoading?: boolean;
    generateAITheme: GenerateAIThemeFn;
};

const Harness: React.FC<HarnessProps> = ({
    enabled = true,
    isLyricsLoading = false,
    generateAITheme,
}) => {
    useSongThemeAutoGeneration({
        enabled,
        isLyricsLoading,
        themeGenerationSource: 'ai',
        generateAITheme,
    });
    return null;
};

describe('useSongThemeAutoGeneration network policy gating', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        vi.useFakeTimers();
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        resetAndroidNetworkStateForTests();
        mockGetCachedThemeStateForSong.mockReset();
        mockGetCachedThemeStateForSong.mockResolvedValue({ kind: 'none' });
        usePlaybackStore.setState({
            currentSong: testSong,
            lyrics: testLyrics,
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        if (root) {
            act(() => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        usePlaybackStore.setState({
            currentSong: null,
            lyrics: null,
        });
        resetAndroidNetworkStateForTests();
        vi.useRealTimers();
    });

    it('skips automatic AI theme generation on metered and data-saver networks and auto-recovers on unmetered Wi-Fi', async () => {
        const generateAITheme = vi.fn<GenerateAIThemeFn>(async () => ({ status: 'generated', applied: true }));

        // 1. Start on metered cellular -> must not trigger auto AI theme generation.
        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'cellular',
            metered: true,
            dataSaver: false,
            reason: 'initial',
        });

        await act(async () => {
            root!.render(React.createElement(Harness, { generateAITheme }));
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });
        expect(generateAITheme).not.toHaveBeenCalled();

        // 2. Switch to Data Saver on Wi-Fi -> still blocked.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: false,
                dataSaver: true,
                reason: 'data-saver-broadcast',
            });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });
        expect(generateAITheme).not.toHaveBeenCalled();

        // 3. Switch back to unmetered Wi-Fi with Data Saver off -> must automatically trigger
        //    because skipped attempts did not pollute attemptedSongKeysRef.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 3,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: false,
                dataSaver: false,
                reason: 'data-saver-broadcast',
            });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(700);
        });
        expect(generateAITheme).toHaveBeenCalledTimes(1);
        expect(generateAITheme).toHaveBeenCalledWith(
            testLyrics,
            testSong,
            expect.objectContaining({ source: 'auto' }),
        );
    });

    it('does not pollute attemptedSongKeysRef if network turns metered during async cache lookup', async () => {
        let resolveCache!: (value: { kind: 'none' }) => void;
        mockGetCachedThemeStateForSong.mockImplementationOnce(
            () => new Promise(resolve => { resolveCache = resolve; }),
        );
        const generateAITheme = vi.fn<GenerateAIThemeFn>(async () => ({ status: 'generated', applied: true }));

        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'wifi',
            metered: false,
            dataSaver: false,
            reason: 'initial',
        });

        await act(async () => {
            root!.render(React.createElement(Harness, { generateAITheme }));
        });

        // Fire the 650ms debounce so getCachedThemeStateForSong is in-flight.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(650);
        });
        expect(mockGetCachedThemeStateForSong).toHaveBeenCalledTimes(1);

        // Before cache lookup resolves, switch to Data Saver.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: false,
                dataSaver: true,
                reason: 'data-saver-broadcast',
            });
            resolveCache({ kind: 'none' });
        });
        expect(generateAITheme).not.toHaveBeenCalled();

        // When Data Saver turns off, the same song must still be eligible and generate cleanly.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 3,
                connected: true,
                validated: true,
                transport: 'wifi',
                metered: false,
                dataSaver: false,
                reason: 'data-saver-broadcast',
            });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(700);
        });
        expect(generateAITheme).toHaveBeenCalledTimes(1);
    });
});
