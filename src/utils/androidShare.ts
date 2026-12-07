import { getAndroidNativePlugin } from './androidRuntime';

// Shares plain text via Android's native Share Sheet, Web Share API, or clipboard fallback, and redacts secrets from logs.

export type AndroidShareOutcome = 'native' | 'web-share' | 'clipboard' | 'failed';

/** Strips common API keys, Bearer tokens, and cookies before sharing runtime diagnostics. */
export const redactSensitiveLogText = (text: string): string => {
    if (!text) return '';
    return text
        .replace(/(Bearer\s+)[A-Za-z0-9._\-~+/]+=*/gi, '$1[REDACTED]')
        .replace(/(x-(?:api|goog-api)-key\s*[:=]\s*)[^\s,;'"`]+/gi, '$1[REDACTED]')
        .replace(/((?:api[_-]?key|token|cookie|authorization|password|secret)\s*[:=]\s*)([^\s,;'"`&]+)/gi, '$1[REDACTED]')
        .replace(/(MUSIC_U=)[^;\s'"]+/gi, '$1[REDACTED]')
        .replace(/\b(AIza[0-9A-Za-z\-_]{20,}|sk-[A-Za-z0-9\-_]{16,})\b/g, '[REDACTED]');
};

/** Shares text using Android's native Share Sheet when available, falling back cleanly on Web Preview. */
export const shareAndroidText = async (
    text: string,
    title?: string,
): Promise<AndroidShareOutcome> => {
    const plugin = getAndroidNativePlugin();
    if (plugin?.shareText) {
        try {
            await plugin.shareText({ title, text });
            return 'native';
        } catch (error) {
            console.warn('[AndroidShare] Native share sheet failed, falling back', error);
        }
    }

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
            await navigator.share({ title, text });
            return 'web-share';
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') {
                return 'web-share';
            }
        }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return 'clipboard';
        } catch {
            return 'failed';
        }
    }

    return 'failed';
};
