import { WallTitle } from '../../wall/WallTitle';
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { KeyboardEvent, MouseEvent, MutableRefObject, PointerEvent } from 'react';
import type { ReflowTile } from '../../wall/layout';
import { latticeBadgeIsIndex, type LatticeTile } from './latticeModel';
import { useLatticeChromeDisclosure } from './useLatticeChromeDisclosure';
import LatticePlaybackControls from './LatticePlaybackControls';
import LatticeQuickActions from './LatticeQuickActions';
import { prewarmLatticeLyrics } from './lyrics/prewarmLatticeLyrics';
import { prewarmWallPosterArtwork, useWallPosterArtwork } from '../../wall/useWallPosterArtwork';
import { countRender } from '../../../dev/renderCount';
import {
    cubicBezierCss,
    WALL_HANDOFF_FLIP_IN_MS,
    WALL_HANDOFF_FLIP_OUT_MS,
    WALL_HANDOFF_IN_EASE,
    WALL_HANDOFF_OUT_EASE,
    WALL_HANDOFF_PERSPECTIVE_PX,
} from '../../wall/wallHandoff';
import type { LatticePosterHandoff } from './useLatticeWallHandoff';
import { LATTICE_TILE_ATTR, MORPH_SHADE_ATTR } from '../../collectionFlight';
import { buildLatticeEntranceKeyframes, trackPosterWaapiAnimation, type LiveReflowRect } from './useLatticeReflowDriver';
import { useFlightBackTo } from './wallFlight';
import { isWallDoubleClickOn, noteWallPress } from '../../wall/wallDoubleClick';
import { useWallChromeIdle } from '../../wall/useWallChromeIdle';
import { isAndroidRuntime } from '../../../platform/runtime';
import { resolveWallPosterCoverSizePx } from '../../../utils/coverUrl';

// Renders one poster and its expanded Player Chrome controls. A poster of the explore page that
// is a collection (album, playlist, artist, mix) has one button there instead, which opens its page.
// Grown, that poster is also the one card of the wall the cover's flight to and from its page
// reads (the grid's morph, through components/collectionFlight): it carries the mark of that,
// draws its cover as an <img>, and marks its shade as the layer the flying cover wears. While a
// flight back to it is armed it is not shown (`is-awaiting-flight`): the cover that flies stands
// for it until it lands.
// Such a poster also carries a class for what it is (`is-kind-…`), by which Lattice.css marks
// its cover while it is not grown.
const LatticeLyrics = lazy(() => import('./lyrics/LatticeLyrics'));

type LatticePosterProps = {
    instanceId: string;
    isFocused: boolean;
    tile: LatticeTile;
    rect: Omit<ReflowTile, 'instanceId'>;
    /** Empty world-space distance between neighbouring poster slots. */
    gap: number;
    /** World units to device pixels: the camera's scale times the display's pixel ratio. */
    pixelScale: number;
    /** World-space edge of the gear an expanded card takes, so a press can warm that variant. */
    expandedSize: number;
    /** Seconds this poster waits before dropping into its slot, or null outside the opening wave. */
    entranceDelay: number | null;
    /**
     * The poster is mounted as it is drawn, with no entrance of its own: one of the first posters
     * of a wall that is come back to from a collection's page, which stands as it was left. Read
     * at the mount only.
     */
    mountsInPlace: boolean;
    /**
     * 翻牌交接（设计稿 §7「进入队列」）里这张海报的排期：hold = 侧立着等开翻；in / out = 过 delay 秒后翻进 / 翻出半圈；
     * static = 淡入淡出交叉里进来（不跑入场）。不在交接里为 null。同一段里是同一个对象（PosterWall 缓存）。
     */
    handoff: LatticePosterHandoff | null;
    expanded: boolean;
    /** True once this expanded poster's reflow spring has settled and heavy lyrics can mount cleanly. */
    expansionSettled: boolean;
    reducedMotion: boolean | null;
    /** Localized label for the playing poster badge, hoisted from PosterWall to avoid per-poster useTranslation hooks. */
    badgeNowLabel: string;
    /** Localized label for opening an expanded collection card. */
    openCollectionLabel: string;
    didDragRef: MutableRefObject<boolean>;
    /** Registers this poster's DOM node with PosterWall's batched reflow and exit driver. */
    registerNode: (instanceId: string, node: HTMLElement | null) => void;
    /** Reads the live in-flight rect when a reflow spring is running so re-renders never flash the destination. */
    getLiveRect: (instanceId: string) => LiveReflowRect | null;
    onExpand: (instanceId: string) => void;
    /** The tile's own action: plays a song, opens a collection's page. */
    onPlay: (tile: LatticeTile) => void;
    /** A double click on the poster (#834): the tile's action, but it never pauses the playing song. */
    onPlayFromWall: (tile: LatticeTile) => void;
    onTogglePlayback: () => void;
    onSeek: (time: number) => void;
    onOpenPlayer: () => void;
};

