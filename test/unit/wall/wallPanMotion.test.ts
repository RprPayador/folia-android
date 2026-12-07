import { describe, expect, it } from 'vitest';
import {
    createWallVelocityTracker,
    createWallWheelClassifier,
    stepWallCameraSpring,
    stepWallInertia,
    stepWallWheel,
    stepWallWheelZoom,
    wallWheelDelta,
    WALL_CAMERA_SPRING,
    WALL_PAN_INERTIA,
    WALL_WHEEL_SMOOTHING,
} from '@/components/wall/wallPanMotion';

// test/unit/wall/wallPanMotion.test.ts
// 墙面滚轮的判别（鼠标滚轮平滑、触控板直接跟手）、增量换算与平滑的一帧：单调趋近、不过冲、最后精确落到目标。

const wheel = (deltaX: number, deltaY: number, timeStamp: number, deltaMode = 0) => ({ deltaX, deltaY, timeStamp, deltaMode });

describe('createWallWheelClassifier', () => {
    it('treats line and page deltas as a mouse wheel', () => {
        const classify = createWallWheelClassifier();
        expect(classify(wheel(0, 3, 0, 1))).toBe('wheel');
        expect(classify(wheel(0, 1, 500, 2))).toBe('wheel');
    });

    it('treats large single-axis pixel steps as wheel notches, including fast spins', () => {
        const classify = createWallWheelClassifier();
        expect(classify(wheel(0, 100, 0))).toBe('wheel');
        expect(classify(wheel(0, 100, 16))).toBe('wheel');
        expect(classify(wheel(0, -53.33, 400))).toBe('wheel');
        expect(classify(wheel(120, 0, 900))).toBe('wheel');
    });

    it('treats small or two-axis deltas as a trackpad', () => {
        const classify = createWallWheelClassifier();
        expect(classify(wheel(0, 12, 0))).toBe('trackpad');
        expect(classify(wheel(160, 120, 1000))).toBe('trackpad');
        expect(classify(wheel(0, WALL_WHEEL_SMOOTHING.minNotchPx - 1, 2000))).toBe('trackpad');
    });

    it('keeps a trackpad gesture direct when its momentum peaks above the notch size, until the gesture ends', () => {
        const classify = createWallWheelClassifier();
        expect(classify(wheel(0, 8, 0))).toBe('trackpad');
        expect(classify(wheel(0, 140, 16))).toBe('trackpad');
        expect(classify(wheel(0, 90, 32))).toBe('trackpad');
        expect(classify(wheel(0, 100, 32 + WALL_WHEEL_SMOOTHING.gestureGapMs + 1))).toBe('wheel');
    });
});

describe('wallWheelDelta', () => {
    it('converts lines and pages to pixels and maps Shift + vertical wheel to horizontal', () => {
        expect(wallWheelDelta({ deltaMode: 1, deltaX: 0, deltaY: 3, shiftKey: false }, 720)).toEqual({ dx: 0, dy: 3 * WALL_WHEEL_SMOOTHING.lineHeightPx });
        expect(wallWheelDelta({ deltaMode: 2, deltaX: 0, deltaY: 1, shiftKey: false }, 720)).toEqual({ dx: 0, dy: 720 });
        expect(wallWheelDelta({ deltaMode: 0, deltaX: 0, deltaY: 100, shiftKey: true }, 720)).toEqual({ dx: 100, dy: 0 });
        expect(wallWheelDelta({ deltaMode: 0, deltaX: 100, deltaY: 0, shiftKey: true }, 720)).toEqual({ dx: 100, dy: 0 });
    });
});

describe('stepWallWheel', () => {
    it('approaches the target monotonically and lands on it exactly', () => {
        let pending = { x: -100, y: 0 };
        let travelled = 0;
        let previousStep = Number.POSITIVE_INFINITY;
        let frames = 0;
        while (pending.x !== 0 || pending.y !== 0) {
            const result = stepWallWheel(pending, 1000 / 60);
            // 每帧都朝目标走（位置单调）、不越过目标；除了最后落地的不到半像素，每帧走得比上一帧少（减速）。
            expect(result.step.x).toBeLessThan(0);
            expect(result.pending.x).toBeLessThanOrEqual(0);
            if (result.pending.x !== 0) expect(Math.abs(result.step.x)).toBeLessThanOrEqual(previousStep + 1e-9);
            else expect(Math.abs(result.step.x)).toBeLessThan(WALL_WHEEL_SMOOTHING.restDistancePx * 4);
            previousStep = Math.abs(result.step.x);
            travelled += result.step.x;
            pending = result.pending;
            frames++;
            expect(frames).toBeLessThan(60);
        }
        expect(travelled).toBeCloseTo(-100, 9);
        // 一格不是一帧跳完，也不会拖太久。
        expect(frames).toBeGreaterThan(8);
        expect(frames * 1000 / 60).toBeLessThan(600);
    });

    it('caps a long frame so a stalled tab does not land in one jump', () => {
        const { step } = stepWallWheel({ x: 0, y: 200 }, 5000);
        expect(step.y).toBeLessThan(200);
        expect(step.y).toBeCloseTo(200 * (1 - Math.exp(-WALL_WHEEL_SMOOTHING.maxFrameMs / WALL_WHEEL_SMOOTHING.timeConstantMs)), 6);
    });
});

