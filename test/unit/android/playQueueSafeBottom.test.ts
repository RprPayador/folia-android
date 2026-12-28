// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import { ANDROID_INSETS_CHANGED_EVENT } from '../../../src/utils/android/nativePlugin';
import { computeAndroidQueueListHeight } from '../../../src/utils/android/viewport';
import { PlayQueueSheet } from '../../../src/components/android/player/PlayQueueSheet';
import { QUEUE_ROW_HEIGHT, readSafeBottomPx } from '../../../src/components/android/player/playerUtils';

// Verifies bottom safe-area inset parsing in readSafeBottomPx and live PlayQueueSheet height updates on safe-area changes.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UNRESOLVED_SAFE_BOTTOM_EXPR = 'max(env(safe-area-inset-bottom, 0px), var(--android-safe-bottom, 0px))';

const makeSongs = (count: number): SongResult[] => Array.from({ length: count }, (_, index) => ({
    id: `queue-song-${index}`,
    name: `Track ${index + 1}`,
    artists: [{ name: `Artist ${index + 1}` }],
    album: { name: `Album ${index + 1}` },
    durationMs: 210_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: `queue-song-${index}` },
} as unknown as SongResult));

describe('Android play queue safe-bottom parsing and reactive sizing', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        document.documentElement.style.removeProperty('--folia-safe-bottom');
        document.documentElement.style.removeProperty('--android-safe-bottom');
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.documentElement.style.removeProperty('--folia-safe-bottom');
        document.documentElement.style.removeProperty('--android-safe-bottom');
    });

    it('resolves --android-safe-bottom pixels when --folia-safe-bottom is an unresolved max() expression', () => {
        document.documentElement.style.setProperty('--folia-safe-bottom', UNRESOLVED_SAFE_BOTTOM_EXPR);
        document.documentElement.style.setProperty('--android-safe-bottom', '48px');

        expect(readSafeBottomPx()).toBe(48);
    });

    it('evaluates env(safe-area-inset-bottom) via a temporary probe and cleans up the probe node', () => {
        document.documentElement.style.setProperty('--folia-safe-bottom', UNRESOLVED_SAFE_BOTTOM_EXPR);
        const initialBodyChildCount = document.body.childElementCount;

        const originalGetComputedStyle = window.getComputedStyle.bind(window);
        const computedStyleSpy = vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element: Element) => {
            const style = originalGetComputedStyle(element);
            if (element !== document.documentElement && element.getAttribute('aria-hidden') === 'true') {
                return Object.create(style, {
                    paddingBottom: { value: '34px', configurable: true },
                }) as CSSStyleDeclaration;
            }
            return style;
        });

        expect(readSafeBottomPx()).toBe(34);
        expect(document.body.childElementCount).toBe(initialBodyChildCount);

        // When both --android-safe-bottom and env() probe are present, returns the larger inset.
        document.documentElement.style.setProperty('--android-safe-bottom', '48px');
        expect(readSafeBottomPx()).toBe(48);
        expect(document.body.childElementCount).toBe(initialBodyChildCount);

        // Explicit probe element is also supported directly.
        const persistentProbe = document.createElement('div');
        persistentProbe.setAttribute('aria-hidden', 'true');
        document.documentElement.style.setProperty('--android-safe-bottom', '20px');
        expect(readSafeBottomPx(persistentProbe)).toBe(34);

        computedStyleSpy.mockRestore();
    });

    it('returns 0 for non-finite or negative values and handles missing DOM or getComputedStyle safely', () => {
        document.documentElement.style.setProperty('--folia-safe-bottom', 'NaN');
        document.documentElement.style.setProperty('--android-safe-bottom', 'invalid');
        expect(readSafeBottomPx()).toBe(0);

        document.documentElement.style.setProperty('--folia-safe-bottom', '-16px');
        document.documentElement.style.setProperty('--android-safe-bottom', '-24px');
        expect(readSafeBottomPx()).toBe(0);

        // Fallback to root.style when getComputedStyle is unavailable.
        document.documentElement.style.setProperty('--folia-safe-bottom', UNRESOLVED_SAFE_BOTTOM_EXPR);
        document.documentElement.style.setProperty('--android-safe-bottom', '36px');
        vi.stubGlobal('getComputedStyle', undefined);
        expect(readSafeBottomPx()).toBe(36);

        // Non-DOM / SSR environment returns 0 without throwing.
        vi.stubGlobal('document', undefined);
        expect(readSafeBottomPx()).toBe(0);
    });

    it('skips temporary probe mounting when document.body is null and falls back to --android-safe-bottom', () => {
        document.documentElement.style.setProperty('--folia-safe-bottom', UNRESOLVED_SAFE_BOTTOM_EXPR);
        document.documentElement.style.setProperty('--android-safe-bottom', '42px');
        const bodySpy = vi.spyOn(document, 'body', 'get').mockReturnValue(null as unknown as HTMLElement);

        expect(readSafeBottomPx()).toBe(42);
        bodySpy.mockRestore();
    });

    it('recomputes PlayQueueSheet virtual list height on initial non-zero safe bottom and folia-android-insets-changed events', async () => {
        const viewportHeight = 400;
        const songs = makeSongs(20);
        document.documentElement.style.setProperty('--folia-safe-bottom', UNRESOLVED_SAFE_BOTTOM_EXPR);
        document.documentElement.style.setProperty('--android-safe-bottom', '48px');

        const addWindowSpy = vi.spyOn(window, 'addEventListener');
        const removeWindowSpy = vi.spyOn(window, 'removeEventListener');

        // Disable MutationObserver in this test to verify folia-android-insets-changed alone drives re-sync.
        vi.stubGlobal('MutationObserver', undefined);

        await act(async () => {
            root.render(
                React.createElement(PlayQueueSheet, {
                    isOpen: true,
                    onClose: vi.fn(),
                    isDaylight: false,
                    isCompactLandscape: true,
                    reduceMicroMotion: true,
                    viewportHeight,
                    currentSong: songs[0],
                    playQueue: songs,
                    onPlaySong: vi.fn(),
                }),
            );
        });

        expect(addWindowSpy).toHaveBeenCalledWith(ANDROID_INSETS_CHANGED_EVENT, expect.any(Function));

        const getListEl = () => container.querySelector<HTMLElement>('.android-sheet-scroll-fade');
        const expectedInitialHeight = computeAndroidQueueListHeight(
            viewportHeight,
            songs.length,
            QUEUE_ROW_HEIGHT,
            48,
            true,
        );
        expect(getListEl()?.style.height).toBe(`${expectedInitialHeight}px`);

        // Simulate system navigation bar / posture inset increase followed by native insets broadcast.
        await act(async () => {
            document.documentElement.style.setProperty('--android-safe-bottom', '84px');
            window.dispatchEvent(new CustomEvent(ANDROID_INSETS_CHANGED_EVENT, {
                detail: { insets: { top: 0, right: 0, bottom: 84, left: 0 } },
            }));
        });

        const expectedUpdatedHeight = computeAndroidQueueListHeight(
            viewportHeight,
            songs.length,
            QUEUE_ROW_HEIGHT,
            84,
            true,
        );
        expect(expectedUpdatedHeight).toBeLessThan(expectedInitialHeight);
        expect(getListEl()?.style.height).toBe(`${expectedUpdatedHeight}px`);

        // Simulate switching back to gesture navigation (smaller bottom inset).
        await act(async () => {
            document.documentElement.style.setProperty('--android-safe-bottom', '16px');
            window.dispatchEvent(new CustomEvent(ANDROID_INSETS_CHANGED_EVENT, {
                detail: { insets: { top: 0, right: 0, bottom: 16, left: 0 } },
            }));
        });

        const expectedGestureHeight = computeAndroidQueueListHeight(
            viewportHeight,
            songs.length,
            QUEUE_ROW_HEIGHT,
            16,
            true,
        );
        expect(expectedGestureHeight).toBeGreaterThan(expectedUpdatedHeight);
        expect(getListEl()?.style.height).toBe(`${expectedGestureHeight}px`);

        await act(async () => {
            root.unmount();
        });
        expect(removeWindowSpy).toHaveBeenCalledWith(ANDROID_INSETS_CHANGED_EVENT, expect.any(Function));
    });
});
