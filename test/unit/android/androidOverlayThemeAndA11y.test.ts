// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidCookieLoginDialog } from '../../../src/components/android/AndroidCookieLoginDialog';
import { AndroidCollectionDetail } from '../../../src/components/android/AndroidCollectionDetail';
import { AndroidHomeSurface } from '../../../src/components/android/AndroidHomeSurface';
import { AndroidPlayerOverlay, AndroidScrubber } from '../../../src/components/android/AndroidPlayerOverlay';
import { AndroidTouchLibraryReturnButton } from '../../../src/components/android/AndroidTouchLibraryReturnButton';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { SettingsKitThemeContext } from '../../../src/components/modal/settings/kit/kitTheme';
import { LocalTrackSortMenu } from '../../../src/components/shared/LocalTrackSortMenu';
import { WALL_CHROME_IDLE_MS } from '../../../src/components/wall/useWallChromeIdle';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { omni } from '../../../src/services/onlineMusic/omni';
import { PlayerState, type SongResult } from '../../../src/types';
import type { ProviderCollection } from '../../../src/types/onlineMusic';
import type { LibraryAccountController } from '../../../src/library/core/account/account.contract';

// Verifies semantic theme tokens, daylight contrast classes, Portal rendering, >=44px touch targets, and dialog a11y across Android overlays.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeSong = (id: string, name = `Song ${id}`): SongResult => ({
    id,
    name,
    artists: [{ name: 'Artist A' }],
    album: { name: 'Album A' },
    durationMs: 215000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as SongResult);

const makeAccountController = (
    submitFormLogin = vi.fn().mockResolvedValue({ outcome: 'refresh-failed' }),
): LibraryAccountController => ({
    submitFormLogin,
} as unknown as LibraryAccountController);

