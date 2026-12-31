import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactElement } from 'react';
import type { RowComponentProps } from 'react-window';
import { ChevronDown, ChevronUp, EllipsisVertical, GripVertical, ListEnd, ListPlus, Trash2, type LucideIcon } from 'lucide-react';
import type { SongResult } from '../../types';
import { getSongTag, isSongShownUnplayable } from '../../services/onlineMusic/songAvailability';
import { getSongArtistLabel } from '../../services/onlineMusic/songMetadata';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { QUEUE_ISLAND_ROW_HEIGHT, queueRowShift } from './queueDragGeometry';
import type { QueueDrag } from './useQueueDragReorder';

// src/components/wall/WallToolsQueueRow.tsx
// 队列浮岛（WallToolsQueueIsland）的一行（桌面 40px / 触屏 52px）：拖动手柄、主按钮（标题 + 歌手，点了播放、不跳页；
// 当前歌曲有标记，不可用的歌带标签）、桌面悬停 / 聚焦时出现的行内动作（上移、下移、下一首播放、移到末尾、移除），
// 触屏模式下收敛为单枚 44×44px「更多」按钮。外部舞台播放时只读：没有手柄和动作。
// 正在播放的那一行（显示的那首或内部 currentSong）只有「移到末尾」：不能移除（与 Electron 舞台的 remove 一致），
// 「下一首播放」对它是空操作。
// 放在浮岛外面（理由同 panelTab/QueueTab 的 QueueRow）：切歌、拖拽只改 rowProps 里的数据，行不重挂，悬停中的动作按钮不闪。
// 拖拽中每一行按 rowProps 的 drag（from / to）与 rowHeight 自己算让开的位移（queueRowShift），自动滚动中途才挂载的行也对得上；
// 被拖的那一行留在原位但不显示（由浮岛画的幽灵行代替）。
// 搜索筛选中（matches 不为 null）第 index 行显示队列里第 matches[index] 首，没有手柄（筛选中不拖拽排序）。

/** 行要调的动作（浮岛给一份身份稳定的对象，行不因为它重渲染）。除了 keyDown，参数都是队列下标。 */
export type QueueIslandRowActions = {
    play: (index: number) => void;
    playNext: (index: number) => void;
    moveUp: (index: number) => void;
    moveDown: (index: number) => void;
    moveToEnd: (index: number) => void;
    remove: (index: number) => void;
    /** 触屏模式下点击行尾「更多」按钮，打开当前行的操作菜单。 */
    openMenu?: (index: number, trigger: HTMLButtonElement) => void;
    /** 主按钮上的按键（Enter / Alt+↑↓ / Delete / ↑↓），由浮岛统一处理；row 是列表里的位置。 */
    keyDown: (row: number, event: ReactKeyboardEvent<HTMLButtonElement>) => void;
    /** 手柄上按下指针：交给 useQueueDragReorder。 */
    beginDrag: (index: number, event: ReactPointerEvent<HTMLElement>) => void;
};

export type QueueIslandRowLabels = {
    unavailable: string;
    video: string;
    more?: string;
    moveUp: string;
    moveDown: string;
    playNext: string;
    moveToEnd: string;
    remove: string;
    dragHandle: string;
};

export type QueueRowActionDescriptor = {
    id: string;
    label: string;
    icon: LucideIcon;
    disabled: boolean;
    run: (index: number) => void;
};

/** 组装单行可用的队列动作列表（桌面悬停按钮与触屏「更多」菜单共用同一份规则）。 */
export const buildQueueRowActions = ({
    index,
    queueLength,
    readOnly,
    canReorder,
    isPlaying,
    actions,
    labels,
}: {
    index: number;
    queueLength: number;
    readOnly: boolean;
    canReorder: boolean;
    isPlaying: boolean;
    actions: Pick<QueueIslandRowActions, 'moveUp' | 'moveDown' | 'playNext' | 'moveToEnd' | 'remove'>;
    labels: Pick<QueueIslandRowLabels, 'moveUp' | 'moveDown' | 'playNext' | 'moveToEnd' | 'remove'>;
}): QueueRowActionDescriptor[] => (readOnly ? [] : [
    ...(canReorder ? [
        { id: 'move-up', label: labels.moveUp, icon: ChevronUp, disabled: index <= 0, run: actions.moveUp },
        { id: 'move-down', label: labels.moveDown, icon: ChevronDown, disabled: index >= queueLength - 1, run: actions.moveDown },
    ] : []),
    ...(isPlaying ? [] : [{ id: 'play-next', label: labels.playNext, icon: ListPlus, disabled: false, run: actions.playNext }]),
    { id: 'move-to-end', label: labels.moveToEnd, icon: ListEnd, disabled: false, run: actions.moveToEnd },
    ...(isPlaying ? [] : [{ id: 'remove', label: labels.remove, icon: Trash2, disabled: false, run: actions.remove }]),
]);

