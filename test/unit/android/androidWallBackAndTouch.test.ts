// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LatticePlaybackProvider, { type LatticePlaybackActions } from '../../../src/components/app/lattice/LatticePlaybackProvider';
import LatticeSectionFinder from '../../../src/components/app/lattice/LatticeSectionFinder';
import PosterWall from '../../../src/components/app/lattice/PosterWall';
import RadioWall from '../../../src/components/app/lattice/radio/RadioWall';
import type { LatticeTile } from '../../../src/components/app/lattice/latticeModel';
import type { WallSection } from '../../../src/components/app/lattice/wallLayout';
import {
    resolveBravaisAndroidBackStep,
    useBravaisStageAndroidBack,
    type BravaisAndroidInternalBackStep,
} from '../../../src/library/suites/bravais/BravaisStage';
import type { BravaisLayer } from '../../../src/library/suites/bravais/bravaisLayer';
import { useLoginWindowStore } from '../../../src/components/login/loginWindowStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import {
    getAndroidBackHandlerCount,
    registerAndroidBackHandler,
    runAndroidBackHandlers,
} from '../../../src/platform/runtime';

// test/unit/android/androidWallBackAndTouch.test.ts
// 验证 Lattice（PosterWall、LatticeSectionFinder、RadioWall）与 BravaisStage 的 Android 返回拦截阶梯、LIFO 顺序与高层弹窗让权。

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setNativeAndroid = (enabled: boolean) => {
    const win = window as unknown as { Capacitor?: unknown };
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        delete win.Capacitor;
    }
};

class ImmediateResizeObserver {
    private readonly cb: ResizeObserverCallback;

    constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
    }

    observe(target: Element) {
        this.cb(
            [{
                target,
                contentRect: { width: 1024, height: 768 } as DOMRectReadOnly,
            } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
        );
    }

    unobserve() {}

    disconnect() {}
}

const makeSongTile = (id: string, queueIndex: number, section: 'now' | 'upcoming' | 'played' = 'upcoming'): LatticeTile => ({
    kind: 'song',
    id,
    queueIndex,
    title: `Song ${id}`,
    artist: 'Artist',
    coverUrl: '',
    section,
    song: {
        id,
        name: `Song ${id}`,
        artists: [{ id: 'art-1', name: 'Artist' }],
        album: { id: 'alb-1', name: 'Album', coverUrl: '' },
        durationMs: 180_000,
    },
});

const makeSections = (): WallSection[] => ([
    {
        key: 'sec-1',
        heading: 'Featured',
        entries: [
            { index: 0, kind: 'song' },
            { index: 1, kind: 'song' },
        ],
    },
    {
        key: 'sec-2',
        heading: 'Recent',
        entries: [
            { index: 2, kind: 'song' },
            { index: 3, kind: 'song' },
        ],
    },
]);

const makePlaybackActions = (): LatticePlaybackActions => ({
    playback: {
        prev: vi.fn(),
        next: vi.fn(),
        toggleLoop: vi.fn(),
        shuffleQueue: vi.fn(),
        toggleSongLike: vi.fn(),
        isSongLiked: false,
        isFmMode: false,
    },
    loopMode: 'all',
    invokeCommandById: vi.fn(),
    canInvokeCommandById: vi.fn(() => false),
    fmDislike: vi.fn(),
});

const wrapWithLatticePlayback = (children: React.ReactNode) => React.createElement(LatticePlaybackProvider, {
    actions: makePlaybackActions(),
    currentSong: null,
    queue: [],
    lyrics: null,
    currentTime: motionValue(0),
    lyricCurrentTime: motionValue(0),
    duration: 180,
    onSeek: vi.fn(),
    isDaylight: false,
    children,
});

