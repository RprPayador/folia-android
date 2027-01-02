// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import LyricsTimelineModal from '../../../src/components/modal/LyricsTimelineModal';
import { RemoteActionButtons } from '../../../src/components/remote/RemoteActionButtons';
import EqualizerBandGrid from '../../../src/components/panelTab/equalizer/EqualizerBandGrid';
import type { RemoteActionsSnapshot } from '../../../src/types/remoteControl';

// test/unit/android/androidScrollbarHiding.test.ts
// Verifies Android WebView native scrollbar disabling contracts, android.css scoped hiding
// and scrollbar-gutter overrides, and component-level runtime gating without affecting desktop.

const read = (relativePath: string): string => readFileSync(path.resolve(__dirname, '../../..', relativePath), 'utf8');

let host: HTMLElement | null = null;
let root: Root | null = null;

type CapacitorWindow = Window & {
    Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string };
};

const setAndroidRuntime = (enabled: boolean) => {
    const win = window as CapacitorWindow;
    if (enabled) {
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        document.documentElement.setAttribute('data-android-app', 'true');
    } else {
        win.Capacitor = undefined;
        document.documentElement.removeAttribute('data-android-app');
    }
};

const render = async (element: React.ReactElement) => {
    if (!root) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    }
    const mountedRoot = root;
    await act(async () => {
        mountedRoot.render(element);
    });
};

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});

afterEach(async () => {
    await act(async () => {
        root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    setAndroidRuntime(false);
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('Android scrollbar hiding CSS and native contracts', () => {
    it('defines .android-scroll and html[data-android-app="true"] global hiding plus scrollbar-gutter override without wildcard thumb/track selectors', () => {
        const css = read('src/components/android/android.css');

        expect(css).toMatch(/\.android-scroll\s*\{[^}]*scrollbar-width:\s*none;[^}]*-ms-overflow-style:\s*none;/s);
        expect(css).toMatch(/\.android-scroll::-webkit-scrollbar\s*\{[^}]*display:\s*none;[^}]*width:\s*0;[^}]*height:\s*0;/s);

        expect(css).toMatch(
            /html\[data-android-app='true'\],\s*html\[data-android-app='true'\]\s*\*\s*\{[^}]*scrollbar-width:\s*none\s*!important;[^}]*-ms-overflow-style:\s*none\s*!important;/s,
        );
        expect(css).toMatch(
            /html\[data-android-app='true'\]::-webkit-scrollbar,\s*html\[data-android-app='true'\]\s*\*::-webkit-scrollbar\s*\{[^}]*display:\s*none\s*!important;[^}]*width:\s*0\s*!important;[^}]*height:\s*0\s*!important;/s,
        );
        expect(css).toMatch(
            /html\[data-android-app='true'\]\s+\.st-scroll[\s\S]*?scrollbar-gutter:\s*auto\s*!important;/,
        );

        // Must never use wildcard thumb/track selectors that could break range inputs or scrubbers.
        expect(css).not.toMatch(/\*::-webkit-scrollbar-thumb/);
        expect(css).not.toMatch(/\*::-webkit-scrollbar-track/);
        expect(css).not.toMatch(/\*::-webkit-slider-thumb/);
        expect(css).not.toMatch(/\[class\*=['"](thumb|track)['"]\]/);

        // Preserve scrubber, slider thumb, and subtle scroll-fade cues.
        expect(css).toContain('.android-scrubber');
        expect(css).toContain('.st-slider::-webkit-slider-thumb');
        expect(css).toContain('.android-sheet-scroll-fade');
    });

    it('disables native scrollbars in MainActivity, activity_main.xml, and SourceWebViewLoginDialog while keeping progressBar', () => {
        const mainActivity = read('android/app/src/main/java/top/izuna/foliamajor/android/MainActivity.kt');
        const activityMainXml = read('android/app/src/main/res/layout/activity_main.xml');
        const loginDialog = read('android/app/src/main/java/top/izuna/foliamajor/android/source/SourceWebViewLoginDialog.kt');
        const webViewFactory = read('android/app/src/main/java/top/izuna/foliamajor/android/source/SourceWebLoginWebViewFactory.kt');

        expect(mainActivity).toContain('internal fun applyWebViewScrollbarPolicy(webView: WebView)');
        expect(mainActivity).toContain('webView.isVerticalScrollBarEnabled = false');
        expect(mainActivity).toContain('webView.isHorizontalScrollBarEnabled = false');
        expect(mainActivity).toContain('applyWebViewScrollbarPolicy(webView)');

        expect(activityMainXml).toContain('android:scrollbars="none"');

        expect(webViewFactory).toContain('wv.isVerticalScrollBarEnabled = false');
        expect(webViewFactory).toContain('wv.isHorizontalScrollBarEnabled = false');
        expect(loginDialog).toContain('progressBar.progress = newProgress');
    });

    it('keeps SettingsModal webkit scrollbar classes gated to non-Android runtime via platform/runtime', () => {
        const settingsModal = read('src/components/modal/SettingsModal.tsx');
        expect(settingsModal).toContain("from '../../platform/runtime'");
        expect(settingsModal).not.toContain('utils/androidRuntime');
        expect(settingsModal).toMatch(
            /isAndroid\s*\?\s*'android-scroll[^']*'\s*:\s*'\[&::-webkit-scrollbar-thumb\]:rounded-full/,
        );
    });
});

