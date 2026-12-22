// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shareAndroidText } from '../../../src/utils/androidShare';

// test/unit/android/androidShare.test.ts
// Verifies shareAndroidText fallback chain from native Android share sheet -> Web Share API ->
// unified copyText clipboard fallback (native clipboard plugin and execCommand('copy')).

const page = document as unknown as { execCommand?: (command: string) => boolean };
const capacitorWindow = window as Window & { Capacitor?: unknown };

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
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    vi.restoreAllMocks();
});

describe('shareAndroidText', () => {
    it('falls back to native writeClipboardText via copyText when native shareText fails', async () => {
        const shareText = vi.fn(async () => {
            throw new Error('share sheet unavailable');
        });
        const writeClipboardText = vi.fn(async () => undefined);
        setAndroidPlugin({ shareText, writeClipboardText });

        const outcome = await shareAndroidText('diagnostic log', 'Folia Logs');

        expect(outcome).toBe('clipboard');
        expect(shareText).toHaveBeenCalledWith({ title: 'Folia Logs', text: 'diagnostic log' });
        expect(writeClipboardText).toHaveBeenCalledWith({ text: 'diagnostic log', label: 'Folia Logs' });
    });

    it('falls back to execCommand(copy) when Web Share is unavailable and navigator.clipboard.writeText rejects', async () => {
        let copied = '';
        page.execCommand = (command) => {
            copied = command === 'copy' ? document.querySelector('textarea')?.value ?? '' : '';
            return true;
        };
        Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: () => Promise.reject(new Error('NotAllowedError')) },
            configurable: true,
        });

        const outcome = await shareAndroidText('shared text');

        expect(outcome).toBe('clipboard');
        expect(copied).toBe('shared text');
    });

    it('returns failed when native share, Web Share, and all clipboard paths fail', async () => {
        page.execCommand = () => false;
        Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: () => Promise.reject(new Error('NotAllowedError')) },
            configurable: true,
        });

        await expect(shareAndroidText('shared text')).resolves.toBe('failed');
    });
});
