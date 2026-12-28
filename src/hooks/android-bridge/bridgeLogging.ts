// Structured diagnostic warning helper for Android native bridge fallback and error paths.

export const warnAndroidBridge = (
    stage: string,
    error: unknown,
    context?: Record<string, unknown>,
): void => {
    if (context) {
        console.warn(`[AndroidBridge] ${stage} failed`, context, error);
        return;
    }
    console.warn(`[AndroidBridge] ${stage} failed`, error);
};
