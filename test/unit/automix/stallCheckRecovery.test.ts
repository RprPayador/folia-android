import { afterEach, describe, expect, it, vi } from 'vitest';
import { resumeStalledDeck } from '@/services/automix/useAutomixDecks';

// test/unit/automix/stallCheckRecovery.test.ts
// Verifies that stall-check deck recovery logs structured diagnostics instead of silently
// swallowing element.play() rejections.

describe('resumeStalledDeck', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('starts a stalled deck without warning when play resolves', async () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const play = vi.fn(() => Promise.resolve());

        await resumeStalledDeck(
            { play, currentTime: 0, readyState: 4, ended: false },
            'A',
        );

        expect(play).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith(
            '[Automix] the deck holding the next track was never started, starting it',
            { deck: 'A', at: 0, readyState: 4, ended: false },
        );
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('logs a structured warning with the original error when play rejects', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const autoplayError = new DOMException('play() failed because the user did not interact', 'NotAllowedError');
        const play = vi.fn(() => Promise.reject(autoplayError));

        await resumeStalledDeck(
            { play, currentTime: 1.5, readyState: 2, ended: false },
            'B',
        );

        expect(play).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(
            '[Automix] stall check failed to start deck',
            { deck: 'B', at: 1.5, readyState: 2, ended: false },
            autoplayError,
        );
    });
});
