import { useCallback, useRef, type RefObject } from 'react';
import { formatWorldTransform, type WallView, type WallViewCenter } from '../../../components/wall/wallView';
import { isAndroidRuntime } from '../../../platform/runtime';
import { computeBravaisFrame, posterSafeArea, seamTiltInsets, seamTransforms, wallHintRowSpan, wallHintSpan, withTilt } from './bravaisFrame';

// src/library/suites/bravais/useBravaisFrame.ts
// stage 每帧要写的那几样（相机、缝的锚点与动画中的开口、缝内容的排版宽度、是否折叠）放在一个可变的 ref 里，
// 相机与缝的动画只改它再调 renderFrame：直接写两个世界层的 transform、缝的位置与宽度、缝内容的透明度、
// 边缘标签的显隐与侧别、空墙说明的区间，不经过 React（frontend-runtime-guardrails：拖动、补间期间没有逐帧 setState）。
// 横向的缝（anchorY）写的是缝的 translateY 与高度，另记横条是否张开落定（data-bravais-seam-settled，落定时不裁内容）
// 与它在视口的上半还是下半（data-bravais-seam-half，菜单往另一边弹）。
// 整层倾斜着时（帧里此刻的角度不是 0，竖的缝）缝上挂 data-bravais-seam-tilted：缝上下多出一截出血、盖住转过去之后露出来
// 的角（bravais.css）——回正途中也留着，转到 0 才撤，纸条两头不露楔形。缝里画着信息条 / 书脊 / 首页窄缝时
// （seamFollowsTilt），内容上下再缩进到转过去之后仍在视口里（seamTiltInsets，写成 --bravais-seam-tilt-top / -bottom）：
// 跟着此刻的角度走、取整到像素，转过去 / 回正时内容顺着收放，不在起止处跳一下；面板、表单、搜索框不缩进（它们落定时
// 不倾斜，回正那一小段不值得让列表逐帧重排）。海报有自己常驻的出血与安全区（bravaisPoster.css、posterSafeArea）。

export type BravaisFrameState = {
    view: WallView | null;
    center: WallViewCenter;
    anchorX: number | null;
    /** 横向的缝的锚点（块行边界的世界 y）；与 anchorX 至多一个不是 null（useBravaisSeam 的 setAnchor）。 */
    anchorY: number | null;
    openWidth: number;
    /** 开口正在补间去的宽度（不补间时等于 openWidth）：开口张开途中给聚焦卡的相机让位按张开后的缝算。 */
    targetOpenWidth: number;
    contentWidth: number;
    hidden: boolean;
    /** 歌手海报：开口贴着视口边也不收窄（bravaisFrame 的 poster）。 */
    poster: boolean;
    /** 整层此刻的倾斜角（度；补间中逐帧变）。 */
    tiltDeg: number;
    /** 倾斜正在补间去的角度（不补间时等于 tiltDeg）：聚焦卡的相机让位按转到位之后的样子算（useBravaisFocus）。 */
    tiltTargetDeg: number;
    /** 缝里此刻画着的是会跟着整层倾斜的内容（信息条、书脊、首页窄缝；不是面板、表单、搜索框、海报）：内容随角度缩进。 */
    seamFollowsTilt: boolean;
    /** 倾斜没在补间：缝的旋转画进轨道那一层（字清楚），补间中整块交给合成器转（bravaisFrame 的 seamTransforms）。 */
    tiltSettled: boolean;
    /** 倾斜着换锚点时两半墙垫的那一段（屏幕 px，补间到 0；bravaisFrame 的 liftY / reanchorLift）。 */
    tiltLiftY: number;
};

export type BravaisFrameRefs = {
    left: RefObject<HTMLDivElement | null>;
    right: RefObject<HTMLDivElement | null>;
    seam: RefObject<HTMLDivElement | null>;
    /** 缝外面的轨道（BravaisSeam）：缝的平移写在它上面，它自己成合成层。 */
    seamTrack: RefObject<HTMLDivElement | null>;
    seamContent: RefObject<HTMLDivElement | null>;
    tab: RefObject<HTMLButtonElement | null>;
    /** 空墙说明（BravaisWallHint）：只在它显示着时写（data-bravais-wall-hint="shown"）。 */
    hint: RefObject<HTMLDivElement | null>;
};

