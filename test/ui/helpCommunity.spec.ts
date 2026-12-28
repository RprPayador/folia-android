import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY, waitForAppMounted } from '../helpers/appState';

// test/ui/helpCommunity.spec.ts
// 帮助页的「加入社区」：一颗胶囊，点开在 Discord 与 QQ 自助交流群之间选。Discord 打开邀请链接；
// QQ 复制群号并在这一项上显示「已复制」（剪贴板 API 被拒时退回 execCommand）；Escape 只关菜单不关设置。

const QQ_GROUP_NUMBER = '372521584';
const DISCORD_INVITE_URL = 'https://discord.com/invite/dMDBTHxeKd';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const openHelp = async (page: Page, { denyClipboardApi = false } = {}) => {
    await page.addInitScript(([version, guideKey, deny]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'en');
        localStorage.setItem('static_mode', 'true');
        localStorage.setItem(guideKey, version);
        // 记下 window.open 打开的地址，不真的开新页。
        const opened: string[] = [];
        (window as unknown as { __opened: string[] }).__opened = opened;
        window.open = ((url?: string | URL) => {
            opened.push(String(url));
            return null;
        }) as typeof window.open;
        if (deny) {
            navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
        }
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, denyClipboardApi] as const);
    await page.route('**/__mock_netease__/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.goto('/');
    await waitForAppMounted(page);
    await page.evaluate(async () => {
        const storeModulePath = '/src/stores/useSettingsModalStore.ts';
        const { useSettingsModalStore } = await import(storeModulePath);
        useSettingsModalStore.getState().openSettings('help');
    });
};

const discordRow = (page: Page) => page.getByRole('button', { name: 'Join the Discord community' });
const qqRow = (page: Page) => page.locator('div').filter({ hasText: 'QQ self-help group' }).filter({ hasText: QQ_GROUP_NUMBER }).last();
const qqCopyButton = (page: Page) => qqRow(page).getByRole('button', { name: 'Copy', exact: true });
const readClipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const openedUrls = (page: Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

test('the Help support section shows Discord invite and QQ group number', async ({ page }) => {
    await openHelp(page);

    await expect(discordRow(page)).toBeVisible();
    await expect(qqRow(page)).toBeVisible();
    await expect(qqCopyButton(page)).toBeVisible();
});

test('the QQ copy button copies the group number and announces copied status', async ({ page }) => {
    await openHelp(page);
    await page.evaluate(() => navigator.clipboard.writeText(''));

    await qqCopyButton(page).click();

    await expect(qqRow(page).getByRole('status')).toHaveText('Copied');
    expect(await readClipboard(page)).toBe(QQ_GROUP_NUMBER);
});

test('the Discord row opens the invite link', async ({ page }) => {
    await openHelp(page);

    await discordRow(page).click({ force: true });

    expect(await openedUrls(page)).toEqual([DISCORD_INVITE_URL]);
});

test('copying falls back to execCommand when the clipboard API is refused', async ({ page }) => {
    await openHelp(page, { denyClipboardApi: true });

    await qqCopyButton(page).click();

    await expect(qqRow(page).getByRole('status')).toHaveText('Copied');
    expect(await readClipboard(page)).toBe(QQ_GROUP_NUMBER);
});
