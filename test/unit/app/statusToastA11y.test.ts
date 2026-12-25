// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Sparkles } from 'lucide-react';
import AppDialogs from '@/components/app/dialogs/AppDialogs';
import { buildAppDialogsModel } from '@/components/app/dialogs/buildAppDialogsModel';
import {
    beginStatusLoading,
    cancelStatusLoading,
    dropWaitingStatusLoaders,
    setStatusMessage,
    useStatusMessageStore,
} from '@/stores/useStatusMessageStore';
import type { StatusMessage } from '@/types';

// test/unit/app/statusToastA11y.test.ts
// Verifies AppDialogs pre-mounted dual live regions and StatusToast ARIA routing & countdown isolation.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('framer-motion', () => {
    const motionDiv = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { initial?: unknown; animate?: unknown; exit?: unknown; onUpdate?: unknown }>(
        ({ children, initial: _i, animate: _a, exit: _e, onUpdate: _u, ...rest }, ref) => (
            React.createElement('div', { ...rest, ref }, children)
        ),
    );
    const motionG = React.forwardRef<SVGGElement, React.SVGAttributes<SVGGElement>>(({ children, ...rest }, ref) => (
        React.createElement('g', { ...rest, ref }, children)
    ));
    const motionPath = React.forwardRef<SVGPathElement, React.SVGAttributes<SVGPathElement>>((props, ref) => (
        React.createElement('path', { ...props, ref })
    ));
    return {
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: { div: motionDiv, g: motionG, path: motionPath },
        useIsPresent: () => true,
        animate: () => ({ stop: () => undefined }),
        motionValue: (initial: unknown) => {
            let current = initial;
            return { get: () => current, set: (next: unknown) => { current = next; } };
        },
        useMotionValue: (initial: unknown) => {
            let current = initial;
            return { get: () => current, set: (next: unknown) => { current = next; } };
        },
        useTransform: () => 'scale(1)',
        useAnimationFrame: () => undefined,
    };
});

vi.mock('@/components/perfCheck/PerfCheckOffer', () => ({
    default: () => null,
}));
vi.mock('@/components/modal/SettingsModal', () => ({
    default: () => null,
}));
vi.mock('@/components/modal/lyric-match/LyricMatchDialog', () => ({
    default: () => null,
}));
vi.mock('@/components/modal/UnavailableReplacementDialog', () => ({
    default: () => null,
}));

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    dropWaitingStatusLoaders();
    setStatusMessage(null);
    document.body.replaceChildren();
    vi.useRealTimers();
});

const buildModel = (statusMsg: StatusMessage | null) => buildAppDialogsModel({
    statusMsg,
    isDaylight: false,
    isLyricMatchOpen: false,
    currentSong: null,
    wallpaperEntryConfirmDialog: {
        isOpen: false,
        title: '',
        description: '',
        confirmText: 'OK',
        cancelText: 'Cancel',
        isDaylight: false,
        onConfirm: () => undefined,
        onClose: () => undefined,
    },
    localSongs: [],
    closeLyricMatch: () => undefined,
    handleLyricMatchComplete: async () => undefined,
    handleLyricMatchPureMusicMarkChanged: async () => undefined,
    handleNaviLyricMatchComplete: async () => undefined,
    handleOnlineLyricMatchComplete: async () => undefined,
    pendingUnavailableReplacement: null,
    setPendingUnavailableReplacement: () => undefined,
    handleUnavailableReplacementConfirm: async () => undefined,
});