describe('createWallVelocityTracker', () => {
    it('recovers exact velocity across 60Hz, 120Hz and uneven frame intervals', () => {
        for (const stepsMs of [[16.67, 16.67, 16.67, 16.67, 16.67], [8.33, 8.33, 8.33, 8.33, 8.33, 8.33], [7, 19, 11, 23, 12]]) {
            const tracker = createWallVelocityTracker();
            let t = 100;
            let x = 200;
            let y = 300;
            tracker.push(x, y, t);
            for (const dt of stepsMs) {
                t += dt;
                x += 1800 * (dt / 1000);
                y -= 450 * (dt / 1000);
                tracker.push(x, y, t);
            }
            const est = tracker.estimate(t);
            expect(est.vx).toBeCloseTo(1800, 3);
            expect(est.vy).toBeCloseTo(-450, 3);
        }
    });

    it('rejects a terminal 2ms capacitive finger-lift micro-jitter without losing swipe direction', () => {
        const tracker = createWallVelocityTracker();
        let t = 0;
        let x = 300;
        let y = 460;
        tracker.push(x, y, t);
        for (let i = 0; i < 8; i++) {
            t += 16.67;
            x += 34; // ~2040 px/s right
            y += 6;  // ~360 px/s down
            tracker.push(x, y, t);
        }
        // Capacitive finger-lift twitch 2ms before release: -1.5px backward, +4.5px sideways.
        t += 2;
        x -= 1.5;
        y += 4.5;
        tracker.push(x, y, t);

        const est = tracker.estimate(t);
        expect(est.vx).toBeGreaterThan(1900);
        expect(est.vx).toBeLessThan(2200);
        expect(est.vy).toBeGreaterThan(300);
        expect(est.vy).toBeLessThan(420);
    });

    it('returns zero velocity when the release is stale or duplicate timestamps occur', () => {
        const tracker = createWallVelocityTracker();
        tracker.push(100, 100, 0);
        tracker.push(140, 100, 0);
        expect(tracker.estimate(0)).toEqual({ vx: 0, vy: 0 });

        tracker.push(200, 100, 16);
        expect(tracker.estimate(16 + WALL_PAN_INERTIA.staleReleaseMs + 5)).toEqual({ vx: 0, vy: 0 });
    });
});

describe('stepWallInertia', () => {
    it('travels the exact same total distance at 60Hz, 120Hz and irregular frame intervals', () => {
        const run = (dtPattern: number[]) => {
            let velocity = { vx: 1600, vy: -800 };
            let totalX = 0;
            let totalY = 0;
            let frames = 0;
            let done = false;
            while (!done) {
                const dt = dtPattern[frames % dtPattern.length]!;
                const next = stepWallInertia(velocity, dt);
                totalX += next.step.x;
                totalY += next.step.y;
                velocity = next.velocity;
                done = next.done;
                frames += 1;
                expect(frames).toBeLessThan(600);
            }
            return { totalX, totalY };
        };

        const expectedX = 1600 * (WALL_PAN_INERTIA.timeConstant / 1000);
        const expectedY = -800 * (WALL_PAN_INERTIA.timeConstant / 1000);
        for (const pattern of [[1000 / 60], [1000 / 120], [11, 22, 13, 19]]) {
            const result = run(pattern);
            expect(result.totalX).toBeCloseTo(expectedX, 5);
            expect(result.totalY).toBeCloseTo(expectedY, 5);
        }
    });

    it('matches release velocity with zero initial surge and caps long frames', () => {
        const tiny = stepWallInertia({ vx: 2000, vy: 0 }, 0.01);
        const instantSpeed = tiny.step.x / 0.00001;
        expect(instantSpeed).toBeCloseTo(2000, 0);

        const stalled = stepWallInertia({ vx: 2000, vy: 0 }, 4000);
        expect(stalled.done).toBe(false);
        expect(stalled.step.x).toBeLessThan(2000 * (WALL_PAN_INERTIA.timeConstant / 1000));
    });
});

