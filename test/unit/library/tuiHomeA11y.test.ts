// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProviderAccountSummary } from '@/types/onlineMusic';
import type { LibraryAccountController, LibraryAccountSnapshot } from '@/library/core/account/account.contract';
import type { LibraryHomeCard } from '@/library/core/home/homeModel.contract';

// test/unit/library/tuiHomeA11y.test.ts
// 验证 TUI 首页账户列表、目录列表与账户切换确认框的 WCAG 2.2 无障碍修复：
// - 非空时使用 role="list" + role="listitem" + aria-current，消除 role="listbox" 内嵌套交互按钮与空态非 option 子元素的违规；
// - 空态时移除列表 role，直接渲染空态提示元素；
// - 焦点位于行尾按钮时，方向键 / PageUp / PageDown / Home / End 继续移动活动行并将 DOM 焦点归还给列表容器，
//   而 Enter / Space 保持按钮原生触发而不误触发列表项动作；
// - LibraryTuiAccount（role="alertdialog"）接入 useDialogA11y，补齐 aria-labelledby / aria-describedby，
//   支持自动聚焦、Tab 焦点陷阱、Enter 确认、Escape 关闭与焦点恢复。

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

import LibraryTuiAccount from '@/library/suites/tui/LibraryTuiAccount';
import LibraryTuiAccountList from '@/library/suites/tui/LibraryTuiAccountList';
import LibraryTuiDirectory from '@/library/suites/tui/LibraryTuiDirectory';
import { getOpenDialogCount } from '@/components/shared/useDialogA11y';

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
    it('uses role="list" and role="listitem" with aria-current and removes role="listbox" / role="option"', () => {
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

        expect(host.querySelector('[role="listbox"]')).toBeNull();
        expect(host.querySelector('[role="option"]')).toBeNull();

        const list = host.querySelector<HTMLElement>('[role="list"]');
        expect(list).not.toBeNull();
        expect(list!.tabIndex).toBe(0);
        expect(list!.hasAttribute('aria-activedescendant')).toBe(false);

        const items = Array.from(host.querySelectorAll<HTMLElement>('[role="listitem"]'));
        expect(items).toHaveLength(3);
        expect(items[0].getAttribute('aria-current')).toBe('true');
        expect(items[1].getAttribute('aria-current')).toBeNull();
        expect(items[0].getAttribute('aria-posinset')).toBe('1');
        expect(items[0].getAttribute('aria-setsize')).toBe('3');

        const logoutBtn = host.querySelector<HTMLButtonElement>('[data-tui-account-logout="netease"]');
        expect(logoutBtn).not.toBeNull();
        expect(logoutBtn!.closest('[role="listitem"]')).toBe(items[0]);
    });

    it('omits list role and tabIndex when providers list is empty', () => {
        stubScrollIntoView();
        const { controller } = createMockAccountController([], 'netease');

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

        expect(host.querySelector('[role="list"]')).toBeNull();
        expect(host.querySelector('[role="listbox"]')).toBeNull();
        expect(host.querySelector('[role="listitem"]')).toBeNull();
    });

    it('navigates and restores DOM focus to list on arrow keys from logout button while keeping Enter/Space native', () => {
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

        const list = host.querySelector<HTMLElement>('[role="list"]')!;
        const items = () => Array.from(host.querySelectorAll<HTMLElement>('[role="listitem"]'));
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

        // ArrowDown 切换活动行并把 DOM 焦点归还给列表容器。
        const downEvent = dispatchKey(logoutBtn, 'ArrowDown');
        expect(downEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(list);
        expect(items()[1].getAttribute('aria-current')).toBe('true');
        expect(items()[0].getAttribute('aria-current')).toBeNull();

        // 再次聚焦登出按钮后按 End 跳至最后一行并归还焦点。
        act(() => {
            logoutBtn.focus();
        });
        const endEvent = dispatchKey(logoutBtn, 'End');
        expect(endEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(list);
        expect(items()[2].getAttribute('aria-current')).toBe('true');
    });
});