export type QueueIslandRowProps = {
    playQueue: SongResult[];
    /** 搜索命中的队列下标（列表第 n 行是队列第 matches[n] 首）；不筛选时为 null。 */
    matches: number[] | null;
    /** 显示歌曲（selectDisplaySong）的 key：画「当前」标记。 */
    currentSongKey: string | null;
    /** 内部 currentSong 的 key（automix 交叉淡入时是淡入的那首，和显示的那首不同）：它也不能移除。 */
    playingSongKey: string | null;
    /** 外部舞台播放：只能点歌播放，不能编辑队列。 */
    readOnly: boolean;
    /** 当前列表行高（px），与虚拟列表及拖拽几何保持一致（缺省桌面 40px）。 */
    rowHeight?: number;
    /** 是否处于触屏 / Android 密度：true 时将多枚行内按钮收敛为单枚 44px「更多」按钮。 */
    touchMode?: boolean;
    /** 当前展开「更多」菜单的队列下标（未展开时为 null）。 */
    openMenuIndex?: number | null;
    drag: QueueDrag | null;
    actions: QueueIslandRowActions;
    labels: QueueIslandRowLabels;
};

export function WallToolsQueueRow({
    index: row,
    style,
    ariaAttributes,
    playQueue,
    matches,
    currentSongKey,
    playingSongKey,
    readOnly,
    rowHeight = QUEUE_ISLAND_ROW_HEIGHT,
    touchMode = false,
    openMenuIndex = null,
    drag,
    actions,
    labels,
}: RowComponentProps<QueueIslandRowProps>): ReactElement | null {
    const index = matches ? matches[row] ?? -1 : row;
    const song = playQueue[index];
    if (!song) return null;
    const songKey = getPlaybackSongKey(song);
    const isCurrent = songKey === currentSongKey;
    const isUnavailable = isSongShownUnplayable(song);
    const tag = getSongTag(song, labels);
    const shift = drag ? queueRowShift(index, drag.from, drag.to, rowHeight) : 0;
    const className = [
        'lattice-tools-island-row',
        isCurrent ? 'is-current' : '',
        isUnavailable ? 'is-unavailable' : '',
        drag ? 'is-dragging' : '',
        drag?.from === index ? 'is-drag-source' : '',
    ].filter(Boolean).join(' ');
    const isPlaying = isCurrent || songKey === playingSongKey;
    const canReorder = !readOnly && !matches;
    const rowActions = buildQueueRowActions({
        index,
        queueLength: playQueue.length,
        readOnly,
        canReorder,
        isPlaying,
        actions,
        labels,
    });

    return (
        <div
            {...ariaAttributes}
            // 让开的位移叠在 react-window 自己的定位（translateY）后面。
            style={shift ? { ...style, transform: `${style.transform ?? ''} translateY(${shift}px)` } : style}
            className={className}
            data-queue-row={row}
            data-queue-index={index}
            data-queue-key={songKey}
        >
            {!readOnly && !matches && (
                <span
                    className="lattice-tools-island-handle"
                    role="presentation"
                    title={labels.dragHandle}
                    onPointerDown={event => actions.beginDrag(index, event)}
                >
                    <GripVertical aria-hidden="true" />
                </span>
            )}
            <button
                type="button"
                className="lattice-tools-island-song"
                aria-current={isCurrent ? 'true' : undefined}
                onClick={() => actions.play(index)}
                onKeyDown={event => actions.keyDown(row, event)}
            >
                <span className="lattice-tools-island-marker" aria-hidden="true" />
                <span className="lattice-tools-island-text">
                    <span className="lattice-tools-island-title">
                        <span className="lattice-tools-island-name">{song.name}</span>
                        {tag && <span className="lattice-tools-island-tag">{tag}</span>}
                    </span>
                    <span className="lattice-tools-island-artist">{getSongArtistLabel(song)}</span>
                </span>
            </button>
            {rowActions.length > 0 && (
                touchMode ? (
                    <button
                        type="button"
                        className="lattice-tools-island-row-more"
                        data-queue-row-more=""
                        title={labels.more}
                        aria-label={labels.more}
                        aria-haspopup="menu"
                        aria-expanded={openMenuIndex === index}
                        onPointerDown={event => event.stopPropagation()}
                        onClick={event => {
                            event.stopPropagation();
                            actions.openMenu?.(index, event.currentTarget);
                        }}
                    >
                        <EllipsisVertical aria-hidden="true" />
                    </button>
                ) : (
                    <span className="lattice-tools-island-row-actions">
                        {rowActions.map(({ id, label, icon: Icon, disabled, run }) => (
                            <button
                                key={id}
                                type="button"
                                disabled={disabled}
                                className="lattice-tools-island-row-action"
                                data-queue-row-action={id}
                                title={label}
                                aria-label={label}
                                onPointerDown={event => event.stopPropagation()}
                                onClick={event => {
                                    if (disabled) return;
                                    // 鼠标点的：行的内容马上会变（挪走 / 删掉），焦点别留在这颗按钮上露出聚焦框。
                                    if (event.detail > 0) event.currentTarget.blur();
                                    run(index);
                                }}
                            >
                                <Icon aria-hidden="true" />
                            </button>
                        ))}
                    </span>
                )
            )}
        </div>
    );
}