describe('Android overlay semantic theme tokens, daylight contrast, and a11y', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useThemeSettingsStore.setState({ isDaylight: false });
        useAndroidUiStore.setState({
            stageStyle: 'fullscreen',
            isQueueSheetOpen: false,
            isStylePickerOpen: false,
            isQualityPickerOpen: false,
            keepScreenOn: false,
        });
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.querySelectorAll('[data-testid="android-cookie-login-dialog"]').forEach(node => node.remove());
        vi.restoreAllMocks();
    });

    it('renders AndroidCookieLoginDialog via Portal with semantic tokens, >=44px buttons, dvh flex layout, and high-contrast daylight warnings', async () => {
        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('Bandcamp');
        vi.spyOn(omni, 'getLoginForm').mockReturnValue({
            fields: [{ key: 'cookie', labelKey: 'cookie', placeholderKey: 'placeholder' }],
        } as unknown as ReturnType<typeof omni.getLoginForm>);
        vi.spyOn(omni, 'confirmsLoginInBrowser').mockReturnValue(true);

        const account = makeAccountController();
        const onClose = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'bandcamp',
                    account,
                    isDaylight: true,
                    onClose,
                    onTriggerWebLogin: vi.fn(),
                }),
            );
        });

        // Rendered via Portal directly under document.body, not inside container.
        expect(container.querySelector('[data-testid="android-cookie-login-dialog"]')).toBeNull();
        const backdrop = document.body.querySelector('[data-testid="android-cookie-login-dialog"]') as HTMLElement | null;
        expect(backdrop).not.toBeNull();
        expect(backdrop?.className).toContain('android-surface-tokens');
        expect(backdrop?.className).toContain('is-daylight');
        expect(backdrop?.className).toContain('android-sheet-backdrop');
        expect(backdrop?.className).not.toContain('bg-black/70');

        const dialog = backdrop?.querySelector('[role="dialog"]') as HTMLElement | null;
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
        expect(dialog?.className).toContain('android-dialog-panel');
        expect(dialog?.className).toContain('max-h-full');
        expect(dialog?.className).not.toContain('max-h-[calc(100dvh-2rem)]');
        expect(dialog?.className).not.toContain('bg-white');
        expect(dialog?.className).not.toContain('bg-[#121218]');
        expect(dialog?.className).not.toContain('rounded-3xl');

        // Touch targets >= 44px on secondary & verification actions.
        const clipboardBtn = backdrop?.querySelector('[data-testid="android-dialog-clipboard-btn"]') as HTMLButtonElement | null;
        const extBrowserBtn = backdrop?.querySelector('[data-testid="android-dialog-external-browser-btn-bandcamp"]') as HTMLButtonElement | null;
        const verifyInput = backdrop?.querySelector('[data-testid="android-dialog-verify-link-input"]') as HTMLInputElement | null;
        const openVerifyBtn = backdrop?.querySelector('[data-testid="android-dialog-open-verify-link-bandcamp"]') as HTMLButtonElement | null;

        expect(clipboardBtn?.className).toContain('min-h-[44px]');
        expect(extBrowserBtn?.className).toContain('min-h-[44px]');
        expect(verifyInput?.className).toContain('min-h-[44px]');
        expect(openVerifyBtn?.className).toContain('min-h-[44px]');

        // Trigger invalid verification link error -> uses semantic android-warning-text instead of text-amber-400.
        await act(async () => {
            if (verifyInput) {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
                setter?.call(verifyInput, 'https://evil.example.com/not-bandcamp');
                verifyInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
        await act(async () => {
            openVerifyBtn?.click();
        });
        const warningText = backdrop?.querySelector('.android-warning-text');
        expect(warningText).not.toBeNull();
        expect(warningText?.className).not.toContain('text-amber-400');

        // Trigger cookie validation error -> uses semantic android-warning-banner instead of text-amber-300.
        const cookieInput = backdrop?.querySelector('input[type="password"]') as HTMLInputElement | null;
        const form = backdrop?.querySelector('form') as HTMLFormElement | null;
        await act(async () => {
            if (cookieInput) {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
                setter?.call(cookieInput, 'identity=fake-cookie');
                cookieInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
        await act(async () => {
            form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            await Promise.resolve();
        });
        const warningBanner = backdrop?.querySelector('.android-warning-banner');
        expect(warningBanner).not.toBeNull();
        expect(warningBanner?.className).not.toContain('text-amber-300');
    });

    it('adapts AndroidPlayerOverlay bottom sheets and fullscreen HUD to daylight and wires useDialogA11y on all 3 sheets', async () => {
        useThemeSettingsStore.setState({ isDaylight: true });
        useAndroidUiStore.setState({ isStylePickerOpen: true });

        const song = makeSong('track-1', 'Daylight Waltz');
        const currentTime = motionValue(32);

        const renderOverlay = () => React.createElement(AndroidPlayerOverlay, {
            currentSong: song,
            coverUrl: null,
            playerState: PlayerState.PAUSED,
            currentTime,
            duration: 215,
            loopMode: 'off',
            isLiked: false,
            visualizerMode: 'classic',
            audioQuality: 'standard',
            playQueue: [song, makeSong('track-2', 'Nocturne')],
            onBack: vi.fn(),
            onTogglePlay: vi.fn(),
            onPrevTrack: vi.fn(),
            onNextTrack: vi.fn(),
            onSeek: vi.fn(),
            onToggleLoop: vi.fn(),
            onToggleLike: vi.fn(),
            onVisualizerModeChange: vi.fn(),
            onAudioQualityChange: vi.fn(),
            onPlaySong: vi.fn(),
            onSelectThemeMode: vi.fn(),
            onGenerateTheme: vi.fn(),
            onOpenThemePark: vi.fn(),
            onOpenAiSettings: vi.fn(),
        });

        await act(async () => {
            root.render(renderOverlay());
        });

        // Fullscreen HUD header & footer subscribe to daylight semantic classes.
        const header = container.querySelector('header');
        const footer = container.querySelector('[data-testid="android-player-footer"]');
        const title = container.querySelector('[data-testid="android-fullscreen-track-title"]');
        const artist = container.querySelector('[data-testid="android-fullscreen-track-artist"]');
        expect(header?.className).toContain('android-fullscreen-hud');
        expect(header?.className).toContain('is-daylight');
        expect(footer?.className).toContain('android-fullscreen-hud');
        expect(footer?.className).toContain('is-daylight');
        expect(title?.className).toContain('android-hud-track-title');
        expect(title?.className).not.toContain('text-white');
        expect(artist?.className).toContain('android-hud-track-artist');
        expect(artist?.className).not.toContain('text-white/75');

        // 1) Style sheet: role="dialog", aria-modal, aria-labelledby, safe area, dvh flex-1 scroll, >=44px buttons, no bg-[#121218].
        const styleSheet = container.querySelector('[data-testid="android-lyric-style-sheet"]') as HTMLElement | null;
        expect(styleSheet).not.toBeNull();
        expect(styleSheet?.getAttribute('role')).toBe('dialog');
        expect(styleSheet?.getAttribute('aria-modal')).toBe('true');
        expect(styleSheet?.getAttribute('aria-labelledby')).toBeTruthy();
        expect(styleSheet?.className).toContain('android-sheet-panel');
        expect(styleSheet?.className).toContain('max-h-[min(78dvh,calc(100dvh-2rem))]');
        expect(styleSheet?.className).not.toContain('bg-[#121218]');
        expect(styleSheet?.parentElement?.className).toContain('android-surface-tokens');
        expect(styleSheet?.parentElement?.className).toContain('is-daylight');
        expect(styleSheet?.parentElement?.className).toContain('--folia-safe-left');
        expect(styleSheet?.parentElement?.className).toContain('--folia-safe-right');

        const aiSettingsBtn = styleSheet?.querySelector('[data-testid="android-player-ai-settings-btn"]');
        expect(aiSettingsBtn?.className).toContain('min-h-[44px]');

        // Escape closes style sheet via useDialogA11y.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(useAndroidUiStore.getState().isStylePickerOpen).toBe(false);

        // 2) Quality sheet: dialog a11y + Escape close.
        await act(async () => {
            useAndroidUiStore.setState({ isQualityPickerOpen: true });
        });
        const qualitySheet = container.querySelector('[data-testid="android-quality-sheet"]') as HTMLElement | null;
        expect(qualitySheet).not.toBeNull();
        expect(qualitySheet?.getAttribute('role')).toBe('dialog');
        expect(qualitySheet?.getAttribute('aria-modal')).toBe('true');
        expect(qualitySheet?.className).toContain('android-sheet-panel');
        expect(qualitySheet?.className).not.toContain('bg-[#121218]');

        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(useAndroidUiStore.getState().isQualityPickerOpen).toBe(false);

        // 3) Queue sheet: dialog a11y + Escape close.
        await act(async () => {
            useAndroidUiStore.setState({ isQueueSheetOpen: true });
        });
        const queueSheet = container.querySelector('[data-testid="android-queue-sheet"]') as HTMLElement | null;
        expect(queueSheet).not.toBeNull();
        expect(queueSheet?.getAttribute('role')).toBe('dialog');
        expect(queueSheet?.getAttribute('aria-modal')).toBe('true');
        expect(queueSheet?.className).toContain('android-sheet-panel');
        expect(queueSheet?.className).not.toContain('bg-[#121218]');

        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(useAndroidUiStore.getState().isQueueSheetOpen).toBe(false);
    });

    it('applies daylight semantic classes on AndroidScrubber without hardcoded white track/thumb utilities', async () => {
        await act(async () => {
            root.render(
                React.createElement(AndroidScrubber, {
                    currentTime: motionValue(45),
                    safeDuration: 180,
                    onSeek: vi.fn(),
                    seekLabel: 'Seek',
                    isDaylight: true,
                }),
            );
        });

        const scrubberRoot = container.querySelector('.android-scrubber-root');
        expect(scrubberRoot?.className).toContain('is-daylight');
        const track = container.querySelector('.android-scrubber-track');
        const fill = container.querySelector('.android-scrubber-fill');
        const thumb = container.querySelector('.android-scrubber-thumb');
        expect(track?.className).not.toContain('bg-white/25');
        expect(fill?.className).not.toContain('bg-white');
        expect(thumb?.className).not.toContain('bg-white');
    });

    it('clears AndroidScrubber bubble & focus across late change, pointercancel, lostpointercapture, touch release, global pointerup, and non-keyboard blur', async () => {
        const onSeek = vi.fn();
        await act(async () => {
            root.render(
                React.createElement(AndroidScrubber, {
                    currentTime: motionValue(30),
                    safeDuration: 200,
                    onSeek,
                    seekLabel: 'Seek',
                }),
            );
        });

        const scrubber = container.querySelector('.android-scrubber') as HTMLDivElement;
        const input = container.querySelector('.android-scrubber-input') as HTMLInputElement;
        const bubble = container.querySelector('[data-testid="android-scrubber-bubble"]') as HTMLSpanElement;
        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

        const setRangeValue = (val: number) => {
            nativeSetter?.call(input, String(val));
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        };

        // 1) Normal pointer drag + pointerup + duplicate lostpointercapture/touchend + late change after release.
        await act(async () => {
            input.focus();
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            setRangeValue(80);
        });
        expect(scrubber.dataset.scrubbing).toBe('true');
        expect(bubble.dataset.visible).toBe('true');

        await act(async () => {
            input.dispatchEvent(new Event('pointerup', { bubbles: true }));
            input.dispatchEvent(new Event('lostpointercapture', { bubbles: true }));
            input.dispatchEvent(new Event('touchend', { bubbles: true }));
        });
        expect(onSeek).toHaveBeenCalledTimes(1);
        expect(onSeek).toHaveBeenLastCalledWith(80);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(bubble.dataset.visible).toBe('false');
        expect(document.activeElement).not.toBe(input);

        // Late change after release commits directly and never leaves bubble stuck open.
        await act(async () => {
            setRangeValue(85);
        });
        expect(onSeek).toHaveBeenCalledTimes(2);
        expect(onSeek).toHaveBeenLastCalledWith(85);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(bubble.dataset.visible).toBe('false');

        // 2) pointercancel fallback
        await act(async () => {
            input.focus();
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            setRangeValue(100);
        });
        expect(scrubber.dataset.scrubbing).toBe('true');
        await act(async () => {
            input.dispatchEvent(new Event('pointercancel', { bubbles: true }));
        });
        expect(onSeek).toHaveBeenCalledTimes(3);
        expect(onSeek).toHaveBeenLastCalledWith(100);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(bubble.dataset.visible).toBe('false');
        expect(document.activeElement).not.toBe(input);

        // 3) lostpointercapture fallback
        await act(async () => {
            input.focus();
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            setRangeValue(110);
        });
        await act(async () => {
            input.dispatchEvent(new Event('lostpointercapture', { bubbles: true }));
        });
        expect(onSeek).toHaveBeenCalledTimes(4);
        expect(onSeek).toHaveBeenLastCalledWith(110);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(document.activeElement).not.toBe(input);

        // 4) touchend & touchcancel fallback
        await act(async () => {
            input.focus();
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            setRangeValue(120);
        });
        await act(async () => {
            input.dispatchEvent(new Event('touchend', { bubbles: true }));
        });
        expect(onSeek).toHaveBeenCalledTimes(5);
        expect(onSeek).toHaveBeenLastCalledWith(120);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(document.activeElement).not.toBe(input);

        await act(async () => {
            input.focus();
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            setRangeValue(125);
        });
        await act(async () => {
            input.dispatchEvent(new Event('touchcancel', { bubbles: true }));
        });
        expect(onSeek).toHaveBeenCalledTimes(6);
        expect(onSeek).toHaveBeenLastCalledWith(125);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(document.activeElement).not.toBe(input);

        // 5) Global window pointerup fallback when finger slides off input
        await act(async () => {
            input.focus();
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            setRangeValue(140);
        });
        expect(scrubber.dataset.scrubbing).toBe('true');
        await act(async () => {
            window.dispatchEvent(new Event('pointerup', { bubbles: true }));
        });
        expect(onSeek).toHaveBeenCalledTimes(7);
        expect(onSeek).toHaveBeenLastCalledWith(140);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(bubble.dataset.visible).toBe('false');
        expect(document.activeElement).not.toBe(input);

        // 6) Non-keyboard blur during active scrub cleans up scrubbing state
        await act(async () => {
            input.focus();
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            setRangeValue(155);
        });
        expect(scrubber.dataset.scrubbing).toBe('true');
        await act(async () => {
            input.blur();
        });
        expect(onSeek).toHaveBeenCalledTimes(8);
        expect(onSeek).toHaveBeenLastCalledWith(155);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(bubble.dataset.visible).toBe('false');
    });

    it('subscribes AndroidTouchLibraryReturnButton to theme daylight state without hardcoded bg-zinc-900/95', async () => {
        useThemeSettingsStore.setState({ isDaylight: true });

        await act(async () => {
            root.render(
                React.createElement(AndroidTouchLibraryReturnButton, {
                    onReturn: vi.fn(),
                }),
            );
        });

        const btn = container.querySelector('[data-testid="android-touch-library-return"]') as HTMLButtonElement | null;
        expect(btn).not.toBeNull();
        expect(btn?.className).toContain('android-return-pill');
        expect(btn?.className).toContain('is-daylight');
        expect(btn?.className).not.toContain('bg-zinc-900/95');
        expect(btn?.className).not.toContain('border-white/15');
        expect(btn?.style.transform).toBe('translateZ(0)');

        await act(async () => {
            useThemeSettingsStore.setState({ isDaylight: false });
        });
        expect(btn?.className).not.toContain('is-daylight');
    });

    it('declares shared surface tokens, warning tokens, focus-ring token, and bravais-focus-menu daylight rule in android.css', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(css).toContain('.android-surface-tokens');
        expect(css).toContain('--android-warning-ink:');
        expect(css).toContain('--android-warning-bg:');
        expect(css).toContain('--android-warning-border:');
        expect(css).toContain('--android-bottom-nav-shadow:');
        expect(css).toContain('--android-split-shadow:');
        expect(css).toContain('outline: 2px solid var(--focus-ring-color');
        expect(css).toContain('.bravais-root.is-daylight .bravais-focus-menu');
        expect(css).toContain('.android-track-tag.is-warning { border-color: var(--android-warning-border); color: var(--android-warning-ink); }');
        expect(css).not.toContain('.android-track-tag.is-warning { border-color: var(--android-warning-border); color: #f59e0b; }');
        expect(css).toContain('.lattice-back.is-idle:not(:focus-visible):not(:focus-within)');
        expect(css).toContain('.lattice-tools.is-idle:not(.is-open):not(:focus-within) > :not(.lattice-tools-stack)');
        expect(css).toContain('.lattice-poster-controls.is-idle:not(:focus-visible):not(:focus-within)');
        expect(css).toContain('.android-player-controls-surface.is-daylight .android-hud-pill-btn');
        expect(css).toContain('.android-scrubber-root.is-daylight .android-scrubber-bubble');
        expect(css).toContain('.android-hud-scrim-bottom.is-daylight');
        expect(css).not.toContain('.android-fullscreen-hud.is-daylight .android-hud-scrim-bottom');
        expect(css).toContain('.android-player-controls-surface.is-daylight .android-dock-item.is-active');
        expect(css).toContain('.android-player-controls-surface.is-daylight .android-hud-tile.is-liked-cloud');
        expect(css).toContain('.android-player-controls-surface.is-daylight .android-hud-tile.is-liked-local');
        expect(css).toContain('--android-player-cover-shadow:');
        expect(css).toContain('.android-dock-item');
        expect(css).toContain('--android-switch-track-off:');
        expect(css).toContain('--android-switch-track-on:');
        expect(css).toContain('--android-switch-thumb:');
        expect(css).toContain('--android-queue-active-accent:');
        expect(css).toContain('.android-sheet-option.is-active .android-dialog-subtle');
        expect(css).toContain('.android-sheet-switch-row.is-active');
        expect(css).toContain('.android-surface-tokens.is-daylight .android-queue-row.is-active .android-queue-row-title');
        expect(css).toContain('--android-like-cloud-ink:');
        expect(css).toContain('--android-like-cloud-bg:');
        expect(css).toContain('--android-like-cloud-border:');
        expect(css).toContain('--android-seam-overflow-edge:');
        expect(css).toContain('--android-seam-overflow-edge-fallback:');

        const darkCloudLikeBlock = css.match(/\.android-hud-tile\.is-liked-cloud\s*\{[^}]*\}/)?.[0] ?? '';
        expect(darkCloudLikeBlock).toContain('var(--android-like-cloud-border');
        expect(darkCloudLikeBlock).toContain('var(--android-like-cloud-bg');
        expect(darkCloudLikeBlock).toContain('var(--android-like-cloud-ink');

        const daylightCloudLikeBlock = css.match(/\.android-player-controls-surface\.is-daylight \.android-hud-tile\.is-liked-cloud\s*\{[^}]*\}/)?.[0] ?? '';
        expect(daylightCloudLikeBlock).toContain('var(--android-like-cloud-border');
        expect(daylightCloudLikeBlock).toContain('var(--android-like-cloud-bg');
        expect(daylightCloudLikeBlock).toContain('var(--android-like-cloud-ink');

        const darkLocalWarningBlock = css.match(/\.android-hud-tile\.is-liked-local,\s*\.android-hud-tile\.is-warning-active\s*\{[^}]*\}/)?.[0] ?? '';
        expect(darkLocalWarningBlock).toContain('var(--android-warning-border');
        expect(darkLocalWarningBlock).toContain('var(--android-warning-bg');
        expect(darkLocalWarningBlock).toContain('var(--android-warning-ink');

        expect(css).toContain('var(--android-seam-overflow-edge,');
        expect(css).toContain('var(--android-seam-overflow-edge-fallback,');
    });

    it('binds standard action aria-labels (player.pause / player.play) on AndroidPlayerOverlay play/pause button', async () => {
        const song = makeSong('track-play-label', 'Action Label Song');
        const currentTime = motionValue(12);
        const makeProps = (playerState: PlayerState) => ({
            currentSong: song,
            coverUrl: null,
            playerState,
            currentTime,
            duration: 215,
            loopMode: 'off' as const,
            isLiked: false,
            visualizerMode: 'classic',
            audioQuality: 'standard' as const,
            playQueue: [song],
            onBack: vi.fn(),
            onTogglePlay: vi.fn(),
            onPrevTrack: vi.fn(),
            onNextTrack: vi.fn(),
            onSeek: vi.fn(),
            onToggleLoop: vi.fn(),
            onToggleLike: vi.fn(),
            onVisualizerModeChange: vi.fn(),
            onAudioQualityChange: vi.fn(),
            onPlaySong: vi.fn(),
            onSelectThemeMode: vi.fn(),
            onGenerateTheme: vi.fn(),
            onOpenThemePark: vi.fn(),
            onOpenAiSettings: vi.fn(),
        });

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, makeProps(PlayerState.PLAYING)));
        });
        const playingBtn = container.querySelector('[data-testid="android-player-toggle-play"]') as HTMLButtonElement | null;
        expect(playingBtn?.getAttribute('aria-label')).toBe('player.pause');

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, makeProps(PlayerState.PAUSED)));
        });
        const pausedBtn = container.querySelector('[data-testid="android-player-toggle-play"]') as HTMLButtonElement | null;
        expect(pausedBtn?.getAttribute('aria-label')).toBe('player.play');
    });

    it('pauses AndroidPlayerOverlay HUD idle while focused and sets inert on all hidden HUD regions in fullscreen and split-stage', async () => {
        vi.useFakeTimers();
        try {
            const setViewport = (width: number, height: number) => {
                Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
                Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
                window.dispatchEvent(new Event('resize'));
            };
            const song = makeSong('track-hud-inert', 'Focus Safe Song');
            const currentTime = motionValue(10);
            const props = {
                currentSong: song,
                coverUrl: null,
                playerState: PlayerState.PLAYING,
                currentTime,
                duration: 215,
                loopMode: 'off' as const,
                isLiked: false,
                visualizerMode: 'classic',
                audioQuality: 'standard' as const,
                playQueue: [song],
                onBack: vi.fn(),
                onOpenSettings: vi.fn(),
                onTogglePlay: vi.fn(),
                onPrevTrack: vi.fn(),
                onNextTrack: vi.fn(),
                onSeek: vi.fn(),
                onToggleLoop: vi.fn(),
                onToggleLike: vi.fn(),
                onVisualizerModeChange: vi.fn(),
                onAudioQualityChange: vi.fn(),
                onPlaySong: vi.fn(),
                onSelectThemeMode: vi.fn(),
                onGenerateTheme: vi.fn(),
                onOpenThemePark: vi.fn(),
                onOpenAiSettings: vi.fn(),
            };

            // Fullscreen portrait
            setViewport(390, 844);
            useAndroidUiStore.setState({ stageStyle: 'fullscreen' });
            await act(async () => {
                root.render(React.createElement(AndroidPlayerOverlay, props));
            });

            const backBtn = container.querySelector('[data-testid="android-player-back"]') as HTMLButtonElement;
            const settingsBtn = container.querySelector('header button[aria-label="android.actions.settings"]') as HTMLButtonElement;
            const footer = container.querySelector('[data-testid="android-player-footer"]') as HTMLElement;

            // Focus stays inside backBtn -> HUD must remain visible past 3.5s
            await act(async () => {
                backBtn.focus();
                window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
                vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 1500);
            });
            expect(backBtn.hasAttribute('inert')).toBe(false);
            expect(settingsBtn.hasAttribute('inert')).toBe(false);
            expect(footer.hasAttribute('inert')).toBe(false);

            // Blur and wait 3.5s -> fullscreen controls & split controls receive inert + aria-hidden
            await act(async () => {
                backBtn.blur();
                window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
                vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
            });
            expect(backBtn.hasAttribute('inert')).toBe(true);
            expect(backBtn.getAttribute('aria-hidden')).toBe('true');
            expect(settingsBtn.hasAttribute('inert')).toBe(true);
            expect(footer.hasAttribute('inert')).toBe(true);
            expect(footer.getAttribute('aria-hidden')).toBe('true');

            // Keydown wakes HUD and removes inert
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            });
            expect(backBtn.hasAttribute('inert')).toBe(false);
            expect(footer.hasAttribute('inert')).toBe(false);

            // Split-landscape mode: only the 4 control containers enter inert + aria-hidden after 3.5s idle;
            // outer aside, cover, and track metadata remain accessible to assistive tech.
            setViewport(1280, 800);
            useAndroidUiStore.setState({ stageStyle: 'split' });
            await act(async () => {
                root.render(React.createElement(AndroidPlayerOverlay, props));
            });
            const splitAside = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
            const splitCover = splitAside.querySelector('.android-cover-frame') as HTMLElement;
            const splitTitle = splitAside.querySelector('h2') as HTMLElement;
            const splitSubtitle = splitAside.querySelector('.android-player-subtitle') as HTMLElement;
            const splitControlGroups = [
                splitAside.querySelector('[data-testid="android-split-top-bar"]') as HTMLElement,
                splitAside.querySelector('[data-testid="android-split-like-row"]') as HTMLElement,
                splitAside.querySelector('[data-testid="android-split-transport"]') as HTMLElement,
                splitAside.querySelector('[data-testid="android-split-action-bar"]') as HTMLElement,
            ];
            await act(async () => {
                vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
            });
            expect(splitAside.getAttribute('data-split-idle')).toBe('true');
            expect(splitAside.hasAttribute('inert')).toBe(false);
            expect(splitAside.getAttribute('aria-hidden')).toBeNull();
            expect(splitAside.className).not.toContain('is-idle-hidden');
            expect(splitCover.closest('[inert]')).toBeNull();
            expect(splitCover.closest('[aria-hidden="true"]')).toBeNull();
            expect(splitTitle.closest('[inert]')).toBeNull();
            expect(splitTitle.closest('[aria-hidden="true"]')).toBeNull();
            expect(splitSubtitle.closest('[inert]')).toBeNull();
            expect(splitSubtitle.closest('[aria-hidden="true"]')).toBeNull();
            for (const group of splitControlGroups) {
                expect(group.className).toContain('is-idle-hidden');
                expect(group.getAttribute('data-idle-hidden')).toBe('true');
                expect(group.hasAttribute('inert')).toBe(true);
                expect(group.getAttribute('aria-hidden')).toBe('true');
            }

            // Waking event restores all 4 split control containers immediately
            await act(async () => {
                window.dispatchEvent(new Event('pointermove', { bubbles: true }));
            });
            expect(splitAside.getAttribute('data-split-idle')).toBe('false');
            expect(splitAside.hasAttribute('inert')).toBe(false);
            expect(splitAside.getAttribute('aria-hidden')).toBeNull();
            expect(splitAside.className).not.toContain('is-idle-hidden');
            for (const group of splitControlGroups) {
                expect(group.className).not.toContain('is-idle-hidden');
                expect(group.getAttribute('data-idle-hidden')).toBe('false');
                expect(group.hasAttribute('inert')).toBe(false);
                expect(group.getAttribute('aria-hidden')).toBeNull();
            }

            // Touch/pointer interaction on split play button leaves focus without blocking 3.5s idle auto-hide
            const splitPlayBtn = splitAside.querySelector('[data-testid="android-player-toggle-play"]') as HTMLButtonElement;
            await act(async () => {
                window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
                splitPlayBtn.focus();
                window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
                vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
            });
            expect(splitAside.getAttribute('data-split-idle')).toBe('true');
            expect(splitAside.hasAttribute('inert')).toBe(false);
            expect(splitAside.getAttribute('aria-hidden')).toBeNull();
            for (const group of splitControlGroups) {
                expect(group.className).toContain('is-idle-hidden');
                expect(group.getAttribute('data-idle-hidden')).toBe('true');
                expect(group.hasAttribute('inert')).toBe(true);
                expect(group.getAttribute('aria-hidden')).toBe('true');
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('exposes aria-haspopup="dialog" and reactive aria-expanded on queue, style, and quality triggers across all 3 layouts', async () => {
        let nextRafId = 1;
        const rafQueue = new Map<number, FrameRequestCallback>();
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        });
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
            rafQueue.delete(id);
        });
        const flushAnimationFrames = () => {
            const pending = Array.from(rafQueue.entries());
            rafQueue.clear();
            for (const [, cb] of pending) {
                cb(16);
            }
        };
        const setViewport = (width: number, height: number) => {
            Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
            Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
            window.dispatchEvent(new Event('resize'));
            flushAnimationFrames();
        };
        const song = makeSong('track-dialog-triggers', 'Dialog Triggers');
        const currentTime = motionValue(0);
        const renderOverlay = () => React.createElement(AndroidPlayerOverlay, {
            currentSong: song,
            coverUrl: null,
            playerState: PlayerState.PAUSED,
            currentTime,
            duration: 215,
            loopMode: 'off',
            isLiked: false,
            visualizerMode: 'classic',
            audioQuality: 'standard',
            playQueue: [song],
            onBack: vi.fn(),
            onTogglePlay: vi.fn(),
            onPrevTrack: vi.fn(),
            onNextTrack: vi.fn(),
            onSeek: vi.fn(),
            onToggleLoop: vi.fn(),
            onToggleLike: vi.fn(),
            onVisualizerModeChange: vi.fn(),
            onAudioQualityChange: vi.fn(),
            onPlaySong: vi.fn(),
            onSelectThemeMode: vi.fn(),
            onGenerateTheme: vi.fn(),
            onOpenThemePark: vi.fn(),
            onOpenAiSettings: vi.fn(),
        });

        const viewports: Array<[string, number, number]> = [
            ['phone-portrait', 390, 844],
            ['phone-landscape', 844, 390],
            ['tablet', 1024, 768],
        ];

        for (const [, width, height] of viewports) {
            await act(async () => {
                setViewport(width, height);
                useAndroidUiStore.setState({
                    stageStyle: 'fullscreen',
                    isQueueSheetOpen: false,
                    isStylePickerOpen: false,
                    isQualityPickerOpen: false,
                });
                root.render(renderOverlay());
            });

            const queueBtn = container.querySelector('[data-testid="android-queue-btn"]') as HTMLButtonElement;
            const styleBtn = container.querySelector('[data-testid="android-lyric-style-btn"]') as HTMLButtonElement;
            const qualityBtn = container.querySelector('[data-testid="android-quality-btn"]') as HTMLButtonElement;

            expect(queueBtn.getAttribute('aria-haspopup')).toBe('dialog');
            expect(queueBtn.getAttribute('aria-expanded')).toBe('false');
            expect(styleBtn.getAttribute('aria-haspopup')).toBe('dialog');
            expect(styleBtn.getAttribute('aria-expanded')).toBe('false');
            expect(qualityBtn.getAttribute('aria-haspopup')).toBe('dialog');
            expect(qualityBtn.getAttribute('aria-expanded')).toBe('false');

            await act(async () => {
                useAndroidUiStore.setState({ isQueueSheetOpen: true, isStylePickerOpen: true, isQualityPickerOpen: true });
            });
            expect(queueBtn.getAttribute('aria-expanded')).toBe('true');
            expect(styleBtn.getAttribute('aria-expanded')).toBe('true');
            expect(qualityBtn.getAttribute('aria-expanded')).toBe('true');
        }
    });

    it('renders semantic h1 around mobile streaming trigger and standard play/pause aria-label in AndroidHomeSurface mini-player', async () => {
        class MockResizeObserver {
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
        try {
            Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true, writable: true });
            Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true });

            const song = makeSong('mini-track-1', 'Mini Song');
            useAndroidUiStore.setState({ activeSection: 'streaming' });
            usePlaybackStore.setState({ playerState: PlayerState.PLAYING });

            const accountSnapshot = {
                providers: [],
                activeProviderId: 'netease',
                pendingSwitch: null,
            };
            const account = {
                getSnapshot: () => accountSnapshot,
                subscribe: () => () => undefined,
            } as unknown as LibraryAccountController;
            const actionsSnapshot = {
                isRefreshing: false,
                refresh: vi.fn(),
                openSettings: vi.fn(),
            };
            const homeResources = {
                actions: {
                    getSnapshot: () => actionsSnapshot,
                    subscribe: () => () => undefined,
                },
            } as unknown as React.ComponentProps<typeof AndroidHomeSurface>['homeResources'];

            const renderHome = () => React.createElement(AndroidHomeSurface, {
                account,
                homeResources,
                user: null,
                playlists: [],
                localSongs: [],
                localPlaylists: [],
                onRefreshLocalPlaylists: vi.fn(),
                onRefreshLocalSongs: vi.fn(),
                currentTrack: song,
                onPlaySong: vi.fn(),
                onTogglePlayback: vi.fn(),
                onBackToPlayer: vi.fn(),
                onRefreshUser: vi.fn(),
            });

            await act(async () => {
                window.dispatchEvent(new Event('resize'));
                root.render(renderHome());
            });

            // Mobile portrait streaming header preserves a unique semantic <h1> wrapping the dialog drawer trigger button.
            const h1s = container.querySelectorAll('h1');
            expect(h1s.length).toBe(1);
            const trigger = h1s[0].querySelector('[data-testid="android-mobile-streaming-menu-trigger"]') as HTMLButtonElement | null;
            expect(trigger).not.toBeNull();
            expect(trigger?.getAttribute('aria-haspopup')).toBe('dialog');
            expect(trigger?.getAttribute('aria-expanded')).toBe('false');
            expect(trigger?.getAttribute('aria-controls')).toBeNull();

            await act(async () => {
                trigger?.click();
            });
            const drawerPanel = container.querySelector('[data-testid="android-mobile-streaming-panel"]') as HTMLElement | null;
            expect(drawerPanel).not.toBeNull();
            expect(drawerPanel?.getAttribute('role')).toBe('dialog');
            expect(drawerPanel?.getAttribute('aria-modal')).toBe('true');
            expect(drawerPanel?.id).toBeTruthy();
            expect(trigger?.getAttribute('aria-expanded')).toBe('true');
            expect(trigger?.getAttribute('aria-controls')).toBe(drawerPanel?.id);

            await act(async () => {
                trigger?.click();
            });
            expect(trigger?.getAttribute('aria-expanded')).toBe('false');
            expect(trigger?.getAttribute('aria-controls')).toBeNull();

            // Mini-player play/pause button uses standard action aria-labels.
            const miniPlayer = container.querySelector('[data-testid="android-mini-player"]') as HTMLElement;
            const pauseBtn = miniPlayer.querySelector('button[aria-label="player.pause"]');
            expect(pauseBtn).not.toBeNull();

            await act(async () => {
                usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
            });
            const playBtn = miniPlayer.querySelector('button[aria-label="player.play"]');
            expect(playBtn).not.toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('announces loading, empty, initial error, and loadMore pagination error with retry recovery in AndroidCollectionDetail', async () => {
        class MockResizeObserver {
            private cb: ResizeObserverCallback;
            constructor(cb: ResizeObserverCallback) {
                this.cb = cb;
            }
            observe(target: Element) {
                this.cb(
                    [
                        {
                            target,
                            contentRect: {
                                width: 390,
                                height: 680,
                                top: 0,
                                left: 0,
                                bottom: 680,
                                right: 390,
                                x: 0,
                                y: 0,
                                toJSON: () => ({}),
                            },
                        } as ResizeObserverEntry,
                    ],
                    this as unknown as ResizeObserver,
                );
            }
            unobserve() {}
            disconnect() {}
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
        try {
            const collection: ProviderCollection = {
                id: 'col-a11y',
                name: 'A11y Playlist',
                type: 'playlist',
                providerId: 'netease',
            };
            type CollectionTracksPage = Awaited<ReturnType<typeof omni.getCollectionTracks>>;
            type CollectionTrackItem = CollectionTracksPage['items'][number];
            const firstTrack = makeSong('col-track-1', 'First Track') as unknown as CollectionTrackItem;
            const secondTrack = makeSong('col-track-2', 'Second Track') as unknown as CollectionTrackItem;

            let resolveInitial!: (value: CollectionTracksPage) => void;
            const getTracksSpy = vi.spyOn(omni, 'getCollectionTracks').mockImplementation(
                () => new Promise<CollectionTracksPage>(resolve => { resolveInitial = resolve; }),
            );

            await act(async () => {
                root.render(React.createElement(AndroidCollectionDetail, {
                    collection,
                    providerId: 'netease',
                    isSplitPane: false,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }));
            });

            // 1) Loading state uses polite status live region
            const loadingNotice = container.querySelector('.android-notice') as HTMLElement;
            expect(loadingNotice.getAttribute('role')).toBe('status');
            expect(loadingNotice.getAttribute('aria-live')).toBe('polite');

            // 2) Empty state uses polite status live region
            await act(async () => {
                resolveInitial({ items: [], hasMore: false, nextOffset: 0 });
                await Promise.resolve();
            });
            const emptyNotice = container.querySelector('.android-notice') as HTMLElement;
            expect(emptyNotice.getAttribute('role')).toBe('status');
            expect(emptyNotice.getAttribute('aria-live')).toBe('polite');

            // 3) Initial load error uses role="alert" without conflicting aria-live
            getTracksSpy.mockRejectedValueOnce(new Error('network error'));
            const refreshBtn = container.querySelector('button[aria-label="android.actions.refresh"]') as HTMLButtonElement;
            await act(async () => {
                refreshBtn.click();
                await Promise.resolve();
            });
            const errorNotice = container.querySelector('.android-notice') as HTMLElement;
            expect(errorNotice.getAttribute('role')).toBe('alert');
            expect(errorNotice.getAttribute('aria-live')).toBeNull();

            // 4) Load page 1 with hasMore=true, then fail loadMore -> shows role="alert" + retry button -> retry succeeds
            getTracksSpy
                .mockResolvedValueOnce({ items: [firstTrack], hasMore: true, nextOffset: 1 })
                .mockRejectedValueOnce(new Error('page 2 failed'))
                .mockResolvedValueOnce({ items: [secondTrack], hasMore: false, nextOffset: 2 });

            await act(async () => {
                refreshBtn.click();
                await Promise.resolve();
            });

            const loadMoreBtn = Array.from(container.querySelectorAll('button')).find(
                btn => btn.textContent?.includes('android.streaming.loadMore'),
            ) as HTMLButtonElement;
            expect(loadMoreBtn).toBeDefined();

            await act(async () => {
                loadMoreBtn.click();
                await Promise.resolve();
            });

            const loadMoreAlert = container.querySelector('[data-testid="android-collection-load-more-error"]') as HTMLElement | null;
            expect(loadMoreAlert).not.toBeNull();
            expect(loadMoreAlert?.getAttribute('role')).toBe('alert');

            const retryBtn = container.querySelector('[data-testid="android-collection-load-more-retry"]') as HTMLButtonElement;
            await act(async () => {
                retryBtn.click();
                await Promise.resolve();
            });
            expect(container.querySelector('[data-testid="android-collection-load-more-error"]')).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('supports full keyboard navigation, roving tabIndex, and focus restoration in LocalTrackSortMenu', async () => {
        const onFieldChange = vi.fn();
        await act(async () => {
            root.render(React.createElement(LocalTrackSortMenu, {
                field: 'fileLastModified',
                onFieldChange,
            }));
        });

        const trigger = container.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement;
        expect(trigger.getAttribute('aria-expanded')).toBe('false');

        // Open menu -> focus moves to active menuitemradio (index 1: fileLastModified)
        await act(async () => {
            trigger.click();
        });
        const menu = container.querySelector('[role="menu"]') as HTMLElement;
        const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
        expect(items.length).toBe(3);
        expect(document.activeElement).toBe(items[1]);
        expect(items[0].tabIndex).toBe(-1);
        expect(items[1].tabIndex).toBe(0);
        expect(items[2].tabIndex).toBe(-1);

        // ArrowDown -> index 2 -> wraps to index 0
        await act(async () => {
            menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(items[2]);
        expect(items[2].tabIndex).toBe(0);

        await act(async () => {
            menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(items[0]);

        // ArrowUp wraps back to index 2
        await act(async () => {
            menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(items[2]);

        // Home -> index 0, End -> index 2
        await act(async () => {
            menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(items[0]);

        await act(async () => {
            menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(items[2]);

        // Escape closes menu and restores focus to trigger
        await act(async () => {
            menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);

        // Re-open and press Tab -> closes menu and restores focus to trigger
        await act(async () => {
            trigger.click();
        });
        const reopenedMenu = container.querySelector('[role="menu"]') as HTMLElement;
        await act(async () => {
            reopenedMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);

        // Re-open and select an option -> calls onFieldChange, closes menu, and restores focus to trigger
        await act(async () => {
            trigger.click();
        });
        const thirdItem = container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[2];
        await act(async () => {
            thirdItem.click();
        });
        expect(onFieldChange).toHaveBeenCalledWith('albumTrack');
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);
    });

    it('enforces 44px Android and coarse-pointer touch targets for WallTools and global settings form controls', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');

        // WallTools Android 44px controls
        expect(css).toContain("html[data-android-app='true'] .lattice-tools-slider-icon");
        expect(css).toContain("html[data-android-app='true'] .lattice-tools-lights-toggle");
        expect(css).toContain("html[data-android-app='true'] .lattice-tools-help-trigger");
        expect(css).toContain("html[data-android-app='true'] .lattice-tools-quick-action");

        // Global 44px form controls (.st-slider, ColorPicker HEX in .st-window/.st-pop, ConsoleLogPanel input[type='search'])
        expect(css).toMatch(/html\[data-android-app='true'\]\s+\.st-window\s+\.st-slider\s*\{[^}]*height:\s*44px;[^}]*min-height:\s*44px;/s);
        expect(css).toMatch(/html\[data-android-app='true'\]\s+\.st-window\s+\.st-color-hex-field,\s*html\[data-android-app='true'\]\s+\.st-pop\s+\.st-color-hex-field\s*\{[^}]*min-height:\s*46px;/s);
        expect(css).toMatch(/html\[data-android-app='true'\]\s+\.st-window\s+\.st-color-hex-input,\s*html\[data-android-app='true'\]\s+\.st-pop\s+\.st-color-hex-input\s*\{[^}]*min-height:\s*44px;/s);
        expect(css).toContain("html[data-android-app='true'] .st-window .st-row input[type='search']");
        expect(css).toContain("html[data-android-app='true'] .st-window .st-console-search");
        expect(css).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.st-window\s+\.st-slider\s*\{[^}]*height:\s*44px;[\s\S]*?\.st-pop\s+\.st-color-hex-field\s*\{[^}]*min-height:\s*46px;[\s\S]*?\.st-pop\s+\.st-color-hex-input\s*\{[^}]*min-height:\s*44px;[\s\S]*?\.st-window\s+\.st-row\s+input\[type='search'\]/s);
    });

    it('converges androidLibrary.css and android.css theme tokens while preserving WebView 110 fallbacks and 1A/2A/3A frozen regions', () => {
        const androidCss = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        const libraryCss = readFileSync(resolve(process.cwd(), 'src/components/android/androidLibrary.css'), 'utf8');

        // Touch library mark & neutral page mix.
        expect(libraryCss).toContain('--library-mark: var(--text-accent, #f7c918);');
        expect(libraryCss).toContain('--library-mark: var(--text-accent, #1f5bc6);');
        expect(libraryCss).not.toContain('#827c71');
        expect(libraryCss).not.toContain('#fff6e5');
        expect(libraryCss).toContain('--library-page: color-mix(in srgb, var(--bg-color, #070707) 96%, var(--android-ink));');
        expect(libraryCss).toContain('--library-page: color-mix(in srgb, var(--bg-color, #f5f5f4) 97%, var(--android-ink));');

        // Mini player 44px touch target & flex-column sheet drawer.
        expect(androidCss).toMatch(/\.android-mini-open\s*\{[^}]*min-height:\s*44px;/s);
        expect(androidCss).toMatch(/\.android-sheet\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/s);

        // Player overlay @supports dynamic glass tokens + preserved WebView 110 fallback.
        expect(androidCss).toContain('--android-glass-bg: linear-gradient(180deg, rgba(28, 32, 46, 0.72) 0%, rgba(16, 19, 30, 0.64) 100%);');
        const glassSupportsMatch = androidCss.match(/@supports \(color: color-mix\(in srgb, #000, #fff\)\)\s*\{\s*\.android-player-overlay\s*\{[\s\S]*?\.android-player-overlay\.is-daylight\s*\{[\s\S]*?\}\s*\}/);
        expect(glassSupportsMatch).not.toBeNull();
        const glassSupportsBlock = glassSupportsMatch?.[0] ?? '';
        expect(glassSupportsBlock).toContain('--android-glass-bg:');
        expect(glassSupportsBlock).toContain('--android-glass-bg-active:');
        expect(glassSupportsBlock).toContain('--android-glass-shadow:');

        // Daylight expanded accordion specificity override inside @supports + preserved fallback & sticky.
        expect(androidCss).toContain('.android-touch-home.is-daylight .android-accordion-bar.is-expanded {\n    background: #e6e5e2;\n}');
        expect(androidCss).toMatch(/@supports \(color: color-mix\(in srgb, #000, #fff\)\)\s*\{\s*\.android-accordion-bar\.is-expanded,\s*\.android-touch-home\.is-daylight \.android-accordion-bar\.is-expanded\s*\{\s*background:\s*var\(--android-paper\);\s*\}\s*\}/);
        expect(androidCss).toMatch(/\.android-accordion-bar\.is-expanded\s*\{[^}]*position:\s*sticky;/s);

        // 1A / 2A frozen selectors remain intact.
        expect(androidCss).toContain('.android-utility-dock');
        expect(androidCss).toContain('.android-load-more-rule');

        // Dynamic color-mix overrides for split text shadow, switch track/thumb, daylight queue accent, and high-contrast dark queue active title.
        expect(glassSupportsBlock).toContain('--android-split-text-shadow: 0 1px 10px color-mix(in srgb, var(--bg-color, #070707) 56%, transparent)');
        expect(glassSupportsBlock).toContain('--android-split-text-shadow: 0 1px 10px color-mix(in srgb, var(--bg-color, #f5f5f4) 72%, transparent)');
        // WebView 110 static fallbacks remain preserved outside @supports.
        expect(androidCss).toContain('--android-split-text-shadow: 0 1px 10px rgba(4, 6, 14, 0.56), 0 1px 2px rgba(4, 6, 14, 0.42);');
        expect(androidCss).toContain('--android-split-text-shadow: 0 1px 10px rgba(255, 255, 255, 0.72), 0 1px 2px rgba(255, 255, 255, 0.52);');
        expect(androidCss).toContain('--android-switch-track-on: #0284c7;');
        expect(androidCss).toContain('--android-switch-track-on: #0369a1;');
        expect(androidCss).toContain('--android-queue-active-accent: #7c2d12;');
        expect(androidCss).toMatch(/\.android-queue-row\.is-active\s+\.android-queue-row-title\s*\{\s*color:\s*var\(--android-ink\);/);
        expect(androidCss).toMatch(/\.android-surface-tokens:where\(:not\(\.android-touch-home\)\)\s*\{\s*background:\s*transparent;\s*\}/);
        expect(androidCss).not.toMatch(/:where\(\.android-surface-tokens:not\(\.android-touch-home\)\)/);
        const surfaceTokensIndex = androidCss.indexOf('.android-surface-tokens,\n.android-touch-home {');
        const transparentOverrideIndex = androidCss.indexOf('.android-surface-tokens:where(:not(.android-touch-home))');
        const darkScrimBottomIndex = androidCss.indexOf('.android-hud-scrim-bottom {');
        const daylightScrimBottomIndex = androidCss.indexOf('.android-hud-scrim-bottom.is-daylight {');
        expect(surfaceTokensIndex).toBeGreaterThan(-1);
        expect(transparentOverrideIndex).toBeGreaterThan(surfaceTokensIndex);
        expect(darkScrimBottomIndex).toBeGreaterThan(transparentOverrideIndex);
        expect(daylightScrimBottomIndex).toBeGreaterThan(transparentOverrideIndex);
    });

    it('forwards active custom theme CSS variables into AndroidCookieLoginDialog Portal root and falls back cleanly without external theme', async () => {
        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('Bandcamp');
        vi.spyOn(omni, 'getLoginForm').mockReturnValue({
            fields: [{ key: 'cookie', labelKey: 'cookie', placeholderKey: 'placeholder' }],
        } as unknown as ReturnType<typeof omni.getLoginForm>);
        vi.spyOn(omni, 'confirmsLoginInBrowser').mockReturnValue(true);

        const account = makeAccountController();
        const warmPaperTheme = {
            name: 'Warm Paper',
            backgroundColor: '#f4ead5',
            primaryColor: '#3a291a',
            secondaryColor: '#6f563d',
            accentColor: '#c2591a',
            fontStyle: 'sans' as const,
            animationIntensity: 'normal' as const,
        };

        await act(async () => {
            root.render(
                React.createElement(
                    SettingsKitThemeContext.Provider,
                    { value: { isDaylight: true, theme: warmPaperTheme } },
                    React.createElement(AndroidCookieLoginDialog, {
                        isOpen: true,
                        providerId: 'bandcamp',
                        account,
                        isDaylight: true,
                        onClose: vi.fn(),
                    }),
                ),
            );
        });

        const themedBackdrop = document.body.querySelector('[data-testid="android-cookie-login-dialog"]') as HTMLElement | null;
        expect(themedBackdrop).not.toBeNull();
        expect(themedBackdrop?.style.getPropertyValue('--bg-color')).toBe('#f4ead5');
        expect(themedBackdrop?.style.getPropertyValue('--text-primary')).toBe('#3a291a');
        expect(themedBackdrop?.style.getPropertyValue('--text-secondary')).toBe('#6f563d');
        expect(themedBackdrop?.style.getPropertyValue('--text-accent')).toBe('#c2591a');

        // Without external theme context, no dark hardcoded inline CSS vars leak into the daylight Portal root.
        await act(async () => {
            root.render(
                React.createElement(AndroidCookieLoginDialog, {
                    isOpen: true,
                    providerId: 'bandcamp',
                    account,
                    isDaylight: true,
                    onClose: vi.fn(),
                }),
            );
        });

        const fallbackBackdrop = document.body.querySelector('[data-testid="android-cookie-login-dialog"]') as HTMLElement | null;
        expect(fallbackBackdrop).not.toBeNull();
        expect(fallbackBackdrop?.style.getPropertyValue('--bg-color')).toBe('');
        expect(fallbackBackdrop?.style.getPropertyValue('--text-primary')).toBe('');
    });

    it('injects --android-fullscreen-hud-top/bottom and data-android-fullscreen-hud-visible in fullscreen stage, toggles on idle, and cleans up on stage exit or unmount', async () => {
        vi.useFakeTimers();
        const rootEl = document.documentElement;
        const origInnerWidth = window.innerWidth;
        const origInnerHeight = window.innerHeight;
        let headerHeight = 84.2;
        let footerHeight = 278.4;
        const observerCallbacks: Array<() => void> = [];
        const observedNodes: Element[] = [];
        const disconnectSpy = vi.fn();

        class MockResizeObserver {
            private readonly cb: () => void;
            constructor(cb: () => void) {
                this.cb = cb;
                observerCallbacks.push(cb);
            }
            observe(target: Element) {
                observedNodes.push(target);
            }
            unobserve() {
                // noop
            }
            disconnect() {
                disconnectSpy();
            }
        }

        vi.stubGlobal('ResizeObserver', MockResizeObserver);
        const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const testId = this.getAttribute('data-testid');
            if (testId === 'android-player-header') {
                return { top: 0, left: 0, right: 390, bottom: headerHeight, width: 390, height: headerHeight, x: 0, y: 0, toJSON: () => ({}) };
            }
            if (testId === 'android-player-footer') {
                return { top: 844 - footerHeight, left: 0, right: 390, bottom: 844, width: 390, height: footerHeight, x: 0, y: 844 - footerHeight, toJSON: () => ({}) };
            }
            return origGetBoundingClientRect.call(this);
        });

        try {
            Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
            Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
            useAndroidUiStore.setState({ stageStyle: 'fullscreen' });

            const song = makeSong('track-hud', 'Fullscreen Safe Area');
            const currentTime = motionValue(12);
            const renderOverlay = (playerState: PlayerState) => React.createElement(AndroidPlayerOverlay, {
                currentSong: song,
                coverUrl: null,
                playerState,
                currentTime,
                duration: 215,
                loopMode: 'off',
                isLiked: false,
                visualizerMode: 'classic',
                audioQuality: 'standard',
                playQueue: [song],
                onBack: vi.fn(),
                onTogglePlay: vi.fn(),
                onPrevTrack: vi.fn(),
                onNextTrack: vi.fn(),
                onSeek: vi.fn(),
                onToggleLoop: vi.fn(),
                onToggleLike: vi.fn(),
                onVisualizerModeChange: vi.fn(),
                onAudioQualityChange: vi.fn(),
                onPlaySong: vi.fn(),
            });

            await act(async () => {
                root.render(renderOverlay(PlayerState.PLAYING));
            });

            expect(rootEl.getAttribute('data-android-stage')).toBe('fullscreen');
            expect(rootEl.getAttribute('data-android-fullscreen-hud-visible')).toBe('true');
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-top')).toBe('85px');
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-bottom')).toBe('279px');
            expect(observedNodes.some(el => el.getAttribute('data-testid') === 'android-player-header')).toBe(true);
            expect(observedNodes.some(el => el.getAttribute('data-testid') === 'android-player-footer')).toBe(true);

            // ResizeObserver updates CSS variables dynamically when footer/header height changes.
            headerHeight = 92;
            footerHeight = 296.1;
            await act(async () => {
                for (const cb of observerCallbacks) cb();
            });
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-top')).toBe('92px');
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-bottom')).toBe('297px');

            // After 3.5s idle while playing, visibility attribute flips to 'false' so foreground safe-area expands.
            await act(async () => {
                vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
            });
            expect(rootEl.getAttribute('data-android-fullscreen-hud-visible')).toBe('false');

            // Switching to split-landscape clears fullscreen HUD attributes and CSS vars immediately.
            Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 });
            Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 768 });
            await act(async () => {
                window.dispatchEvent(new Event('resize'));
                vi.advanceTimersByTime(100);
                useAndroidUiStore.setState({ stageStyle: 'split' });
            });
            expect(rootEl.getAttribute('data-android-stage')).toBe('split-landscape');
            expect(rootEl.getAttribute('data-android-fullscreen-hud-visible')).toBeNull();
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-top')).toBe('');
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-bottom')).toBe('');
            expect(disconnectSpy).toHaveBeenCalled();

            // Return to fullscreen, then unmount -> attributes and CSS vars are fully cleaned up.
            Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
            Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
            await act(async () => {
                window.dispatchEvent(new Event('resize'));
                vi.advanceTimersByTime(100);
                useAndroidUiStore.setState({ stageStyle: 'fullscreen' });
            });
            expect(rootEl.getAttribute('data-android-fullscreen-hud-visible')).toBe('false');
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-bottom')).toBe('297px');

            await act(async () => {
                root.unmount();
            });
            expect(rootEl.getAttribute('data-android-fullscreen-hud-visible')).toBeNull();
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-top')).toBe('');
            expect(rootEl.style.getPropertyValue('--android-fullscreen-hud-bottom')).toBe('');

            // CSS contract: foreground safe-area avoids HUD while [data-visualizer-style] stays 100% full-bleed.
            const androidCss = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
            expect(androidCss).toContain("html[data-android-stage='fullscreen'][data-android-fullscreen-hud-visible='true'] [data-testid='player-visual-surface'] [data-visualizer-safe-area='true']");
            expect(androidCss).toContain('top: var(--android-fullscreen-hud-top, 0px) !important;');
            expect(androidCss).toContain('bottom: var(--android-fullscreen-hud-bottom, 0px) !important;');
            expect(androidCss).toContain('bottom: calc(var(--android-fullscreen-hud-bottom, 0px) + 12px) !important;');
            expect(androidCss).toContain('top: calc(var(--android-fullscreen-hud-top, 0px) + 12px) !important;');
            expect(androidCss).toContain("html[data-android-stage='fullscreen'][data-android-fullscreen-hud-visible='false'] [data-testid='player-visual-surface'] [data-visualizer-safe-area='true']");
            expect(androidCss).toContain('top 420ms cubic-bezier(0.22, 1, 0.36, 1), bottom 420ms cubic-bezier(0.22, 1, 0.36, 1) !important;');
        } finally {
            Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origInnerWidth });
            Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: origInnerHeight });
            vi.unstubAllGlobals();
            vi.useRealTimers();
        }
    });
});