describe('LibraryTuiDirectory and LibraryTuiHomeRow accessibility', () => {
    const sampleCards: LibraryHomeCard[] = [
        { id: 'pl-1', name: 'Playlist One', type: 'playlist', trackCount: 12 },
        { id: 'pl-2', name: 'Playlist Two', type: 'playlist', trackCount: 8 },
        { id: 'pl-3', name: 'Playlist Three', type: 'playlist', trackCount: 5 },
    ];
    const emptyDeclaredActions = { actions: [], extraActions: [] };

    it('uses role="list" and role="listitem" with toggle-hidden button inside listitem and no listbox/option roles', () => {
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

        expect(host.querySelector('[role="listbox"]')).toBeNull();
        expect(host.querySelector('[role="option"]')).toBeNull();

        const list = host.querySelector<HTMLElement>('[role="list"]');
        expect(list).not.toBeNull();
        expect(list!.tabIndex).toBe(0);
        expect(list!.hasAttribute('aria-activedescendant')).toBe(false);

        const items = Array.from(host.querySelectorAll<HTMLElement>('[role="listitem"]'));
        expect(items).toHaveLength(3);
        expect(items[0].getAttribute('aria-current')).toBe('true');
        expect(items[0].getAttribute('aria-posinset')).toBe('1');
        expect(items[0].getAttribute('aria-setsize')).toBe('3');

        const hideButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-tui-toggle-hidden]'));
        expect(hideButtons).toHaveLength(3);
        hideButtons.forEach((button, index) => {
            expect(button.closest('[role="listitem"]')).toBe(items[index]);
        });
    });

    it('removes list role and aria-activedescendant when directory is empty', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        act(() => {
            root!.render(React.createElement(LibraryTuiDirectory, {
                directoryKey: 'online:netease:playlists-a11y-empty',
                hiddenScope: 'online:netease',
                items: [],
                isLoading: false,
                emptyMessage: 'No playlists found',
                declaredActions: emptyDeclaredActions,
                isInteractive: true,
                accentColor: '#3b82f6',
                isDaylight: false,
                onOpen: vi.fn(),
                prompt: null,
                onPromptChange: vi.fn(),
            }));
        });

        expect(host.querySelector('[role="listbox"]')).toBeNull();
        expect(host.querySelector('[role="list"]')).toBeNull();
        expect(host.querySelector('[aria-activedescendant]')).toBeNull();

        const emptyEl = host.querySelector<HTMLElement>('[data-tui-empty]');
        expect(emptyEl).not.toBeNull();
        expect(emptyEl!.textContent).toBe('No playlists found');
    });

    it('navigates and restores DOM focus to list when pressing arrow keys on toggle-hidden button', () => {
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

        const list = host.querySelector<HTMLElement>('[role="list"]')!;
        const items = () => Array.from(host.querySelectorAll<HTMLElement>('[role="listitem"]'));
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

        // ArrowDown 切换活动行并把 DOM 焦点归还给列表容器。
        const downEvent = dispatchKey(firstHideBtn, 'ArrowDown');
        expect(downEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(list);
        expect(items()[1].getAttribute('aria-current')).toBe('true');

        // 再次聚焦按钮后按 ArrowUp 回到第 0 行并归还焦点。
        act(() => {
            firstHideBtn.focus();
        });
        const upEvent = dispatchKey(firstHideBtn, 'ArrowUp');
        expect(upEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(list);
        expect(items()[0].getAttribute('aria-current')).toBe('true');
    });
});

