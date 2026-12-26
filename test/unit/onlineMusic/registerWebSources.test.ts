import { afterEach, describe, expect, it, vi } from 'vitest';

// test/unit/onlineMusic/registerWebSources.test.ts
// 验证内置音源注册具备逐项异常隔离能力，单个音源失败时其余音源仍可注册并返回成功 ID 列表。

describe('registerWebSources', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('isolates per-source registration errors and returns only succeeded source ids', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const registerNetease = vi.fn();
        const brokenError = new Error('bandcamp init failed');
        const registerBandcamp = vi.fn(() => {
            throw brokenError;
        });
        const registerSoundcloud = vi.fn();

        vi.doMock('virtual:folia-web-sources', () => ({
            default: [
                { id: 'netease', register: registerNetease },
                { id: 'bandcamp', register: registerBandcamp },
                { id: 'soundcloud', register: registerSoundcloud },
            ],
        }));

        const { registerWebSources } = await import('../../../src/services/onlineMusic/web');
        const registered = registerWebSources();

        expect(registerNetease).toHaveBeenCalledTimes(1);
        expect(registerBandcamp).toHaveBeenCalledTimes(1);
        expect(registerSoundcloud).toHaveBeenCalledTimes(1);
        expect(registered).toEqual(['netease', 'soundcloud']);
        expect(warnSpy).toHaveBeenCalledWith('[OnlineMusic] Failed to register web source "bandcamp":', brokenError);
    });
});
