import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { ArrowDownToLine, ArrowUpToLine, Check, CornerDownRight, GripVertical, Layers, Minus, Music } from 'lucide-react';
import { List, type RowComponentProps } from 'react-window';
import { Tooltip } from '../modal/settings/kit';
import { SheetButton } from '../shared/Sheet';
import { orderSongTitle, type OrderDraft, type OrderSong } from './playlistOrderDraft';
import { useOrderText } from './orderText';

// The draggable staging card and the virtualized song list share the same insertion gaps.
// Every row stays on one line: cover, title, artist and album, duration.
const DRAG_TYPE = 'application/x-folia-playlist-order';
type DragSource = ReadonlySet<string> | 'staged';
type StartDrag = (event: DragEvent<HTMLElement>, source: DragSource, count: number) => void;
type StartPointerDrag = (event: PointerEvent<HTMLElement>, source: DragSource, count: number) => void;

export interface PointerRectLike {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export interface PointerRowRectLike {
    index: number;
    top: number;
    height: number;
}

const AUTO_SCROLL_EDGE_PX = 48;
const AUTO_SCROLL_MAX_PX_PER_FRAME = 12;

const pointInRect = (x: number, y: number, rect: PointerRectLike | null): boolean => (
    rect !== null && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
);

/**
 * Pure hit-test for touch/pen Pointer dragging: resolves whether `(clientX, clientY)` targets
 * the staging container or a specific insertion gap in the virtualized song list.
 */
export const resolvePlaylistOrderPointerTarget = ({
    clientX,
    clientY,
    source,
    listRect,
    stageRect,
    rows,
    listLength,
}: {
    clientX: number;
    clientY: number;
    source: DragSource;
    listRect: PointerRectLike | null;
    stageRect: PointerRectLike | null;
    rows: readonly PointerRowRectLike[];
    listLength: number;
}): number | 'stage' | null => {
    if (source !== 'staged' && pointInRect(clientX, clientY, stageRect)) {
        return 'stage';
    }
    if (!pointInRect(clientX, clientY, listRect)) {
        return null;
    }
    if (listLength === 0) {
        return 0;
    }
    if (rows.length === 0) {
        return listLength;
    }
    const sorted = rows.length <= 1 ? rows : [...rows].sort((a, b) => a.index - b.index);
    const first = sorted[0];
    if (clientY < first.top) {
        return first.index;
    }
    for (const row of sorted) {
        if (clientY <= row.top + row.height) {
            return row.index + Number(clientY >= row.top + row.height / 2);
        }
    }
    const last = sorted[sorted.length - 1];
    return Math.min(listLength, last.index + 1);
};

const ROW_HEIGHT = 48;
const STAGED_ROW_HEIGHT = 40;
const SELECTED_ROW = 'bg-[color-mix(in_srgb,var(--st-accent)_14%,transparent)]';
const ICON_BUTTON = 'st-t-fast grid h-7 w-7 shrink-0 place-items-center rounded-md transition-[background-color,color,opacity]';

const formatDuration = (ms: number | undefined): string => {
    if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
    const total = Math.round(ms / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/** The kit-styled check mark; the row or label around it takes the click. */
export const OrderCheck = ({ checked, mixed = false }: { checked: boolean; mixed?: boolean }) => (
    <span aria-hidden className={`st-t-fast grid h-4 w-4 shrink-0 place-items-center rounded-[5px] transition-[background-color,box-shadow] ${checked || mixed
        ? 'bg-[var(--st-accent)] text-[color:var(--st-on-accent)]'
        : 'shadow-[inset_0_0_0_1.5px_var(--st-control-border)]'}`}
    >
        {mixed ? <Minus size={11} strokeWidth={3} /> : checked && <Check size={11} strokeWidth={3} />}
    </span>
);

const Cover = ({ song, size }: { song: OrderSong; size: number }) => (
    <span className="grid shrink-0 place-items-center overflow-hidden rounded-md bg-[var(--st-fill)] text-[color:var(--st-t3)]" style={{ width: size, height: size }}>
        {song.coverUrl
            ? <img src={song.coverUrl} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />
            : <Music size={Math.round(size * 0.45)} />}
    </span>
);

const songMeta = (song: OrderSong): string => [song.artist, song.album].filter(Boolean).join(' · ');

interface ListsProps {
    draft: OrderDraft;
    selected: ReadonlySet<string>;
    onToggle: (id: string, index: number, range: boolean) => void;
    onMove: (picked: ReadonlySet<string>, destination: number | 'stage') => void;
    onInsert: (gap: number) => void;
}

type RowProps = Pick<ListsProps, 'draft' | 'selected' | 'onToggle' | 'onInsert'> & {
    hasDuration: boolean;
    gap: number | null;
    dragging: ReadonlySet<string> | null;
    startDrag: StartDrag;
    startPointerDrag: StartPointerDrag;
    onHandlePointerMove: (event: PointerEvent<HTMLElement>) => void;
    onHandlePointerUp: (event: PointerEvent<HTMLElement>) => void;
    onHandlePointerCancel: (event: PointerEvent<HTMLElement>) => void;
};

const SongRow = ({
    index,
    style,
    ariaAttributes,
    draft,
    selected,
    onToggle,
    onInsert,
    hasDuration,
    gap,
    dragging,
    startDrag,
    startPointerDrag,
    onHandlePointerMove,
    onHandlePointerUp,
    onHandlePointerCancel,
}: RowComponentProps<RowProps>) => {
    const ot = useOrderText();
    const song = draft.list[index];
    const title = orderSongTitle(song);
    const meta = songMeta(song);
    const checked = selected.has(song.id);
    const toggle = (event: MouseEvent | KeyboardEvent) => onToggle(song.id, index, event.shiftKey);
    return (
        <div {...ariaAttributes} style={style} data-order-index={index} className="relative px-1.5">
            {gap === index && <DropLine edge="top" />}
            {gap === draft.list.length && index === gap - 1 && <DropLine edge="bottom" />}
            <div
                className={`st-t-fast group flex h-full items-center gap-1.5 rounded-lg pl-0.5 pr-1.5 transition-[background-color,opacity] sm:gap-2.5 sm:pl-1 sm:pr-2 ${checked ? SELECTED_ROW : 'hover:bg-[var(--st-fill)]'} ${dragging?.has(song.id) ? 'opacity-35' : ''}`}
            >
                <Tooltip text={ot('dragSong')} className="inline-flex shrink-0">
                    <span
                        draggable
                        data-order-drag-handle="song"
                        onDragStart={event => startDrag(event, checked ? selected : new Set([song.id]), checked ? selected.size : 1)}
                        onPointerDown={event => startPointerDrag(event, checked ? selected : new Set([song.id]), checked ? selected.size : 1)}
                        onPointerMove={onHandlePointerMove}
                        onPointerUp={onHandlePointerUp}
                        onPointerCancel={onHandlePointerCancel}
                        onLostPointerCapture={onHandlePointerCancel}
                        onClick={event => event.stopPropagation()}
                        className={`grid h-7 w-5 shrink-0 cursor-grab touch-none place-items-center rounded-md text-[color:var(--st-t3)] transition-opacity active:cursor-grabbing [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:opacity-100 ${checked ? '' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-focus-within:opacity-100'}`}
                    >
                        <GripVertical size={15} aria-hidden="true" />
                    </span>
                </Tooltip>
                <div
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={title}
                    tabIndex={0}
                    onClick={toggle}
                    onKeyDown={event => {
                        if (event.key !== ' ' && event.key !== 'Enter') return;
                        event.preventDefault();
                        toggle(event);
                    }}
                    className="st-focus-inside flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md outline-none sm:gap-2.5"
                >
                    <OrderCheck checked={checked} />
                    <span className="w-5 shrink-0 text-right text-xs tabular-nums text-[color:var(--st-t3)] sm:w-7">{index + 1}</span>
                    <Cover song={song} size={32} />
                    <span className="flex min-w-0 flex-1 flex-col justify-center sm:flex-row sm:items-baseline sm:gap-2.5">
                        <span
                            data-order-title="true"
                            className={`min-w-0 truncate text-[13px] font-medium leading-5 ${meta ? 'sm:max-w-[60%] sm:shrink-0' : 'flex-1'}`}
                            title={title}
                        >
                            {title}
                        </span>
                        {meta && <span className="min-w-0 truncate text-[11px] leading-4 text-[color:var(--st-t2)] sm:flex-1 sm:text-xs sm:leading-5" title={meta}>{meta}</span>}
                    </span>
                    {hasDuration && (
                        <span data-order-duration="true" className="w-10 shrink-0 text-right text-xs tabular-nums text-[color:var(--st-t3)]">
                            {formatDuration(song.durationMs)}
                        </span>
                    )}
                </div>
                {draft.staged.length > 0 && (
                    <Tooltip text={ot('insertBefore', { title })} className="inline-flex shrink-0">
                        <button
                            type="button"
                            onClick={() => onInsert(index)}
                            aria-label={ot('insertBefore', { title })}
                            className={`${ICON_BUTTON} text-[color:var(--st-t3)] hover:bg-[var(--st-fill2)] hover:text-[color:var(--st-accent)]`}
                        >
                            <CornerDownRight size={15} aria-hidden="true" />
                        </button>
                    </Tooltip>
                )}
            </div>
        </div>
    );
};

const DropLine = ({ edge }: { edge: 'top' | 'bottom' }) => (
    <span aria-hidden className={`pointer-events-none absolute inset-x-2 z-10 flex h-0.5 items-center ${edge === 'top' ? '-top-px' : '-bottom-px'}`}>
        <span className="h-2 w-2 shrink-0 rounded-full border-2 border-[var(--st-accent)] bg-[var(--st-card)]" />
        <span className="h-0.5 flex-1 rounded-full bg-[var(--st-accent)]" />
    </span>
);

const StagedRow = ({ index, style, ariaAttributes, songs }: RowComponentProps<{ songs: readonly OrderSong[] }>) => {
    const song = songs[index];
    const title = orderSongTitle(song);
    return (
        <div {...ariaAttributes} style={style} className="flex items-center gap-2.5 px-3">
            <Cover song={song} size={26} />
            <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-[18px]" title={title}>{title}</span>
                {song.artist && <span className="block truncate text-[11px] leading-[15px] text-[color:var(--st-t3)]">{song.artist}</span>}
            </span>
        </div>
    );
};

// The upper and lower half of each visible row target its preceding and following gap.
const listGapAtPointer = (event: DragEvent, length: number): number => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-order-index]') : null;
    if (!row) return length;
    const { top, height } = row.getBoundingClientRect();
    return Number(row.dataset.orderIndex) + Number(event.clientY >= top + height / 2);
};

export default function PlaylistOrderLists({ draft, selected, onToggle, onMove, onInsert }: ListsProps) {
    const ot = useOrderText();
    const source = useRef<DragSource | null>(null);
    const ghost = useRef<HTMLDivElement>(null);
    const listContainerRef = useRef<HTMLDivElement>(null);
    const stageContainerRef = useRef<HTMLDivElement>(null);
    const pointerSessionRef = useRef<{
        pointerId: number;
        source: DragSource;
        count: number;
        clientX: number;
        clientY: number;
        target: number | 'stage' | null;
    } | null>(null);
    const autoScrollFrameRef = useRef<number | null>(null);
    const draftLengthRef = useRef(draft.list.length);
    draftLengthRef.current = draft.list.length;
    const [dragging, setDragging] = useState<ReadonlySet<string> | null>(null);
    const [target, setTarget] = useState<number | 'stage' | null>(null);
    const [pointerBadge, setPointerBadge] = useState<{ count: number; x: number; y: number } | null>(null);

    const stopAutoScroll = useCallback(() => {
        if (autoScrollFrameRef.current !== null) {
            cancelAnimationFrame(autoScrollFrameRef.current);
            autoScrollFrameRef.current = null;
        }
    }, []);

    const finishDrag = useCallback(() => {
        stopAutoScroll();
        source.current = null;
        pointerSessionRef.current = null;
        setDragging(null);
        setTarget(null);
        setPointerBadge(null);
    }, [stopAutoScroll]);

    useEffect(() => () => stopAutoScroll(), [stopAutoScroll]);

    const computePointerTarget = useCallback((clientX: number, clientY: number, picked: DragSource): number | 'stage' | null => {
        const listEl = listContainerRef.current;
        const stageEl = stageContainerRef.current;
        const listRect = listEl ? listEl.getBoundingClientRect() : null;
        const stageRect = stageEl ? stageEl.getBoundingClientRect() : null;
        const rows: PointerRowRectLike[] = [];
        if (listEl) {
            for (const rowEl of listEl.querySelectorAll<HTMLElement>('[data-order-index]')) {
                const idx = Number(rowEl.dataset.orderIndex);
                if (!Number.isFinite(idx)) continue;
                const rect = rowEl.getBoundingClientRect();
                rows.push({ index: idx, top: rect.top, height: rect.height });
            }
        }
        return resolvePlaylistOrderPointerTarget({
            clientX,
            clientY,
            source: picked,
            listRect,
            stageRect,
            rows,
            listLength: draftLengthRef.current,
        });
    }, []);

    const computeAutoScrollDelta = useCallback((clientX: number, clientY: number): number => {
        const listEl = listContainerRef.current;
        if (!listEl) return 0;
        const rect = listEl.getBoundingClientRect();
        if (!pointInRect(clientX, clientY, rect)) return 0;
        const distTop = clientY - rect.top;
        if (distTop < AUTO_SCROLL_EDGE_PX) {
            return -Math.ceil(((AUTO_SCROLL_EDGE_PX - distTop) / AUTO_SCROLL_EDGE_PX) * AUTO_SCROLL_MAX_PX_PER_FRAME);
        }
        const distBottom = rect.bottom - clientY;
        if (distBottom < AUTO_SCROLL_EDGE_PX) {
            return Math.ceil(((AUTO_SCROLL_EDGE_PX - distBottom) / AUTO_SCROLL_EDGE_PX) * AUTO_SCROLL_MAX_PX_PER_FRAME);
        }
        return 0;
    }, []);

    const syncAutoScroll = useCallback(() => {
        const session = pointerSessionRef.current;
        if (!session) {
            stopAutoScroll();
            return;
        }
        const delta = computeAutoScrollDelta(session.clientX, session.clientY);
        if (delta === 0) {
            stopAutoScroll();
            return;
        }
        if (autoScrollFrameRef.current !== null) return;
        const step = () => {
            autoScrollFrameRef.current = null;
            const live = pointerSessionRef.current;
            if (!live) return;
            const stepDelta = computeAutoScrollDelta(live.clientX, live.clientY);
            if (stepDelta === 0) return;
            const scrollEl = listContainerRef.current?.querySelector<HTMLElement>('.st-scroll');
            if (scrollEl) {
                const before = scrollEl.scrollTop;
                scrollEl.scrollTop = before + stepDelta;
                if (scrollEl.scrollTop !== before) {
                    const nextTarget = computePointerTarget(live.clientX, live.clientY, live.source);
                    live.target = nextTarget;
                    setTarget(nextTarget);
                }
            }
            autoScrollFrameRef.current = requestAnimationFrame(step);
        };
        autoScrollFrameRef.current = requestAnimationFrame(step);
    }, [computeAutoScrollDelta, computePointerTarget, stopAutoScroll]);

    const startPointerDrag: StartPointerDrag = useCallback((event, picked, count) => {
        if (event.pointerType === 'mouse' || !event.isPrimary) return;
        event.stopPropagation();
        event.preventDefault();
        try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
            // Synthetic or detached pointer events may not support capture.
        }
        source.current = picked;
        pointerSessionRef.current = {
            pointerId: event.pointerId,
            source: picked,
            count,
            clientX: event.clientX,
            clientY: event.clientY,
            target: null,
        };
        setDragging(picked === 'staged' ? null : picked);
        setTarget(null);
        setPointerBadge({ count, x: event.clientX, y: event.clientY });
    }, []);