describe('LibraryTuiAccount alertdialog accessibility (useDialogA11y)', () => {
    const createSwitchController = () => {
        const listeners = new Set<() => void>();
        let snapshot: LibraryAccountSnapshot = {
            activeProviderId: 'netease',
            providers: [
                makeProvider({ providerId: 'netease', displayName: 'Netease', status: 'authenticated', user: { id: '1', nickname: 'Alice' } }),
                makeProvider({ providerId: 'qq', displayName: 'QQ Music', status: 'authenticated', user: { id: '2', nickname: 'Bob' } }),
            ],
            login: null,
            lastLoginCompletion: null,
            pendingSwitch: null,
            setup: null,
            logout: { status: 'idle', providerId: null },
            sync: { status: 'idle', providerId: null },
        };
        const emit = () => listeners.forEach(listener => listener());
        const confirmSwitch = vi.fn(async () => {
            snapshot = { ...snapshot, pendingSwitch: null };
            emit();
            return { status: 'switched', providerId: 'qq', changed: true };
        });
        const cancelSwitch = vi.fn(() => {
            snapshot = { ...snapshot, pendingSwitch: null };
            emit();
        });
        const setPendingSwitch = (pendingSwitch: LibraryAccountSnapshot['pendingSwitch']) => {
            snapshot = { ...snapshot, pendingSwitch };
            emit();
        };
        const controller = {
            getSnapshot: () => snapshot,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            confirmSwitch,
            cancelSwitch,
        } as unknown as LibraryAccountController;
        return { controller, confirmSwitch, cancelSwitch, setPendingSwitch };
    };

    it('wires aria-labelledby/aria-describedby, traps Tab focus, handles Escape/Enter, and restores opener focus', () => {
        const { controller, confirmSwitch, cancelSwitch, setPendingSwitch } = createSwitchController();
        const opener = document.createElement('button');
        opener.type = 'button';
        opener.textContent = 'Switch provider';
        document.body.appendChild(opener);
        opener.focus();
        expect(document.activeElement).toBe(opener);

        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        act(() => {
            root!.render(React.createElement(LibraryTuiAccount, {
                account: controller,
                theme: { accentColor: '#3b82f6', backgroundColor: '#111111' } as never,
                isDaylight: false,
                declaredActions: { actions: [], extraActions: [] },
                isInteractive: true,
            }));
        });
        expect(getOpenDialogCount()).toBe(0);

        act(() => {
            setPendingSwitch({ id: 7, from: 'netease', to: 'qq', reason: 'switch' });
        });

        const dialog = host.querySelector<HTMLElement>('[role="alertdialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog!.getAttribute('aria-modal')).toBe('true');
        expect(getOpenDialogCount()).toBe(1);
        expect(document.activeElement).toBe(dialog);

        const labelledBy = dialog!.getAttribute('aria-labelledby');
        const describedBy = dialog!.getAttribute('aria-describedby');
        expect(labelledBy).toBeTruthy();
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(labelledBy!)?.tagName).toBe('H3');
        expect(document.getElementById(describedBy!)?.hasAttribute('data-tui-confirm-message')).toBe(true);

        const confirmBtn = dialog!.querySelector<HTMLButtonElement>('[data-tui-confirm-answer="confirm"]')!;
        const cancelBtn = dialog!.querySelector<HTMLButtonElement>('[data-tui-confirm-answer="cancel"]')!;
        const rectList = [{ width: 40, height: 20 }] as unknown as DOMRectList;
        confirmBtn.getClientRects = () => rectList;
        cancelBtn.getClientRects = () => rectList;

        // Tab traps inside the alertdialog: cancel -> confirm, Shift+Tab confirm -> cancel.
        act(() => {
            cancelBtn.focus();
        });
        const tabForward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        act(() => {
            cancelBtn.dispatchEvent(tabForward);
        });
        expect(tabForward.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(confirmBtn);

        const tabBackward = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
        act(() => {
            confirmBtn.dispatchEvent(tabBackward);
        });
        expect(tabBackward.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(cancelBtn);

        // Escape propagates past useExclusiveKeyLayer to useDialogA11y, cancels switch, and restores focus to opener.
        const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        act(() => {
            cancelBtn.dispatchEvent(escapeEvent);
        });
        expect(cancelSwitch).toHaveBeenCalledWith(7);
        expect(getOpenDialogCount()).toBe(0);
        expect(host.querySelector('[role="alertdialog"]')).toBeNull();
        expect(document.activeElement).toBe(opener);

        // Re-open and press Enter on the dialog container -> confirms switch via useExclusiveKeyLayer.
        act(() => {
            setPendingSwitch({ id: 8, from: 'netease', to: 'qq', reason: 'switch' });
        });
        const reopenedDialog = host.querySelector<HTMLElement>('[role="alertdialog"]')!;
        expect(document.activeElement).toBe(reopenedDialog);
        act(() => {
            reopenedDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        });
        expect(confirmSwitch).toHaveBeenCalledWith(8);
        expect(getOpenDialogCount()).toBe(0);
    });
});
