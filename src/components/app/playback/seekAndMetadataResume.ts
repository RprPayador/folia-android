// Coordinates pre-metadata main audio seek staging and loadedmetadata resume application.

export const READY_STATE_HAVE_METADATA = 1;

export type MutablePendingResumeTimeRef = {
    current: number | null;
};

export type SeekableAudioElement = Pick<HTMLAudioElement, 'readyState' | 'currentTime'>;
export type MetadataAudioElement = Pick<HTMLAudioElement, 'duration' | 'currentTime'>;

/** Normalizes a playback timestamp in seconds into a finite non-negative value. */
export const normalizePlaybackTime = (time: number): number => (
    Number.isFinite(time) ? Math.max(0, time) : 0
);

/** Applies a main audio seek immediately when metadata is ready, or stages it for loadedmetadata otherwise. */
export const applyMainAudioSeek = ({
    audioElement,
    time,
    pendingResumeTimeRef,
    setCurrentTime,
}: {
    audioElement: SeekableAudioElement;
    time: number;
    pendingResumeTimeRef: MutablePendingResumeTimeRef;
    setCurrentTime: (nextTime: number) => void;
}): { appliedImmediately: boolean; targetTime: number } => {
    const targetTime = normalizePlaybackTime(time);
    const hasMetadata = Number.isFinite(audioElement.readyState)
        && audioElement.readyState >= READY_STATE_HAVE_METADATA;

    if (!hasMetadata) {
        pendingResumeTimeRef.current = targetTime;
        setCurrentTime(targetTime);
        return { appliedImmediately: false, targetTime };
    }

    audioElement.currentTime = targetTime;
    setCurrentTime(targetTime);
    pendingResumeTimeRef.current = null;
    return { appliedImmediately: true, targetTime };
};

/** Consumes a pending resume/seek timestamp on loadedmetadata with duration clamping, or resets progress to zero. */
export const consumeLoadedMetadataResumeTime = ({
    audioElement,
    pendingResumeTimeRef,
    setCurrentTime,
}: {
    audioElement: MetadataAudioElement;
    pendingResumeTimeRef: MutablePendingResumeTimeRef;
    setCurrentTime: (nextTime: number) => void;
}): { consumed: boolean; appliedTime: number } => {
    const pendingResumeTime = pendingResumeTimeRef.current;
    if (pendingResumeTime !== null) {
        const normalizedPending = normalizePlaybackTime(pendingResumeTime);
        const safeDuration = Number.isFinite(audioElement.duration) && audioElement.duration > 0
            ? Math.max(audioElement.duration - 0.25, 0)
            : normalizedPending;
        const nextTime = Math.min(normalizedPending, safeDuration);
        audioElement.currentTime = nextTime;
        setCurrentTime(nextTime);
        pendingResumeTimeRef.current = null;
        return { consumed: true, appliedTime: nextTime };
    }

    setCurrentTime(0);
    return { consumed: false, appliedTime: 0 };
};
