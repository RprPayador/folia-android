// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProviderAccountSummary } from '@/types/onlineMusic';
import type { LibraryAccountController, LibraryAccountSnapshot } from '@/library/core/account/account.contract';
import type { LibraryHomeCard } from '@/library/core/home/homeModel.contract';

// test/unit/library/tuiHomeA11y.test.ts
// 验证 TUI 首页账户列表与目录列表的 WCAG 2.2 无障碍修复：
// - listbox 具备 tabIndex={0} 与同步更新的 aria-activedescendant；
// - role="option" 内不再嵌套交互式按钮（登出、隐藏切换均为同级兄弟）；
// - 焦点位于行尾按钮时，方向键 / PageUp / PageDown / Home / End 继续移动活动行并将 DOM 焦点归还给 listbox，
//   而 Enter / Space 保持按钮原生触发而不误触发列表项动作。

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('react-window', () => ({
    useListRef: () => ({ current: { scrollToRow: vi.fn() } }),
    List: ({
        rowCount,
        rowComponent: RowComponent,
        rowProps,
    }: {
        rowCount: number;
        rowComponent: React.ComponentType<Record<string, unknown>>;
        rowProps: Record<string, unknown>;
    }) => React.createElement(
        'div',
        { 'data-mock-virtual-list': 'true' },
        Array.from({ length: rowCount }, (_, index) => React.createElement(RowComponent, {
            key: index,
            index,
            style: {},
            ariaAttributes: { 'aria-posinset': index + 1, 'aria-setsize': rowCount, role: 'listitem' },
            ...rowProps,
        })),
    ),
}));

import LibraryTuiAccountList from '@/library/suites/tui/LibraryTuiAccountList';
import LibraryTuiDirectory from '@/library/suites/tui/LibraryTuiDirectory';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const cleanupFns: Array<() => void> = [];

const stubScrollIntoView = () => {
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: vi.fn() });
    cleanupFns.push(() => {
        if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor);
        else delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
    });
};

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    cleanupFns.splice(0).forEach(fn => fn());
    document.body.replaceChildren();
});

const makeProvider = (overrides: Partial<ProviderAccountSummary> & { providerId: string }): ProviderAccountSummary => ({
    displayName: overrides.displayName ?? overrides.providerId,
    shortName: overrides.shortName ?? overrides.providerId,
    requiresAccount: overrides.requiresAccount ?? true,
    status: overrides.status ?? 'anonymous',
    user: overrides.user ?? null,
    collections: overrides.collections ?? [],
    availability: overrides.availability ?? { configured: true },
    ...overrides,
});

const createMockAccountController = (providers: ProviderAccountSummary[], activeProviderId: string) => {
    const selectProvider = vi.fn().mockResolvedValue({ action: 'switch', result: { status: 'switched', providerId: activeProviderId, changed: true } });
    const logout = vi.fn().mockResolvedValue({ status: 'logged-out', providerId: activeProviderId });
    const snapshot: LibraryAccountSnapshot = {
        activeProviderId,
        providers,
        login: null,
        lastLoginCompletion: null,
        pendingSwitch: null,
        setup: null,
        logout: { status: 'idle', providerId: null },
        sync: { status: 'idle', providerId: null },
    };
    const controller = {
        getSnapshot: () => snapshot,
        subscribe: () => () => {},
        selectProvider,
        logout,
    } as unknown as LibraryAccountController;
    return { controller, selectProvider, logout };
};

const dispatchKey = (target: HTMLElement, key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    act(() => {
        target.dispatchEvent(event);
    });
    return event;
};

