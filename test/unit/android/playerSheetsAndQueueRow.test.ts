// @vitest-environment jsdom
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import { getPlaybackSongKey } from '../../../src/utils/appPlaybackGuards';
import { AndroidPlayerBottomSheet } from '../../../src/components/android/player/AndroidPlayerBottomSheet';
import { AudioQualitySheet } from '../../../src/components/android/player/AudioQualitySheet';
import { LyricStyleSheet } from '../../../src/components/android/player/LyricStyleSheet';
import { QueueDrawerRow } from '../../../src/components/android/player/QueueDrawerRow';

// Verifies behavioral contracts for AndroidPlayerBottomSheet, LyricStyleSheet, AudioQualitySheet, and QueueDrawerRow.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeOnlineSong = (overrides: Partial<SongResult> = {}): SongResult => ({
    id: 'netease-42',
    name: 'Ocean Breeze',
    artists: [{ name: 'Harbor Band' }],
    album: { name: 'Coastline', coverUrl: 'https://example.com/cover.jpg' },
    durationMs: 185_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'netease-42' },
    ...overrides,
} as unknown as SongResult);

const makeLocalSong = (overrides: Partial<SongResult> = {}): SongResult => ({
    id: 'local-1',
    name: 'Local Demo',
    artists: [],
    album: { name: '' },
    durationMs: 0,
    sourceRef: { kind: 'local', mediaId: 'local-1' },
    ...overrides,
} as unknown as SongResult);

