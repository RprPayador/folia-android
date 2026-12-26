import { describe, expect, it } from 'vitest';
import { resolveSonnetSafeAreaFrame } from '../../../src/components/visualizer/sonnet/sonnetSceneBuilder';
import { ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO } from '../../../src/components/visualizer/definition';
import { resolveSplitStageInsetLeftRatio } from '../../../src/components/visualizer/splitStageLayout';

describe('Sonnet split-landscape safe-area framing', () => {
    it('keeps full-viewport centering when safeInsetLeft is 0 (fullscreen / desktop)', () => {
        const frame = resolveSonnetSafeAreaFrame(1600, resolveSplitStageInsetLeftRatio(false));
        expect(frame.safeLeftPx).toBe(0);
        expect(frame.safeWidth).toBe(1600);
        expect(frame.safeCenterX).toBe(800);
    });

    it('frames typography and shots strictly inside the right 58% safe area in Android split-landscape', () => {
        const viewportWidth = 1480;
        const inset = resolveSplitStageInsetLeftRatio(true);
        expect(inset).toBe(ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO);

        const frame = resolveSonnetSafeAreaFrame(viewportWidth, inset);
        expect(frame.safeLeftPx).toBeCloseTo(viewportWidth * 0.42, 4);
        expect(frame.safeWidth).toBeCloseTo(viewportWidth * 0.58, 4);
        expect(frame.safeCenterX).toBeCloseTo(viewportWidth * 0.71, 4);
        expect(frame.safeLeftPx + frame.safeWidth).toBeCloseTo(viewportWidth, 4);
    });

    it('clamps extreme or invalid inset inputs safely while maintaining minimum safe width', () => {
        const negative = resolveSonnetSafeAreaFrame(1200, -0.5);
        expect(negative.safeLeftPx).toBe(0);
        expect(negative.safeWidth).toBe(1200);

        const nanFrame = resolveSonnetSafeAreaFrame(1200, Number.NaN);
        expect(nanFrame.safeLeftPx).toBe(0);
        expect(nanFrame.safeWidth).toBe(1200);

        const excessive = resolveSonnetSafeAreaFrame(1200, 0.95);
        expect(excessive.safeLeftPx).toBeCloseTo(1200 * 0.65, 4);
        expect(excessive.safeWidth).toBeCloseTo(1200 * 0.35, 4);

        const narrow = resolveSonnetSafeAreaFrame(300, 0.42);
        expect(narrow.safeWidth).toBeGreaterThanOrEqual(240);
    });
});
