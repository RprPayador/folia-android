// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidCookieLoginDialog } from '../../../src/components/android/AndroidCookieLoginDialog';
import { AndroidPlayerOverlay, AndroidScrubber } from '../../../src/components/android/AndroidPlayerOverlay';
import { AndroidTouchLibraryReturnButton } from '../../../src/components/android/AndroidTouchLibraryReturnButton';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { omni } from '../../../src/services/onlineMusic/omni';
import { PlayerState, type SongResult } from '../../../src/types';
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
        expect(dialog?.className).toContain('max-h-[calc(100dvh-2rem)]');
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
    });
});
