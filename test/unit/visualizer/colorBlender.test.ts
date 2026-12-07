import { describe, expect, it, vi } from 'vitest';
import { createColorBlender } from '@/components/visualizer/backgrounds/useBlendedColors';
import { updatePaperShaderUniforms, type PaperShaderMount } from '@/utils/paperShaderUniforms';

// test/unit/visualizer/colorBlender.test.ts
// Verifies imperative shader color interpolation and uniform syncing without React frame renders.

describe('createColorBlender', () => {
    it('applies immediately when durationMs is 0 or palette length changes', () => {
        const blender = createColorBlender(['#000000', '#ffffff']);
        const immediate = blender.setTarget(['#112233', '#445566'], 0, 100);
        expect(immediate.changed).toBe(true);
        expect(immediate.active).toBe(false);
        expect(blender.getDrawn()).toEqual(['#112233', '#445566']);

        const resized = blender.setTarget(['#ff0000', '#00ff00', '#0000ff'], 600, 200);
        expect(resized.changed).toBe(true);
        expect(resized.active).toBe(false);
        expect(blender.getDrawn()).toEqual(['#ff0000', '#00ff00', '#0000ff']);
    });

    it('interpolates smoothly with cubic ease-out and retargets cleanly mid-blend', () => {
        const blender = createColorBlender(['#000000']);
        const start = blender.setTarget(['#ffffff'], 600, 1000);
        expect(start.active).toBe(true);
        expect(start.changed).toBe(false);

        const mid = blender.sample(1300);
        expect(mid.changed).toBe(true);
        expect(mid.active).toBe(true);
        // easeOut(0.5) = 1 - 0.5^3 = 0.875 -> rgb(223, 223, 223)
        expect(mid.colors[0]).not.toBe('#000000');
        expect(mid.colors[0]).not.toBe('#ffffff');

        // Retargeting mid-flight starts from the currently drawn color rather than snapping.
        const midColor = mid.colors[0];
        const retarget = blender.setTarget(['#0000ff'], 600, 1300);
        expect(retarget.active).toBe(true);
        expect(blender.getDrawn()[0]).toBe(midColor);

        const done = blender.sample(1900);
        expect(done.active).toBe(false);
        expect(done.colors).toEqual(['#0000ff']);
    });

    it('follows handoff progress monotonically via sampleProgress', () => {
        const blender = createColorBlender(['#000000']);
        blender.setTarget(['#ffffff'], 600, 0);

        const halfway = blender.sampleProgress(0.6, 0.2);
        expect(halfway.active).toBe(true);
        expect(halfway.colors[0]).not.toBe('#000000');
        expect(halfway.colors[0]).not.toBe('#ffffff');

        const finished = blender.sampleProgress(1, 0.2);
        expect(finished.active).toBe(false);
        expect(finished.colors).toEqual(['#ffffff']);
    });
});

describe('updatePaperShaderUniforms', () => {
    it('writes through setUniformValues and updates providedUniforms while animating', () => {
        const setUniformValues = vi.fn();
        const setUniforms = vi.fn();
        const providedUniforms: Record<string, unknown> = { u_distortion: 0.4 };
        const mount = { setUniformValues, setUniforms, providedUniforms } as unknown as PaperShaderMount;

        updatePaperShaderUniforms(mount, { u_colorsCount: 6 }, true);

        expect(setUniformValues).toHaveBeenCalledWith({ u_colorsCount: 6 });
        expect(setUniforms).not.toHaveBeenCalled();
        expect(providedUniforms).toEqual({ u_distortion: 0.4, u_colorsCount: 6 });
    });

    it('falls back to setUniforms when not animating', () => {
        const setUniformValues = vi.fn();
        const setUniforms = vi.fn();
        const mount = { setUniformValues, setUniforms } as unknown as PaperShaderMount;

        updatePaperShaderUniforms(mount, { u_colorsCount: 6 }, false);

        expect(setUniforms).toHaveBeenCalledWith({ u_colorsCount: 6 });
        expect(setUniformValues).not.toHaveBeenCalled();
    });
});
