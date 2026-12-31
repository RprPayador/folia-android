// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import type { TFunction } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import type { AndroidDualLikeState } from '../../../src/components/android/androidLikeState';
import { AndroidScrubber } from '../../../src/components/android/player/AndroidScrubber';
import {
    buildPlayerLikeControlState,
    PlayerActionBar,
    PlayerDualLikeRow,
    PlayerTransportRow,
    PrimarySaveButton,
    type PlayerActionBarState,
    type PlayerLikeControlState,
    type PlayerTransportControlState,
} from '../../../src/components/android/player/PlayerControlPrimitives';

// Verifies behavioral contracts for PlayerControlPrimitives (dual-like state, transport, action bars) and AndroidScrubber.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({
            t: (key: string, opts?: Record<string, unknown>) => (
                opts && typeof opts.provider === 'string' ? `${key}:${opts.provider}` : key
            ),
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockT = ((key: string, opts?: Record<string, unknown>) => (
    opts && typeof opts.provider === 'string' ? `${key}:${opts.provider}` : key
)) as unknown as TFunction;

const makeSong = (overrides: Partial<SongResult> = {}): SongResult => ({
    id: 'song-1',
    name: 'Midnight Echo',
    artists: [{ name: 'Folia Artist' }],
    album: { name: 'Night Album' },
    durationMs: 240_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'song-1' },
    ...overrides,
} as unknown as SongResult);

const makeDualLikes = (
    cloudOverrides: Partial<AndroidDualLikeState['cloud']> = {},
    localOverrides: Partial<AndroidDualLikeState['local']> = {},
): AndroidDualLikeState => ({
    cloud: {
        liked: false,
        pending: false,
        disabled: false,
        disabledReason: null,
        providerId: 'netease',
        providerLabel: 'NetEase',
        ...cloudOverrides,
    },
    local: {
        liked: false,
        disabled: false,
        disabledReason: null,
        ...localOverrides,
    },
});

const makeLikeState = (overrides: Partial<PlayerLikeControlState> = {}): PlayerLikeControlState => ({
    cloudDisabled: false,
    cloudDisabledReason: null,
    cloudLiked: false,
    cloudLikeLabel: 'NetEase Like',
    cloudDisabledHint: '',
    cloudShortStatus: '',
    localDisabled: false,
    localLiked: false,
    localLikeLabel: 'android.likes.localFavorite',
    replaceCloudWithPlaylistAction: false,
    canAddCurrentToPlaylist: true,
    addToPlaylistLabel: 'android.actions.addToPlaylist',
    onCloudLikeClick: vi.fn(),
    onLocalLikeClick: vi.fn(),
    onAddCurrentToPlaylist: vi.fn(),
    ...overrides,
});

const makeTransportState = (overrides: Partial<PlayerTransportControlState> = {}): PlayerTransportControlState => ({
    loopMode: 'off',
    isPlaying: false,
    isQueueSheetOpen: false,
    onToggleLoop: vi.fn(),
    onPrevTrack: vi.fn(),
    onTogglePlay: vi.fn(),
    onNextTrack: vi.fn(),
    onOpenQueue: vi.fn(),
    ...overrides,
});

const makeActionBarState = (overrides: Partial<PlayerActionBarState> = {}): PlayerActionBarState => ({
    onOpenLattice: vi.fn(),
    canSplitLandscape: false,
    isSplitLandscape: false,
    onToggleStageStyle: vi.fn(),
    isStylePickerOpen: false,
    onOpenStylePicker: vi.fn(),
    isQualityPickerOpen: false,
    onOpenQualityPicker: vi.fn(),
    keepScreenOn: false,
    onToggleKeepScreenOn: vi.fn(),
    ...overrides,
});

const setRangeValue = (input: HTMLInputElement, value: string): void => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
};

const createPointerEvent = (type: string, pointerId: number): Event => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'pointerId', { value: pointerId, configurable: true });
    return event;
};

