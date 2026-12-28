// @builtin-sources
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestSpotify, spotifyReasonOf } from '../../../sources/spotify/client/spotifyTransport';
import { setBuiltinSourceRpc } from '../helpers/builtinSources';

// test/unit/spotify/spotifyTransport.test.ts
// 校验 Spotify 客户端 Transport 在 RPC 异常时保留原始 cause，同时不破坏 SpotifyReason 识别。

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Spotify transport', () => {
    it('preserves the original RPC error as cause without misidentifying it as SpotifyReason', async () => {
        const rpcFailure = new Error('ipc channel closed');
        const off = setBuiltinSourceRpc('spotify', { request: vi.fn().mockRejectedValue(rpcFailure) });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const failed = await requestSpotify('login_status').catch((error: unknown) => error);
        expect(failed).toMatchObject({
            code: 'network',
            message: 'Spotify desktop request failed',
            cause: rpcFailure,
        });
        expect(spotifyReasonOf(failed)).toBeNull();
        expect(warn).toHaveBeenCalledWith('[Spotify] login_status did not reach the desktop app', rpcFailure);
        off();
    });

    it('keeps bridge reason recognition via spotifyReasonOf and normalizes unknown error codes', async () => {
        const off = setBuiltinSourceRpc('spotify', {
            request: vi.fn()
                .mockResolvedValueOnce({ ok: false, error: { code: 'not-public', message: 'Private playlist', reason: 'private-list' } })
                .mockResolvedValueOnce({ ok: false, error: { code: 'UNKNOWN_CODE', message: 'Unexpected' } }),
        });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const failedWithReason = await requestSpotify('library').catch((error: unknown) => error);
        expect(failedWithReason).toMatchObject({ code: 'not-public', message: 'Private playlist' });
        expect(spotifyReasonOf(failedWithReason)).toBe('private-list');

        await expect(requestSpotify('library')).rejects.toMatchObject({
            code: 'invalid-response',
            message: 'Unexpected',
        });
        off();
    });
});
