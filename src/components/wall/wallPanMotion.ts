// src/components/wall/wallPanMotion.ts
// 墙面平移、惯性、滚轮与相机回中弹簧的纯运动参数与帧率无关数学步进，Lattice 队列墙与 bravais 墙共用一份。
// - 拖动松手的惯性：解析指数衰减（时间常数 WALL_PAN_INERTIA.timeConstant），初速与松手速度严格一致、零突冲、帧率无关。
// - 松手速度估计：时间窗口加权速度跟踪器，滤除触屏抬指瞬间的亚帧抖动（1–6ms 反向微跳），跨刷新率读数一致。
// - 鼠标滚轮平移 / Ctrl+wheel 缩放：一格一格的离散步长按同一类帧率无关指数曲线追目标；触控板小增量当帧直接跟手。
// - 定位 / 展开回中相机弹簧：世界中心 + 尺度空间下的解析临界阻尼弹簧，打断时继承实时速度无缝转向、零过冲、帧率无关。

/** 拖动松手后的惯性（解析指数衰减）。速度上限、投射系数与时间常数保持 timeConstant / 1000 === power，确保松手无速度突跳。 */
export const WALL_PAN_INERTIA = {
    /** 松手速度（px/s）低于它不滑行。 */
    minSpeed: 40,
    maxSpeed: 4000,
    power: 0.3,
    timeConstant: 300,
    restDelta: 0.5,
    /** 最后一次移动距松手超过这么久（ms）算停住了再松手，不滑行。 */
    staleReleaseMs: 80,
    /** 单帧步进时长上限（ms）：标签页切回或偶发卡顿时不让惯性一帧跳完。 */
    maxFrameMs: 50,
} as const;

/** 指针速度采样窗口参数。 */
export const WALL_VELOCITY_TRACKER = {
    /** 参与速度回归的最近时间窗口（ms）。 */
    windowMs: 95,
    /** 指数衰减半衰期（ms）：越靠近松手时刻的位移权重越高。 */
    decayMs: 45,
    /** 环形样本缓存容量。 */
    maxSamples: 16,
    /** 视为触屏抬指瞬间微抖动的末端极短间隔上限（ms）。 */
    liftJitterMaxDtMs: 6,
    /** 判定抬指微抖动所需的最小前序持续时长（ms）与前序速度（px/s）。 */
    liftJitterMinPriorMs: 12,
    liftJitterMinPriorSpeed: 120,
} as const;

/** 鼠标滚轮的平滑与判别参数。 */
export const WALL_WHEEL_SMOOTHING = {
    /** 追目标的指数时间常数（ms）：每过一个时间常数剩余位移缩到 1/e；一格 100px 约 240ms 走完 95%。 */
    timeConstantMs: 80,
    /** 剩余位移（px）小于它就直接落到目标并停下。 */
    restDistancePx: 0.5,
    /** 单帧时长上限（ms）：标签页切回来等长间隔不让相机一帧跳完。 */
    maxFrameMs: 50,
    /** deltaMode = 1（按行）时一行的像素数。 */
    lineHeightPx: 16,
    /**
     * 像素模式下单轴增量不小于它才可能是滚轮的一格。Chromium 一格约 100px（Windows / macOS 非连续滚轮）、
     * 约 53px（Linux）；触控板每个事件多是个位数到几十像素。
     */
    minNotchPx: 50,
    /** 两个滚轮事件间隔超过它（ms）算新的一次手势，重新判别。触控板（含系统惯性）事件间隔约一帧。 */
    gestureGapMs: 120,
} as const;

/** 鼠标 Ctrl/Meta + 滚轮的对数尺度平滑缩放参数。 */
export const WALL_WHEEL_ZOOM_SMOOTHING = {
    /** 对数尺度指数时间常数（ms）：首帧立即响应约半步，随后约 120ms 内平滑落定，兼顾跟手与流畅。 */
    timeConstantMs: 25,
    /** 剩余对数尺度差小于它直接落到目标。 */
    restLogDelta: 0.0008,
    /** 单帧时长上限（ms）。 */
    maxFrameMs: 50,
    /** 同一次滚轮缩放手势的保持时间（ms），用于缓存容器 rect 与延迟释放视口外裁剪边界。 */
    gestureGapMs: 160,
} as const;

