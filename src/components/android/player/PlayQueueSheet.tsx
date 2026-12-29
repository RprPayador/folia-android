import { useCallback, useEffect, useId, useMemo, useRef, type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { List, useListRef } from 'react-window';
import type { SongResult } from '../../../types';
import { getPlaybackSongKey } from '../../../utils/appPlaybackGuards';
import { computeAndroidQueueListHeight } from '../../../utils/android/viewport';
import { useDialogA11y } from '../../shared/useDialogA11y';
import { AndroidPlayerBottomSheet } from './AndroidPlayerBottomSheet';
import { QueueDrawerRow, type QueueDrawerRowProps } from './QueueDrawerRow';
import { useSafeAreaBottomPx } from '../androidVirtualLayout';
import { QUEUE_ROW_HEIGHT } from './playerUtils';

// Virtualized play queue bottom sheet owning dialog accessibility, list ref, and active-track center scrolling.

export interface PlayQueueSheetProps {
    isOpen: boolean;
    onClose: () => void;
    isDaylight: boolean;
    isCompactLandscape: boolean;
    reduceMicroMotion: boolean;
    viewportHeight: number;
    currentSong: SongResult | null;
    playQueue: SongResult[];
    onPlaySong: (song: SongResult, queue: SongResult[]) => void;
}

export const PlayQueueSheet: FC<PlayQueueSheetProps> = ({
    isOpen,
    onClose,
    isDaylight,
    isCompactLandscape,
    reduceMicroMotion,
    viewportHeight,
    currentSong,
    playQueue,
    onPlaySong,
}) => {
    const { t } = useTranslation();
    const panelRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const queueListRef = useListRef(null);
    const playQueueRef = useRef(playQueue);
    playQueueRef.current = playQueue;

    useDialogA11y({
        isOpen,
        panelRef,
        onClose,
    });

    const currentSongKey = currentSong ? getPlaybackSongKey(currentSong) : null;

    const handleQueueSelectSong = useCallback((song: SongResult) => {
        onPlaySong(song, playQueueRef.current);
        onClose();
    }, [onClose, onPlaySong]);

    useEffect(() => {
        if (!isOpen || !currentSongKey || playQueue.length === 0) return undefined;
        const activeIndex = playQueue.findIndex(song => getPlaybackSongKey(song) === currentSongKey);
        if (activeIndex < 0) return undefined;
        const frame = window.requestAnimationFrame(() => {
            queueListRef.current?.scrollToRow({ index: activeIndex, align: 'center', behavior: 'auto' });
        });
        return () => window.cancelAnimationFrame(frame);
    }, [currentSongKey, isOpen, playQueue, queueListRef]);

    const unknownArtistLabel = t('player.unknownArtist');
    const queueRowProps = useMemo<QueueDrawerRowProps>(() => ({
        playQueue,
        currentSongKey,
        unknownArtistLabel,
        onSelectSong: handleQueueSelectSong,
    }), [currentSongKey, handleQueueSelectSong, playQueue, unknownArtistLabel]);

    const safeBottomPx = useSafeAreaBottomPx();
    const queueSafeBottomPx = isOpen ? safeBottomPx : 0;
    const queueListHeight = computeAndroidQueueListHeight(
        viewportHeight,
        playQueue.length,
        QUEUE_ROW_HEIGHT,
        queueSafeBottomPx,
        isCompactLandscape,
    );

    return (
        <AndroidPlayerBottomSheet
            isOpen={isOpen}
            sheetKey="android-queue-sheet"
            testId="android-queue-sheet"
            dragHandleTestId="android-queue-drag-handle"
            panelRef={panelRef}
            titleId={titleId}
            title={`${t('android.actions.queue')} (${playQueue.length})`}
            closeLabel={t('android.actions.close')}
            onClose={onClose}
            isDaylight={isDaylight}
            isCompactLandscape={isCompactLandscape}
            reduceMicroMotion={reduceMicroMotion}
            maxWidthClass="sm:max-w-lg"
        >
            <div className="min-h-0 flex-1 overflow-hidden">
                {playQueue.length === 0 ? (
                    <div className="android-dialog-subtle py-12 text-center text-sm">
                        {t('android.meta.queueEmpty')}
                    </div>
                ) : (
                    <List
                        listRef={queueListRef}
                        className="android-scroll android-sheet-scroll-fade"
                        rowCount={playQueue.length}
                        rowHeight={QUEUE_ROW_HEIGHT}
                        rowComponent={QueueDrawerRow}
                        rowProps={queueRowProps}
                        overscanCount={5}
                        style={{ height: queueListHeight, width: '100%' }}
                    />
                )}
            </div>
        </AndroidPlayerBottomSheet>
    );
};
