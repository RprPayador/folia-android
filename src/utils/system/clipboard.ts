import { getAndroidNativePlugin } from '../../platform/runtime';

// src/utils/system/clipboard.ts
// Putting and reading text on the clipboard, the one place that knows how: through the native
// Android ClipboardManager bridge when running inside Capacitor Android, through the browser
// Clipboard API where the page may use it, and through a hidden field and the copy command when
// the Clipboard API is unavailable or rejected (plain http or Android WebView).

export interface CopyTextOptions {
    label?: string;
    sensitive?: boolean;
}

/** Copies `text` via native Android plugin, Web Clipboard API, or `execCommand('copy')` fallback; rejects when none worked. */
export const copyText = async (text: string, options?: CopyTextOptions): Promise<void> => {
    const plugin = getAndroidNativePlugin();
    if (plugin?.writeClipboardText) {
        try {
            await plugin.writeClipboardText({
                text,
                ...(options?.label ? { label: options.label } : {}),
                ...(options?.sensitive !== undefined ? { sensitive: options.sensitive } : {}),
            });
            return;
        } catch (error) {
            console.warn('[Clipboard] Native Android clipboard write failed, falling back', error);
        }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText && typeof window !== 'undefined' && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return;
        } catch (error) {
            console.warn('[Clipboard] Web Clipboard API write rejected, falling back to execCommand', error);
        }
    }

    if (typeof document === 'undefined' || !document.body) {
        throw new Error('Clipboard write is not available');
    }

    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    field.style.pointerEvents = 'none';
    document.body.appendChild(field);
    // Selecting the field takes focus to it; it goes back to what had it (the copy button).
    const focused = document.activeElement;
    field.select();
    try {
        if (!document.execCommand('copy')) {
            throw new Error('The copy command was refused');
        }
    } finally {
        field.remove();
        if (focused instanceof HTMLElement) {
            focused.focus({ preventScroll: true });
        }
    }
};

/** Reads plain text from the clipboard via native Android plugin when available, or Web Clipboard API. */
export const readText = async (): Promise<string> => {
    const plugin = getAndroidNativePlugin();
    if (plugin?.readClipboardText) {
        try {
            const result = await plugin.readClipboardText();
            return typeof result?.text === 'string' ? result.text : '';
        } catch (error) {
            console.warn('[Clipboard] Native Android clipboard read failed, falling back', error);
        }
    }

    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') {
        return navigator.clipboard.readText();
    }

    throw new Error('Clipboard read is not available');
};
