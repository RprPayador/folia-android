// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAndroidGradleVersion } from '../../../dev/android/androidVersion.mjs';
import { shouldUsePhoneSourceTabIcons } from '../../../src/library/suites/bravais/BravaisSeamSourceIcon';
import {
    AndroidTouchLibraryReturnButton,
    TOUCH_LIBRARY_HINT_IDLE_MS,
} from '../../../src/components/android/AndroidTouchLibraryReturnButton';
import {
    ANDROID_RELEASES_URL,
    checkAndroidUpdates,
    compareAndroidVersions,
    formatReleaseNotesLines,
    parseAndroidReleasePayload,
    resolveSafeReleaseUrl,
} from '../../../src/services/androidUpdateService';
import {
    resolveAndroidDualLikeState,
    resolveAndroidQualityPickerState,
    shouldReplaceCloudLikeWithAddToPlaylist,
} from '../../../src/components/android/androidLikeState';
import { resolveAndroidShouldImmerse, shouldUseDarkAndroidBarIcons } from '../../../src/hooks/useAndroidNativeBridge';
import { resolveAndroidVersionSnapshot } from '../../../src/utils/androidRuntime';
import type { OnlineProviderAccountState } from '../../../src/stores/useOnlineProviderAccountStore';
import type { SongResult } from '../../../src/types';

// Unit tests covering the mobile UI & experience batch (Items 1, 3, 4, 6, 7, 9).

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

const onlineTrack = (id: string, providerId = 'cloud-source'): SongResult => ({
    id,
    name: `Song ${id}`,
    artists: [{ name: 'Artist' }],
    sourceRef: { kind: 'online', providerId, mediaId: id },
} as unknown as SongResult);

const localTrack = (songId: string): SongResult => ({
    id: `local:${songId}`,
    name: `Local ${songId}`,
    artists: [{ name: 'Local Artist' }],
    localRef: { songId },
    sourceRef: { kind: 'local', songId },
} as unknown as SongResult);

const stageTrack = (): SongResult => ({
    id: 'stage:1',
    name: 'External Stage',
    artists: [{ name: 'Stage' }],
    sourceRef: { kind: 'stage', stageId: 'stage-1' },
} as unknown as SongResult);

const makeAccount = (overrides: Partial<OnlineProviderAccountState> = {}): OnlineProviderAccountState => ({
    status: 'authenticated',
    user: { id: 'u1', nickname: 'Listener' },
    collections: [],
    likedSongIds: [],
    wantedLikes: {},
    hydration: 'ready',
    freshness: 'fresh',
    ...overrides,
});

describe('Item 1: phone source tab icons vs tablet/desktop text', () => {
    it('enables icon source tabs only on Android phone viewports', () => {
        expect(shouldUsePhoneSourceTabIcons(true, false)).toBe(true);
        expect(shouldUsePhoneSourceTabIcons(true, true)).toBe(false);
        expect(shouldUsePhoneSourceTabIcons(false, false)).toBe(false);
        expect(shouldUsePhoneSourceTabIcons(false, true)).toBe(false);
    });
});

describe('Item 3: AndroidTouchLibraryReturnButton auto-hide behavior', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.useRealTimers();
    });

    it('fades out after idle delay, wakes on interaction, and fades again', () => {
        const onReturn = vi.fn();
        act(() => {
            root.render(React.createElement(AndroidTouchLibraryReturnButton, { onReturn }));
        });

        const button = container.querySelector('[data-testid="android-touch-library-return"]') as HTMLButtonElement;
        expect(button).not.toBeNull();
        expect(button.dataset.idle).toBe('false');
        expect(button.className).toContain('opacity-100');

        // Still visible right before the 4.5s idle threshold.
        act(() => {
            vi.advanceTimersByTime(TOUCH_LIBRARY_HINT_IDLE_MS - 100);
        });
        expect(button.dataset.idle).toBe('false');

        // Fades out and disables pointer events after idle delay.
        act(() => {
            vi.advanceTimersByTime(150);
        });
        expect(button.dataset.idle).toBe('true');
        expect(button.className).toContain('opacity-0');
        expect(button.className).toContain('pointer-events-none');

        // Touch/pointer activity briefly wakes the hint again.
        act(() => {
            window.dispatchEvent(new Event('pointerdown'));
        });
        expect(button.dataset.idle).toBe('false');
        expect(button.className).toContain('opacity-100');

        // Clicking invokes return handler while visible.
        act(() => {
            button.click();
        });
        expect(onReturn).toHaveBeenCalledTimes(1);

        // Fades again after another idle period.
        act(() => {
            vi.advanceTimersByTime(TOUCH_LIBRARY_HINT_IDLE_MS + 50);
        });
        expect(button.dataset.idle).toBe('true');
    });
});