/** 定位 / 展开回中相机的解析临界阻尼弹簧参数。 */
export const WALL_CAMERA_SPRING = {
    /** 临界阻尼自然角频率（rad/s）：静止起步单调无过冲，约 420–480ms 内平滑落定；打断时继承实时速度平滑转向。 */
    omega: 18,
    /** 单帧步进时长上限（ms）：与惯性/滚轮对齐，20fps 以上保持真实时间进度，仅截断超过 50ms 的长帧尖峰。 */
    maxFrameMs: 50,
    /** 屏幕像素空间位置落定阈值（px）。 */
    restPositionPx: 0.35,
    /** 屏幕像素空间速度落定阈值（px/s）。 */
    restVelocityPxS: 8,
    /** 尺度差落定阈值。 */
    restScaleDelta: 0.0004,
    /** 尺度速度落定阈值（1/s）。 */
    restScaleVelocity: 0.01,
} as const;

/** 墙面相机的实时屏幕速度（px/s）与尺度速度（1/s），供拖动、惯性与回中弹簧之间无缝衔接。 */
export type WallCameraVelocity = {
    vx: number;
    vy: number;
    vScale: number;
};

export type WallWheelSource = 'wheel' | 'trackpad';

type WheelSample = Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'timeStamp'>;

/**
 * 滚轮来源的判别器（每面墙一个，带一次手势的记忆）：
 * 1. deltaMode 为行 / 页：鼠标滚轮（Firefox 等按行报告的滚轮）。
 * 2. 像素模式下两轴同时有增量，或单轴增量小于 minNotchPx：触控板（滚轮的一格只沿一个轴，且步长大）。
 * 3. 同一次手势（相邻事件间隔不超过 gestureGapMs）里一旦出现过触控板式的事件，整次手势都按触控板算：
 *    触控板快速一划、系统惯性的峰值也会有单轴大增量，不能半路改成平滑。
 * 4. 其余（单轴、步长不小于 minNotchPx）：鼠标滚轮。
 * 高分辨率滚轮（无级滚轮、Windows 上每格小于 120 单位）报的是小增量，按触控板直接跟手，本身就是细分的。
 */
export const createWallWheelClassifier = () => {
    let lastTime = Number.NEGATIVE_INFINITY;
    let gesture: WallWheelSource | null = null;
    return (event: WheelSample): WallWheelSource => {
        const sameGesture = event.timeStamp - lastTime <= WALL_WHEEL_SMOOTHING.gestureGapMs;
        lastTime = event.timeStamp;
        if (!sameGesture) gesture = null;
        if (event.deltaMode !== 0) {
            gesture = 'wheel';
            return gesture;
        }
        const x = Math.abs(event.deltaX);
        const y = Math.abs(event.deltaY);
        const singleAxis = (x === 0) !== (y === 0);
        if (!singleAxis || Math.max(x, y) < WALL_WHEEL_SMOOTHING.minNotchPx || gesture === 'trackpad') {
            gesture = 'trackpad';
            return gesture;
        }
        gesture = 'wheel';
        return gesture;
    };
};

/** 把一次滚轮事件换成相机要走的屏幕位移（px）：按行 / 页换算；Shift + 竖向滚轮改走横向。 */
export const wallWheelDelta = (event: Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'shiftKey'>, viewportHeight: number) => {
    const unit = event.deltaMode === 1 ? WALL_WHEEL_SMOOTHING.lineHeightPx : event.deltaMode === 2 ? viewportHeight : 1;
    const horizontalFromShift = event.shiftKey && !event.deltaX;
    return {
        dx: (horizontalFromShift ? event.deltaY : event.deltaX) * unit,
        dy: (horizontalFromShift ? 0 : event.deltaY) * unit,
    };
};

/**
 * 平滑滚轮的一帧：剩余位移 pending 经过 dtMs 后这一帧该走多少（指数趋近，剩余不到 restDistancePx 时一次走完）。
 * 返回这一帧的位移与之后的剩余；剩余为 0 时动画结束。
 */
export const stepWallWheel = (pending: { x: number; y: number }, dtMs: number) => {
    const dt = Math.min(Math.max(dtMs, 0), WALL_WHEEL_SMOOTHING.maxFrameMs);
    const factor = 1 - Math.exp(-dt / WALL_WHEEL_SMOOTHING.timeConstantMs);
    let step = { x: pending.x * factor, y: pending.y * factor };
    const after = { x: pending.x - step.x, y: pending.y - step.y };
    if (Math.hypot(after.x, after.y) < WALL_WHEEL_SMOOTHING.restDistancePx) {
        step = { ...pending };
        return { step, pending: { x: 0, y: 0 } };
    }
    return { step, pending: after };
};

/**
 * 平滑滚轮缩放的一帧：在对数尺度空间按指数衰减趋近目标，保证视觉缩放速率恒定、单调且帧率无关。
 */