describe('Android component-level scrollbar runtime gating', () => {
    it('omits scrollbar classes and inline scrollbar styles in LyricsTimelineModal on Android while keeping them on desktop', async () => {
        const currentTime = motionValue(0);

        setAndroidRuntime(true);
        await render(
            React.createElement(LyricsTimelineModal, {
                isOpen: true,
                onClose: () => {},
                lyrics: null,
                duration: 180,
                currentTime,
                onSeek: () => {},
                isDaylight: false,
            }),
        );

        const androidContainer = document.body.querySelector<HTMLDivElement>('div.overflow-y-auto.overflow-x-hidden');
        expect(androidContainer).not.toBeNull();
        expect(androidContainer?.className).not.toContain('scrollbar-thin');
        expect(androidContainer?.className).not.toContain('scrollbar-thumb-white/20');
        expect(androidContainer?.style.scrollbarWidth).toBe('');
        expect(androidContainer?.style.scrollbarColor).toBe('');

        setAndroidRuntime(false);
        await render(
            React.createElement(LyricsTimelineModal, {
                isOpen: true,
                onClose: () => {},
                lyrics: null,
                duration: 180,
                currentTime,
                onSeek: () => {},
                isDaylight: false,
            }),
        );

        const desktopContainer = document.body.querySelector<HTMLDivElement>('div.overflow-y-auto.overflow-x-hidden');
        expect(desktopContainer).not.toBeNull();
        expect(desktopContainer?.className).toContain('scrollbar-thin');
        expect(desktopContainer?.className).toContain('scrollbar-thumb-white/20');
        expect(desktopContainer?.style.scrollbarWidth).toBe('thin');
    });

    it('omits inline scrollbarWidth in RemoteActionButtons on Android while keeping it on desktop', async () => {
        const snapshot: RemoteActionsSnapshot = {
            epoch: 'ep-1',
            revision: 1,
            trackKey: null,
            items: [
                {
                    handle: 'act-1',
                    id: 'like',
                    label: { en: 'Like' },
                    icon: 'heart',
                    pressed: false,
                    disabled: false,
                    tone: 'normal',
                },
            ],
        };
        const classes = { base: 'btn', idle: 'idle', active: 'active', alert: 'alert' };

        setAndroidRuntime(true);
        await render(
            React.createElement(RemoteActionButtons, {
                snapshot,
                visible: true,
                isDaylight: false,
                className: 'remote-strip',
                classes,
                sendCommand: () => {},
            }),
        );

        const androidSlot = host?.querySelector<HTMLDivElement>('[data-folium-slot="remote-actions"]');
        expect(androidSlot).not.toBeNull();
        expect(androidSlot?.style.scrollbarWidth).toBe('');

        setAndroidRuntime(false);
        await render(
            React.createElement(RemoteActionButtons, {
                snapshot,
                visible: true,
                isDaylight: false,
                className: 'remote-strip',
                classes,
                sendCommand: () => {},
            }),
        );

        const desktopSlot = host?.querySelector<HTMLDivElement>('[data-folium-slot="remote-actions"]');
        expect(desktopSlot).not.toBeNull();
        expect(desktopSlot?.style.scrollbarWidth).toBe('thin');
    });

    it('omits [&::-webkit-scrollbar]:h-3 in EqualizerBandGrid on Android while preserving st-scroll and desktop height', async () => {
        const gains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

        setAndroidRuntime(true);
        await render(
            React.createElement(EqualizerBandGrid, {
                gains,
                onBandChange: () => {},
                onCommit: () => {},
            }),
        );

        const androidStrip = host?.querySelector<HTMLDivElement>('.st-scroll');
        expect(androidStrip).not.toBeNull();
        expect(androidStrip?.className).toContain('overflow-x-auto');
        expect(androidStrip?.className).not.toContain('[&::-webkit-scrollbar]:h-3');

        setAndroidRuntime(false);
        await render(
            React.createElement(EqualizerBandGrid, {
                gains,
                onBandChange: () => {},
                onCommit: () => {},
            }),
        );

        const desktopStrip = host?.querySelector<HTMLDivElement>('.st-scroll');
        expect(desktopStrip).not.toBeNull();
        expect(desktopStrip?.className).toContain('[&::-webkit-scrollbar]:h-3');
    });
});