describe('Item 4 & Item 9: real Android version source and Folia Android update checks', () => {
    it('parses the single-source versionName and versionCode from android/app/build.gradle', () => {
        const gradlePath = resolve(process.cwd(), 'android/app/build.gradle');
        const parsed = parseAndroidGradleVersion(readFileSync(gradlePath, 'utf8'));
        expect(parsed.versionName).toMatch(/^\d+\.\d+\.\d+/);
        expect(parsed.versionName).not.toBe('0.0.1');
        expect(parsed.versionCode).toBeGreaterThanOrEqual(4);
    });

    it('distinguishes installed APK PackageInfo version from explicit web preview fallback', () => {
        const nativeSnap = resolveAndroidVersionSnapshot(
            { versionName: '0.0.5', versionCode: 5, packageName: 'top.izuna.foliamajor.android' },
            true,
            '0.0.4',
            4,
        );
        expect(nativeSnap).toEqual({
            version: '0.0.5',
            versionCode: 5,
            source: 'native-apk',
            isPreview: false,
        });

        const previewSnap = resolveAndroidVersionSnapshot(null, false, '0.0.4', 4);
        expect(previewSnap).toEqual({
            version: '0.0.4',
            versionCode: 4,
            source: 'web-preview',
            isPreview: true,
        });
    });

    it('compares semantic versions and sanitizes release links safely', () => {
        expect(compareAndroidVersions('0.0.4', '0.0.5')).toBe(-1);
        expect(compareAndroidVersions('v0.0.5', '0.0.5')).toBe(0);
        expect(compareAndroidVersions('0.1.0', '0.0.9')).toBe(1);
        expect(compareAndroidVersions('0.0.5-beta.1', '0.0.5')).toBe(-1);
        expect(compareAndroidVersions('0.0.5', '0.0.5-rc.1')).toBe(1);

        expect(resolveSafeReleaseUrl('https://github.com/RprPayador/folia-android/releases/tag/v0.0.5'))
            .toBe('https://github.com/RprPayador/folia-android/releases/tag/v0.0.5');
        expect(resolveSafeReleaseUrl('https://evil.example.com/fake.apk')).toBe(ANDROID_RELEASES_URL);
        expect(resolveSafeReleaseUrl('javascript:alert(1)')).toBe(ANDROID_RELEASES_URL);
    });

    it('parses release notes and reports update-available, up-to-date, offline, 404 fallback, and rate-limit states', async () => {
        const parsed = parseAndroidReleasePayload({
            tag_name: 'v0.0.5',
            name: 'Folia Android v0.0.5',
            body: '## Highlights\n- Faster poster wall\n- Unified immersive bars\n',
            html_url: 'https://github.com/RprPayador/folia-android/releases/tag/v0.0.5',
            published_at: '2026-12-07T10:00:00Z',
            prerelease: false,
        });
        expect(parsed?.version).toBe('0.0.5');
        expect(formatReleaseNotesLines(parsed?.body ?? '', 5)).toEqual([
            'Highlights',
            '• Faster poster wall',
            '• Unified immersive bars',
        ]);

        // Offline short-circuit
        const offlineResult = await checkAndroidUpdates({ currentVersion: '0.0.4', isOnline: () => false });
        expect(offlineResult.status).toBe('offline');

        // Update available
        const availableResult = await checkAndroidUpdates({
            currentVersion: '0.0.4',
            isOnline: () => true,
            fetchImpl: async () => new Response(JSON.stringify({
                tag_name: 'v0.0.5',
                name: 'Folia Android v0.0.5',
                body: '- New release',
                html_url: 'https://github.com/RprPayador/folia-android/releases/tag/v0.0.5',
                published_at: '2026-12-07T10:00:00Z',
                prerelease: false,
            }), { status: 200 }),
        });
        expect(availableResult.status).toBe('update-available');
        if (availableResult.status === 'update-available') {
            expect(availableResult.release.tagName).toBe('v0.0.5');
        }

        // Up to date
        const upToDateResult = await checkAndroidUpdates({
            currentVersion: '0.0.5',
            isOnline: () => true,
            fetchImpl: async () => new Response(JSON.stringify({
                tag_name: 'v0.0.5',
                name: 'Folia Android v0.0.5',
                body: '',
                html_url: 'https://github.com/RprPayador/folia-android/releases/tag/v0.0.5',
            }), { status: 200 }),
        });
        expect(upToDateResult.status).toBe('up-to-date');

        // 404 on /releases/latest falls back to /releases?per_page=5
        const fetchCalls: string[] = [];
        const fallbackResult = await checkAndroidUpdates({
            currentVersion: '0.0.4',
            isOnline: () => true,
            fetchImpl: async (input) => {
                fetchCalls.push(String(input));
                if (fetchCalls.length === 1) return new Response('{}', { status: 404 });
                return new Response(JSON.stringify([
                    { tag_name: 'v0.0.5-beta.1', name: 'Beta', draft: false, prerelease: true },
                ]), { status: 200 });
            },
        });
        expect(fetchCalls).toHaveLength(2);
        expect(fallbackResult.status).toBe('update-available');

        // Rate limited
        const rateLimited = await checkAndroidUpdates({
            currentVersion: '0.0.4',
            isOnline: () => true,
            fetchImpl: async () => new Response('{}', { status: 403 }),
        });
        expect(rateLimited).toMatchObject({ status: 'error', errorCode: 'rate-limited', httpStatus: 403 });
    });
});