describe('AppDialogs & StatusToast live regions (WCAG 4.1.3)', () => {
    it('pre-mounts polite and assertive live region containers in document.body before any toast appears', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(React.createElement(AppDialogs, { model: buildModel(null) }));
        });

        const polite = document.body.querySelector('[data-testid="status-live-polite"]');
        const assertive = document.body.querySelector('[data-testid="status-live-assertive"]');
        expect(polite).not.toBeNull();
        expect(polite?.getAttribute('role')).toBe('status');
        expect(polite?.getAttribute('aria-live')).toBe('polite');

        expect(assertive).not.toBeNull();
        expect(assertive?.getAttribute('role')).toBe('alert');
        expect(assertive?.getAttribute('aria-live')).toBe('assertive');
        expect(document.body.querySelector('.status-toast')).toBeNull();
    });

    it('routes error to assertive alert and success/info/activity to polite status with hidden decorative icons', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const renderFromStore = () => {
            act(() => {
                root!.render(React.createElement(AppDialogs, { model: buildModel(useStatusMessageStore.getState().message) }));
            });
        };

        setStatusMessage({ type: 'error', text: 'SAF export failed', actionLabel: 'Retry', actionIcon: Sparkles, onAction: () => undefined });
        renderFromStore();
        const assertive = document.body.querySelector('[data-testid="status-live-assertive"]')!;
        const polite = document.body.querySelector('[data-testid="status-live-polite"]')!;

        let toast = assertive.querySelector('.status-toast')!;
        expect(toast).not.toBeNull();
        expect(polite.querySelector('.status-toast')).toBeNull();
        expect(toast.getAttribute('role')).toBe('alert');
        expect(toast.getAttribute('aria-live')).toBe('assertive');
        for (const svg of Array.from(toast.querySelectorAll('svg'))) {
            expect(svg.getAttribute('aria-hidden')).toBe('true');
        }

        setStatusMessage({ type: 'success', text: 'Copied to clipboard' });
        renderFromStore();
        toast = polite.querySelector('.status-toast')!;
        expect(toast).not.toBeNull();
        expect(assertive.querySelector('.status-toast')).toBeNull();
        expect(toast.getAttribute('role')).toBe('status');
        expect(toast.getAttribute('aria-live')).toBe('polite');
        expect(toast.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        setStatusMessage({ type: 'info', text: 'Playlist synced' });
        renderFromStore();
        toast = polite.querySelector('.status-toast')!;
        expect(toast.getAttribute('role')).toBe('status');
        expect(toast.getAttribute('aria-live')).toBe('polite');
        expect(toast.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        vi.useFakeTimers();
        const loading = beginStatusLoading('Exporting lyrics');
        vi.advanceTimersByTime(350);
        renderFromStore();
        toast = polite.querySelector('.status-toast')!;
        expect(toast).not.toBeNull();
        expect(toast.getAttribute('role')).toBe('status');
        expect(toast.getAttribute('aria-live')).toBe('polite');
        cancelStatusLoading(loading);
    });

    it('isolates countdown seconds, buttons, and expandable details with aria-live="off"', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(
                React.createElement(AppDialogs, {
                    model: buildModel({
                        type: 'error',
                        text: 'Playback error',
                        note: 'Auto-skipping soon',
                        quote: { text: 'Upstream 403 error', code: '403' },
                        countdown: { text: 'Skipping in 5s', seconds: 5, totalMs: 5000 },
                        actionLabel: 'Skip',
                        onAction: () => undefined,
                    }),
                }),
            );
        });

        const toast = document.body.querySelector('.status-toast')!;
        expect(toast.getAttribute('role')).toBe('alert');
        expect(toast.querySelector('.status-toast-buttons')?.getAttribute('aria-live')).toBe('off');
        expect(toast.querySelector('.status-toast-seconds')?.getAttribute('aria-live')).toBe('off');
        expect(toast.querySelector('.status-toast-more')?.getAttribute('aria-live')).toBe('off');
        expect(toast.querySelector('.status-toast-countdown')?.getAttribute('aria-live')).toBe('off');
    });

    it('remounts the toast node inside the pre-mounted live region when identical text is emitted with a new nonce', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(React.createElement(AppDialogs, { model: buildModel({ type: 'success', text: 'Copied', nonce: 1 }) }));
        });
        const firstToast = document.body.querySelector('.status-toast');
        expect(firstToast).not.toBeNull();

        act(() => {
            root!.render(React.createElement(AppDialogs, { model: buildModel({ type: 'success', text: 'Copied', nonce: 2 }) }));
        });
        const secondToast = document.body.querySelector('.status-toast');
        expect(secondToast).not.toBeNull();
        expect(secondToast).not.toBe(firstToast);
    });
});