export const stepWallWheelZoom = (currentLogScale: number, targetLogScale: number, dtMs: number) => {
    const delta = targetLogScale - currentLogScale;
    if (Math.abs(delta) <= WALL_WHEEL_ZOOM_SMOOTHING.restLogDelta) {
        return { logScale: targetLogScale, done: true };
    }
    const dt = Math.min(Math.max(dtMs, 0), WALL_WHEEL_ZOOM_SMOOTHING.maxFrameMs);
    const factor = 1 - Math.exp(-dt / WALL_WHEEL_ZOOM_SMOOTHING.timeConstantMs);
    const nextLogScale = currentLogScale + delta * factor;
    if (Math.abs(targetLogScale - nextLogScale) <= WALL_WHEEL_ZOOM_SMOOTHING.restLogDelta) {
        return { logScale: targetLogScale, done: true };
    }
    return { logScale: nextLogScale, done: false };
};

/**
 * 惯性滑行的解析单帧步进：v(t) = v0 * exp(-t / tau)，本帧精确积分位移为 v * tau * (1 - exp(-dt / tau))。
 * 无论 60Hz / 90Hz / 120Hz 或不均匀帧间隔，总滑行距离与轨迹完全一致；剩余距离不足 restDelta 时平滑落定。
 */
export const stepWallInertia = (velocity: { vx: number; vy: number }, dtMs: number) => {
    const dt = Math.min(Math.max(dtMs, 0), WALL_PAN_INERTIA.maxFrameMs);
    const tauMs = WALL_PAN_INERTIA.timeConstant;
    const tauSec = tauMs / 1000;
    const decay = Math.exp(-dt / tauMs);
    const stepScale = tauSec * (1 - decay);
    const dx = velocity.vx * stepScale;
    const dy = velocity.vy * stepScale;
    const vx = velocity.vx * decay;
    const vy = velocity.vy * decay;
    if (Math.hypot(vx, vy) * tauSec < WALL_PAN_INERTIA.restDelta) {
        return {
            step: { x: dx + vx * tauSec, y: dy + vy * tauSec },
            velocity: { vx: 0, vy: 0 },
            done: true,
        };
    }
    return {
        step: { x: dx, y: dy },
        velocity: { vx, vy },
        done: false,
    };
};

type VelocitySample = { x: number; y: number; time: number };

/**
 * 指针松手速度估计器：保留最近一小段滑动窗口内的采样点，用位移时间积分与指数衰减权重求速度，
 * 并过滤触屏抬指瞬间 1–6ms 内的电容微抖动，避免单点差分把滑行方向甩偏或速度归零。
 */
export const createWallVelocityTracker = () => {
    const samples: VelocitySample[] = [];

    const reset = () => {
        samples.length = 0;
    };

    const push = (x: number, y: number, time: number) => {
        if (samples.length > 0) {
            const last = samples[samples.length - 1];
            if (time < last.time) {
                samples.length = 0;
            } else if (time === last.time) {
                last.x = x;
                last.y = y;
                return;
            }
        }
        samples.push({ x, y, time });
        const cutoff = time - WALL_VELOCITY_TRACKER.windowMs * 1.4;
        while (samples.length > WALL_VELOCITY_TRACKER.maxSamples || (samples.length > 2 && samples[0].time < cutoff)) {
            samples.shift();
        }
    };

    const estimate = (releaseTime: number, staleReleaseMs: number = WALL_PAN_INERTIA.staleReleaseMs) => {
        if (samples.length < 2) return { vx: 0, vy: 0 };
        const last = samples[samples.length - 1];
        if (releaseTime - last.time > staleReleaseMs) return { vx: 0, vy: 0 };

        let startIndex = samples.length - 2;
        while (startIndex > 0 && last.time - samples[startIndex - 1].time <= WALL_VELOCITY_TRACKER.windowMs) {
            startIndex -= 1;
        }
        let endIndex = samples.length;

        // 触屏抬指最后 1–6ms 常因指腹离屏面积变化产生 1–5px 反向或侧向跳动；若前序滑动稳定，排除该孤立毛刺点。
        if (endIndex - startIndex >= 3) {
            const tail = samples[endIndex - 1];
            const prev = samples[endIndex - 2];
            const head = samples[startIndex];
            const tailDt = tail.time - prev.time;
            const priorDt = prev.time - head.time;
            if (tailDt > 0 && tailDt <= WALL_VELOCITY_TRACKER.liftJitterMaxDtMs && priorDt >= WALL_VELOCITY_TRACKER.liftJitterMinPriorMs) {
                const priorVx = ((prev.x - head.x) / priorDt) * 1000;
                const priorVy = ((prev.y - head.y) / priorDt) * 1000;
                const priorSpeed = Math.hypot(priorVx, priorVy);
                if (priorSpeed >= WALL_VELOCITY_TRACKER.liftJitterMinPriorSpeed) {
                    const tailVx = ((tail.x - prev.x) / tailDt) * 1000;
                    const tailVy = ((tail.y - prev.y) / tailDt) * 1000;
                    const tailSpeed = Math.hypot(tailVx, tailVy);
                    const cosAngle = tailSpeed > 1 ? (tailVx * priorVx + tailVy * priorVy) / (tailSpeed * priorSpeed) : -1;
                    if (cosAngle < 0.35 || tailSpeed < priorSpeed * 0.25 || tailSpeed > priorSpeed * 2.5) {
                        endIndex -= 1;
                    }
                }
            }
        }

        const anchorTime = samples[endIndex - 1].time;
        let sumDx = 0;
        let sumDy = 0;
        let sumDtSec = 0;
        for (let index = startIndex + 1; index < endIndex; index += 1) {
            const a = samples[index - 1];
            const b = samples[index];
            const dtMs = b.time - a.time;
            if (dtMs <= 0) continue;
            const midAge = Math.max(0, anchorTime - (a.time + b.time) * 0.5);
            const weight = Math.exp(-midAge / WALL_VELOCITY_TRACKER.decayMs);
            sumDx += weight * (b.x - a.x);
            sumDy += weight * (b.y - a.y);
            sumDtSec += weight * (dtMs / 1000);
        }
        if (sumDtSec <= 0) return { vx: 0, vy: 0 };
        return { vx: sumDx / sumDtSec, vy: sumDy / sumDtSec };
    };

    return { push, reset, estimate };
};

