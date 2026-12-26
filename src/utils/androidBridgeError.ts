// Lightweight normalization for unknown Capacitor / native bridge rejection payloads.

export interface NormalizedAndroidBridgeError {
    code: string | null;
    message: string;
}

/**
 * Extracts a safe, human-readable error message and optional code from an unknown native bridge
 * rejection payload (`Error`, plain object with `message`/`code`, or string).
 */
export const normalizeAndroidBridgeError = (
    error: unknown,
    fallbackMessage = 'Android native bridge request failed',
): NormalizedAndroidBridgeError => {
    if (error instanceof Error) {
        const record = error as Error & { code?: unknown; errorCode?: unknown };
        const code = extractNonEmptyString(record.code) ?? extractNonEmptyString(record.errorCode);
        const message = extractNonEmptyString(error.message) ?? fallbackMessage;
        return { code, message };
    }

    if (typeof error === 'string') {
        const trimmed = error.trim();
        return {
            code: null,
            message: trimmed || fallbackMessage,
        };
    }

    if (error && typeof error === 'object') {
        const record = error as {
            code?: unknown;
            errorCode?: unknown;
            message?: unknown;
            errorMessage?: unknown;
        };
        const code = extractNonEmptyString(record.code) ?? extractNonEmptyString(record.errorCode);
        const message = extractNonEmptyString(record.message)
            ?? extractNonEmptyString(record.errorMessage)
            ?? fallbackMessage;
        return { code, message };
    }

    return {
        code: null,
        message: fallbackMessage,
    };
};

const extractNonEmptyString = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
};
