import { describe, expect, it } from 'vitest';
import { spring } from 'framer-motion';
import { WALL_REFLOW_SPRING } from '../../../src/components/wall/wallReflowMotion';
import { stepLatticeReflowAxis } from '../../../src/components/app/lattice/useLatticeReflowDriver';

// test/unit/lattice/latticeReflowDriver.test.ts
// Verifies the analytical WALL_REFLOW_SPRING stepper matches Framer Motion's spring generator
// without overshoot and preserves C¹ velocity continuity across mid-flight target changes.

const framerReachMs = (distance: number) => {
    const gen = spring({ stiffness: WALL_REFLOW_SPRING.stiffness, damping: WALL_REFLOW_SPRING.damping, keyframes: [0, distance] });
    let ms = 0;
    while (Math.abs(distance - gen.next(ms).value) > 0.5 && ms < 2000) ms += 1;
    return ms;
};

describe('stepLatticeReflowAxis', () => {
    it.each([80, 272, 544, 808])('matches Framer WALL_REFLOW_SPRING reach time and has zero overshoot for distance %d', (distance) => {
        const expectedMs = framerReachMs(distance);
        let value = 0;
        let velocity = 0;
        let reachedMs = -1;
        let maxOvershoot = 0;
        let maxReverse = 0;

        for (let ms = 1; ms <= 1500; ms += 1) {
            const prev = value;
            const next = stepLatticeReflowAxis(value, velocity, distance, 0.001);
            value = next.value;
            velocity = next.velocity;
            maxOvershoot = Math.max(maxOvershoot, value - distance);
            maxReverse = Math.max(maxReverse, prev - value);
            if (reachedMs < 0 && Math.abs(distance - value) <= 0.5) {
                reachedMs = ms;
            }
            if (next.done) break;
        }

        expect(maxOvershoot).toBeLessThanOrEqual(0.01);
        expect(maxReverse).toBeLessThanOrEqual(0.01);
        expect(reachedMs).toBeGreaterThan(0);
        expect(Math.abs(reachedMs - expectedMs)).toBeLessThanOrEqual(5);
    });

    it('satisfies the semigroup property (two 8ms steps equal one 16ms step)', () => {
        const a1 = stepLatticeReflowAxis(100, 240, 644, 0.008);
        const a2 = stepLatticeReflowAxis(a1.value, a1.velocity, 644, 0.008);
        const direct = stepLatticeReflowAxis(100, 240, 644, 0.016);

        expect(a2.value).toBeCloseTo(direct.value, 6);
        expect(a2.velocity).toBeCloseTo(direct.velocity, 6);
    });

    it('reverses smoothly with continuous velocity when interrupted mid-flight', () => {
        const mid = stepLatticeReflowAxis(0, 0, 544, 0.08);
        expect(mid.velocity).toBeGreaterThan(0);
        const afterInterrupt = stepLatticeReflowAxis(mid.value, mid.velocity, 0, 0.016);
        expect(afterInterrupt.value).toBeGreaterThan(0);
        expect(afterInterrupt.done).toBe(false);
    });
});