// Lift for the card under the pointer or the wall's keyboard cursor. Scaling the whole article keeps
// every edge aligned without a composited child snapping independently to fractional device pixels
// (do NOT add `will-change: transform` here). X and Y use independent ratios so every edge grows
// outward by exactly one layout gap even when its aspect ratio or span differs.
// Reflow (x, y, width, height) is driven in one batched rAF loop by `useLatticeReflowDriver` rather
// than per-poster Framer Motion `<motion.article>` instances; entrance, pan fade-in, hover pop,
// and Bravais flip handoff run via WAAPI so resting posters allocate zero MotionValues or JS loops.

const sameRect = (a: LatticePosterProps['rect'], b: LatticePosterProps['rect']) => (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
);

const sameTile = (a: LatticeTile, b: LatticeTile) => (
    a.id === b.id && a.queueIndex === b.queueIndex && (a.section === 'now') === (b.section === 'now')
    && a.title === b.title && a.artist === b.artist && a.coverUrl === b.coverUrl
    && a.label === b.label && a.heading === b.heading && a.entryKind === b.entryKind
    && (a.kind === 'song'
        ? b.kind === 'song' && a.song === b.song && a.queue === b.queue
        : b.kind === 'collection' && a.collection === b.collection)
);

const arePosterPropsEqual = (previous: LatticePosterProps, next: LatticePosterProps) => {
    for (const key of Object.keys(next) as (keyof LatticePosterProps)[]) {
        if (key === 'tile' || key === 'rect' || key === 'mountsInPlace') continue;
        if (!Object.is(previous[key], next[key])) return false;
    }
    return sameTile(previous.tile, next.tile) && sameRect(previous.rect, next.rect);
};

// Resting posters sit at `left/top` with no CSS `transform` so Blink creates zero per-poster
// TransformPaintPropertyNodes during wall pan/Layerize; only hover pop, handoff flip, or active
// reflow offset apply a transient transform.
const formatPosterOffsetTransform = (dx: number, dy: number, scaleX = 1, scaleY = 1): string | undefined => {
    const hasOffset = Math.abs(dx) >= 0.01 || Math.abs(dy) >= 0.01;
    const hasScale = scaleX !== 1 || scaleY !== 1;
    if (!hasOffset && !hasScale) return undefined;
    if (hasOffset && hasScale) return `translate(${dx}px, ${dy}px) scaleX(${scaleX}) scaleY(${scaleY})`;
    if (hasOffset) return `translate(${dx}px, ${dy}px)`;
    return `scaleX(${scaleX}) scaleY(${scaleY})`;
};

const formatHandoffTransform = (rotateDeg: number) => (
    `perspective(${WALL_HANDOFF_PERSPECTIVE_PX}px) rotateY(${rotateDeg}deg)`
);

const fallbackBackground = (id: string) => {
    const hue = [...id].reduce((sum, character) => sum + character.charCodeAt(0), 0) % 360;
    return `linear-gradient(145deg, hsl(${hue} 68% 58%), hsl(${(hue + 52) % 360} 62% 18%))`;
};

