import type { ReactElement } from 'react';
import type { RowComponentProps } from 'react-window';
import { Music2, Volume2 } from 'lucide-react';
import type { SongResult } from '../../../types';
import { getSizedCoverUrl } from '../../../utils/coverUrl';
import { getSongArtistLabel, getSongCoverUrl } from '../../../services/onlineMusic/songMetadata';
import { getPlaybackSongKey } from '../../../utils/appPlaybackGuards';
import { QUEUE_THUMB_PX, formatClock } from './playerUtils';

// Virtualized react-window row renderer for the Android play queue drawer.

export interface QueueDrawerRowProps {
    playQueue: SongResult[];
    currentSongKey: string | null;
    unknownArtistLabel: string;
    onSelectSong: (song: SongResult) => void;
}

export const QueueDrawerRow = ({
    index,
    style,
    playQueue,
    currentSongKey,
    unknownArtistLabel,
    onSelectSong,
}: RowComponentProps<QueueDrawerRowProps>): ReactElement | null => {
    const song = playQueue.at(index);
    if (!song) return null;
    const songKey = getPlaybackSongKey(song);
    const isActive = currentSongKey !== null && songKey === currentSongKey;
    const thumbUrl = getSongCoverUrl(song);
    const sizedThumb = thumbUrl ? getSizedCoverUrl(thumbUrl, QUEUE_THUMB_PX) : '';
    const durationLabel = typeof song.durationMs === 'number' && Number.isFinite(song.durationMs) && song.durationMs > 0
        ? formatClock(song.durationMs / 1000)
        : '';
    return (
        <div style={style} className="pb-1.5">
            <button
                type="button"
                onClick={() => onSelectSong(song)}
                data-testid="android-queue-row"
                aria-current={isActive ? 'true' : undefined}
                className={`android-list-row android-queue-row flex h-[56px] w-full items-center gap-2.5 rounded-2xl px-2.5 py-2 text-left transition-[transform,background-color] active:scale-[0.99] ${
                    isActive ? 'is-active' : ''
                }`}
            >
                <span
                    className="android-dialog-subtle flex w-6 shrink-0 items-center justify-center text-xs tabular-nums"
                    style={isActive ? { color: 'var(--android-accent)' } : undefined}
                >
                    {isActive ? <Volume2 size={15} data-testid="android-queue-playing-icon" aria-hidden="true" /> : index + 1}
                </span>
                <div
                    data-testid="android-queue-row-thumb"
                    className="android-dialog-icon-badge flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px]"
                >
                    {sizedThumb ? (
                        <img
                            src={sizedThumb}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                        />
                    ) : (
                        <Music2 size={16} aria-hidden="true" />
                    )}
                </div>
                <div className="min-w-0 flex-1">
                    <div
                        className="truncate text-sm font-medium sm:text-[15px]"
                        style={isActive ? { color: 'var(--android-accent)' } : undefined}
                    >
                        {song.name}
                    </div>
                    <div className="android-dialog-subtle truncate text-xs">
                        {getSongArtistLabel(song) || unknownArtistLabel}
                    </div>
                </div>
                {durationLabel && (
                    <span
                        data-testid="android-queue-row-duration"
                        className="android-dialog-subtle shrink-0 text-xs tabular-nums"
                    >
                        {durationLabel}
                    </span>
                )}
            </button>
        </div>
    );
};