    const onHandlePointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
        const session = pointerSessionRef.current;
        if (!session || session.pointerId !== event.pointerId) return;
        event.preventDefault();
        session.clientX = event.clientX;
        session.clientY = event.clientY;
        const nextTarget = computePointerTarget(event.clientX, event.clientY, session.source);
        session.target = nextTarget;
        setTarget(nextTarget);
        setPointerBadge({ count: session.count, x: event.clientX, y: event.clientY });
        syncAutoScroll();
    }, [computePointerTarget, syncAutoScroll]);

    const onHandlePointerUp = useCallback((event: PointerEvent<HTMLElement>) => {
        const session = pointerSessionRef.current;
        if (!session || session.pointerId !== event.pointerId) return;
        event.preventDefault();
        try {
            if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture?.(event.pointerId);
            }
        } catch {
            // Ignore release errors when pointer capture was already cleared.
        }
        const finalTarget = session.target ?? computePointerTarget(event.clientX, event.clientY, session.source);
        const picked = session.source;
        finishDrag();
        if (finalTarget === null) return;
        if (picked === 'staged') {
            if (typeof finalTarget === 'number') onInsert(finalTarget);
        } else {
            onMove(picked, finalTarget);
        }
    }, [computePointerTarget, finishDrag, onInsert, onMove]);

    const onHandlePointerCancel = useCallback((event: PointerEvent<HTMLElement>) => {
        const session = pointerSessionRef.current;
        if (!session || session.pointerId !== event.pointerId) return;
        finishDrag();
    }, [finishDrag]);

    const startDrag: StartDrag = (event, picked, count) => {
        event.dataTransfer.setData(DRAG_TYPE, 'move');
        event.dataTransfer.effectAllowed = 'move';
        source.current = picked;
        // The browser's own picture would only be the grip; the ghost names how many songs move.
        if (ghost.current) {
            ghost.current.textContent = ot('dragCount', { count });
            event.dataTransfer.setDragImage(ghost.current, 14, 14);
        }
        setDragging(picked === 'staged' ? null : picked);
    };
    // Accept only transfers started in this editor. Dropping outside the editor leaves the draft intact.
    const accept = (event: DragEvent, destination: number | 'stage', drop = false) => {
        const picked = source.current;
        if (!picked || !event.dataTransfer.types.includes(DRAG_TYPE) || (picked === 'staged' && destination === 'stage')) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        if (drop) {
            if (picked === 'staged') {
                if (typeof destination === 'number') onInsert(destination);
            } else {
                onMove(picked, destination);
            }
            finishDrag();
        } else {
            setTarget(destination);
        }
    };
    const hasStaged = draft.staged.length > 0;
    const hasDuration = draft.list.some(song => formatDuration(song.durationMs).length > 0);
    const stageTargeted = target === 'stage';
    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 sm:flex-row sm:gap-3" onDragEnd={finishDrag}
            onDragLeave={event => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTarget(null);
            }}
        >
            <div
                aria-hidden
                ref={ghost}
                className="pointer-events-none fixed -left-[9999px] top-0 rounded-lg bg-[var(--st-accent)] px-2.5 py-1 text-xs font-medium text-[color:var(--st-on-accent)] shadow-[0_6px_16px_rgba(0,0,0,0.28)]"
            />
            {pointerBadge && (
                <div
                    aria-hidden
                    data-testid="playlist-order-pointer-badge"
                    style={{ left: pointerBadge.x, top: pointerBadge.y, transform: 'translate(-50%, -140%)' }}
                    className="pointer-events-none fixed z-50 rounded-lg bg-[var(--st-accent)] px-2.5 py-1 text-xs font-medium text-[color:var(--st-on-accent)] shadow-[0_6px_16px_rgba(0,0,0,0.28)]"
                >
                    {ot('dragCount', { count: pointerBadge.count })}
                </div>
            )}
            <div ref={listContainerRef} data-testid="playlist-order-list-container" className="st-card flex min-h-[140px] min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-[var(--st-card)] shadow-[0_0_0_1px_var(--st-line)] sm:min-h-0"
                onDragOver={event => accept(event, listGapAtPointer(event, draft.list.length))}
                onDrop={event => accept(event, listGapAtPointer(event, draft.list.length), true)}
            >
                {draft.list.length > 0 ? (
                    <List aria-label={ot('list')} style={{ height: '100%', width: '100%' }} className="st-scroll min-h-0 flex-1 py-1.5"
                        rowCount={draft.list.length} rowHeight={ROW_HEIGHT} rowComponent={SongRow}
                        rowProps={{
                            draft,
                            selected,
                            onToggle,
                            onInsert,
                            hasDuration,
                            gap: typeof target === 'number' ? target : null,
                            dragging,
                            startDrag,
                            startPointerDrag,
                            onHandlePointerMove,
                            onHandlePointerUp,
                            onHandlePointerCancel,
                        }} />
                ) : (
                    <div className={`m-3 grid flex-1 place-items-center rounded-lg border border-dashed px-4 text-center text-xs text-[color:var(--st-t3)] ${target === 0 ? 'border-[var(--st-accent)]' : 'border-[var(--st-line2)]'}`}>
                        {hasStaged ? ot('listEmpty') : ot('noItems')}
                    </div>
                )}
            </div>
            <div
                ref={stageContainerRef}
                data-testid="playlist-order-stage-container"
                className={`st-card st-t-fast flex min-h-0 flex-col overflow-hidden rounded-xl bg-[var(--st-card)] transition-shadow sm:w-[280px] sm:shrink-0 ${hasStaged ? 'min-h-[196px] max-h-[48%] flex-[0_1_42%] sm:h-auto sm:min-h-0 sm:max-h-none sm:flex-none' : 'shrink-0'} ${stageTargeted
                    ? 'shadow-[0_0_0_1.5px_var(--st-accent)]'
                    : 'shadow-[0_0_0_1px_var(--st-line)]'}`}
                onDragOver={event => accept(event, 'stage')} onDrop={event => accept(event, 'stage', true)}
            >
                <div
                    draggable={hasStaged}
                    data-order-drag-handle={hasStaged ? 'stage' : undefined}
                    onDragStart={event => startDrag(event, 'staged', draft.staged.length)}
                    onPointerDown={hasStaged ? event => startPointerDrag(event, 'staged', draft.staged.length) : undefined}
                    onPointerMove={hasStaged ? onHandlePointerMove : undefined}
                    onPointerUp={hasStaged ? onHandlePointerUp : undefined}
                    onPointerCancel={hasStaged ? onHandlePointerCancel : undefined}
                    onLostPointerCapture={hasStaged ? onHandlePointerCancel : undefined}
                    className={`flex shrink-0 items-center gap-2 px-3.5 pb-1.5 pt-2.5 sm:pb-2 sm:pt-3 ${hasStaged ? 'cursor-grab touch-none active:cursor-grabbing [@media(pointer:coarse)]:min-h-11' : ''}`}
                >
                    <Layers size={15} className="text-[color:var(--st-t2)]" />
                    <span className="text-[13px] font-semibold">{ot('stageTitle')}</span>
                    <span className="rounded-full bg-[var(--st-fill)] px-1.5 text-[11px] leading-[18px] tabular-nums text-[color:var(--st-t2)]">{draft.staged.length}</span>
                    {hasStaged && (
                        <Tooltip text={ot('dragGroup')} className="ml-auto inline-flex">
                            <span className="grid h-6 w-5 place-items-center text-[color:var(--st-t3)]"><GripVertical size={15} /></span>
                        </Tooltip>
                    )}
                </div>
                {hasStaged ? (
                    <>
                        <p className="shrink-0 px-3.5 pb-1.5 text-[11px] leading-4 text-[color:var(--st-t3)] [@media(max-height:500px)]:truncate [@media(max-height:500px)]:pb-1">{ot('insertHint')}</p>
                        <List style={{ height: '100%', width: '100%' }} className="st-scroll min-h-[40px] flex-1"
                            rowCount={draft.staged.length} rowHeight={STAGED_ROW_HEIGHT} rowComponent={StagedRow} rowProps={{ songs: draft.staged }} />
                        <div data-playlist-order-stage-actions="true" className="flex shrink-0 flex-wrap gap-2 border-t border-[var(--st-line)] p-2">
                            <div className="min-w-0 flex-1 basis-[116px] [&>button]:w-full [&>button]:min-w-0 [&>button]:px-2.5"><SheetButton onClick={() => onInsert(0)}><ArrowUpToLine size={14} className="shrink-0" /><span className="truncate">{ot('insertStart')}</span></SheetButton></div>
                            <div className="min-w-0 flex-1 basis-[116px] [&>button]:w-full [&>button]:min-w-0 [&>button]:px-2.5"><SheetButton onClick={() => onInsert(draft.list.length)}><ArrowDownToLine size={14} className="shrink-0" /><span className="truncate">{ot('insertEnd')}</span></SheetButton></div>
                        </div>
                    </>
                ) : (
                    <div className={`st-t-fast mx-3 mb-3 flex flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-3 text-center transition-colors sm:gap-2 sm:py-6 ${stageTargeted
                        ? 'border-[var(--st-accent)] bg-[color-mix(in_srgb,var(--st-accent)_8%,transparent)]'
                        : 'border-[var(--st-line2)]'}`}
                    >
                        <Layers size={20} className="text-[color:var(--st-t3)]" />
                        <p className="text-xs leading-[18px] text-[color:var(--st-t3)]">{ot('stageHint')}</p>
                    </div>
                )}
            </div>
        </div>
    );
}