describe('Android player bottom sheets and QueueDrawerRow behavioral tests', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        await act(async () => {
            root.unmount();
        });
        container.remove();
    });

    describe('AndroidPlayerBottomSheet', () => {
        it('renders dialog semantics when open, invokes onClose from backdrop and close button, and adapts height for compact landscape', async () => {
            const onClose = vi.fn();
            const panelRef = createRef<HTMLDivElement>();

            await act(async () => {
                root.render(
                    React.createElement(AndroidPlayerBottomSheet, {
                        isOpen: false,
                        sheetKey: 'test-sheet',
                        testId: 'test-sheet-panel',
                        panelRef,
                        titleId: 'sheet-title',
                        title: 'Sheet Title',
                        closeLabel: 'Close sheet',
                        onClose,
                        isDaylight: false,
                        isCompactLandscape: false,
                        reduceMicroMotion: true,
                        children: React.createElement('div', null, 'Body'),
                    }),
                );
            });
            expect(container.querySelector('[data-testid="test-sheet-panel"]')).toBeNull();

            await act(async () => {
                root.render(
                    React.createElement(AndroidPlayerBottomSheet, {
                        isOpen: true,
                        sheetKey: 'test-sheet',
                        testId: 'test-sheet-panel',
                        panelRef,
                        titleId: 'sheet-title',
                        title: 'Sheet Title',
                        closeLabel: 'Close sheet',
                        onClose,
                        isDaylight: true,
                        isCompactLandscape: true,
                        reduceMicroMotion: true,
                        children: React.createElement('div', { 'data-testid': 'sheet-body' }, 'Body'),
                    }),
                );
            });

            const dialog = container.querySelector('[data-testid="test-sheet-panel"]') as HTMLDivElement;
            expect(dialog).not.toBeNull();
            expect(dialog.getAttribute('role')).toBe('dialog');
            expect(dialog.getAttribute('aria-modal')).toBe('true');
            expect(dialog.getAttribute('aria-labelledby')).toBe('sheet-title');
            expect(dialog.className).toContain('max-h-[min(88dvh,calc(100dvh-1rem))]');
            expect(panelRef.current).toBe(dialog);
            expect(container.querySelector('.android-surface-tokens')?.className).toContain('is-daylight');
            expect(container.querySelector('[data-testid="android-sheet-drag-handle"]')).not.toBeNull();

            const backdrop = container.querySelector('.android-sheet-backdrop') as HTMLButtonElement;
            const closeBtn = container.querySelector('button[aria-label="Close sheet"]') as HTMLButtonElement;
            await act(async () => {
                backdrop.click();
                closeBtn.click();
            });
            expect(onClose).toHaveBeenCalledTimes(2);
        });

        it('closes on Escape and restores focus to opener via built-in useDialogA11y without caller panelRef', async () => {
            const opener = document.createElement('button');
            opener.type = 'button';
            opener.textContent = 'Open sheet';
            document.body.appendChild(opener);
            opener.focus();

            const onClose = vi.fn();
            const renderSheet = async (isOpen: boolean) => {
                await act(async () => {
                    root.render(
                        React.createElement(AndroidPlayerBottomSheet, {
                            isOpen,
                            sheetKey: 'a11y-sheet',
                            testId: 'a11y-sheet-panel',
                            titleId: 'a11y-sheet-title',
                            title: 'A11y Sheet',
                            closeLabel: 'Close',
                            onClose,
                            isDaylight: false,
                            isCompactLandscape: false,
                            reduceMicroMotion: true,
                            children: React.createElement('button', { type: 'button' }, 'Inner action'),
                        }),
                    );
                });
            };

            await renderSheet(true);
            const dialog = container.querySelector('[data-testid="a11y-sheet-panel"]') as HTMLDivElement;
            expect(dialog).not.toBeNull();
            expect(dialog.contains(document.activeElement)).toBe(true);

            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(onClose).toHaveBeenCalledTimes(1);

            await renderSheet(false);
            expect(document.activeElement).toBe(opener);
            opener.remove();
        });
    });

    describe('LyricStyleSheet', () => {
        it('switches to landscape-dual layout with max-w-2xl when isCompactLandscape && hasThemeSection, and wires theme/split/style actions', async () => {
            const onClose = vi.fn();
            const onVisualizerModeChange = vi.fn();
            const onToggleClassicSplitFocusList = vi.fn();
            const onSelectThemeMode = vi.fn();
            const onGenerateTheme = vi.fn();
            const onOpenThemePark = vi.fn();
            const onOpenAiSettings = vi.fn();
            const song = makeOnlineSong();

            await act(async () => {
                root.render(
                    React.createElement(LyricStyleSheet, {
                        isOpen: true,
                        onClose,
                        isDaylight: false,
                        isCompactLandscape: true,
                        reduceMicroMotion: true,
                        canSplitLandscape: true,
                        visualizerMode: 'classic',
                        onVisualizerModeChange,
                        classicSplitFocusListEnabled: true,
                        onToggleClassicSplitFocusList,
                        currentSong: song,
                        bgMode: 'default',
                        hasAiTheme: false,
                        hasCustomTheme: false,
                        isGeneratingTheme: true,
                        onSelectThemeMode,
                        onGenerateTheme,
                        onOpenThemePark,
                        onOpenAiSettings,
                    }),
                );
            });

            const dialog = container.querySelector('[data-testid="android-lyric-style-sheet"]') as HTMLDivElement;
            const body = container.querySelector('[data-testid="android-lyric-style-body"]') as HTMLDivElement;
            expect(dialog.className).toContain('max-w-2xl');
            expect(body.getAttribute('data-layout')).toBe('landscape-dual');

            // Classic split focus switch is visible only when canSplitLandscape && visualizerMode === 'classic'.
            const splitSwitch = container.querySelector('[data-testid="android-classic-split-focus-toggle"]') as HTMLButtonElement;
            expect(splitSwitch).not.toBeNull();
            expect(splitSwitch.getAttribute('aria-checked')).toBe('true');
            await act(async () => {
                splitSwitch.click();
            });
            expect(onToggleClassicSplitFocusList).toHaveBeenCalledTimes(1);

            // Theme buttons disabled states: ai/custom disabled when flags false, generate disabled when isGeneratingTheme is true.
            const themeSection = container.querySelector('[data-testid="android-player-theme-section"]') as HTMLDivElement;
            const themeButtons = Array.from(themeSection.querySelectorAll('button.android-sheet-option')) as HTMLButtonElement[];
            expect(themeButtons[0].disabled).toBe(false);
            expect(themeButtons[1].disabled).toBe(true);
            expect(themeButtons[2].disabled).toBe(true);
            const generateBtn = container.querySelector('[data-testid="android-player-generate-theme-btn"]') as HTMLButtonElement;
            expect(generateBtn.disabled).toBe(true);

            // AI settings and theme park buttons close the sheet before invoking their navigation callbacks.
            const aiSettingsBtn = container.querySelector('[data-testid="android-player-ai-settings-btn"]') as HTMLButtonElement;
            const themeParkBtn = container.querySelector('[data-testid="android-player-theme-park-btn"]') as HTMLButtonElement;
            await act(async () => {
                aiSettingsBtn.click();
                themeParkBtn.click();
            });
            expect(onOpenAiSettings).toHaveBeenCalledTimes(1);
            expect(onOpenThemePark).toHaveBeenCalledTimes(1);
            expect(onClose).toHaveBeenCalledTimes(2);

            // Clicking a style option triggers onVisualizerModeChange and closes the sheet.
            const styleButtons = Array.from(body.querySelectorAll('button.android-sheet-option')).filter(
                btn => !themeSection.contains(btn),
            ) as HTMLButtonElement[];
            expect(styleButtons.length).toBeGreaterThan(1);
            await act(async () => {
                styleButtons[1].click();
            });
            expect(onVisualizerModeChange).toHaveBeenCalledTimes(1);
            expect(onClose).toHaveBeenCalledTimes(3);

            // Escape closes via useDialogA11y.
            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(onClose).toHaveBeenCalledTimes(4);
        });

        it('uses stacked layout without theme section and hides classic split toggle when visualizerMode is not classic', async () => {
            await act(async () => {
                root.render(
                    React.createElement(LyricStyleSheet, {
                        isOpen: true,
                        onClose: vi.fn(),
                        isDaylight: false,
                        isCompactLandscape: true,
                        reduceMicroMotion: true,
                        canSplitLandscape: true,
                        visualizerMode: 'immersive',
                        onVisualizerModeChange: vi.fn(),
                        classicSplitFocusListEnabled: false,
                        onToggleClassicSplitFocusList: vi.fn(),
                        currentSong: null,
                        bgMode: 'default',
                        hasAiTheme: false,
                        hasCustomTheme: false,
                        isGeneratingTheme: false,
                    }),
                );
            });

            const dialog = container.querySelector('[data-testid="android-lyric-style-sheet"]') as HTMLDivElement;
            const body = container.querySelector('[data-testid="android-lyric-style-body"]') as HTMLDivElement;
            expect(dialog.className).toContain('max-w-lg');
            expect(body.getAttribute('data-layout')).toBe('stacked');
            expect(container.querySelector('[data-testid="android-player-theme-section"]')).toBeNull();
            expect(container.querySelector('[data-testid="android-classic-split-focus-section"]')).toBeNull();
        });
    });

    describe('AudioQualitySheet', () => {
        it('renders provider quality options, highlights active quality, and commits selection with onClose', async () => {
            const onClose = vi.fn();
            const onAudioQualityChange = vi.fn();

            await act(async () => {
                root.render(
                    React.createElement(AudioQualitySheet, {
                        isOpen: true,
                        onClose,
                        isDaylight: false,
                        isCompactLandscape: false,
                        reduceMicroMotion: true,
                        currentSong: makeOnlineSong(),
                        audioQuality: 'lossless',
                        onAudioQualityChange,
                    }),
                );
            });

            const heading = container.querySelector('h3');
            expect(heading?.textContent).toContain('android.actions.quality');
            const optionsContainer = container.querySelector('[data-testid="android-quality-options"]') as HTMLDivElement;
            const buttons = Array.from(optionsContainer.querySelectorAll('button')) as HTMLButtonElement[];
            expect(buttons.length).toBeGreaterThan(0);

            const activeBtn = container.querySelector('[data-testid="android-quality-option-lossless"]') as HTMLButtonElement | null;
            expect(activeBtn?.getAttribute('aria-pressed')).toBe('true');

            const standardBtn = container.querySelector('[data-testid="android-quality-option-standard"]') as HTMLButtonElement | null;
            expect(standardBtn).not.toBeNull();
            await act(async () => {
                standardBtn?.click();
            });
            expect(onAudioQualityChange).toHaveBeenCalledWith('standard');
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it('shows non-online fallback hint when currentSong is a local track', async () => {
            await act(async () => {
                root.render(
                    React.createElement(AudioQualitySheet, {
                        isOpen: true,
                        onClose: vi.fn(),
                        isDaylight: false,
                        isCompactLandscape: false,
                        reduceMicroMotion: true,
                        currentSong: makeLocalSong(),
                        audioQuality: 'standard',
                        onAudioQualityChange: vi.fn(),
                    }),
                );
            });

            const optionsContainer = container.querySelector('[data-testid="android-quality-options"]') as HTMLDivElement;
            expect(optionsContainer.querySelectorAll('button').length).toBe(0);
            expect(optionsContainer.textContent).toContain('android.likes.nonOnlineShort');
        });
    });

    describe('QueueDrawerRow', () => {
        it('returns null for out-of-bounds index and renders active playing state, fallbacks, and selection callback', async () => {
            const onlineSong = makeOnlineSong();
            const localSong = makeLocalSong();
            const playQueue = [onlineSong, localSong];
            const onSelectSong = vi.fn();

            // Out-of-bounds index renders nothing.
            await act(async () => {
                root.render(
                    React.createElement(QueueDrawerRow, {
                        index: 5,
                        style: { height: 62 },
                        ariaAttributes: { 'aria-posinset': 6, 'aria-setsize': 2, role: 'listitem' },
                        playQueue,
                        currentSongKey: getPlaybackSongKey(onlineSong),
                        unknownArtistLabel: 'Unknown Artist',
                        onSelectSong,
                    }),
                );
            });
            expect(container.innerHTML).toBe('');

            // Active online song row displays aria-current, playing icon, cover image, and formatted duration.
            await act(async () => {
                root.render(
                    React.createElement(QueueDrawerRow, {
                        index: 0,
                        style: { height: 62 },
                        ariaAttributes: { 'aria-posinset': 1, 'aria-setsize': 2, role: 'listitem' },
                        playQueue,
                        currentSongKey: getPlaybackSongKey(onlineSong),
                        unknownArtistLabel: 'Unknown Artist',
                        onSelectSong,
                    }),
                );
            });
            const activeRow = container.querySelector('[data-testid="android-queue-row"]') as HTMLButtonElement;
            expect(activeRow.getAttribute('aria-current')).toBe('true');
            expect(activeRow.className).toContain('is-active');
            expect(container.querySelector('[data-testid="android-queue-playing-icon"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="android-queue-row-thumb"] img')).not.toBeNull();
            expect(container.querySelector('[data-testid="android-queue-row-duration"]')?.textContent).toBe('3:05');

            // Inactive local song without cover/artist/duration shows 1-based index, Music2 fallback, unknownArtistLabel, and hides duration.
            await act(async () => {
                root.render(
                    React.createElement(QueueDrawerRow, {
                        index: 1,
                        style: { height: 62 },
                        ariaAttributes: { 'aria-posinset': 2, 'aria-setsize': 2, role: 'listitem' },
                        playQueue,
                        currentSongKey: getPlaybackSongKey(onlineSong),
                        unknownArtistLabel: 'Unknown Artist',
                        onSelectSong,
                    }),
                );
            });
            const inactiveRow = container.querySelector('[data-testid="android-queue-row"]') as HTMLButtonElement;
            expect(inactiveRow.getAttribute('aria-current')).toBeNull();
            expect(container.querySelector('[data-testid="android-queue-playing-icon"]')).toBeNull();
            expect(container.querySelector('.android-queue-row-indicator')?.textContent).toBe('2');
            expect(container.querySelector('[data-testid="android-queue-row-thumb"] img')).toBeNull();
            expect(inactiveRow.textContent).toContain('Unknown Artist');
            expect(container.querySelector('[data-testid="android-queue-row-duration"]')).toBeNull();

            await act(async () => {
                inactiveRow.click();
            });
            expect(onSelectSong).toHaveBeenCalledWith(localSong);
        });
    });
});
