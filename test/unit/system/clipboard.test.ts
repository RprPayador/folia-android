// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText, readText } from '../../../src/utils/system/clipboard';

// test/unit/system/clipboard.test.ts
// Verifies unified clipboard read/write routing: native Android ClipboardManager plugin when
// running in Capacitor Android, Web Clipboard API on secure web pages, fallback to a hidden
// textarea + `document.execCommand('copy')` when Web Clipboard API is unavailable or rejects,
// and rejection when all write paths fail.
// That focus goes back to what had it is held by test/unit/settings/settingsKitFaults.test.ts.

const page = document as unknown as { execCommand?: (command: string) => boolean };
const capacitorWindow = window as Window & { Capacitor?: unknown };

/** The page as the function sees it: served securely or not, with or without the clipboard API. */
const setPage = (
    secure: boolean,
    clipboard?: { writeText?: (text: string) => Promise<void>; readText?: () => Promise<string> },
): void => {
    Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
};

const setAndroidPlugin = (plugin: Record<string, unknown> | null): void => {
    if (!plugin) {
        delete capacitorWindow.Capacitor;
        return;
    }
    capacitorWindow.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: { FoliaAndroid: plugin },
    };
};

afterEach(() => {
    delete page.execCommand;
    setAndroidPlugin(null);
    setPage(false);
    vi.restoreAllMocks();
});

describe('copyText', () => {
    it('prefers the native Android clipboard plugin when available', async () => {
        const writeClipboardText = vi.fn(async () => undefined);
        const webWriteText = vi.fn(async () => undefined);
        setAndroidPlugin({ writeClipboardText });
        setPage(true, { writeText: webWriteText });

        await copyText('secret token', { label: 'Token', sensitive: true });

        expect(writeClipboardText).toHaveBeenCalledWith({ text: 'secret token', label: 'Token', sensitive: true });
        expect(webWriteText).not.toHaveBeenCalled();
    });

    it('writes through the clipboard API on a page that may use it, and makes no field', async () => {
        const writeText = vi.fn(async () => undefined);
        const command = vi.fn(() => true);
        page.execCommand = command;
        setPage(true, { writeText });
        await copyText('a line');
        expect(writeText).toHaveBeenCalledWith('a line');
        expect(command).not.toHaveBeenCalled();
    });

    it('falls back to execCommand when the clipboard API rejects on a secure origin', async () => {
        let copied = '';
        page.execCommand = (command) => {
            copied = command === 'copy' ? document.querySelector('textarea')?.value ?? '' : '';
            return true;
        };
        setPage(true, { writeText: () => Promise.reject(new Error('not allowed')) });

        await copyText('webview line');

        expect(copied).toBe('webview line');
        expect(document.querySelector('textarea')).toBeNull();
    });

    it('rejects when both the clipboard API and execCommand fail, and leaves no field behind', async () => {
        page.execCommand = () => false;
        setPage(true, { writeText: () => Promise.reject(new Error('not allowed')) });

        await expect(copyText('a line')).rejects.toThrow('The copy command was refused');
        expect(document.querySelector('textarea')).toBeNull();
    });

    it('copies through a hidden field where the page may not use the API, and leaves no field behind', async () => {
        const writeText = vi.fn(async () => undefined);
        let selected = '';
        page.execCommand = (command) => {
            selected = command === 'copy' ? document.querySelector('textarea')?.value ?? '' : '';
            return true;
        };
        // An API that is there on a page not served securely is not used.
        setPage(false, { writeText });
        await copyText('a line');
        expect(selected).toBe('a line');
        expect(writeText).not.toHaveBeenCalled();
        expect(document.querySelector('textarea')).toBeNull();

        setPage(true);
        selected = '';
        await copyText('another');
        expect(selected).toBe('another');
    });

    it('rejects when the copy command was refused, and leaves no field behind', async () => {
        page.execCommand = () => false;
        setPage(false);
        await expect(copyText('a line')).rejects.toThrow();
        expect(document.querySelector('textarea')).toBeNull();
    });
});

describe('readText', () => {
    it('prefers the native Android clipboard plugin when available', async () => {
        const readClipboardText = vi.fn(async () => ({ text: 'https://bandcamp.com/login_verify?token=abc' }));
        const webReadText = vi.fn(async () => 'web-value');
        setAndroidPlugin({ readClipboardText });
        setPage(true, { readText: webReadText });

        await expect(readText()).resolves.toBe('https://bandcamp.com/login_verify?token=abc');
        expect(readClipboardText).toHaveBeenCalledTimes(1);
        expect(webReadText).not.toHaveBeenCalled();
    });

    it('falls back to navigator.clipboard.readText when native plugin is absent', async () => {
        const webReadText = vi.fn(async () => 'MUSIC_U=123456');
        setPage(true, { readText: webReadText });

        await expect(readText()).resolves.toBe('MUSIC_U=123456');
        expect(webReadText).toHaveBeenCalledTimes(1);
    });

    it('rejects when neither native plugin nor Web Clipboard readText is available', async () => {
        setPage(false);
        await expect(readText()).rejects.toThrow('Clipboard read is not available');
    });
});