describe('stepWallWheelZoom', () => {
    it('converges monotonically in log-scale space and is frame-rate independent', () => {
        const fromLog = Math.log(0.5);
        const toLog = Math.log(1.4);

        const advance = (dtMs: number, steps: number) => {
            let cur = fromLog;
            for (let i = 0; i < steps; i++) {
                const next = stepWallWheelZoom(cur, toLog, dtMs);
                expect(next.logScale).toBeGreaterThanOrEqual(cur);
                expect(next.logScale).toBeLessThanOrEqual(toLog);
                cur = next.logScale;
            }
            return cur;
        };

        // 4 frames @ 60Hz (66.67ms) matches 8 frames @ 120Hz (66.67ms) identically.
        expect(advance(1000 / 60, 4)).toBeCloseTo(advance(1000 / 120, 8), 8);
    });
});

describe('stepWallCameraSpring', () => {
    it('is strictly monotonic with zero overshoot from rest and frame-rate independent', () => {
        const start = { cx: 0, cy: 0, scale: 1.4, vcx: 0, vcy: 0, vScale: 0 };
        const target = { cx: 1800, cy: -900, scale: 0.76 };

        const runToMs = (dtMs: number, totalMs: number) => {
            let state = start;
            const steps = Math.round(totalMs / dtMs);
            for (let i = 0; i < steps; i++) {
                const prev = state;
                const next = stepWallCameraSpring(state, target, dtMs);
                expect(next.state.cx).toBeGreaterThanOrEqual(prev.cx - 1e-6);
                expect(next.state.cx).toBeLessThanOrEqual(target.cx + 1e-6);
                expect(next.state.cy).toBeLessThanOrEqual(prev.cy + 1e-6);
                expect(next.state.cy).toBeGreaterThanOrEqual(target.cy - 1e-6);
                expect(next.state.scale).toBeLessThanOrEqual(prev.scale + 1e-6);
                expect(next.state.scale).toBeGreaterThanOrEqual(target.scale - 1e-6);
                state = next.state;
            }
            return state;
        };

        const at60Hz = runToMs(1000 / 60, 200);
        const at120Hz = runToMs(1000 / 120, 200);
        const at20Hz = runToMs(50, 200);
        expect(at60Hz.cx).toBeCloseTo(at120Hz.cx, 5);
        expect(at60Hz.cy).toBeCloseTo(at120Hz.cy, 5);
        expect(at60Hz.scale).toBeCloseTo(at120Hz.scale, 6);
        expect(at60Hz.vcx).toBeCloseTo(at120Hz.vcx, 4);
        expect(at20Hz.cx).toBeCloseTo(at60Hz.cx, 5);
        expect(at20Hz.scale).toBeCloseTo(at60Hz.scale, 6);
    });

    it('preserves C1 velocity continuity across mid-flight target interruption and caps frame stalls', () => {
        const start = { cx: 0, cy: 0, scale: 0.76, vcx: 0, vcy: 0, vScale: 0 };
        const targetA = { cx: 1500, cy: 0, scale: 0.76 };
        let state = start;
        for (let i = 0; i < 6; i++) {
            state = stepWallCameraSpring(state, targetA, 1000 / 60).state;
        }
        const preInterruptVel = state.vcx;
        expect(preInterruptVel).toBeGreaterThan(2000);

        // Retarget sharply backward mid-flight: velocity must smoothly decelerate, never reverse instantaneously in 1ms.
        const targetB = { cx: -1000, cy: 0, scale: 0.76 };
        const afterTinyStep = stepWallCameraSpring(state, targetB, 1).state;
        expect(afterTinyStep.vcx).toBeGreaterThan(0);
        expect(Math.abs(afterTinyStep.vcx - preInterruptVel)).toBeLessThan(preInterruptVel * 0.25);

        // A 200ms frame stall is clamped to maxFrameMs so the camera never teleports past most of the flight.
        const stalled = stepWallCameraSpring(start, targetA, 200).state;
        const clamped = stepWallCameraSpring(start, targetA, WALL_CAMERA_SPRING.maxFrameMs).state;
        expect(stalled.cx).toBeCloseTo(clamped.cx, 6);
        expect(stalled.cx).toBeLessThan(targetA.cx * 0.25);
    });
});