describe('Item 6: separate Cloud Heart and Local Favorite state resolution', () => {
    const deps = {
        canLikeSong: () => true,
        getProviderLabel: () => 'Cloud Music',
    };

    it('keeps cloud heart and local favorite completely independent on authenticated online tracks', () => {
        const song = onlineTrack('1001');
        const accounts = {
            'cloud-source': makeAccount({ likedSongIds: ['1001'] }),
        };

        const cloudOnly = resolveAndroidDualLikeState(song, false, accounts, deps);
        expect(cloudOnly.cloud).toMatchObject({ liked: true, disabled: false, providerLabel: 'Cloud Music' });
        expect(cloudOnly.local).toMatchObject({ liked: false, disabled: false });

        const localOnly = resolveAndroidDualLikeState(song, true, { 'cloud-source': makeAccount({ likedSongIds: [] }) }, deps);
        expect(localOnly.cloud).toMatchObject({ liked: false, disabled: false });
        expect(localOnly.local).toMatchObject({ liked: true, disabled: false });

        // Optimistic wantedLikes overrides likedSongIds while request is in flight.
        const pendingUnlike = resolveAndroidDualLikeState(
            song,
            true,
            { 'cloud-source': makeAccount({ likedSongIds: ['1001'], wantedLikes: { '1001': false } }) },
            deps,
        );
        expect(pendingUnlike.cloud).toMatchObject({ liked: false, pending: true, disabled: false });
        expect(pendingUnlike.local).toMatchObject({ liked: true, disabled: false });
    });

    it('disables cloud heart explicitly when signed out or playing a local track while keeping local favorite active', () => {
        const song = onlineTrack('2002');
        const signedOut = resolveAndroidDualLikeState(
            song,
            false,
            { 'cloud-source': makeAccount({ status: 'anonymous', user: null, likedSongIds: ['2002'] }) },
            deps,
        );
        expect(signedOut.cloud).toMatchObject({ liked: false, disabled: true, disabledReason: 'signed-out' });
        expect(signedOut.local).toMatchObject({ liked: false, disabled: false });

        const localState = resolveAndroidDualLikeState(localTrack('local-1'), true, {}, deps);
        expect(localState.cloud).toMatchObject({ liked: false, disabled: true, disabledReason: 'non-online' });
        expect(localState.local).toMatchObject({ liked: true, disabled: false });

        const stageState = resolveAndroidDualLikeState(stageTrack(), false, {}, deps);
        expect(stageState.cloud).toMatchObject({ disabled: true, disabledReason: 'stage' });
        expect(stageState.local).toMatchObject({ disabled: true, disabledReason: 'stage' });

        // Non-NetEase sources without cloud likes and local tracks swap the dead heart for active "Add to Playlist".
        const unsupportedState = resolveAndroidDualLikeState(
            song,
            false,
            {},
            { canLikeSong: () => false, getProviderLabel: () => 'SoundCloud' },
        );
        expect(unsupportedState.cloud.disabledReason).toBe('unsupported');
        expect(shouldReplaceCloudLikeWithAddToPlaylist(unsupportedState.cloud)).toBe(true);
        expect(shouldReplaceCloudLikeWithAddToPlaylist(localState.cloud)).toBe(true);
        expect(shouldReplaceCloudLikeWithAddToPlaylist(signedOut.cloud)).toBe(false);
        expect(shouldReplaceCloudLikeWithAddToPlaylist(stageState.cloud)).toBe(false);
    });

    it('filters Android Player audio quality options dynamically per provider and resolves the active tier', () => {
        const qualityDeps = {
            getAudioQualityLevels: (providerId: string) => {
                if (providerId === 'bc-src') return ['standard'] as const;
                if (providerId === 'sc-src') return ['standard', 'high'] as const;
                return ['standard', 'high', 'lossless', 'hires'] as const;
            },
            resolveAudioQuality: (providerId: string, preferred: 'standard' | 'high' | 'ultra' | 'lossless' | 'hires') => {
                if (providerId === 'bc-src') return 'standard' as const;
                if (providerId === 'sc-src') return preferred === 'standard' ? 'standard' as const : 'high' as const;
                return preferred;
            },
            getProviderLabel: (providerId: string) => (providerId === 'bc-src' ? 'Bandcamp' : providerId === 'sc-src' ? 'SoundCloud' : 'NetEase'),
            getActiveProviderId: () => 'ne-src',
        };

        const bcTrack: SongResult = {
            ...onlineTrack('bc-1'),
            sourceRef: { kind: 'online', providerId: 'bc-src', mediaId: 'bc-1' },
        };
        const scTrack: SongResult = {
            ...onlineTrack('sc-1'),
            sourceRef: { kind: 'online', providerId: 'sc-src', mediaId: 'sc-1' },
        };
        const bcPicker = resolveAndroidQualityPickerState(bcTrack, 'lossless', qualityDeps);
        expect(bcPicker.options.map(o => o.id)).toEqual(['standard']);
        expect(bcPicker.activeQuality).toBe('standard');
        expect(bcPicker.providerLabel).toBe('Bandcamp');

        const scPicker = resolveAndroidQualityPickerState(scTrack, 'lossless', qualityDeps);
        expect(scPicker.options.map(o => o.id)).toEqual(['standard', 'high']);
        expect(scPicker.activeQuality).toBe('high');

        const localPicker = resolveAndroidQualityPickerState(localTrack('loc-1'), 'lossless', qualityDeps);
        expect(localPicker.options).toEqual([]);
        expect(localPicker.isOnlineTrack).toBe(false);
    });
});