function LatticePoster({
    instanceId,
    isFocused,
    tile,
    rect,
    gap,
    pixelScale,
    expandedSize,
    entranceDelay,
    mountsInPlace,
    handoff,
    expanded,
    expansionSettled,
    reducedMotion,
    badgeNowLabel,
    openCollectionLabel,
    didDragRef,
    registerNode,
    getLiveRect,
    onExpand,
    onPlay,
    onPlayFromWall,
    onTogglePlayback,
    onSeek,
    onOpenPlayer,
}: LatticePosterProps) {
    countRender('LatticePoster');
    const chrome = useLatticeChromeDisclosure(expanded);
    const controlsRef = useRef<HTMLDivElement>(null);
    // 展开卡里播放条的空闲时钟：空闲后挂 is-idle，Android 壳下由样式隐去并置为 inert（歌名留着），焦点驻留时暂停计时。
    const isAndroid = isAndroidRuntime();
    const chromeIdle = useWallChromeIdle(expanded, undefined, { pauseOnFocusWithin: controlsRef });
    const controlsInert = isAndroid && chromeIdle;
    // The open card is already the foreground and carries the lyric canvas, so it never pops.
    const popped = !expanded && (chrome.hovered || isFocused);
    const popScaleX = popped && rect.width > 0 ? (rect.width + gap * 2) / rect.width : 1;
    const popScaleY = popped && rect.height > 0 ? (rect.height + gap * 2) / rect.height : 1;
    const isCurrent = tile.section === 'now';
    // Where a cover's flight to this tile's page starts, and where the flight back lands.
    const isFlightEnd = expanded && tile.kind === 'collection';
    // Asked here, in the render: the commit that first draws the poster on a wall come back to
    // already draws it hidden. Hidden after that paint, it would be seen for a frame.
    const awaitsFlight = useFlightBackTo(isFlightEnd ? tile.id : null);
    // The artwork only has to cover the card's own box, and a square cover is scaled to the longer
    // edge. Both inputs are discrete - gears are integer spans and the camera only rescales on a
    // breakpoint - so this is not a per-frame value even while the card animates towards the size.
    const coverSizePx = resolveWallPosterCoverSizePx(rect.width, rect.height, pixelScale, expanded, isAndroidRuntime());
    const coverUrl = useWallPosterArtwork(tile.coverUrl, coverSizePx);
    const backgroundImage = coverUrl ? `url("${coverUrl}")` : fallbackBackground(tile.id);
    const latestBackgroundRef = useRef(backgroundImage);
    latestBackgroundRef.current = backgroundImage;
    // Hover and press are the last moments before the open: warming here keeps the lyric chunk,
    // the Pixi module and the first shader compile off the click path.
    const warmLyrics = () => { if (isCurrent) prewarmLatticeLyrics(); };
    // Deliberately not on hover: a pointer sweeping the wall would pull a full-size cover per card,
    // which costs more than the swap it saves. A press is already an open in all but name.
    const warmExpandedArtwork = () => prewarmWallPosterArtwork(tile.coverUrl, expandedSize * pixelScale);
    // Frozen at mount: the wave's own delay must not follow later camera moves.
    const landingDelay = useRef(entranceDelay).current;
    const landing = entranceDelay === null ? null : landingDelay;

    const nodeRef = useRef<HTMLElement | null>(null);
    const setArticleRef = useCallback((node: HTMLElement | null) => {
        nodeRef.current = node;
        chrome.articleRef.current = node;
        registerNode(instanceId, node);
    }, [chrome.articleRef, instanceId, registerNode]);

    const mountAnimRef = useRef<Animation | null>(null);
    const popAnimRef = useRef<Animation | null>(null);
    const handoffAnimRef = useRef<Animation | null>(null);

    // Release the element's CSS background-image reference in passive cleanup (after DOM detach)
    // so Blink drops decoded bitmap refs without dirtying live DOM styles right before removeChild.
    // Restoring in setup keeps React StrictMode's mount -> cleanup -> mount cycle intact.
    useEffect(() => {
        const node = nodeRef.current;
        if (node && node.style.backgroundImage === 'none') {
            node.style.backgroundImage = latestBackgroundRef.current;
        }
        return () => {
            if (node) {
                node.style.backgroundImage = 'none';
            }
        };
    }, []);

    // Mount entrance: opening wave (spring drop from y - 90, scale 0.88, 240ms ease-out fade in one
    // WAAPI animation). Virtualized posters mounted after the opening wave or offscreen (landing === null)
    // mount directly at full opacity so revealed areas never flash black or promote transient layers.
    useLayoutEffect(() => {
        const node = nodeRef.current;
        if (!node || typeof node.animate !== 'function') return;
        if (reducedMotion || mountsInPlace || landing === null || handoff?.kind === 'static' || handoff?.kind === 'hold' || handoff?.kind === 'in') {
            return;
        }
        const { keyframes, durationMs } = buildLatticeEntranceKeyframes();
        const delayMs = landing * 1000;
        const drop = node.animate(keyframes, { duration: durationMs, delay: delayMs, fill: 'backwards' });
        trackPosterWaapiAnimation(node, drop);
        mountAnimRef.current = drop;
        drop.onfinish = () => { if (mountAnimRef.current === drop) mountAnimRef.current = null; };
        return () => {
            mountAnimRef.current?.cancel();
            mountAnimRef.current = null;
        };
    // Mount-only entrance: captures initial slot and wave delay once.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Mount-only entrance runs once per poster mount.
    }, []);

    // Hover / keyboard-focus 1-gap pop (300ms ease-out), running only on the single card that changes.
    const prevPopRef = useRef({ popped, sx: popScaleX, sy: popScaleY });
    useLayoutEffect(() => {
        const prev = prevPopRef.current;
        prevPopRef.current = { popped, sx: popScaleX, sy: popScaleY };
        const node = nodeRef.current;
        if (prev.popped === popped && prev.sx === popScaleX && prev.sy === popScaleY) return;
        popAnimRef.current?.cancel();
        popAnimRef.current = null;
        if (!node || typeof node.animate !== 'function' || reducedMotion) return;
        if (handoff && handoff.kind !== 'static') return;
        if (getLiveRect(instanceId)) return;
        const fromTransform = formatPosterOffsetTransform(0, 0, prev.sx, prev.sy) ?? 'none';
        const toTransform = formatPosterOffsetTransform(0, 0, popScaleX, popScaleY) ?? 'none';
        const anim = node.animate([{ transform: fromTransform }, { transform: toTransform }], {
            duration: 300,
            easing: 'ease-out',
        });
        trackPosterWaapiAnimation(node, anim);
        popAnimRef.current = anim;
        anim.onfinish = () => { if (popAnimRef.current === anim) popAnimRef.current = null; };
    }, [getLiveRect, handoff, instanceId, popScaleX, popScaleY, popped, reducedMotion]);

    // 翻牌交接：绕 Y 轴半圈（与资料库墙磁贴的翻牌同一种），只在交接期间带透视。
    useLayoutEffect(() => {
        handoffAnimRef.current?.cancel();
        handoffAnimRef.current = null;
        const node = nodeRef.current;
        if (!node || typeof node.animate !== 'function' || reducedMotion || !handoff || handoff.kind === 'static' || handoff.kind === 'hold') {
            return;
        }
        if (handoff.kind === 'in') {
            const anim = node.animate(
                [
                    { transform: formatHandoffTransform(-90 * handoff.direction) },
                    { transform: formatHandoffTransform(0) },
                ],
                {
                    duration: WALL_HANDOFF_FLIP_IN_MS,
                    delay: handoff.delay * 1000,
                    easing: cubicBezierCss(WALL_HANDOFF_IN_EASE),
                    fill: 'backwards',
                },
            );
            trackPosterWaapiAnimation(node, anim);
            handoffAnimRef.current = anim;
            anim.onfinish = () => { if (handoffAnimRef.current === anim) handoffAnimRef.current = null; };
        } else {
            const anim = node.animate(
                [
                    { transform: formatHandoffTransform(0) },
                    { transform: formatHandoffTransform(90 * handoff.direction) },
                ],
                {
                    duration: WALL_HANDOFF_FLIP_OUT_MS,
                    delay: handoff.delay * 1000,
                    easing: cubicBezierCss(WALL_HANDOFF_OUT_EASE),
                    fill: 'forwards',
                },
            );
            trackPosterWaapiAnimation(node, anim);
            handoffAnimRef.current = anim;
        }
        return () => {
            handoffAnimRef.current?.cancel();
            handoffAnimRef.current = null;
        };
    }, [handoff, reducedMotion]);

    // Re-sync live in-flight reflow geometry if this poster re-rendered on its own (e.g. hover/focus)
    // while `useLatticeReflowDriver` is animating it.
    useLayoutEffect(() => {
        const live = getLiveRect(instanceId);
        const node = nodeRef.current;
        if (!live || !node) return;
        if (live.baseWidth && live.baseHeight) {
            node.style.transformOrigin = '0 0';
            node.style.transform = `translate(${live.x - rect.x}px, ${live.y - rect.y}px) scale(${live.width / live.baseWidth}, ${live.height / live.baseHeight})`;
            node.style.width = `${live.baseWidth}px`;
            node.style.height = `${live.baseHeight}px`;
            return;
        }
        node.style.transform = formatPosterOffsetTransform(live.x - rect.x, live.y - rect.y) ?? '';
        node.style.width = `${live.width}px`;
        node.style.height = `${live.height}px`;
    });

    const pressKey = `lattice:${instanceId}:${tile.id}`;
    const handleClick = (event: MouseEvent<HTMLElement>) => {
        const onControl = event.target instanceof Element && Boolean(event.target.closest('button, input'));
        noteWallPress(event, onControl ? '' : pressKey);
        if (onControl) return;
        if (didDragRef.current) {
            didDragRef.current = false;
            return;
        }
        if (!expanded) onExpand(instanceId);
        else chrome.toggleTouch();
    };

    // #834: a double click does what Enter pressed twice does - the first click has grown the
    // poster, the double click then plays the song or opens the collection - except on the song
    // that is playing, which it resumes when paused and never pauses. Growing pans the poster to
    // the middle, so the second click may land on another poster: that one does nothing.
    const handleDoubleClick = (event: MouseEvent<HTMLElement>) => {
        if (event.target instanceof Element && event.target.closest('button, input')) return;
        if (isWallDoubleClickOn(pressKey)) onPlayFromWall(tile);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter') {
            event.preventDefault();
            // A key held down repeats: the press that grew the poster does not go on to open it.
            if (event.repeat) return;
            if (!expanded) {
                onExpand(instanceId);
                return;
            }
            if (isCurrent) onTogglePlayback();
            else onPlay(tile);
            return;
        }
        if (event.key === ' ') {
            event.preventDefault();
            if (!expanded) onExpand(instanceId);
            else chrome.toggleKeyboard();
        }
    };

    const liveRect = getLiveRect(instanceId);
    const liveBaseWidth = liveRect?.baseWidth;
    const liveBaseHeight = liveRect?.baseHeight;
    const liveScaled = liveRect !== null && liveBaseWidth !== undefined && liveBaseHeight !== undefined;
    const drawWidth = liveScaled ? liveBaseWidth : (liveRect ?? rect).width;
    const drawHeight = liveScaled ? liveBaseHeight : (liveRect ?? rect).height;
    const inlineTransform = handoff?.kind === 'hold'
        ? formatHandoffTransform(-90)
        : liveScaled
            ? `translate(${liveRect.x - rect.x}px, ${liveRect.y - rect.y}px) scale(${liveRect.width / liveBaseWidth}, ${liveRect.height / liveBaseHeight})`
            : formatPosterOffsetTransform(
                liveRect ? liveRect.x - rect.x : 0,
                liveRect ? liveRect.y - rect.y : 0,
                liveRect ? 1 : popScaleX,
                liveRect ? 1 : popScaleY,
            );

    return (
        <article
            ref={setArticleRef}
            onPointerEnter={(event: PointerEvent<HTMLElement>) => { warmLyrics(); chrome.onPointerEnter(event); }}
            onPointerLeave={chrome.onPointerLeave}
            onPointerDownCapture={(event: PointerEvent<HTMLElement>) => {
                warmLyrics();
                // Touch pointerdowns overwhelmingly start a wall pan swipe; only prewarm expanded artwork
                // on non-touch presses so swipes never fire wasted 600px cover fetches and decodes.
                if (event.pointerType !== 'touch') warmExpandedArtwork();
                chrome.onPointerDownCapture(event);
            }}
            onFocusCapture={chrome.onFocusCapture}
            onBlurCapture={chrome.onBlurCapture}
            className={`lattice-poster ${expanded ? 'is-expanded' : ''} ${isFocused ? 'is-focused' : ''} ${isCurrent ? 'is-current' : ''} ${tile.kind === 'collection' ? 'is-collection' : ''} ${tile.entryKind && tile.entryKind !== 'song' ? `is-kind-${tile.entryKind}` : ''} ${awaitsFlight ? 'is-awaiting-flight' : ''}`}
            data-instance-id={instanceId}
            {...(isFlightEnd ? { [LATTICE_TILE_ATTR]: tile.id } : {})}
            style={{
                backgroundImage,
                left: `${rect.x}px`,
                top: `${rect.y}px`,
                transform: inlineTransform,
                transformOrigin: liveScaled ? '0 0' : undefined,
                width: `${drawWidth}px`,
                height: `${drawHeight}px`,
                zIndex: expanded ? 20 : undefined,
            }}
            onClick={handleClick}
            onDoubleClick={handleDoubleClick}
            onKeyDown={handleKeyDown}
            role={expanded ? 'group' : 'button'}
            tabIndex={expanded ? -1 : 0}
            aria-expanded={expanded ? undefined : false}
            aria-label={`${tile.title} · ${tile.artist}`}
        >
            {/* The morph reads a card's picture off an <img>: the picture this card paints as its
                background, drawn once more over it. */}
            {isFlightEnd && coverUrl && (
                <img className="lattice-poster-cover" src={coverUrl} alt="" draggable={false} decoding="sync" />
            )}
            <span className="lattice-poster-shade" {...(isFlightEnd ? { [MORPH_SHADE_ATTR]: '' } : {})} />
            {/* A queue tile's number is is-index: the wall root's has-badge-current-only hides it
                on all but the playing poster (#930, wall.css). */}
            <span className={`lattice-poster-badge ${latticeBadgeIsIndex(tile) ? 'is-index' : ''} ${isCurrent ? 'is-current' : ''}`}>
                {isCurrent && <>{badgeNowLabel} · </>}
                {/* An entry of the explore page says what it is where a queue tile has its number;
                    a collection, grown, also the heading it stands under on the page. */}
                {tile.label === undefined
                    ? String(tile.queueIndex + 1).padStart(2, '0')
                    : tile.kind === 'collection' && expanded && tile.heading ? `${tile.label} · ${tile.heading}` : tile.label}
            </span>
            {/* 歌曲海报右上角悬停/展开才挂载加入速记簿、收藏到歌单，避免静置墙面为百余张未悬停海报维护不可见按钮与 SVG。 */}
            {tile.kind === 'song' && (expanded || chrome.hovered || isFocused) && (
                <LatticeQuickActions tile={tile} width={rect.width} expanded={expanded} />
            )}
            {expanded && expansionSettled && isCurrent ? (
                <Suspense fallback={<span className="lattice-poster-copy"><WallTitle title={tile.title} expanded={expanded} targetPosterWidth={rect.width} /><small>{tile.artist}</small></span>}>
                    <LatticeLyrics tile={tile} reducedMotion={Boolean(reducedMotion)} />
                </Suspense>
            ) : <span className="lattice-poster-copy">
                {/* `rect` is the slot the card is heading for, in world units, so the title is fitted
                    against its final column before the spring has moved it there. */}
                <WallTitle title={tile.title} expanded={expanded} targetPosterWidth={rect.width} />
                <small>{tile.artist}</small>
            </span>}
            {/* Natural DOM paint order above copy/badge avoids extra z-index stacking contexts per poster. */}
            <span className="lattice-poster-tint" />
            <span className="lattice-poster-lights-out" />
            {expanded && (
                <div
                    ref={controlsRef}
                    inert={controlsInert}
                    aria-hidden={controlsInert || undefined}
                    className={`lattice-poster-controls${chromeIdle ? ' is-idle' : ''}`}
                >
                    {tile.kind === 'collection' ? (
                        // Nothing to play or seek: the one thing to do with a collection is open its page.
                        <div className="lattice-chrome">
                            <div className="lattice-chrome-transport">
                                <button type="button" className="lattice-open-collection" onClick={() => onPlay(tile)}>
                                    <ArrowUpRight />
                                    <span>{openCollectionLabel}</span>
                                </button>
                            </div>
                        </div>
                    ) : (
                        <LatticePlaybackControls
                            revealed={chrome.revealed}
                            tile={tile}
                            onPlay={onPlay}
                            onTogglePlayback={onTogglePlayback}
                            onSeek={onSeek}
                            onOpenPlayer={onOpenPlayer}
                        />
                    )}
                </div>
            )}
        </article>
    );
}

export default memo(LatticePoster, arePosterPropsEqual);