describe('Lattice & Bravais Android Back interception', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    let originalResizeObserver: typeof ResizeObserver | undefined;
    let originalMatchMedia: typeof window.matchMedia | undefined;

    beforeEach(() => {
        setNativeAndroid(true);
        originalResizeObserver = globalThis.ResizeObserver;
        globalThis.ResizeObserver = ImmediateResizeObserver as unknown as typeof ResizeObserver;
        originalMatchMedia = window.matchMedia;
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));
        container = document.createElement('div');
        document.body.appendChild(container);
        useSettingsModalStore.setState(state => ({
            settingsModalState: { ...state.settingsModalState, isOpen: false },
        }));
        useLoginWindowStore.setState({ isOpen: false });
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        document.querySelectorAll('[data-folia-keyboard-window]').forEach(el => el.remove());
        if (originalResizeObserver) {
            globalThis.ResizeObserver = originalResizeObserver;
        }
        if (originalMatchMedia) {
            window.matchMedia = originalMatchMedia;
        }
        useSettingsModalStore.setState(state => ({
            settingsModalState: { ...state.settingsModalState, isOpen: false },
        }));
        useLoginWindowStore.setState({ isOpen: false });
        setNativeAndroid(false);
        expect(getAndroidBackHandlerCount()).toBe(0);
    });

    it('dismisses LatticeSectionFinder dropdown on Android Back and yields to blocking overlays', async () => {
        const sections = makeSections();
        root = createRoot(container as HTMLDivElement);

        await act(async () => {
            root?.render(React.createElement(LatticeSectionFinder, {
                sections,
                current: 0,
                onChoose: vi.fn(),
            }));
        });

        expect(getAndroidBackHandlerCount()).toBe(0);

        const pill = container?.querySelector<HTMLButtonElement>('.lattice-sections-pill');
        expect(pill).not.toBeNull();
        await act(async () => {
            pill?.click();
        });
        expect(container?.querySelector('.lattice-sections-list')).not.toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(1);

        // Command palette / blocking modal takes precedence -> returns false and keeps dropdown open.
        const blockingModal = document.createElement('div');
        blockingModal.setAttribute('data-folia-keyboard-window', 'true');
        document.body.appendChild(blockingModal);
        expect(runAndroidBackHandlers()).toBe(false);
        expect(container?.querySelector('.lattice-sections-list')).not.toBeNull();
        blockingModal.remove();

        // Normal Android Back closes dropdown and consumes event.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(container?.querySelector('.lattice-sections-list')).toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(0);
    });

    it('does not register LatticeSectionFinder back handler outside Android runtime', async () => {
        setNativeAndroid(false);
        root = createRoot(container as HTMLDivElement);
        await act(async () => {
            root?.render(React.createElement(LatticeSectionFinder, {
                sections: makeSections(),
                current: 0,
                onChoose: vi.fn(),
            }));
        });
        const pill = container?.querySelector<HTMLButtonElement>('.lattice-sections-pill');
        await act(async () => {
            pill?.click();
        });
        expect(container?.querySelector('.lattice-sections-list')).not.toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(0);
    });

    it('dismisses LatticeSectionFinder before expanded PosterWall card in LIFO order, then lets wall exit', async () => {
        const tiles = [
            makeSongTile('s1', 0, 'now'),
            makeSongTile('s2', 1),
            makeSongTile('s3', 2),
            makeSongTile('s4', 3),
        ];
        const sections = makeSections();
        const onBack = vi.fn();
        root = createRoot(container as HTMLDivElement);

        await act(async () => {
            root?.render(wrapWithLatticePlayback(React.createElement(PosterWall, {
                tiles,
                sections,
                currentSong: null,
                onPlay: vi.fn(),
                onPlayFromWall: vi.fn(),
                onTogglePlayback: vi.fn(),
                onSeek: vi.fn(),
                onOpenPlayer: vi.fn(),
                onBack,
            })));
        });

        // Initially no expanded poster and no open section finder.
        expect(getAndroidBackHandlerCount()).toBe(0);

        // Expand a poster by clicking it.
        const poster = container?.querySelector<HTMLElement>('[data-instance-id]');
        expect(poster).not.toBeNull();
        await act(async () => {
            poster?.click();
        });
        expect(container?.querySelector('[data-instance-id].is-expanded')).not.toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(1);

        // Open section finder on top of expanded poster.
        const pill = container?.querySelector<HTMLButtonElement>('.lattice-sections-pill');
        expect(pill).not.toBeNull();
        await act(async () => {
            pill?.click();
        });
        expect(container?.querySelector('.lattice-sections-list')).not.toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(2);

        // Back #1: closes section finder only; poster stays expanded.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(container?.querySelector('.lattice-sections-list')).toBeNull();
        expect(container?.querySelector('[data-instance-id].is-expanded')).not.toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(1);

        // Settings modal open: PosterWall yields (returns false).
        useSettingsModalStore.setState(state => ({
            settingsModalState: { ...state.settingsModalState, isOpen: true },
        }));
        expect(runAndroidBackHandlers()).toBe(false);
        expect(container?.querySelector('[data-instance-id].is-expanded')).not.toBeNull();
        useSettingsModalStore.setState(state => ({
            settingsModalState: { ...state.settingsModalState, isOpen: false },
        }));

        // Back #2: collapses expanded poster; wall remains open.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
        });
        expect(container?.querySelector('[data-instance-id].is-expanded')).toBeNull();
        expect(getAndroidBackHandlerCount()).toBe(0);
        expect(onBack).not.toHaveBeenCalled();

        // Back #3: no internal handlers left -> returns false for outer Lattice exit.
        expect(runAndroidBackHandlers()).toBe(false);
    });

    it('returns RadioWall to now-playing card on Android Back when browse !== 0', async () => {
        const tiles = [
            makeSongTile('r1', 0, 'played'),
            makeSongTile('r2', 1, 'now'),
            makeSongTile('r3', 2, 'upcoming'),
        ];
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1024 });
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 768 });

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(wrapWithLatticePlayback(React.createElement(RadioWall, {
                    tiles,
                    isFm: true,
                    hidesUpcoming: false,
                    wrapsAround: false,
                    onPlay: vi.fn(),
                    onPlayFromWall: vi.fn(),
                    onTogglePlayback: vi.fn(),
                    onSeek: vi.fn(),
                    onOpenPlayer: vi.fn(),
                    onBack: vi.fn(),
                })));
            });

            // At browse === 0, no back handler is registered.
            expect(getAndroidBackHandlerCount()).toBe(0);

            // Browse to the next card (+1) via ArrowRight on the container.
            const radioContainer = container?.querySelector<HTMLDivElement>('.lattice-radio');
            expect(radioContainer).not.toBeNull();
            await act(async () => {
                radioContainer?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            });

            expect(getAndroidBackHandlerCount()).toBe(1);

            // Login window open -> RadioWall yields.
            useLoginWindowStore.setState({ isOpen: true });
            expect(runAndroidBackHandlers()).toBe(false);
            expect(getAndroidBackHandlerCount()).toBe(1);
            useLoginWindowStore.setState({ isOpen: false });

            // First Android Back calls backToNow() -> browse returns to 0 and unregisters handler.
            await act(async () => {
                expect(runAndroidBackHandlers()).toBe(true);
            });
            expect(getAndroidBackHandlerCount()).toBe(0);

            // Second Android Back is not consumed -> leaves RadioWall.
            expect(runAndroidBackHandlers()).toBe(false);
        } finally {
            Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
            Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
        }
    });

    it('resolves BravaisStage Android back ladder strictly as form -> focus-card -> panel -> view -> query -> null', () => {
        const makeLayer = (entries: Partial<NonNullable<BravaisLayer['entries']>> = {}): BravaisLayer => ({
            key: 'layer-1',
            surface: 'home',
            mode: 'infinite',
            items: [],
            isInteractive: true,
            seam: { title: 'Test', crumb: 'Test' },
            entries: {
                hasPanel: true,
                hasForm: false,
                hasViewMode: false,
                hasQuery: false,
                ...entries,
            },
        } as unknown as BravaisLayer);

        expect(resolveBravaisAndroidBackStep({
            layer: makeLayer({ hasForm: true, hasViewMode: true, hasQuery: true }),
            openPanel: 'layer-1',
            hasFocusCard: true,
        })).toBe('form');

        expect(resolveBravaisAndroidBackStep({
            layer: makeLayer({ hasForm: false, hasViewMode: true, hasQuery: true }),
            openPanel: 'layer-1',
            hasFocusCard: true,
        })).toBe('focus-card');

        expect(resolveBravaisAndroidBackStep({
            layer: makeLayer({ hasForm: false, hasViewMode: true, hasQuery: true }),
            openPanel: 'layer-1',
            hasFocusCard: false,
        })).toBe('panel');

        expect(resolveBravaisAndroidBackStep({
            layer: makeLayer({ hasForm: false, hasViewMode: true, hasQuery: true }),
            openPanel: null,
            hasFocusCard: false,
        })).toBe('view');

        expect(resolveBravaisAndroidBackStep({
            layer: makeLayer({ hasForm: false, hasViewMode: false, hasQuery: true }),
            openPanel: null,
            hasFocusCard: false,
        })).toBe('query');

        expect(resolveBravaisAndroidBackStep({
            layer: makeLayer({ hasForm: false, hasViewMode: false, hasQuery: false }),
            openPanel: null,
            hasFocusCard: false,
        })).toBeNull();
    });

    it('intercepts all 5 Bravais internal states in useBravaisStageAndroidBack and yields to blocking overlays', async () => {
        const lowerHandler = vi.fn(() => true);
        const unregisterLower = registerAndroidBackHandler(lowerHandler);
        const runBack = vi.fn();

        const Harness: React.FC<{ active: boolean; step: BravaisAndroidInternalBackStep | null }> = ({ active, step }) => {
            useBravaisStageAndroidBack({
                active,
                backStep: step,
                resolveCurrentStep: () => step,
                runBack,
            });
            return null;
        };

        try {
            root = createRoot(container as HTMLDivElement);
            const steps: BravaisAndroidInternalBackStep[] = ['form', 'focus-card', 'panel', 'view', 'query'];
            for (let i = 0; i < steps.length; i++) {
                await act(async () => {
                    root?.render(React.createElement(Harness, { active: true, step: steps[i] }));
                });
                expect(runAndroidBackHandlers()).toBe(true);
                expect(runBack).toHaveBeenCalledTimes(i + 1);
                expect(lowerHandler).toHaveBeenCalledTimes(0);
            }

            // Command palette / sheet blocking window yields to lower/outer handler.
            const palette = document.createElement('div');
            palette.setAttribute('data-folia-keyboard-window', 'true');
            document.body.appendChild(palette);
            expect(runAndroidBackHandlers()).toBe(true);
            expect(runBack).toHaveBeenCalledTimes(steps.length);
            expect(lowerHandler).toHaveBeenCalledTimes(1);
            palette.remove();

            // When no internal step remains (null), lower handler runs.
            await act(async () => {
                root?.render(React.createElement(Harness, { active: true, step: null }));
            });
            expect(runAndroidBackHandlers()).toBe(true);
            expect(runBack).toHaveBeenCalledTimes(steps.length);
            expect(lowerHandler).toHaveBeenCalledTimes(2);
        } finally {
            unregisterLower();
        }
    });
});