describe('Item 7: unified immersive mode predicate', () => {
    it('uses the rendered theme contrast on Home and Lattice and keeps the Player icon polarity fixed', () => {
        for (const currentView of ['home', 'lattice'] as const) {
            expect(shouldUseDarkAndroidBarIcons({ currentView, backgroundColor: '#eee', isDaylight: false })).toBe(true);
            expect(shouldUseDarkAndroidBarIcons({ currentView, backgroundColor: '#121212', isDaylight: true })).toBe(false);
            expect(shouldUseDarkAndroidBarIcons({ currentView, backgroundColor: '#00ff00', isDaylight: false })).toBe(true);
            expect(shouldUseDarkAndroidBarIcons({ currentView, backgroundColor: '#0000ff', isDaylight: true })).toBe(false);
        }
        for (const backgroundColor of ['#000', '#fff']) {
            expect(shouldUseDarkAndroidBarIcons({ currentView: 'player', backgroundColor, isDaylight: false })).toBe(false);
        }
    });

    it('immerses Player, Lattice, and Bravais classic grid, while restoring bars on Touch Home or open overlays', () => {
        expect(resolveAndroidShouldImmerse({ currentView: 'player', useClassicGrid: false, isOverlayOpen: false })).toBe(true);
        expect(resolveAndroidShouldImmerse({ currentView: 'lattice', useClassicGrid: false, isOverlayOpen: false })).toBe(true);
        expect(resolveAndroidShouldImmerse({ currentView: 'home', useClassicGrid: true, isOverlayOpen: false })).toBe(true);
        expect(resolveAndroidShouldImmerse({ currentView: 'home', useClassicGrid: false, isOverlayOpen: false })).toBe(false);
        expect(resolveAndroidShouldImmerse({ currentView: 'player', useClassicGrid: false, isOverlayOpen: true })).toBe(false);
        expect(resolveAndroidShouldImmerse({ currentView: 'lattice', useClassicGrid: false, isOverlayOpen: true })).toBe(false);
        expect(resolveAndroidShouldImmerse({ currentView: 'home', useClassicGrid: true, isOverlayOpen: true })).toBe(false);
        expect(resolveAndroidShouldImmerse({ currentView: 'player', useClassicGrid: false, isOverlayOpen: false, isSearchOpen: true })).toBe(false);
        expect(resolveAndroidShouldImmerse({ currentView: 'lattice', useClassicGrid: false, isOverlayOpen: false, isSearchOpen: true })).toBe(false);
        expect(resolveAndroidShouldImmerse({ currentView: 'home', useClassicGrid: true, isOverlayOpen: false, isSearchOpen: true })).toBe(false);
    });
});
