import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { usePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import type { SongResult } from '../../../types';
import {
    overlaps,
    toBounds,
    type Bounds,
    type ReflowTile,
    type WallMetrics,
    type WallRect,
} from '../../wall/layout';
import { createQueueLayout, type WallSection } from './wallLayout';
import { createExploreLayout } from './exploreLayout';
import { useWallCameraPan, type LatticeCamera } from '../../wall/useWallCameraPan';
import { useLatticePosterSelection } from './useLatticePosterSelection';
import { useWallKeyboardFocus } from './useWallKeyboardFocus';
import {
    mergeWallReservedBounds,
    useWallPointerPan,
} from '../../wall/useWallPointerPan';
import { formatWorldTransform, resolveWorldBackingRect, type WorldBackingRect } from '../../wall/wallView';
import type { LatticeTile } from './latticeModel';
import LatticePoster from './LatticePoster';
import { prewarmLatticeLyrics } from './lyrics/prewarmLatticeLyrics';
import LatticeHeading from './LatticeHeading';
import LatticeSectionFinder from './LatticeSectionFinder';
import { useWallSections } from './useWallSections';
import { useLatticeReflowDriver } from './useLatticeReflowDriver';
import { ENTRANCE_LIFT } from './tileMotion';
import { countRender } from '../../../dev/renderCount';
import {
    useLatticePlaybackFocus,
} from './useLatticePlaybackFocus';
import {
    setLatticeCurrentSongPosterVisible,
    setLatticeWallScrolling,
} from '../../../stores/useLatticeControlsStore';
import { getPlaybackSongKey } from '../../../utils/appPlaybackGuards';
import { isAndroidRuntime } from '../../../platform/runtime';
import { useAndroidBackDismiss } from '../../../hooks/useAndroidBackDismiss';
import { hasBlockingAndroidBackOverlay } from '../../shared/androidBackGuards';
import { useDevicePixelRatio } from '../../../hooks/useMediaQuery';
import { useReducedMotionFor } from '../../../hooks/useReducedMotionFor';
import { EXPANSION_SPAN } from '../../wall/blockTemplates';
import { useLatticeSettingsStore } from '../../../stores/useLatticeSettingsStore';
import { resolveWallHandoffRole, useWallHandoffStore } from '../../../stores/useWallHandoffStore';
import { useLatticeWallHandoff } from './useLatticeWallHandoff';
import { wallIsLeftForPage } from './wallLayer';

// Draggable poster field: one greedily packed block template repeats over the wall's list
// (the play queue). The explore page's entries are laid out by the page's sections instead,
// each section a lot with its heading as a tile (exploreLayout.ts); the field asks either
// layout the same questions (`WallLayout` in wallLayout.ts).
// 翻牌交接（设计稿 §7「进入队列」）：从资料库墙进来时不跑自己的入场波次，海报侧立着等资料库墙翻出、再按到起点的距离翻进；
// 回资料库墙时海报按距离翻出（useLatticeWallHandoff）。

type PosterWallProps = {
    tiles: LatticeTile[];
    /** The explore wall only: the sections `tiles` stand in, by which that wall is laid out. Without them the wall is the queue's. */
    sections?: WallSection[];
    /** The tile the wall opens on in place of the playing song: the one it was left on for a collection's page. */
    startTileId?: string | null;
    /** Only for playback focus and visibility tracking; the chrome reads transport state from context. */
    currentSong: SongResult | null;
    onPlay: (tile: LatticeTile) => void;
    /** A double click on a poster (#834). */
    onPlayFromWall: (tile: LatticeTile) => void;
    onTogglePlayback: () => void;
    onSeek: (time: number) => void;
    onOpenPlayer: () => void;
    onBack: () => void;
};


const CELL_SIZE = 128;
const GAP = 8;
const OVERSCAN = 500;
const ANDROID_OVERSCAN = 240;
const CULL_EDGE_MARGIN = 110;
const ANDROID_CULL_EDGE_MARGIN = 48;
const CULL_SETTLE_DELAY_MS = 180;
const ANDROID_ENTRANCE_LYRICS_DELAY_MS = 620;
// How much of the flight path may stay rendered while the camera travels, in viewports.
const MAX_RESERVED_VIEWPORTS = 3;
// Metro tile landing: the wave starts at the top-left of the viewport and runs down the diagonal.
const ENTRANCE_STAGGER = 0.03;
const ENTRANCE_MAX_DELAY = 0.34;
const ENTRANCE_WINDOW = 1100;
const METRICS: WallMetrics = { cellSize: CELL_SIZE, gap: GAP };
// Longest edge a card can reach, which is the gear expansion hands it.
const EXPANDED_SIZE = EXPANSION_SPAN.cols * (CELL_SIZE + GAP) - GAP;


// Where the wall's own top left stands in the window when the wall opens with nothing to go to:
// under the wall's buttons. A section the explore wall is taken to has its heading put there.
const CAMERA_HOME = { x: 34, y: 80 };

const getScale = (width: number) => width < 640 ? 0.52 : width < 1100 ? 0.64 : 0.76;
const WALL_ZOOM_BOUNDS = { minScale: 0.38, maxScale: 1.6 } as const;

const getWorldBounds = (camera: LatticeCamera, viewport: { width: number; height: number }): Bounds => ({
    left: -camera.x / camera.scale,
    top: -camera.y / camera.scale,
    right: (viewport.width - camera.x) / camera.scale,
    bottom: (viewport.height - camera.y) / camera.scale,
});

export default function PosterWall({
    tiles,
    sections,
    startTileId = null,
    currentSong,
    onPlay,
    onPlayFromWall,
    onTogglePlayback,
    onSeek,
    onOpenPlayer,
    onBack,
}: PosterWallProps) {
    countRender('PosterWall');
    const { t } = useTranslation();
    const badgeNowLabel = t('home.latticeBadgeNow');
    const openCollectionLabel = t('home.latticeOpenCollection');
    const containerRef = useRef<HTMLDivElement>(null);
    const worldRef = useRef<HTMLDivElement>(null);
    const cameraRef = useRef<LatticeCamera>({ ...CAMERA_HOME, scale: 0.76 });
    const defaultScaleRef = useRef(cameraRef.current.scale);
    const viewportRef = useRef({ width: 1280, height: 720 });
    const frameRef = useRef<number | null>(null);
    const boundsDirtyRef = useRef(false);
    const lastTransformRef = useRef('');
    const lastAppliedScaleRef = useRef(cameraRef.current.scale);
    const settleTimerRef = useRef<number | null>(null);
    const cameraVelocityRef = useRef({ vx: 0, vy: 0, vScale: 0, updatedAt: 0 });
    const [isPresent, safeToRemove] = usePresence();
    const trackedCurrentPosterRef = useRef<{
        enabled: boolean;
        rect: Omit<ReflowTile, 'instanceId'> | null;
    }>({ enabled: false, rect: null });
    const currentPosterVisibleRef = useRef(true);
    const [bounds, setBounds] = useState<Bounds>(() => getWorldBounds(cameraRef.current, viewportRef.current));
    // Nothing is drawn until the field reports its size: the seeded camera and the default
    // viewport would otherwise place the entering wave, and the playing song, off centre.
    const [measured, setMeasured] = useState(false);
    const measuredRef = useRef(false);
    const activeRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
    // A wall come back to from a collection's page (`startTileId`) stands as it was left from
    // its first frame, for that page's cover flies back to the tile: no opening wave, nothing
    // drawn until the camera is on the tile and the tile is grown (`opened`), and the posters
    // of the render that draws it first mounted as they are drawn (`hasDrawnRef`).
    // Normal entries with an auto-focused playing song also hold `opened` for that single effect
    // turn so posters mount directly at the focused song instead of double-mounting at CAMERA_HOME.
    const isReturn = startTileId !== null;
    const autoFocusOnSongChange = useLatticeSettingsStore(state => state.autoFocusOnSongChange);
    const currentSongKey = currentSong ? getPlaybackSongKey(currentSong) : null;
    const waitsForInitialFocus = isReturn || (
        autoFocusOnSongChange
        && currentSongKey !== null
        && tiles.some(tile => tile.id === currentSongKey)
    );
    const [entranceDone, setEntranceDone] = useState(isReturn);
    const [opened, setOpened] = useState(!waitsForInitialFocus);
    const hasDrawnRef = useRef(!isReturn);
    useEffect(() => {
        if (opened) hasDrawnRef.current = true;
    }, [opened]);
    // Camera scale, mirrored into state only so posters can size their artwork. It follows the
    // width breakpoints, so this settles after the first measure and then only moves on a resize.
    const [cameraScale, setCameraScale] = useState(() => cameraRef.current.scale);
    const reducedMotion = useReducedMotionFor('lattice');
    // 从资料库墙翻牌交接进来（或淡入交叉）：入场由交接代替，不跑抬起落下的波次。
    const entranceSuppressed = useWallHandoffStore(state => resolveWallHandoffRole(state.session, 'lattice') === 'in');
    const devicePixelRatio = useDevicePixelRatio();
    const pixelScale = cameraScale * devicePixelRatio;
    const androidWall = isAndroidRuntime();
    const wallOverscan = androidWall ? ANDROID_OVERSCAN : OVERSCAN;
    const wallCullEdgeMargin = androidWall ? ANDROID_CULL_EDGE_MARGIN : CULL_EDGE_MARGIN;
    // On Android, defer heavy PixiJS WebGL lyric canvas initialization past the opening wave drop so
    // WebGL context creation and glyph rasterization never collide with the entrance animation.
    const [entranceLyricsReady, setEntranceLyricsReady] = useState(() => !androidWall || isReturn || reducedMotion);
    useEffect(() => {
        if (entranceLyricsReady || !measured || !opened) return;
        if (entranceDone || reducedMotion || entranceSuppressed) {
            setEntranceLyricsReady(true);
            return;
        }
        const timer = window.setTimeout(() => setEntranceLyricsReady(true), ANDROID_ENTRANCE_LYRICS_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [entranceDone, entranceLyricsReady, entranceSuppressed, measured, opened, reducedMotion]);

    const wallLayout = useMemo(
        () => (sections ? createExploreLayout(sections, METRICS) : createQueueLayout(tiles.length, METRICS)),
        [sections, tiles.length],
    );
    const [activePoster, setRawActivePoster] = useLatticePosterSelection(tiles, wallLayout);
    const setActivePoster = useCallback<typeof setRawActivePoster>(next => {
        setRawActivePoster(previous => {
            const resolved = typeof next === 'function' ? next(previous) : next;
            if (
                previous
                && resolved
                && previous.instance.instanceId === resolved.instance.instanceId
                && previous.tile === resolved.tile
            ) {
                return previous;
            }
            return resolved;
        });
    }, [setRawActivePoster]);
    // What follows the camera besides the posters: which section the explore wall stands in
    // (useWallSections, further down, which needs the pan this camera is applied by).
    const cameraWatchRef = useRef<(camera: LatticeCamera) => void>(() => undefined);

    const cancelSettleBounds = useCallback(() => {
        if (settleTimerRef.current !== null) {
            window.clearTimeout(settleTimerRef.current);
            settleTimerRef.current = null;
        }
    }, []);

    const publishCurrentPosterVisibility = useCallback((camera: LatticeCamera) => {
        const tracked = trackedCurrentPosterRef.current;
        const visible = !tracked.enabled || Boolean(
            tracked.rect && overlaps(toBounds(tracked.rect), getWorldBounds(camera, viewportRef.current)),
        );
        if (currentPosterVisibleRef.current === visible) return;
        currentPosterVisibleRef.current = visible;
        setLatticeCurrentSongPosterVisible(visible);
    }, []);

    const applyCamera = useCallback((next: LatticeCamera, updateBounds = false) => {
        const prevScale = lastAppliedScaleRef.current;
        cameraRef.current = next;
        cancelSettleBounds();
        const world = worldRef.current;
        if (world) {
            const transform = formatWorldTransform(next.x, next.y, next.scale);
            if (lastTransformRef.current !== transform) {
                lastTransformRef.current = transform;
                world.style.transform = transform;
            }
        }
        if (updateBounds) boundsDirtyRef.current = true;
        if (frameRef.current !== null) return;
        frameRef.current = requestAnimationFrame(() => {
            frameRef.current = null;
            const current = cameraRef.current;
            const zoomingOut = current.scale < prevScale - 0.002;
            lastAppliedScaleRef.current = current.scale;
            publishCurrentPosterVisibility(current);
            cameraWatchRef.current(current);
            if (!boundsDirtyRef.current) return;
            boundsDirtyRef.current = false;
            const visible = getWorldBounds(current, viewportRef.current);
            const vw = Math.max(1, visible.right - visible.left);
            const vh = Math.max(1, visible.bottom - visible.top);
            let nextBounds = visible;
            if (!zoomingOut) {
                const vel = cameraVelocityRef.current;
                const ageMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - vel.updatedAt;
                if (ageMs >= 0 && ageMs <= 120 && Math.hypot(vel.vx, vel.vy) > 400) {
                    // Lead the cull window along the fling direction so high-speed inertia coasts
                    // across fewer React recull commits without bloating the mounted poster count.
                    const safeScale = current.scale > 0 ? current.scale : 1;
                    const maxLeadRatio = androidWall ? 0.28 : 0.45;
                    const leadX = Math.max(-vw * maxLeadRatio, Math.min(vw * maxLeadRatio, (-vel.vx * 0.24) / safeScale));
                    const leadY = Math.max(-vh * maxLeadRatio, Math.min(vh * maxLeadRatio, (-vel.vy * 0.24) / safeScale));
                    nextBounds = {
                        left: Math.min(visible.left, visible.left + leadX),
                        right: Math.max(visible.right, visible.right + leadX),
                        top: Math.min(visible.top, visible.top + leadY),
                        bottom: Math.max(visible.bottom, visible.bottom + leadY),
                    };
                }
            }
            setBounds(previous => (
                Math.abs(previous.left - nextBounds.left) < 1
                && Math.abs(previous.right - nextBounds.right) < 1
                && Math.abs(previous.top - nextBounds.top) < 1
                && Math.abs(previous.bottom - nextBounds.bottom) < 1
                    ? previous
                    : nextBounds
            ));
        });
    }, [androidWall, cancelSettleBounds, publishCurrentPosterVisibility]);

    // Defers post-motion offscreen trimming until the camera has rested, only committing when
    // excess offscreen area accumulated (after zoom-in or long reserved flights) or coverage is needed.
    const settleBounds = useCallback((camera: LatticeCamera) => {
        cancelSettleBounds();
        settleTimerRef.current = window.setTimeout(() => {
            settleTimerRef.current = null;
            const visible = getWorldBounds(camera, viewportRef.current);
            const safeOverscan = wallOverscan - wallCullEdgeMargin;
            setBounds(previous => {
                const prevArea = Math.max(1, (previous.right - previous.left) * (previous.bottom - previous.top));
                const nextArea = Math.max(1, (visible.right - visible.left) * (visible.bottom - visible.top));
                const needsCoverage = visible.left < previous.left - safeOverscan
                    || visible.right > previous.right + safeOverscan
                    || visible.top < previous.top - safeOverscan
                    || visible.bottom > previous.bottom + safeOverscan;
                const excessArea = prevArea > nextArea * 1.45;
                return needsCoverage || excessArea ? visible : previous;
            });
        }, CULL_SETTLE_DELAY_MS);
    }, [cancelSettleBounds, wallCullEdgeMargin, wallOverscan]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const observer = new ResizeObserver(([entry]) => {
            const prev = viewportRef.current;
            const nextWidth = entry.contentRect.width;
            const nextHeight = entry.contentRect.height;
            const sizeChanged = Math.abs(prev.width - nextWidth) > 2 || Math.abs(prev.height - nextHeight) > 2;
            viewportRef.current = { width: nextWidth, height: nextHeight };
            const scale = getScale(nextWidth);
            defaultScaleRef.current = scale;
            const activeRect = activeRectRef.current;
            if (!measuredRef.current) {
                applyCamera({ ...cameraRef.current, scale }, true);
            } else if (sizeChanged && activeRect) {
                applyCamera({
                    x: nextWidth / 2 - (activeRect.x + activeRect.width / 2) * scale,
                    y: nextHeight / 2 - (activeRect.y + activeRect.height / 2) * scale,
                    scale,
                }, true);
            } else if (sizeChanged) {
                applyCamera({ ...cameraRef.current, scale }, true);
            }
            setCameraScale(previous => previous === scale ? previous : scale);
            measuredRef.current = true;
            setMeasured(previous => (previous ? previous : true));
        });
        observer.observe(container);
        return () => {
            observer.disconnect();
            if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
            boundsDirtyRef.current = false;
            cancelSettleBounds();
        };
    }, [applyCamera, cancelSettleBounds]);

    // Widens the culled region to cover a pan or zoom-out destination the moment it starts. Held
    // arrow keys interrupt each pan before it settles, so bounds cannot wait for the animation to end.
    const reserveBounds = useCallback((camera: LatticeCamera, replace = false) => {
        cancelSettleBounds();
        boundsDirtyRef.current = false;
        const destination = getWorldBounds(camera, viewportRef.current);
        if (replace) {
            setBounds(destination);
            return;
        }
        const safeOverscan = wallOverscan - wallCullEdgeMargin;
        setBounds(current => mergeWallReservedBounds(current, destination, safeOverscan, MAX_RESERVED_VIEWPORTS));
    }, [cancelSettleBounds, wallCullEdgeMargin, wallOverscan]);

    const { panTo, stopPan, animationRef } = useWallCameraPan({
        cameraRef,
        viewportRef,
        defaultScaleRef,
        reducedMotion,
        applyCamera,
        reserveBounds,
        settleBounds,
        velocityRef: cameraVelocityRef,
    });
    const panToSection = useCallback((rect: { x: number; y: number; width: number; height: number }, instant?: boolean) => {
        panTo(rect, instant, cameraRef.current.scale);
    }, [panTo]);
    const wallSections = useWallSections({ layout: wallLayout, cameraRef, viewportRef, animationRef, panTo: panToSection, corner: CAMERA_HOME });
    cameraWatchRef.current = wallSections.watchCamera;

    useEffect(() => {
        if (!measured || entranceDone) return;
        if (reducedMotion || entranceSuppressed) {
            setEntranceDone(true);
            return;
        }
        const timer = setTimeout(() => setEntranceDone(true), ENTRANCE_WINDOW);
        return () => clearTimeout(timer);
    }, [entranceDone, entranceSuppressed, measured, reducedMotion]);

    // Posters landing in the opening wave are held back by their distance from that corner; once
    // the wave is over every poster mounts in place, so panning never replays it. Offscreen overscan
    // posters skip the entrance WAAPI animation so they never promote invisible GPU layers on entry.
    const getEntranceDelay = useCallback((rect: WallRect) => {
        if (entranceDone || reducedMotion || entranceSuppressed) return null;
        if (!overlaps(toBounds(rect), bounds)) return null;
        const steps = Math.max(0, rect.x - bounds.left) + Math.max(0, rect.y - bounds.top);
        return Math.min(ENTRANCE_MAX_DELAY, (steps / (CELL_SIZE + GAP)) * ENTRANCE_STAGGER);
    }, [bounds, entranceDone, entranceSuppressed, reducedMotion]);

    // The entry wave reaches the top-left first; leaving reverses that order while cards retrace
    // their upward flight, so the wall empties back toward the corner it entered from.
    //
    // Permanently identified, and reading the corner it measures from through a ref, because the
    // posters hold this across camera moves. A delay computed per render would have to be handed
    // down as a changing number, and the corner moves with every pan - which defeated
    // LatticePoster's memo and re-rendered every mounted card on each re-cull. The card calls this
    // when it actually leaves, so the wave is still measured against the corner of the moment.
    const exitWaveRef = useRef({ bounds, reducedMotion });
    exitWaveRef.current = { bounds, reducedMotion };
    // No wave where the wall is left for a collection's page: it fades as a whole then, in a
    // moment (wallLayer.ts), under the cover that flies from its tile.
    const getExitDelay = useCallback((rect: { x: number; y: number }) => {
        if (wallIsLeftForPage()) return null;
        const { bounds: corner, reducedMotion: reduced } = exitWaveRef.current;
        if (reduced) return 0;
        const steps = Math.max(0, rect.x - corner.left) + Math.max(0, rect.y - corner.top);
        const entranceDelay = Math.min(ENTRANCE_MAX_DELAY, (steps / (CELL_SIZE + GAP)) * ENTRANCE_STAGGER);
        return ENTRANCE_MAX_DELAY - entranceDelay;
    }, []);

    // The posters, and on the explore wall the headings, that are drawn.
    const drawn = useMemo(() => {
        if (!measured || !opened) return { posters: [], headings: [] };
        const visible = wallLayout.near(bounds, wallOverscan);
        if (!activePoster || visible.posters.some(instance => instance.instanceId === activePoster.instance.instanceId)) {
            return visible;
        }
        return { posters: [...visible.posters, activePoster.instance], headings: visible.headings };
    }, [activePoster, bounds, wallLayout, measured, opened, wallOverscan]);
    const instances = drawn.posters;

    // World point the viewport is centred on; both the keyboard seed and playback follow need it.
    const getViewportCenter = useCallback(() => {
        const camera = cameraRef.current;
        const viewport = viewportRef.current;
        return {
            x: (viewport.width / 2 - camera.x) / camera.scale,
            y: (viewport.height / 2 - camera.y) / camera.scale,
        };
    }, []);

    const handleInteractionChange = useCallback((interacting: boolean) => {
        containerRef.current?.classList.toggle('is-interacting', interacting);
    }, []);

    const scrollDecorTimerRef = useRef<number | null>(null);
    const setScrollDecorActive = useCallback((active: boolean) => {
        const root = containerRef.current?.closest<HTMLElement>('.lattice-root');
        if (root) {
            if (active) root.dataset.wallScrolling = 'true';
            else delete root.dataset.wallScrolling;
        }
    }, []);

    const handleMotionChange = useCallback((moving: boolean) => {
        if (!androidWall) return;
        setLatticeWallScrolling(moving);
        if (scrollDecorTimerRef.current !== null) {
            window.clearTimeout(scrollDecorTimerRef.current);
            scrollDecorTimerRef.current = null;
        }
        if (moving) {
            setScrollDecorActive(true);
        } else {
            // Hold decorative layer suppression briefly after inertia stops so back-to-back flicks
            // never flicker fullscreen vignette/shadow layers on and off between swipes.
            scrollDecorTimerRef.current = window.setTimeout(() => {
                scrollDecorTimerRef.current = null;
                setScrollDecorActive(false);
            }, 140);
        }
    }, [androidWall, setScrollDecorActive]);

    useEffect(() => () => {
        if (scrollDecorTimerRef.current !== null) {
            window.clearTimeout(scrollDecorTimerRef.current);
            scrollDecorTimerRef.current = null;
        }
        if (androidWall) {
            setLatticeWallScrolling(false);
            setScrollDecorActive(false);
        }
    }, [androidWall, setScrollDecorActive]);

    const { didDragRef, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture } = useWallPointerPan({
        applyCamera,
        animationRef,
        stopPan,
        containerRef,
        reducedMotion,
        overscan: wallOverscan,
        cullEdgeMargin: wallCullEdgeMargin,
        bounds,
        cameraRef,
        getWorldBounds,
        viewportRef,
        zoom: WALL_ZOOM_BOUNDS,
        velocityRef: cameraVelocityRef,
        reserveBounds,
        onSettleBounds: settleBounds,
        onInteractionChange: handleInteractionChange,
        onMotionChange: handleMotionChange,
    });

    // Only the block holding the open card is re-geared; every other poster keeps its base rect.
    // (On the explore wall: only the lot.)
    const layout = useMemo(() => (
        activePoster
            ? wallLayout.grown(activePoster.instance)
            : new Map<string, { x: number; y: number; width: number; height: number }>()
    ), [activePoster, wallLayout]);

    const activePosterId = activePoster?.instance.instanceId ?? null;
    const {
        nodesRef: posterNodesRef,
        registerPosterNode,
        getLiveRect,
        settledExpandedId,
    } = useLatticeReflowDriver({
        instances,
        layout,
        activePosterId,
        reducedMotion,
    });

    const latestPosterRectsRef = useRef<Map<string, WallRect>>(new Map());
    latestPosterRectsRef.current = new Map(instances.map(instance => [instance.instanceId, layout.get(instance.instanceId) ?? instance]));
    const worldBackingRef = useRef<WorldBackingRect | null>(null);
    const worldBacking = useMemo(() => {
        const rects: WallRect[] = [];
        for (const heading of drawn.headings) rects.push(heading);
        for (const instance of instances) rects.push(layout.get(instance.instanceId) ?? instance);
        const resolved = resolveWorldBackingRect(rects, worldBackingRef.current);
        worldBackingRef.current = resolved;
        return resolved;
    }, [drawn.headings, instances, layout]);

    // A new list may seat the grown card elsewhere: the grid of blocks follows the list's length,
    // and a tile's seats its place in the list; on the explore wall the lots, and the places they
    // stand at, follow the page's sections (useLatticePosterSelection keeps the card, on the
    // nearest seat of its tile). While the card is in the window the camera then moves by as much
    // as the card did, at once and before the paint that moves it: the card stays where it was in
    // the window, also where the listener had dragged it to, and a flight or a coast under way
    // ends there. Nothing while the card is out of the window (the listener looks elsewhere), for
    // a card that keeps its place, when another card is grown, or while none is.
    const grownRect = activePoster ? layout.get(activePoster.instance.instanceId) ?? activePoster.instance : null;
    activeRectRef.current = grownRect;
    const grownId = activePoster?.tile.id ?? null;
    const seatedRef = useRef({ tiles, id: grownId, rect: grownRect });
    useLayoutEffect(() => {
        const before = seatedRef.current;
        seatedRef.current = { tiles, id: grownId, rect: grownRect };
        if (before.tiles === tiles || before.id !== grownId || !before.rect || !grownRect) return;
        const dx = grownRect.x - before.rect.x;
        const dy = grownRect.y - before.rect.y;
        if (dx === 0 && dy === 0) return;
        const camera = cameraRef.current;
        if (!overlaps(toBounds(before.rect), getWorldBounds(camera, viewportRef.current))) return;
        console.log(`[Lattice] A new list (${before.tiles.length} to ${tiles.length} entries) moved the grown card: camera moved with it`);
        stopPan();
        const moved = { x: camera.x - dx * camera.scale, y: camera.y - dy * camera.scale, scale: camera.scale };
        reserveBounds(moved);
        applyCamera(moved, true);
    }, [applyCamera, grownId, grownRect, reserveBounds, stopPan, tiles]);

    useEffect(() => {
        const currentSongKey = currentSong ? getPlaybackSongKey(currentSong) : null;
        const isTracking = measured && Boolean(currentSongKey);
        const rect = activePoster && activePoster.tile.id === currentSongKey
            ? layout.get(activePoster.instance.instanceId) ?? activePoster.instance
            : null;
        trackedCurrentPosterRef.current = { enabled: isTracking, rect };
        publishCurrentPosterVisibility(cameraRef.current);
    }, [activePoster, currentSong, layout, measured, publishCurrentPosterVisibility]);

    useEffect(() => () => {
        currentPosterVisibleRef.current = true;
        setLatticeCurrentSongPosterVisible(true);
    }, []);

    const { focused, setFocused, handleKeyDown, handleFocusCapture, handleBlurCapture } = useWallKeyboardFocus({
        activePoster,
        containerRef,
        layout: wallLayout,
        getViewportCenter,
        instances,
        metrics: METRICS,
        panTo,
        rendered: layout,
        setActivePoster,
        tiles,
        worldRef,
        onBack,
    });

    // Permanent identities for the two handlers every poster receives. An arrow per poster is
    // re-created on each wall render, which alone would defeat LatticePoster's memo and put all
    // 50+ poster bodies back on the critical path of every unrelated App re-render.
    const latestWall = useRef({ wallLayout, instances, tiles });
    latestWall.current = { wallLayout, instances, tiles };
    const expandPoster = useCallback((instanceId: string) => {
        const { wallLayout: currentLayout, instances: currentInstances, tiles: currentTiles } = latestWall.current;
        const instance = currentInstances.find(item => item.instanceId === instanceId);
        const tile = instance ? currentTiles[instance.queueIndex] : undefined;
        if (!instance || !tile) return;
        setFocused(instance);
        setActivePoster({ instance, tile });
        // Expansion reflows both the position and size of the selected slot.
        const expandedRect = currentLayout.grown(instance).get(instanceId);
        if (expandedRect) panTo(expandedRect);
    }, [panTo, setActivePoster, setFocused]);
    const collapsePoster = useCallback(() => setActivePoster(null), [setActivePoster]);

    useAndroidBackDismiss(activePoster !== null, () => {
        if (hasBlockingAndroidBackOverlay()) return false;
        setActivePoster(null);
        setFocused(null);
        return true;
    });

    useLatticePlaybackFocus({
        currentSong,
        startTileId,
        ready: measured,
        tiles,
        layout: wallLayout,
        getViewportCenter,
        setActivePoster,
        setFocused,
        panTo,
    });
    useEffect(() => {
        if (currentSongKey && entranceLyricsReady) prewarmLatticeLyrics();
    }, [currentSongKey, entranceLyricsReady]);
    const handoff = useLatticeWallHandoff({
        containerRef,
        cameraRef,
        applyCamera,
        measured,
        metrics: METRICS,
        activePoster,
        layout,
        focused,
        waitingForFocus: autoFocusOnSongChange && !activePoster && currentSongKey !== null
            && tiles.some(tile => tile.id === currentSongKey),
    });
    // After the effects of the hook above, which put the camera on the start tile and grow it.
    useEffect(() => {
        if (measured) setOpened(true);
    }, [measured]);

    // Reverse-corner leaving wave coordinated once per wall via Framer's `usePresence` rather than
    // mounting 60-150 individual `<motion.article>` PresenceContext subscribers.
    const handoffRoleRef = useRef(handoff.role);
    handoffRoleRef.current = handoff.role;
    useLayoutEffect(() => {
        if (isPresent) return;
        const finish = () => { safeToRemove(); };
        const nodes = posterNodesRef.current;
        if (reducedMotion || handoffRoleRef.current !== null || nodes.size === 0) {
            finish();
            return;
        }
        const rects = latestPosterRectsRef.current;
        const exitBounds = exitWaveRef.current.bounds;
        const animations: Animation[] = [];
        let maxEndMs = 0;
        for (const [id, node] of nodes) {
            const rect = rects.get(id);
            if (!rect || typeof node.animate !== 'function') continue;
            if (androidWall && !overlaps(toBounds(rect), exitBounds)) continue;
            const delay = getExitDelay(rect);
            if (delay === null) {
                finish();
                return;
            }
            if (typeof node.getAnimations === 'function') {
                for (const running of node.getAnimations()) running.cancel();
            }
            const delayMs = delay * 1000;
            maxEndMs = Math.max(maxEndMs, delayMs + 280);
            animations.push(node.animate(
                [
                    { transform: 'translateY(0px) scale(1)', opacity: 1 },
                    { transform: `translateY(${-ENTRANCE_LIFT}px) scale(0.88)`, opacity: 0 },
                ],
                { duration: 280, delay: delayMs, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
            ));
        }
        if (animations.length === 0) {
            finish();
            return;
        }
        let done = false;
        const complete = () => {
            if (done) return;
            done = true;
            finish();
        };
        const timer = window.setTimeout(complete, maxEndMs + 32);
        void Promise.allSettled(animations.map(anim => anim.finished)).then(complete);
        return () => {
            window.clearTimeout(timer);
            for (const anim of animations) anim.cancel();
        };
    }, [androidWall, getExitDelay, isPresent, posterNodesRef, reducedMotion, safeToRemove]);

    // A flight to a section leaves the focused poster far outside the window, where it is taken
    // down: with the focus still on it the field would hear no key after. The field takes the
    // focus, and the next arrow starts from what is on screen (as after Escape).
    const leaveForSection = useCallback(() => {
        setFocused(null);
        containerRef.current?.focus({ preventScroll: true });
    }, [setFocused]);
    const goToSection = wallSections.goToSection;
    const chooseSection = useCallback((section: number) => {
        leaveForSection();
        goToSection(section);
    }, [goToSection, leaveForSection]);

    // PageDown and PageUp are the explore wall's (the next and the previous section); every
    // other key, and both of these on the queue wall, goes on to the wall's own handler.
    const handleSectionKeyDown = wallSections.handleKeyDown;
    const handleFieldKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
        if (handleSectionKeyDown(event)) leaveForSection();
        else handleKeyDown(event);
    }, [handleKeyDown, handleSectionKeyDown, leaveForSection]);

    const handleLostPointerCapture = useCallback((event: PointerEvent<HTMLDivElement>) => {
        // Touch transfers implicit capture from the poster to the field when dragging.
        if (event.target === event.currentTarget) onPointerCancel(event);
    }, [onPointerCancel]);

    return (
        <>
        <div
            ref={containerRef}
            className="lattice-field"
            tabIndex={-1}
            onKeyDown={handleFieldKeyDown}
            onFocusCapture={handleFocusCapture}
            onBlurCapture={handleBlurCapture}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onLostPointerCapture={handleLostPointerCapture}
            onClickCapture={onClickCapture}
        >
            <div ref={worldRef} className="lattice-world">
                {worldBacking && (
                    <div
                        className={tiles.length > 0 ? 'lattice-world-backing is-opaque' : 'lattice-world-backing'}
                        aria-hidden="true"
                        style={{
                            left: `${worldBacking.left}px`,
                            top: `${worldBacking.top}px`,
                            width: `${worldBacking.width}px`,
                            height: `${worldBacking.height}px`,
                        }}
                    />
                )}
                {/* The explore wall's headings: tiles of the wall that are no posters. */}
                {drawn.headings.map(heading => {
                    const section = wallLayout.sections[heading.section];
                    if (!section) return null;
                    return (
                        <LatticeHeading
                            key={heading.instanceId}
                            rect={heading}
                            section={section}
                            number={heading.section + 1}
                            count={wallLayout.sections.length}
                            part={heading.part + 1}
                            parts={heading.parts}
                            entranceDelay={getEntranceDelay(heading)}
                            mountsInPlace={!hasDrawnRef.current}
                            getExitDelay={getExitDelay}
                            reducedMotion={reducedMotion}
                        />
                    );
                })}
                {instances.map(instance => {
                    const tile = tiles[instance.queueIndex];
                    if (!tile) return null;
                    const expanded = activePoster?.instance.instanceId === instance.instanceId;
                    const rect = layout.get(instance.instanceId) ?? instance;
                    return (
                        <LatticePoster
                            key={instance.instanceId}
                            instanceId={instance.instanceId}
                            isFocused={focused?.instanceId === instance.instanceId}
                            tile={tile}
                            rect={rect}
                            gap={METRICS.gap}
                            pixelScale={pixelScale}
                            expandedSize={EXPANDED_SIZE}
                            entranceDelay={getEntranceDelay(rect)}
                            mountsInPlace={!hasDrawnRef.current}
                            handoff={handoff.getPosterHandoff(instance.instanceId, rect)}
                            expanded={expanded}
                            expansionSettled={expanded && entranceLyricsReady && settledExpandedId === instance.instanceId}
                            reducedMotion={reducedMotion}
                            badgeNowLabel={badgeNowLabel}
                            openCollectionLabel={openCollectionLabel}
                            didDragRef={didDragRef}
                            registerNode={registerPosterNode}
                            getLiveRect={getLiveRect}
                            onExpand={expandPoster}
                            onPlay={onPlay}
                            onPlayFromWall={onPlayFromWall}
                            onTogglePlayback={onTogglePlayback}
                            onSeek={onSeek}
                            onOpenPlayer={onOpenPlayer}
                        />
                    );
                })}
            </div>

        </div>
        {/* Outside the field, whose keys and drags are the wall's: the explore wall's way to a section. */}
        {wallSections.section !== null && (
            <LatticeSectionFinder sections={wallLayout.sections} current={wallSections.section} onChoose={chooseSection} />
        )}
        </>
    );
}