describe('LibraryTuiAccountList accessibility', () => {
    it('exposes tabIndex and synced aria-activedescendant on listbox and keeps logout button outside role="option"', () => {
        stubScrollIntoView();
        const providers = [
            makeProvider({
                providerId: 'netease',
                displayName: 'Netease',
                status: 'authenticated',
                user: { id: '1', nickname: 'Alice' },
            }),
            makeProvider({
                providerId: 'qq',
                displayName: 'QQ Music',
                status: 'anonymous',
            }),
            makeProvider({
                providerId: 'bandcamp',
                displayName: 'Bandcamp',
                requiresAccount: false,
            }),
        ];
        const { controller } = createMockAccountController(providers, 'netease');

        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        act(() => {
            root!.render(React.createElement(LibraryTuiAccountList, {
                account: controller,
                isInteractive: true,
                accentColor: '#3b82f6',
                isDaylight: false,
                heading: 'Providers',
            }));
        });

        const listbox = host.querySelector<HTMLElement>('[role="listbox"]');
        expect(listbox).not.toBeNull();
        expect(listbox!.tabIndex).toBe(0);

        const options = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
        expect(options).toHaveLength(3);
        expect(options[0].id).toBeTruthy();
        expect(listbox!.getAttribute('aria-activedescendant')).toBe(options[0].id);

        // role="option" 内不应嵌套任何交互式按钮。
        for (const option of options) {
            expect(option.querySelector('button')).toBeNull();
        }
        const logoutBtn = host.querySelector<HTMLButtonElement>('[data-tui-account-logout="netease"]');
        expect(logoutBtn).not.toBeNull();
        expect(logoutBtn!.closest('[role="option"]')).toBeNull();
    });

    it('navigates and restores DOM focus to listbox on arrow keys from logout button while keeping Enter/Space native', () => {
        stubScrollIntoView();
        const providers = [
            makeProvider({
                providerId: 'netease',
                displayName: 'Netease',
                status: 'authenticated',
                user: { id: '1', nickname: 'Alice' },
            }),
            makeProvider({
                providerId: 'qq',
                displayName: 'QQ Music',
                status: 'authenticated',
                user: { id: '2', nickname: 'Bob' },
            }),
            makeProvider({
                providerId: 'bandcamp',
                displayName: 'Bandcamp',
                requiresAccount: false,
            }),
        ];
        const { controller, selectProvider } = createMockAccountController(providers, 'netease');

        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        act(() => {
            root!.render(React.createElement(LibraryTuiAccountList, {
                account: controller,
                isInteractive: true,
                accentColor: '#3b82f6',
                isDaylight: false,
                heading: 'Providers',
            }));
        });

        const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
        const options = () => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
        const logoutBtn = host.querySelector<HTMLButtonElement>('[data-tui-account-logout="netease"]')!;

        act(() => {
            logoutBtn.focus();
        });
        expect(document.activeElement).toBe(logoutBtn);

        // Enter 与 Space 保留按钮原生触发，不调用列表的 selectProvider。
        const enterEvent = dispatchKey(logoutBtn, 'Enter');
        expect(enterEvent.defaultPrevented).toBe(false);
        expect(selectProvider).not.toHaveBeenCalled();

        const spaceEvent = dispatchKey(logoutBtn, ' ');
        expect(spaceEvent.defaultPrevented).toBe(false);
        expect(selectProvider).not.toHaveBeenCalled();

        // ArrowDown 切换活动行并把 DOM 焦点归还给 listbox。
        const downEvent = dispatchKey(logoutBtn, 'ArrowDown');
        expect(downEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(listbox);
        expect(listbox.getAttribute('aria-activedescendant')).toBe(options()[1].id);
        expect(options()[1].getAttribute('aria-selected')).toBe('true');

        // 再次聚焦登出按钮后按 End 跳至最后一行并归还焦点。
        act(() => {
            logoutBtn.focus();
        });
        const endEvent = dispatchKey(logoutBtn, 'End');
        expect(endEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(listbox);
        expect(listbox.getAttribute('aria-activedescendant')).toBe(options()[2].id);
    });
});

describe('LibraryTuiDirectory and LibraryTuiHomeRow accessibility', () => {
    const sampleCards: LibraryHomeCard[] = [
        { id: 'pl-1', name: 'Playlist One', type: 'playlist', trackCount: 12 },
        { id: 'pl-2', name: 'Playlist Two', type: 'playlist', trackCount: 8 },
        { id: 'pl-3', name: 'Playlist Three', type: 'playlist', trackCount: 5 },
    ];
    const emptyDeclaredActions = { actions: [], extraActions: [] };

    it('exposes tabIndex and synced aria-activedescendant on listbox and decouples toggle-hidden button from role="option"', () => {
        const onOpen = vi.fn();
        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        act(() => {
            root!.render(React.createElement(LibraryTuiDirectory, {
                directoryKey: 'online:netease:playlists-a11y-1',
                hiddenScope: 'online:netease',
                items: sampleCards,
                isLoading: false,
                emptyMessage: 'Empty',
                declaredActions: emptyDeclaredActions,
                isInteractive: true,
                accentColor: '#3b82f6',
                isDaylight: false,
                onOpen,
                prompt: null,
                onPromptChange: vi.fn(),
            }));
        });

        const listbox = host.querySelector<HTMLElement>('[role="listbox"]');
        expect(listbox).not.toBeNull();
        expect(listbox!.tabIndex).toBe(0);

        const options = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
        expect(options).toHaveLength(3);
        expect(options[0].id).toBeTruthy();
        expect(listbox!.getAttribute('aria-activedescendant')).toBe(options[0].id);

        for (const option of options) {
            expect(option.querySelector('button')).toBeNull();
        }
        const hideButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-tui-toggle-hidden]'));
        expect(hideButtons).toHaveLength(3);
        for (const button of hideButtons) {
            expect(button.closest('[role="option"]')).toBeNull();
        }
    });

    it('navigates and restores DOM focus to listbox when pressing arrow keys on toggle-hidden button', () => {
        const onOpen = vi.fn();
        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        act(() => {
            root!.render(React.createElement(LibraryTuiDirectory, {
                directoryKey: 'online:netease:playlists-a11y-2',
                hiddenScope: 'online:netease',
                items: sampleCards,
                isLoading: false,
                emptyMessage: 'Empty',
                declaredActions: emptyDeclaredActions,
                isInteractive: true,
                accentColor: '#3b82f6',
                isDaylight: false,
                onOpen,
                prompt: null,
                onPromptChange: vi.fn(),
            }));
        });

        const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
        const options = () => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
        const firstHideBtn = host.querySelectorAll<HTMLButtonElement>('[data-tui-toggle-hidden]')[0];

        act(() => {
            firstHideBtn.focus();
        });
        expect(document.activeElement).toBe(firstHideBtn);

        // Enter 与 Space 保留按钮原生行为，不触发 onOpen。
        const enterEvent = dispatchKey(firstHideBtn, 'Enter');
        expect(enterEvent.defaultPrevented).toBe(false);
        expect(onOpen).not.toHaveBeenCalled();

        const spaceEvent = dispatchKey(firstHideBtn, ' ');
        expect(spaceEvent.defaultPrevented).toBe(false);
        expect(onOpen).not.toHaveBeenCalled();

        // ArrowDown 切换活动行并把 DOM 焦点归还给 listbox。
        const downEvent = dispatchKey(firstHideBtn, 'ArrowDown');
        expect(downEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(listbox);
        expect(listbox.getAttribute('aria-activedescendant')).toBe(options()[1].id);
        expect(options()[1].getAttribute('aria-selected')).toBe('true');

        // 再次聚焦按钮后按 ArrowUp 回到第 0 行并归还焦点。
        act(() => {
            firstHideBtn.focus();
        });
        const upEvent = dispatchKey(firstHideBtn, 'ArrowUp');
        expect(upEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(listbox);
        expect(listbox.getAttribute('aria-activedescendant')).toBe(options()[0].id);
        expect(options()[0].getAttribute('aria-selected')).toBe('true');
    });
});