export const useBravaisFrame = (refs: BravaisFrameRefs) => {
    const stateRef = useRef<BravaisFrameState>({
        view: null,
        center: { x: 0, y: 0 },
        anchorX: null,
        anchorY: null,
        openWidth: 0,
        targetOpenWidth: 0,
        contentWidth: 0,
        hidden: false,
        poster: false,
        tiltDeg: 0,
        tiltTargetDeg: 0,
        seamFollowsTilt: false,
        tiltSettled: true,
        tiltLiftY: 0,
    });
    /** 上一次写给两半墙、轨道与缝的 transform 及高频样式（连同写给的节点）：只在变了时写，避免拖动期间逐帧重复触发整层重绘。 */
    const writtenRef = useRef<{
        leftNode: HTMLElement | null;
        left: string;
        rightNode: HTMLElement | null;
        right: string;
        trackNode: HTMLElement | null;
        track: string;
        seamNode: HTMLElement | null;
        seam: string;
        seamSizeNode: HTMLElement | null;
        seamSizeKey: string;
        seamClipNode: HTMLElement | null;
        seamClip: string;
        seamAttrNode: HTMLElement | null;
        seamSettled: boolean | null;
        seamHalf: string;
        seamVisibility: string;
        seamTilted: boolean | null;
        rootNode: HTMLElement | null;
        wallEntering: boolean;
        contentNode: HTMLElement | null;
        contentOpacity: string;
        posterSafeKey: string;
        insetsNode: HTMLElement | null;
        insets: string;
        tabNode: HTMLElement | null;
        tabDisplay: string;
        tabSide: string;
        hintNode: HTMLElement | null;
        hintLeft: string;
        hintWidth: string;
        hintTop: string;
        hintHeight: string;
    }>({
        leftNode: null,
        left: '',
        rightNode: null,
        right: '',
        trackNode: null,
        track: '',
        seamNode: null,
        seam: '',
        seamSizeNode: null,
        seamSizeKey: '',
        seamClipNode: null,
        seamClip: '',
        seamAttrNode: null,
        seamSettled: null,
        seamHalf: '',
        seamVisibility: '',
        seamTilted: null,
        rootNode: null,
        wallEntering: false,
        contentNode: null,
        contentOpacity: '',
        posterSafeKey: '',
        insetsNode: null,
        insets: '',
        tabNode: null,
        tabDisplay: '',
        tabSide: '',
        hintNode: null,
        hintLeft: '',
        hintWidth: '',
        hintTop: '',
        hintHeight: '',
    });

    const androidWall = isAndroidRuntime();

    const renderFrame = useCallback(() => {
        const state = stateRef.current;
        if (!state.view) return;
        const frame = computeBravaisFrame({
            center: state.center,
            view: state.view,
            anchorX: state.anchorX,
            anchorY: state.anchorY,
            openWidth: state.openWidth,
            contentWidth: state.contentWidth,
            hidden: state.hidden,
            poster: state.poster,
            tiltDeg: state.tiltDeg,
            liftY: state.tiltLiftY,
        });
        const { left, right, seam, seamTrack, seamContent, tab, hint } = refs;
        const written = writtenRef.current;
        const isFlat = Math.abs(frame.tilt.deg) < 0.001;
        const leftTransform = isFlat
            ? formatWorldTransform(frame.left.x, frame.left.y, frame.scale)
            : withTilt(formatWorldTransform(frame.left.x, frame.left.y, frame.scale), frame.tilt);
        const rightTransform = isFlat
            ? formatWorldTransform(frame.right.x, frame.right.y, frame.scale)
            : withTilt(formatWorldTransform(frame.right.x, frame.right.y, frame.scale), frame.tilt);
        if (left.current && (written.leftNode !== left.current || written.left !== leftTransform)) {
            left.current.style.transform = leftTransform;
            written.leftNode = left.current;
            written.left = leftTransform;
        }
        if (right.current && (written.rightNode !== right.current || written.right !== rightTransform)) {
            right.current.style.transform = rightTransform;
            written.rightNode = right.current;
            written.right = rightTransform;
        }
        const seamElement = seam.current;
        if (seamElement) {
            const seamChangedNode = written.seamAttrNode !== seamElement;
            if (seamChangedNode) {
                written.seamAttrNode = seamElement;
                written.seamSettled = null;
                written.seamHalf = '';
                written.seamVisibility = '';
                written.seamTilted = null;
            }
            // On Android, when a flat vertical seam is opening/closing narrower than its fixed
            // contentWidth, keep the seam's layout width fixed at contentWidth and reveal it via
            // symmetric `clip-path: inset(0 clipPx)` + matching track offset so the 360ms seam
            // entrance performs zero per-frame Layout passes inside `.bravais-seam`.
            const useClipReveal = androidWall
                && isFlat
                && frame.seam.axis === 'x'
                && state.contentWidth > 0
                && frame.seam.visible
                && frame.seam.width < state.contentWidth - 0.5;
            const clipInsetPx = useClipReveal ? Math.max(0, (state.contentWidth - frame.seam.width) / 2) : 0;
            const layoutSeamWidth = useClipReveal ? state.contentWidth : frame.seam.width;
            // 另一个方向上的尺寸交还给样式表（竖的缝满高、横的满宽；样式按缝上的 data-bravais-seam-axis，见 BravaisSeam）。
            const seamSizeKey = `${frame.seam.axis}:${layoutSeamWidth}`;
            if (frame.seam.axis === 'y') {
                if (written.seamSizeNode !== seamElement || written.seamSizeKey !== seamSizeKey) {
                    seamElement.style.height = `${layoutSeamWidth}px`;
                    if (seamElement.style.width) seamElement.style.width = '';
                    written.seamSizeNode = seamElement;
                    written.seamSizeKey = seamSizeKey;
                }
                // 横条张开到排版高度（不在开合途中、没被视口边挤窄）时不裁内容，菜单可以伸出横条；菜单往视口宽的那边弹。
                const settled = frame.seam.visible && frame.seam.width >= state.contentWidth - 0.5;
                if (written.seamSettled !== settled) {
                    if (settled) seamElement.dataset.bravaisSeamSettled = '';
                    else delete seamElement.dataset.bravaisSeamSettled;
                    written.seamSettled = settled;
                }
                const half = frame.seam.y < state.view.height / 2 ? 'top' : 'bottom';
                if (written.seamHalf !== half) {
                    seamElement.dataset.bravaisSeamHalf = half;
                    written.seamHalf = half;
                }
            } else {
                if (written.seamSettled !== false) {
                    delete seamElement.dataset.bravaisSeamSettled;
                    written.seamSettled = false;
                }
                if (written.seamSizeNode !== seamElement || written.seamSizeKey !== seamSizeKey) {
                    if (seamElement.style.height) seamElement.style.height = '';
                    seamElement.style.width = `${layoutSeamWidth}px`;
                    written.seamSizeNode = seamElement;
                    written.seamSizeKey = seamSizeKey;
                }
            }
            const nextClip = useClipReveal ? `inset(0 ${clipInsetPx.toFixed(1)}px)` : '';
            if (written.seamClipNode !== seamElement || written.seamClip !== nextClip) {
                seamElement.style.clipPath = nextClip;
                written.seamClipNode = seamElement;
                written.seamClip = nextClip;
            }
            if (androidWall) {
                const wallEntering = frame.seam.visible && Math.abs(state.openWidth - state.targetOpenWidth) > 0.5;
                if (written.wallEntering !== wallEntering || !written.rootNode) {
                    const root = written.rootNode && written.rootNode.isConnected
                        ? written.rootNode
                        : seamElement.closest<HTMLElement>('.lattice-root');
                    written.rootNode = root;
                    if (root && written.wallEntering !== wallEntering) {
                        if (wallEntering) root.dataset.wallEntering = 'true';
                        else delete root.dataset.wallEntering;
                        written.wallEntering = wallEntering;
                    }
                }
            }
            // 缝与两半墙同一层：倾斜时一起转（轨道与缝的 transform-origin 都对准屏幕原点，见 bravais.css）。平移写在轨道上，
            // 旋转落定后写在缝上（seamTransforms）；只在变了时写，拖动中缝的那段不变就不重画。
            const transforms = useClipReveal
                ? { track: `translate3d(${Math.round(frame.seam.x - state.contentWidth / 2)}px, 0, 0)`, seam: '' }
                : seamTransforms(frame, { tiltSettled: state.tiltSettled, devicePixelRatio: window.devicePixelRatio });
            const track = seamTrack.current;
            if (track && (written.trackNode !== track || written.track !== transforms.track)) {
                track.style.transform = transforms.track;
                written.trackNode = track;
                written.track = transforms.track;
            }
            if (written.seamNode !== seamElement || written.seam !== transforms.seam) {
                seamElement.style.transform = transforms.seam;
                written.seamNode = seamElement;
                written.seam = transforms.seam;
            }
            const visibility = frame.seam.visible ? 'visible' : 'hidden';
            if (written.seamVisibility !== visibility) {
                seamElement.style.visibility = visibility;
                written.seamVisibility = visibility;
            }
            // 倾斜着的竖缝上下多出一截出血（样式按这个属性给，海报除外：它的出血常驻）。
            const tilted = frame.seam.axis === 'x' && !isFlat;
            if (written.seamTilted !== tilted) {
                if (tilted) seamElement.dataset.bravaisSeamTilted = '';
                else delete seamElement.dataset.bravaisSeamTilted;
                written.seamTilted = tilted;
            }
        }
        const contentElement = seamContent.current;
        if (contentElement) {
            const contentOpacity = frame.contentOpacity === 1 ? '1' : frame.contentOpacity === 0 ? '0' : String(frame.contentOpacity);
            if (written.contentNode !== contentElement || written.contentOpacity !== contentOpacity) {
                contentElement.style.opacity = contentOpacity;
                written.contentOpacity = contentOpacity;
            }
            // 海报跟着倾斜时四个角会转出屏幕：内容缩进安全区（posterSafeArea，按落定的海报宽度算，拖动时不变）。
            let safeScale = '1.0000';
            let safeY = '0.0px';
            let posterSafeKey = '1.0000|0.0px';
            if (state.poster && !isFlat) {
                const safe = posterSafeArea({ width: state.targetOpenWidth, height: state.view.height, deg: frame.tilt.deg });
                safeScale = safe.scale.toFixed(4);
                safeY = `${safe.offsetY.toFixed(1)}px`;
                posterSafeKey = `${safeScale}|${safeY}`;
            }
            if (written.contentNode !== contentElement || written.posterSafeKey !== posterSafeKey) {
                contentElement.style.setProperty('--bravais-poster-safe-scale', safeScale);
                contentElement.style.setProperty('--bravais-poster-safe-y', safeY);
                written.posterSafeKey = posterSafeKey;
            }
            written.contentNode = contentElement;
            // 倾斜的信息条 / 书脊 / 首页窄缝：内容上下缩进（按这套内容的排版宽度与此刻的角度算，取整到像素；拖动时不变，
            // 只在变了时写——倾斜补间中每变一个像素写一次）。
            let insetTopPx = 0;
            let insetBottomPx = 0;
            if (state.seamFollowsTilt && !isFlat && frame.seam.axis === 'x') {
                const insets = seamTiltInsets({ width: state.contentWidth, height: state.view.height, deg: frame.tilt.deg });
                insetTopPx = Math.round(insets.top);
                insetBottomPx = Math.round(insets.bottom);
            }
            const insetsKey = insetTopPx === 0 && insetBottomPx === 0 ? '0px 0px' : `${insetTopPx}px ${insetBottomPx}px`;
            if (written.insetsNode !== contentElement || written.insets !== insetsKey) {
                contentElement.style.setProperty('--bravais-seam-tilt-top', `${insetTopPx}px`);
                contentElement.style.setProperty('--bravais-seam-tilt-bottom', `${insetBottomPx}px`);
                written.insetsNode = contentElement;
                written.insets = insetsKey;
            }
        }
        const tabElement = tab.current;
        if (tabElement) {
            const display = frame.tab.visible ? '' : 'none';
            if (written.tabNode !== tabElement || written.tabDisplay !== display) {
                tabElement.style.display = display;
                written.tabDisplay = display;
            }
            if (written.tabNode !== tabElement || written.tabSide !== frame.tab.side) {
                tabElement.dataset.side = frame.tab.side;
                written.tabSide = frame.tab.side;
            }
            written.tabNode = tabElement;
        }
        const hintElement = hint.current;
        if (hintElement && hintElement.dataset.bravaisWallHint === 'shown') {
            // While the seam is opening/closing, position the empty-wall hint directly in its
            // settled target span so Blink does not re-run multi-pass `text-wrap: balance/pretty`
            // layout on every frame of the 360ms seam tween.
            const hintFrame = Math.abs(state.openWidth - state.targetOpenWidth) > 0.5
                ? computeBravaisFrame({
                    center: state.center,
                    view: state.view,
                    anchorX: state.anchorX,
                    anchorY: state.anchorY,
                    openWidth: state.targetOpenWidth,
                    contentWidth: state.contentWidth,
                    hidden: state.hidden,
                    poster: state.poster,
                    tiltDeg: state.tiltDeg,
                    liftY: state.tiltLiftY,
                })
                : frame;
            // 取整到像素：拖动时文字只在区间真的变宽 / 变窄一像素时重排。
            const span = wallHintSpan(hintFrame, state.view.width);
            const row = wallHintRowSpan(hintFrame, state.view.height);
            const hintLeft = `${Math.round(span.left)}px`;
            const hintWidth = `${Math.round(span.width)}px`;
            const hintTop = `${Math.round(row.top)}px`;
            const hintHeight = `${Math.round(row.height)}px`;
            if (written.hintNode !== hintElement || written.hintLeft !== hintLeft) {
                hintElement.style.left = hintLeft;
                written.hintLeft = hintLeft;
            }
            if (written.hintNode !== hintElement || written.hintWidth !== hintWidth) {
                hintElement.style.width = hintWidth;
                written.hintWidth = hintWidth;
            }
            if (written.hintNode !== hintElement || written.hintTop !== hintTop) {
                hintElement.style.top = hintTop;
                written.hintTop = hintTop;
            }
            if (written.hintNode !== hintElement || written.hintHeight !== hintHeight) {
                hintElement.style.height = hintHeight;
                written.hintHeight = hintHeight;
            }
            written.hintNode = hintElement;
        }
    }, [androidWall, refs]);

    return { stateRef, renderFrame };
};