export type WallCameraSpringState = {
    cx: number;
    cy: number;
    scale: number;
    vcx: number;
    vcy: number;
    vScale: number;
};

export type WallCameraSpringTarget = {
    cx: number;
    cy: number;
    scale: number;
};

const stepCriticallyDampedAxis = (value: number, velocity: number, target: number, omega: number, dtSec: number) => {
    const offset = value - target;
    const decay = Math.exp(-omega * dtSec);
    const coeff = velocity + omega * offset;
    return {
        value: target + (offset + coeff * dtSec) * decay,
        velocity: (velocity - omega * coeff * dtSec) * decay,
    };
};

/**
 * 相机临界阻尼弹簧的解析单帧步进（世界中心 + 尺度空间）。
 * 满足半群性质（step(dt1) 后 step(dt2) 与 step(dt1 + dt2) 完全等价），在任何刷新率下轨迹一致且打断时 C¹ 速度连续。
 */
export const stepWallCameraSpring = (
    state: WallCameraSpringState,
    target: WallCameraSpringTarget,
    dtMs: number,
    omega: number = WALL_CAMERA_SPRING.omega,
): { state: WallCameraSpringState; done: boolean } => {
    const dtSec = Math.min(Math.max(dtMs, 0), WALL_CAMERA_SPRING.maxFrameMs) / 1000;
    const nextX = stepCriticallyDampedAxis(state.cx, state.vcx, target.cx, omega, dtSec);
    const nextY = stepCriticallyDampedAxis(state.cy, state.vcy, target.cy, omega, dtSec);
    const nextScaleRaw = stepCriticallyDampedAxis(state.scale, state.vScale, target.scale, omega, dtSec);
    const scale = Math.max(0.05, nextScaleRaw.value);
    const vScale = scale === nextScaleRaw.value ? nextScaleRaw.velocity : 0;

    const screenPosErr = Math.hypot((nextX.value - target.cx) * scale, (nextY.value - target.cy) * scale);
    const screenVel = Math.hypot(nextX.velocity * scale, nextY.velocity * scale);
    const scaleErr = Math.abs(scale - target.scale);
    const scaleVel = Math.abs(vScale);

    if (
        screenPosErr <= WALL_CAMERA_SPRING.restPositionPx
        && screenVel <= WALL_CAMERA_SPRING.restVelocityPxS
        && scaleErr <= WALL_CAMERA_SPRING.restScaleDelta
        && scaleVel <= WALL_CAMERA_SPRING.restScaleVelocity
    ) {
        return {
            state: {
                cx: target.cx,
                cy: target.cy,
                scale: target.scale,
                vcx: 0,
                vcy: 0,
                vScale: 0,
            },
            done: true,
        };
    }
    return {
        state: {
            cx: nextX.value,
            cy: nextY.value,
            scale,
            vcx: nextX.velocity,
            vcy: nextY.velocity,
            vScale,
        },
        done: false,
    };
};
