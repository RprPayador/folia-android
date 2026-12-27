// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/android/androidPositioningAndDialogs.test.ts
// Verifies Android positioning entry guards (bottom bar & now-playing card) and in-app
// replacements for blocking window.alert / window.confirm dialogs.

const mockUseImportedSnapshot = vi.hoisted(() => vi.fn());
const mockReadTemperaArchive = vi.hoisted(() => vi.fn());
const mockClearTemperaImage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('react-i18next', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, opts?: Record<string, unknown> | string) => {
                if (typeof opts === 'object' && opts !== null && 'count' in opts) {
                    return `${key}:${String(opts.count)}`;
                }
                return key;
            },
            i18n: { language: 'zh-CN', changeLanguage: vi.fn() },
        }),
    };
});

vi.mock('../../../src/services/localSongMetadataMatchService', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useImportedSnapshotForLocalSong: mockUseImportedSnapshot,
    };
});

vi.mock('../../../src/services/temperaImageArchive', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        readTemperaImageArchiveFile: mockReadTemperaArchive,
    };
});

vi.mock('../../../src/services/temperaLayerImages', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        clearTemperaLayerImage: mockClearTemperaImage,
    };
});

import { usePlayerBottomBarPositioningEntry } from '../../../src/hooks/usePlayerBottomBarPositioningEntry';
import { usePlayerBottomBarLayoutStore } from '../../../src/stores/usePlayerBottomBarLayoutStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useAppViewStore } from '../../../src/stores/useAppViewStore';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';
import {
    canPositionNowPlayingCard,
    useNowPlayingCardLayoutStore,
} from '../../../src/components/app/overlays/now-playing-toast/nowPlayingCardLayoutStore';
import { useNowPlayingCardPositioningEntry } from '../../../src/components/app/overlays/now-playing-toast/useNowPlayingCardPositioningEntry';
import { nowPlayingCardPositionCommand } from '../../../src/components/command-palette/commands/nowPlayingCardPositionCommand';
import { buildSettingsCommandContext } from '../../../src/components/app/command-palette-context/buildSettingsCommandContext';
import { FolderAutoMatchEditor } from '../../../src/components/local-library-entity/FolderAutoMatchEditor';
import TemperaImageLayerControls from '../../../src/components/visualizer/tempera/TemperaImageLayerControls';
import { SettingsKitThemeContext } from '../../../src/components/modal/settings/kit/kitTheme';
import type { LocalSong, SongResult, TemperaLayerImage } from '../../../src/types';

type RuntimeMode = 'android' | 'web';

const setRuntimeMode = (mode: RuntimeMode) => {
    const win = window as Window & {
        Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string };
    };
    if (mode === 'android') {
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        document.documentElement.setAttribute('data-android-app', 'true');
    } else {
        Reflect.deleteProperty(win, 'Capacitor');
        document.documentElement.removeAttribute('data-android-app');
    }
};

const SAMPLE_SONG = {
    id: 42,
    name: 'Test Track',
    artists: [{ name: 'Artist' }],
    album: { name: 'Album', picUrl: '' },
} as unknown as SongResult;

const SAMPLE_LOCAL_SONG = {
    id: 'local-1',
    title: 'Local Track',
    artist: 'Local Artist',
    album: 'Local Album',
    duration: 180,
    fileName: 'local.mp3',
    noAutoMatch: false,
    importedMetadata: { title: 'Local Track', artistNames: ['Local Artist'], albumName: 'Local Album' },
} as unknown as LocalSong;

const SAMPLE_TEMPERA_IMAGES: TemperaLayerImage[] = [
    { id: 'img-1', name: 'old.png', align: 'free', verticalAlign: 'bottom', scale: 0.7, opacity: 1 },
];

const SAMPLE_THEME = {
    name: 'Dark',
    description: 'Dark',
    primaryColor: '#f8fafc',
    secondaryColor: '#cbd5e1',
    accentColor: '#60a5fa',
    backgroundColor: '#0f172a',
    fontStyle: 'sans' as const,
    animationIntensity: 'normal' as const,
};

let host: HTMLElement | null = null;
let root: Root | null = null;

const render = async (element: React.ReactElement) => {
    if (!root) {
        host = document.createElement('div');
        host.className = 'st-window';
        document.body.appendChild(host);
        root = createRoot(host);
    }
    const activeRoot = root;
    await act(async () => {
        activeRoot.render(element);
    });
};

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
    Element.prototype.scrollIntoView = vi.fn();
    if (typeof ResizeObserver === 'undefined') {
        class StubResizeObserver {
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        (globalThis as unknown as { ResizeObserver: typeof StubResizeObserver }).ResizeObserver = StubResizeObserver;
    }
});

