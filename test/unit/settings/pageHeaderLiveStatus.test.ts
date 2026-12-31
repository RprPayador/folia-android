// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageHeader } from '@/components/modal/settings/kit/PageHeader';

// test/unit/settings/pageHeaderLiveStatus.test.ts
// Verifies WCAG 2.2 SC 4.1.3 debounced polite LiveStatus announcements in settings PageHeader.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PageHeader settings search LiveStatus', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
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
        vi.restoreAllMocks();
    });

    const renderHeader = (props: Partial<React.ComponentProps<typeof PageHeader>> = {}) => {
        act(() => {
            root.render(
                React.createElement(PageHeader, {
                    title: 'Search Settings',
                    contents: [],
                    activeId: null,
                    onSelect: vi.fn(),
                    closeLabel: 'Close',
                    onClose: vi.fn(),
                    ...props,
                }),
            );
        });
    };

    it('pre-mounts a visually hidden polite atomic status region when not searching', () => {
        renderHeader();

        const region = container.querySelector('[data-testid="settings-search-live-status"]');
        expect(region).not.toBeNull();
        expect(region!.getAttribute('role')).toBe('status');
        expect(region!.getAttribute('aria-live')).toBe('polite');
        expect(region!.getAttribute('aria-atomic')).toBe('true');
        expect(region!.className).toContain('sr-only');
        expect(region!.textContent).toBe('');
    });

    it('debounces rapid summary updates while keeping the visible summary immediate', () => {
        renderHeader({ summary: '12 found', summaryAnnounceKey: 'a' });

        const region = container.querySelector('[data-testid="settings-search-live-status"]')!;
        expect(container.textContent).toContain('12 found');
        expect(region.textContent).toBe('');

        act(() => {
            vi.advanceTimersByTime(150);
        });
        expect(region.textContent).toBe('');

        // Rapid typing replaces the pending announcement before the debounce expires.
        renderHeader({ summary: '3 found', summaryAnnounceKey: 'au' });
        expect(container.textContent).toContain('3 found');

        act(() => {
            vi.advanceTimersByTime(200);
        });
        expect(region.textContent).toBe('');

        act(() => {
            vi.advanceTimersByTime(100);
        });
        expect(region.textContent).toBe('3 found');
    });

    it('cancels pending timers and clears live status immediately when exiting search', () => {
        renderHeader({ summary: '5 found', summaryAnnounceKey: 'vol' });

        act(() => {
            vi.advanceTimersByTime(150);
        });

        // Exit search before debounce fires.
        renderHeader({ summary: undefined, summaryAnnounceKey: undefined });

        const region = container.querySelector('[data-testid="settings-search-live-status"]')!;
        expect(region.textContent).toBe('');

        act(() => {
            vi.advanceTimersByTime(500);
        });
        expect(region.textContent).toBe('');

        // Announce a result, then exit search -> clears immediately.
        renderHeader({ summary: '2 found', summaryAnnounceKey: 'eq' });
        act(() => {
            vi.advanceTimersByTime(300);
        });
        expect(region.textContent).toBe('2 found');

        renderHeader({ summary: undefined, summaryAnnounceKey: undefined });
        expect(region.textContent).toBe('');
    });

    it('replaces the inner node via summaryAnnounceKey for consecutive zero-result queries', () => {
        renderHeader({ summary: 'No matching settings', summaryAnnounceKey: 'zzz' });

        act(() => {
            vi.advanceTimersByTime(300);
        });

        const region = container.querySelector('[data-testid="settings-search-live-status"]')!;
        const firstChild = region.firstElementChild;
        expect(firstChild).not.toBeNull();
        expect(firstChild!.textContent).toBe('No matching settings');

        renderHeader({ summary: 'No matching settings', summaryAnnounceKey: 'yyy' });

        // Still holds previous child before debounce elapses.
        act(() => {
            vi.advanceTimersByTime(200);
        });
        expect(region.firstElementChild).toBe(firstChild);

        act(() => {
            vi.advanceTimersByTime(100);
        });

        const secondChild = region.firstElementChild;
        expect(secondChild).not.toBeNull();
        expect(secondChild!.textContent).toBe('No matching settings');
        expect(secondChild).not.toBe(firstChild);
    });

    it('keeps the title row as header.firstElementChild and clears live status when announceSummary becomes false', () => {
        renderHeader({ summary: '4 found', summaryAnnounceKey: 'theme', announceSummary: true });

        const header = container.querySelector('header');
        const titleRow = header?.firstElementChild as HTMLElement | null;
        expect(titleRow?.querySelector('h2')?.textContent).toBe('Search Settings');
        expect(titleRow?.getAttribute('data-testid')).not.toBe('settings-search-live-status');

        act(() => {
            vi.advanceTimersByTime(150);
        });

        // Simulate parent modal starting its exit animation before debounce settles.
        renderHeader({ summary: '4 found', summaryAnnounceKey: 'theme', announceSummary: false });

        const region = container.querySelector('[data-testid="settings-search-live-status"]')!;
        expect(container.textContent).toContain('4 found');
        expect(region.textContent).toBe('');

        act(() => {
            vi.advanceTimersByTime(500);
        });
        expect(region.textContent).toBe('');
    });
});