describe('PlayerControlPrimitives and AndroidScrubber behavioral tests', () => {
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

    describe('buildPlayerLikeControlState', () => {
        it('maps all cloud disabledReason branches to expected hints and short status labels', () => {
            const onToggleLike = vi.fn();
            const onAdd = vi.fn();
            const song = makeSong();

            const signedOut = buildPlayerLikeControlState({
                currentSong: song,
                dualLikes: makeDualLikes({ disabled: true, disabledReason: 'signed-out', providerLabel: 'Spotify' }),
                isLiked: false,
                isLocalLiked: false,
                onToggleLike,
                onAddCurrentToPlaylist: onAdd,
                t: mockT,
            });
            expect(signedOut.cloudLikeLabel).toBe('android.likes.cloudLike:Spotify');
            expect(signedOut.cloudDisabledHint).toBe('android.likes.cloudRequiresSignIn:Spotify');
            expect(signedOut.cloudShortStatus).toBe('android.likes.signedOutShort');
            expect(signedOut.replaceCloudWithPlaylistAction).toBe(false);

            const nonOnline = buildPlayerLikeControlState({
                currentSong: song,
                dualLikes: makeDualLikes({ disabled: true, disabledReason: 'non-online', providerLabel: null }),
                isLiked: false,
                isLocalLiked: false,
                onToggleLike,
                onAddCurrentToPlaylist: onAdd,
                t: mockT,
            });
            expect(nonOnline.cloudLikeLabel).toBe('android.likes.cloudLikeGeneric');
            expect(nonOnline.cloudDisabledHint).toBe('android.likes.cloudRequiresOnline');
            expect(nonOnline.cloudShortStatus).toBe('android.likes.nonOnlineShort');
            expect(nonOnline.replaceCloudWithPlaylistAction).toBe(true);

            const unsupported = buildPlayerLikeControlState({
                currentSong: song,
                dualLikes: makeDualLikes({ disabled: true, disabledReason: 'unsupported' }),
                isLiked: false,
                isLocalLiked: false,
                onToggleLike,
                onAddCurrentToPlaylist: onAdd,
                t: mockT,
            });
            expect(unsupported.cloudDisabledHint).toBe('android.likes.cloudUnsupported');
            expect(unsupported.cloudShortStatus).toBe('');
            expect(unsupported.replaceCloudWithPlaylistAction).toBe(true);

            const stage = buildPlayerLikeControlState({
                currentSong: song,
                dualLikes: makeDualLikes({ disabled: true, disabledReason: 'stage' }),
                isLiked: false,
                isLocalLiked: false,
                onToggleLike,
                onAddCurrentToPlaylist: onAdd,
                t: mockT,
            });
            expect(stage.cloudDisabledHint).toBe('status.stageLikeUnavailable');
            expect(stage.cloudShortStatus).toBe('');

            const noSong = buildPlayerLikeControlState({
                currentSong: null,
                dualLikes: makeDualLikes({ disabled: true, disabledReason: 'no-song' }),
                isLiked: false,
                isLocalLiked: false,
                onToggleLike,
                onAddCurrentToPlaylist: onAdd,
                t: mockT,
            });
            expect(noSong.cloudDisabledHint).toBe('');
            expect(noSong.canAddCurrentToPlaylist).toBe(false);
        });

        it('falls back to legacy isLiked / onToggleLike when dual callbacks are omitted, and prefers dual state when provided', () => {
            const onToggleLike = vi.fn();
            const onToggleCloudLike = vi.fn();
            const onToggleLocalLike = vi.fn();
            const song = makeSong();

            const legacyEnabled = buildPlayerLikeControlState({
                currentSong: song,
                dualLikes: makeDualLikes({ liked: false, disabled: false }, { liked: false }),
                isLiked: true,
                isLocalLiked: true,
                onToggleLike,
                onAddCurrentToPlaylist: vi.fn(),
                t: mockT,
            });
            expect(legacyEnabled.cloudLiked).toBe(true);
            expect(legacyEnabled.localLiked).toBe(true);
            expect(legacyEnabled.onCloudLikeClick).toBe(onToggleLike);
            expect(legacyEnabled.onLocalLikeClick).toBe(onToggleLike);

            const legacyDisabled = buildPlayerLikeControlState({
                currentSong: song,
                dualLikes: makeDualLikes({ liked: false, disabled: true, disabledReason: 'signed-out' }),
                isLiked: true,
                isLocalLiked: false,
                onToggleLike,
                onAddCurrentToPlaylist: vi.fn(),
                t: mockT,
            });
            expect(legacyDisabled.cloudLiked).toBe(false);

            const dualProvided = buildPlayerLikeControlState({
                currentSong: song,
                dualLikes: makeDualLikes({ liked: false, disabled: false }, { liked: true }),
                isLiked: true,
                isLocalLiked: false,
                onToggleLike,
                onToggleCloudLike,
                onToggleLocalLike,
                onAddCurrentToPlaylist: vi.fn(),
                t: mockT,
            });
            expect(dualProvided.cloudLiked).toBe(false);
            expect(dualProvided.localLiked).toBe(true);
            expect(dualProvided.onCloudLikeClick).toBe(onToggleCloudLike);
            expect(dualProvided.onLocalLikeClick).toBe(onToggleLocalLike);
        });
    });

    describe('PrimarySaveButton and PlayerDualLikeRow', () => {
        it('switches PrimarySaveButton between CloudLikeButton, AddToPlaylistButton, and null', async () => {
            const onCloud = vi.fn();
            const onAdd = vi.fn();

            await act(async () => {
                root.render(
                    React.createElement(PrimarySaveButton, {
                        isActiveSurface: true,
                        layout: 'full-width',
                        likeState: makeLikeState({ onCloudLikeClick: onCloud, cloudLiked: true }),
                    }),
                );
            });
            const cloudBtn = container.querySelector('[data-testid="android-cloud-like-btn"]') as HTMLButtonElement | null;
            expect(cloudBtn).not.toBeNull();
            expect(cloudBtn?.getAttribute('aria-pressed')).toBe('true');
            await act(async () => {
                cloudBtn?.click();
            });
            expect(onCloud).toHaveBeenCalledTimes(1);

            await act(async () => {
                root.render(
                    React.createElement(PrimarySaveButton, {
                        isActiveSurface: true,
                        layout: 'full-width',
                        likeState: makeLikeState({
                            replaceCloudWithPlaylistAction: true,
                            canAddCurrentToPlaylist: true,
                            onAddCurrentToPlaylist: onAdd,
                        }),
                    }),
                );
            });
            const addBtn = container.querySelector('[data-testid="android-add-to-playlist-btn"]') as HTMLButtonElement | null;
            expect(addBtn).not.toBeNull();
            expect(container.querySelector('[data-testid="android-cloud-like-btn"]')).toBeNull();
            await act(async () => {
                addBtn?.click();
            });
            expect(onAdd).toHaveBeenCalledTimes(1);

            await act(async () => {
                root.render(
                    React.createElement(PrimarySaveButton, {
                        isActiveSurface: true,
                        layout: 'full-width',
                        likeState: makeLikeState({
                            replaceCloudWithPlaylistAction: true,
                            canAddCurrentToPlaylist: false,
                        }),
                    }),
                );
            });
            expect(container.innerHTML).toBe('');
        });

        it('renders centered compact pill layout for phone-portrait (dual and single button) and tablet with active like states', async () => {
            await act(async () => {
                root.render(
                    React.createElement(PlayerDualLikeRow, {
                        mode: 'phone-portrait',
                        isActiveSurface: true,
                        likeState: makeLikeState({ cloudLiked: true, localLiked: true }),
                    }),
                );
            });
            const rowDual = container.querySelector('[data-testid="android-dual-like-row"]');
            expect(rowDual?.className).toContain('flex');
            expect(rowDual?.className).toContain('flex-wrap');
            expect(rowDual?.className).toContain('justify-center');
            expect(rowDual?.className).not.toContain('grid-cols-2');
            expect(rowDual?.className).not.toContain('grid-cols-1');
            const dualButtons = Array.from(container.querySelectorAll('button'));
            expect(dualButtons.length).toBe(2);
            for (const btn of dualButtons) {
                expect(btn.className).toContain('rounded-full');
                expect(btn.className).toContain('min-h-[44px]');
                expect(btn.className).toContain('android-like-pill');
                expect(btn.classList.contains('w-full')).toBe(false);
            }
            const cloudBtn = container.querySelector('[data-testid="android-cloud-like-btn"]');
            const localBtn = container.querySelector('[data-testid="android-local-like-btn"]');
            expect(cloudBtn?.className).toContain('is-liked-cloud');
            expect(cloudBtn?.getAttribute('aria-pressed')).toBe('true');
            expect(localBtn?.className).toContain('is-liked-local');
            expect(localBtn?.getAttribute('aria-pressed')).toBe('true');

            await act(async () => {
                root.render(
                    React.createElement(PlayerDualLikeRow, {
                        mode: 'phone-portrait',
                        isActiveSurface: true,
                        likeState: makeLikeState({
                            replaceCloudWithPlaylistAction: true,
                            canAddCurrentToPlaylist: false,
                        }),
                    }),
                );
            });
            const rowSingle = container.querySelector('[data-testid="android-dual-like-row"]');
            expect(rowSingle?.className).toContain('flex');
            expect(rowSingle?.className).toContain('justify-center');
            expect(rowSingle?.className).not.toContain('grid-cols-1');
            const singleButtons = Array.from(container.querySelectorAll('button'));
            expect(singleButtons.length).toBe(1);
            expect(singleButtons[0].className).toContain('rounded-full');
            expect(singleButtons[0].classList.contains('w-full')).toBe(false);

            await act(async () => {
                root.render(
                    React.createElement(PlayerDualLikeRow, {
                        mode: 'tablet',
                        isActiveSurface: false,
                        likeState: makeLikeState(),
                    }),
                );
            });
            expect(container.querySelector('[data-testid="android-dual-like-row"]')).toBeNull();
            expect(container.firstElementChild?.className).toContain('flex-wrap');
            expect(container.firstElementChild?.className).toContain('justify-center');
        });
    });

    describe('PlayerTransportRow and PlayerActionBar', () => {
        it('wires all transport buttons and gates data-testid by isActiveSurface', async () => {
            const transport = makeTransportState({ loopMode: 'one', isPlaying: true, isQueueSheetOpen: true });

            await act(async () => {
                root.render(
                    React.createElement(PlayerTransportRow, {
                        mode: 'tablet',
                        isActiveSurface: true,
                        transport,
                    }),
                );
            });

            const buttons = Array.from(container.querySelectorAll('button'));
            expect(buttons.length).toBe(5);
            expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
            expect(buttons[2].getAttribute('data-testid')).toBe('android-player-toggle-play');
            expect(buttons[2].getAttribute('aria-label')).toBe('player.pause');
            expect(buttons[4].getAttribute('data-testid')).toBe('android-queue-btn');
            expect(buttons[4].getAttribute('aria-expanded')).toBe('true');

            await act(async () => {
                buttons.forEach(btn => btn.click());
            });
            expect(transport.onToggleLoop).toHaveBeenCalledTimes(1);
            expect(transport.onPrevTrack).toHaveBeenCalledTimes(1);
            expect(transport.onTogglePlay).toHaveBeenCalledTimes(1);
            expect(transport.onNextTrack).toHaveBeenCalledTimes(1);
            expect(transport.onOpenQueue).toHaveBeenCalledTimes(1);

            await act(async () => {
                root.render(
                    React.createElement(PlayerTransportRow, {
                        mode: 'phone-landscape',
                        isActiveSurface: false,
                        transport: makeTransportState({ isPlaying: false }),
                    }),
                );
            });
            expect(container.querySelector('[data-testid="android-player-toggle-play"]')).toBeNull();
            expect(container.querySelector('[data-testid="android-queue-btn"]')).toBeNull();
        });

        it('renders phone-portrait, phone-landscape, and tablet PlayerActionBar variants with conditional actions', async () => {
            const actions = makeActionBarState({
                canSplitLandscape: true,
                isSplitLandscape: false,
                keepScreenOn: true,
                isStylePickerOpen: true,
                isQualityPickerOpen: false,
            });

            await act(async () => {
                root.render(
                    React.createElement(PlayerActionBar, {
                        mode: 'phone-portrait',
                        isActiveSurface: true,
                        likeState: makeLikeState(),
                        actions,
                    }),
                );
            });
            expect(container.querySelector('[data-testid="android-player-lattice-btn"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="android-stage-mode-toggle"]')).toBeNull();
            expect(container.querySelector('[data-testid="android-keep-screen-on-btn"]')?.getAttribute('aria-pressed')).toBe('true');

            await act(async () => {
                root.render(
                    React.createElement(PlayerActionBar, {
                        mode: 'phone-landscape',
                        isActiveSurface: true,
                        likeState: makeLikeState({ cloudShortStatus: 'android.likes.signedOutShort' }),
                        actions,
                    }),
                );
            });
            // Landscape strip embeds PrimarySaveButton + LocalLikeButton alongside utility pills.
            expect(container.querySelector('[data-testid="android-cloud-like-btn"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="android-local-like-btn"]')).not.toBeNull();

            await act(async () => {
                root.render(
                    React.createElement(PlayerActionBar, {
                        mode: 'tablet',
                        isActiveSurface: true,
                        likeState: makeLikeState(),
                        actions,
                    }),
                );
            });
            const stageToggle = container.querySelector('[data-testid="android-stage-mode-toggle"]') as HTMLButtonElement | null;
            expect(stageToggle).not.toBeNull();
            expect(stageToggle?.getAttribute('aria-label')).toBe('android.actions.splitStage');

            await act(async () => {
                stageToggle?.click();
                (container.querySelector('[data-testid="android-lyric-style-btn"]') as HTMLButtonElement | null)?.click();
                (container.querySelector('[data-testid="android-quality-btn"]') as HTMLButtonElement | null)?.click();
                (container.querySelector('[data-testid="android-keep-screen-on-btn"]') as HTMLButtonElement | null)?.click();
            });
            expect(actions.onToggleStageStyle).toHaveBeenCalledTimes(1);
            expect(actions.onOpenStylePicker).toHaveBeenCalledTimes(1);
            expect(actions.onOpenQualityPicker).toHaveBeenCalledTimes(1);
            expect(actions.onToggleKeepScreenOn).toHaveBeenCalledTimes(1);
        });

        it('renders portrait CloudLikeButton as a compact truncating pill with inline cloudShortStatus and clean single line otherwise', async () => {
            await act(async () => {
                root.render(
                    React.createElement(PlayerDualLikeRow, {
                        mode: 'phone-portrait',
                        isActiveSurface: true,
                        likeState: makeLikeState({
                            cloudDisabled: true,
                            cloudDisabledReason: 'signed-out',
                            cloudLikeLabel: 'NetEase Heart',
                            cloudDisabledHint: 'Sign in required',
                            cloudShortStatus: 'Signed out',
                        }),
                    }),
                );
            });

            const statusPillBtn = container.querySelector('[data-testid="android-cloud-like-btn"]') as HTMLButtonElement | null;
            expect(statusPillBtn).not.toBeNull();
            expect(statusPillBtn?.className).toContain('min-h-[44px]');
            expect(statusPillBtn?.className).toContain('rounded-full');
            expect(statusPillBtn?.className).toContain('max-w-full');
            expect(statusPillBtn?.className).toContain('is-disabled');
            expect(statusPillBtn?.classList.contains('w-full')).toBe(false);
            expect(statusPillBtn?.getAttribute('data-disabled-reason')).toBe('signed-out');
            expect(statusPillBtn?.getAttribute('aria-label')).toBe('NetEase Heart · Sign in required');
            expect(statusPillBtn?.getAttribute('title')).toBe('Sign in required');
            expect(statusPillBtn?.querySelector('.flex-col')).toBeNull();
            expect(statusPillBtn?.textContent).toContain('NetEase Heart');
            expect(statusPillBtn?.textContent).toContain('· Signed out');

            // Without cloudShortStatus, pill button stays clean single-line centered without middle dot.
            await act(async () => {
                root.render(
                    React.createElement(PlayerDualLikeRow, {
                        mode: 'phone-portrait',
                        isActiveSurface: true,
                        likeState: makeLikeState({
                            cloudLikeLabel: 'NetEase Heart',
                            cloudShortStatus: '',
                        }),
                    }),
                );
            });

            const singleLineBtn = container.querySelector('[data-testid="android-cloud-like-btn"]') as HTMLButtonElement | null;
            expect(singleLineBtn?.className).toContain('rounded-full');
            expect(singleLineBtn?.classList.contains('w-full')).toBe(false);
            expect(singleLineBtn?.querySelector('.flex-col')).toBeNull();
            expect(singleLineBtn?.textContent).toContain('NetEase Heart');
            expect(singleLineBtn?.textContent).not.toContain('·');
        });

        it('toggles has-overflow-left and has-overflow-right on phone-landscape action strip across scroll and ResizeObserver updates', async () => {
            let resizeCallback: ResizeObserverCallback | null = null;
            const disconnect = vi.fn();
            class TrackingResizeObserver {
                constructor(cb: ResizeObserverCallback) {
                    resizeCallback = cb;
                }
                observe() {}
                unobserve() {}
                disconnect() {
                    disconnect();
                }
            }
            vi.stubGlobal('ResizeObserver', TrackingResizeObserver);

            await act(async () => {
                root.render(
                    React.createElement(PlayerActionBar, {
                        mode: 'phone-landscape',
                        isActiveSurface: true,
                        likeState: makeLikeState(),
                        actions: makeActionBarState(),
                    }),
                );
            });

            const strip = container.querySelector('.android-landscape-actions-strip') as HTMLDivElement | null;
            expect(strip).not.toBeNull();
            // Initially no overflow (0 / 0 in jsdom) -> neither edge mask class is set.
            expect(strip?.classList.contains('has-overflow-left')).toBe(false);
            expect(strip?.classList.contains('has-overflow-right')).toBe(false);

            // Simulate horizontal overflow at scrollLeft = 0 via ResizeObserver.
            Object.defineProperty(strip, 'clientWidth', { value: 360, configurable: true });
            Object.defineProperty(strip, 'scrollWidth', { value: 500, configurable: true });
            Object.defineProperty(strip, 'scrollLeft', { value: 0, configurable: true, writable: true });

            await act(async () => {
                resizeCallback?.([], {} as ResizeObserver);
            });
            expect(strip?.classList.contains('has-overflow-left')).toBe(false);
            expect(strip?.classList.contains('has-overflow-right')).toBe(true);

            // Scroll to middle -> both left and right overflow masks active.
            await act(async () => {
                strip!.scrollLeft = 60;
                strip?.dispatchEvent(new Event('scroll'));
            });
            expect(strip?.classList.contains('has-overflow-left')).toBe(true);
            expect(strip?.classList.contains('has-overflow-right')).toBe(true);

            // Scroll to far right end -> right mask removed so last pill border is crisp.
            await act(async () => {
                strip!.scrollLeft = 140;
                strip?.dispatchEvent(new Event('scroll'));
            });
            expect(strip?.classList.contains('has-overflow-left')).toBe(true);
            expect(strip?.classList.contains('has-overflow-right')).toBe(false);

            // Switch to tablet mode -> observer disconnects cleanly.
            await act(async () => {
                root.render(
                    React.createElement(PlayerActionBar, {
                        mode: 'tablet',
                        isActiveSurface: true,
                        likeState: makeLikeState(),
                        actions: makeActionBarState(),
                    }),
                );
            });
            expect(disconnect).toHaveBeenCalledTimes(1);
        });
    });

    describe('AndroidScrubber', () => {
        it('throttles MotionValue clock updates to 4Hz (250ms) and formats active/total clocks', async () => {
            let nowMs = 1000;
            vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
            const currentTime = motionValue(12);
            const onSeek = vi.fn();

            await act(async () => {
                root.render(
                    React.createElement(AndroidScrubber, {
                        currentTime,
                        safeDuration: 200,
                        onSeek,
                        seekLabel: 'Seek',
                    }),
                );
            });

            const timeLabels = () => Array.from(container.querySelectorAll('.android-scrubber-time')).map(el => el.textContent);
            expect(timeLabels()).toEqual(['0:12', '3:20']);

            // Update within 250ms window after first sync should be throttled.
            nowMs = 1000;
            await act(async () => {
                currentTime.set(25);
            });
            expect(timeLabels()[0]).toBe('0:25');

            nowMs = 1100;
            await act(async () => {
                currentTime.set(30);
            });
            expect(timeLabels()[0]).toBe('0:25');

            // Update after >= 250ms should flush to displaySec.
            nowMs = 1260;
            await act(async () => {
                currentTime.set(45);
            });
            expect(timeLabels()[0]).toBe('0:45');
        });

        it('tracks pointer drag scrubbing, shows bubble, ignores mismatched pointerId, and commits on matching window pointerup', async () => {
            const currentTime = motionValue(20);
            const onSeek = vi.fn();

            await act(async () => {
                root.render(
                    React.createElement(AndroidScrubber, {
                        currentTime,
                        safeDuration: 180,
                        onSeek,
                        seekLabel: 'Seek',
                    }),
                );
            });

            const input = container.querySelector('input[type="range"]') as HTMLInputElement;
            const scrubberEl = container.querySelector('.android-scrubber') as HTMLDivElement;
            const bubble = container.querySelector('[data-testid="android-scrubber-bubble"]') as HTMLSpanElement;

            await act(async () => {
                input.dispatchEvent(createPointerEvent('pointerdown', 7));
            });
            await act(async () => {
                setRangeValue(input, '90');
            });

            expect(scrubberEl.getAttribute('data-scrubbing')).toBe('true');
            expect(bubble.getAttribute('data-visible')).toBe('true');
            expect(bubble.textContent).toBe('1:30');
            expect(onSeek).not.toHaveBeenCalled();

            // A different pointer releasing should NOT commit the active scrub.
            await act(async () => {
                window.dispatchEvent(createPointerEvent('pointerup', 99));
            });
            expect(onSeek).not.toHaveBeenCalled();
            expect(scrubberEl.getAttribute('data-scrubbing')).toBe('true');

            // Matching pointerId releasing commits the seek and resets scrubbing state.
            await act(async () => {
                window.dispatchEvent(createPointerEvent('pointerup', 7));
            });
            expect(onSeek).toHaveBeenCalledWith(90);
            expect(scrubberEl.getAttribute('data-scrubbing')).toBe('false');
            expect(bubble.getAttribute('data-visible')).toBe('false');
        });

        it('supports keyboard stepping (Arrow/Page/Home/End) with 150ms settle debounce and immediate keyup/blur flush', async () => {
            vi.useFakeTimers();
            const currentTime = motionValue(30);
            const onSeek = vi.fn();

            await act(async () => {
                root.render(
                    React.createElement(AndroidScrubber, {
                        currentTime,
                        safeDuration: 120,
                        onSeek,
                        seekLabel: 'Seek',
                    }),
                );
            });

            const input = container.querySelector('input[type="range"]') as HTMLInputElement;

            // ArrowRight (+5) then PageUp (+15) => 50s, settled via 150ms timer.
            await act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true }));
            });
            expect(onSeek).not.toHaveBeenCalled();

            await act(async () => {
                vi.advanceTimersByTime(150);
            });
            expect(onSeek).toHaveBeenCalledWith(50);

            // End jumps to safeDuration and flushes immediately on keyup.
            onSeek.mockClear();
            await act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
                input.dispatchEvent(new KeyboardEvent('keyup', { key: 'End', bubbles: true }));
            });
            expect(onSeek).toHaveBeenCalledWith(120);

            // Home jumps to 0 and flushes immediately on blur.
            onSeek.mockClear();
            await act(async () => {
                input.focus();
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
                input.blur();
            });
            expect(onSeek).toHaveBeenCalledWith(0);
        });

        it('clamps progress safely when safeDuration is 0 and cleans up timers/listeners on unmount', async () => {
            vi.useFakeTimers();
            const currentTime = motionValue(0);
            const onSeek = vi.fn();

            await act(async () => {
                root.render(
                    React.createElement(AndroidScrubber, {
                        currentTime,
                        safeDuration: 0,
                        onSeek,
                        seekLabel: 'Seek',
                        compact: true,
                        isDaylight: true,
                    }),
                );
            });

            const rootEl = container.querySelector('.android-scrubber-root') as HTMLDivElement;
            const scrubberEl = container.querySelector('.android-scrubber') as HTMLDivElement;
            const input = container.querySelector('input[type="range"]') as HTMLInputElement;
            expect(rootEl.className).toContain('is-daylight');
            expect(scrubberEl.className).toContain('-my-1');
            expect(scrubberEl.style.getPropertyValue('--android-scrubber-progress')).toBe('0');
            expect(input.getAttribute('max')).toBe('1');

            // Start a keyboard seek and unmount before timer fires; onSeek must not fire after unmount.
            await act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
            });
            await act(async () => {
                root.unmount();
            });
            await act(async () => {
                vi.advanceTimersByTime(300);
            });
            expect(onSeek).not.toHaveBeenCalled();

            // Re-create root for clean afterEach unmount.
            root = createRoot(container);
        });
    });
});