beforeEach(() => {
    setRuntimeMode('web');
    usePlayerBottomBarLayoutStore.setState({ isPositioning: false, positioningRequest: { seq: 0 } });
    useNowPlayingCardLayoutStore.setState({ isPositioning: false, requestSeq: 0 });
    useSettingsModalStore.setState({ settingsModalState: { isOpen: true, initialTab: 'options' } });
    useAppViewStore.setState({ view: 'home' });
    usePlaybackStore.setState({ currentSong: SAMPLE_SONG, transitionDisplay: null });
    useStatusMessageStore.setState({ message: null });
    mockUseImportedSnapshot.mockReset();
    mockReadTemperaArchive.mockReset();
    mockClearTemperaImage.mockClear();
});

afterEach(async () => {
    const activeRoot = root;
    if (activeRoot) {
        await act(async () => {
            activeRoot.unmount();
        });
    }
    host?.remove();
    root = null;
    host = null;
    setRuntimeMode('web');
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('Android positioning entry guards', () => {
    it('ignores bottom bar positioning requests on Android without closing settings or navigating', async () => {
        setRuntimeMode('android');
        const navigateToPlayer = vi.fn();
        const Host = () => {
            usePlayerBottomBarPositioningEntry(navigateToPlayer);
            return null;
        };

        await render(React.createElement(Host));
        await act(async () => {
            usePlayerBottomBarLayoutStore.getState().requestPositioning();
        });

        expect(usePlayerBottomBarLayoutStore.getState().isPositioning).toBe(false);
        expect(useSettingsModalStore.getState().settingsModalState.isOpen).toBe(true);
        expect(navigateToPlayer).not.toHaveBeenCalled();
    });

    it('ignores now playing card positioning requests on Android without closing settings or navigating', async () => {
        setRuntimeMode('android');
        const navigateToPlayer = vi.fn();
        const Host = () => {
            useNowPlayingCardPositioningEntry(navigateToPlayer);
            return null;
        };

        await render(React.createElement(Host));
        expect(canPositionNowPlayingCard()).toBe(false);
        expect(nowPlayingCardPositionCommand.isAvailable?.()).toBe(false);

        await act(async () => {
            useNowPlayingCardLayoutStore.getState().requestPositioning();
        });
        expect(useNowPlayingCardLayoutStore.getState().isPositioning).toBe(false);
        expect(useNowPlayingCardLayoutStore.getState().requestSeq).toBe(0);

        // Even if requestSeq is incremented directly, the entry hook still blocks on Android.
        await act(async () => {
            useNowPlayingCardLayoutStore.setState(state => ({ requestSeq: state.requestSeq + 1 }));
        });
        expect(useNowPlayingCardLayoutStore.getState().isPositioning).toBe(false);
        expect(useSettingsModalStore.getState().settingsModalState.isOpen).toBe(true);
        expect(navigateToPlayer).not.toHaveBeenCalled();
    });

    it('reports canStartPlayerBottomBarPositioning as false on Android and true on Web', () => {
        const deps = {
            currentSong: SAMPLE_SONG,
            toggleTransparentBackground: vi.fn(),
            toggleDaylightMode: vi.fn(),
            cycleLyricStaffPolicy: vi.fn(),
            cycleLyricStaffAbsorbMode: vi.fn(),
            canGenerateAITheme: false,
            isGeneratingTheme: false,
            generateAITheme: vi.fn(),
            themeGenerationSource: 'cover' as const,
            setThemeGenerationSource: vi.fn(),
            voiceInputPauseSupported: false,
            canUseTransitionPerformance: () => false,
        };

        setRuntimeMode('android');
        expect(buildSettingsCommandContext(deps).canStartPlayerBottomBarPositioning).toBe(false);

        setRuntimeMode('web');
        expect(buildSettingsCommandContext(deps).canStartPlayerBottomBarPositioning).toBe(true);
    });
});

describe('In-app replacements for blocking browser dialogs', () => {
    it('FolderAutoMatchEditor displays a dismissible inline error without calling window.alert when snapshot restore fails', async () => {
        const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        mockUseImportedSnapshot.mockRejectedValueOnce(new Error('restore failed'));

        await render(
            React.createElement(FolderAutoMatchEditor, {
                songs: [SAMPLE_LOCAL_SONG],
                assignments: [],
                isDaylight: false,
                onManualMatch: vi.fn(),
                onChanged: vi.fn().mockResolvedValue(undefined),
            }),
        );

        const restoreBtn = Array.from(host?.querySelectorAll('button') ?? []).find(button => (
            button.textContent?.includes('localMusic.useLocalInfoForSelected')
        ));
        expect(restoreBtn).toBeDefined();

        await act(async () => {
            restoreBtn?.click();
        });

        expect(alertSpy).not.toHaveBeenCalled();
        expect(consoleErrorSpy).toHaveBeenCalled();
        const alertBanner = host?.querySelector('[role="alert"]');
        expect(alertBanner?.textContent).toContain('localMusic.entityOperationFailed');
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'error',
            text: 'localMusic.entityOperationFailed',
        });

        const closeBtn = alertBanner?.querySelector('button');
        expect(closeBtn).not.toBeNull();
        await act(async () => {
            closeBtn?.click();
        });
        expect(host?.querySelector('[role="alert"]')).toBeNull();
    });

    it('TemperaImageLayerControls uses ConfirmDialog instead of window.confirm for replace import and respects cancel/confirm/concurrency', async () => {
        const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
        const onCommit = vi.fn();
        mockReadTemperaArchive.mockResolvedValue({
            layerImages: [
                { id: 'img-new', name: 'new.png', align: 'free', verticalAlign: 'bottom', scale: 0.7, opacity: 1 },
            ],
            skipped: 0,
            truncated: 0,
        });

        await render(
            React.createElement(
                SettingsKitThemeContext.Provider,
                { value: { isDaylight: false, theme: SAMPLE_THEME } },
                React.createElement(TemperaImageLayerControls, {
                    images: SAMPLE_TEMPERA_IMAGES,
                    depth: 'back',
                    frequency: 0.5,
                    rangeInputClass: '',
                    isDaylight: false,
                    onCommit,
                }),
            ),
        );

        // Open the Tempera image layer dialog.
        const openRow = host?.querySelector<HTMLElement>('[role="button"], button');
        expect(openRow).not.toBeNull();
        await act(async () => {
            openRow?.click();
        });

        const triggerReplaceImport = async (fileName: string) => {
            const importBtn = Array.from(document.body.querySelectorAll('button')).find(button => (
                button.textContent?.includes('options.temperaImportImages')
            ));
            expect(importBtn).toBeDefined();
            await act(async () => {
                importBtn?.click();
            });
            const replaceOption = Array.from(document.body.querySelectorAll('button')).find(button => (
                button.textContent?.includes('options.temperaImportReplaceImages')
            ));
            expect(replaceOption).toBeDefined();
            await act(async () => {
                replaceOption?.click();
            });
            const zipInput = Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type="file"]'))
                .find(input => input.accept.includes('.zip'));
            expect(zipInput).toBeDefined();
            const file = new File(['zip-bytes'], fileName, { type: 'application/zip' });
            Object.defineProperty(zipInput, 'files', { value: [file], configurable: true });
            await act(async () => {
                zipInput?.dispatchEvent(new Event('change', { bubbles: true }));
            });
        };

        // 1. Trigger replace import -> ConfirmDialog opens, window.confirm is NOT called.
        await triggerReplaceImport('backup-1.zip');
        expect(confirmSpy).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('options.temperaImportConfirmReplace:1');
        expect(mockReadTemperaArchive).not.toHaveBeenCalled();

        // 2. Cancel -> archive is not read and original pool remains intact.
        const cancelBtn = Array.from(document.body.querySelectorAll('button')).find(button => (
            button.textContent?.trim() === 'status.cancel'
        ));
        expect(cancelBtn).toBeDefined();
        await act(async () => {
            cancelBtn?.click();
        });
        expect(mockReadTemperaArchive).not.toHaveBeenCalled();

        // 3. Trigger again and confirm -> archive is read once and replaces the pool.
        await triggerReplaceImport('backup-2.zip');
        expect(document.body.textContent).toContain('options.temperaImportConfirmReplace:1');

        const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(button => (
            button.textContent?.trim() === 'status.confirm'
        ));
        expect(confirmBtn).toBeDefined();
        await act(async () => {
            confirmBtn?.click();
        });

        expect(confirmSpy).not.toHaveBeenCalled();
        expect(mockReadTemperaArchive).toHaveBeenCalledTimes(1);
    });
});
