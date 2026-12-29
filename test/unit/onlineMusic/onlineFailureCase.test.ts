// @builtin-sources
import { readdir, readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listOnlineMusicProviders } from '@/services/onlineMusic/providerRegistry';
import { OnlineProviderError } from '@/types/onlineMusic';
import type { OnlineFailureDetail, ProviderErrorCode } from '@/types/onlineMusic';
import {
    ONLINE_FAILURE_CASE_IDS, autoRetryDelaysMs, logOnlineFailure, mediaFailureOf, noteOnlineFailure, offersRetry, onlineFailureOf, shouldPauseForNetworkRecovery, stopsPlayback,
} from '@/services/onlineMusic/failure/onlineFailureCase';
import { OnlineRequestTimeout } from '@/services/onlineMusic/failure/onlineRequestLimit';

// test/unit/onlineMusic/onlineFailureCase.test.ts
// The shared half of "why did this song or this playlist fail": the rules that sort the facts, their
// order, what is kept out of a fact, a media element's failure, and that the folder knows no platform.
// What each platform's own errors sort to is in onlineFailurePlatforms.test.ts.

const audio = (detail?: OnlineFailureDetail, error?: unknown) => onlineFailureOf({ operation: 'audio', providerId: 'netease' }, { detail, error });
const caseOf = (detail?: OnlineFailureDetail, code?: ProviderErrorCode) => (
    audio(detail, code ? new OnlineProviderError(code, 'x') : undefined).case
);

describe('the rules, in their order', () => {
    it('takes a refusal in the shared code before anything the provider said', () => {
        expect(caseOf({ case: 'refused', httpStatus: 500 }, 'auth-required')).toBe('sign-in-needed');
        expect(caseOf({ case: 'unknown' }, 'subscription-required')).toBe('subscription-required');
        expect(caseOf({}, 'preview-only')).toBe('preview-only');
        expect(caseOf({}, 'region-restricted')).toBe('region-restricted');
        expect(caseOf({}, 'not-public')).toBe('not-public');
    });

    it('takes a case the provider named next; a name not in the table is unknown', () => {
        expect(caseOf({ case: 'local-service-stopped', httpStatus: 429 }, 'network')).toBe('local-service-stopped');
        expect(caseOf({ case: 'gone' as never, code: '404' })).toBe('unknown');
    });

    it('then a wait the platform asked for or 429, 5xx, other 4xx', () => {
        expect(caseOf({ retryAfterMs: 30_000 })).toBe('retry-later');
        expect(caseOf({ httpStatus: 429 })).toBe('retry-later');
        expect(caseOf({ httpStatus: 503, code: '503' })).toBe('unreachable');
        expect(caseOf({ httpStatus: 403 }, 'network')).toBe('refused');
    });

    it('then a network error, no audio, the platform\'s words, and nothing to go by', () => {
        expect(caseOf({}, 'network')).toBe('unreachable');
        expect(caseOf({ code: '20018' }, 'not-playable')).toBe('no-audio');
        expect(caseOf({ code: '-462' })).toBe('refused');
        expect(caseOf({ message: '操作频繁' })).toBe('refused');
        expect(caseOf({}, 'invalid-response')).toBe('unknown');
        expect(audio(undefined, new Error('Failed to fetch')).case).toBe('unknown');
        expect(audio().case).toBe('unknown');
    });

    it('sorts a source that came back empty as no audio, with nothing to quote', () => {
        expect(audio({ case: 'no-audio' })).toEqual({ case: 'no-audio', operation: 'audio', providerId: 'netease', facts: { case: 'no-audio' } });
    });

    it('maps all five core source error codes (auth-required, region-restricted, not-playable, network, invalid-response) to stable failure cases and actions', () => {
        const cases: Array<{
            code: ProviderErrorCode;
            expectedCase: string;
            stops: boolean;
            stopsWhenAutoSkip: boolean;
            retries: boolean;
        }> = [
            { code: 'auth-required', expectedCase: 'sign-in-needed', stops: true, stopsWhenAutoSkip: true, retries: false },
            { code: 'region-restricted', expectedCase: 'region-restricted', stops: true, stopsWhenAutoSkip: false, retries: false },
            { code: 'not-playable', expectedCase: 'no-audio', stops: false, stopsWhenAutoSkip: false, retries: false },
            { code: 'network', expectedCase: 'unreachable', stops: false, stopsWhenAutoSkip: false, retries: true },
            { code: 'invalid-response', expectedCase: 'unknown', stops: false, stopsWhenAutoSkip: false, retries: true },
        ];

        for (const entry of cases) {
            const failure = audio(undefined, new OnlineProviderError(entry.code, `source ${entry.code}`));
            expect(failure.case).toBe(entry.expectedCase);
            expect(stopsPlayback(failure)).toBe(entry.stops);
            expect(stopsPlayback(failure, true)).toBe(entry.stopsWhenAutoSkip);
            expect(offersRetry(failure)).toBe(entry.retries);
        }
    });
});

describe('the facts', () => {
    it('keeps the words a platform said and its codes, and drops a status that is not a whole number', () => {
        expect(audio({ message: 'uin 2873651094 at 203.0.113.7' }).facts.message).toBe('uin 2873651094 at 203.0.113.7');
        expect(audio({ code: '800', upstreamCode: '50006', httpStatus: 50.5, retryAfterMs: -1 }).facts).toEqual({ code: '800', upstreamCode: '50006' });
        expect(audio(undefined, new OnlineProviderError('a code a mod made up' as 'network', 'x')).facts).toEqual({ errorCode: 'a code a mod made up' });
        expect(audio(undefined, new OnlineProviderError({} as never, 'x')).facts).toEqual({});
    });

    it('reads a provider\'s note only from the error it was noted on', () => {
        const noted = new Error('a');
        noteOnlineFailure(noted, { case: 'local-service-stopped' });
        expect(audio(undefined, noted).case).toBe('local-service-stopped');
        expect(audio(undefined, new Error('a')).case).toBe('unknown');
        // A detail handed over directly wins over the note.
        expect(audio({ case: 'no-audio' }, noted).case).toBe('no-audio');
        noteOnlineFailure('not an object', { case: 'refused' });
        noteOnlineFailure(new Error('b'), null);
    });
});

describe('a media element that cannot play an online song', () => {
    it('is unreachable for MediaError 2 and unplayable for 3, 4 or no code', () => {
        expect(mediaFailureOf({ code: 2, message: 'net::ERR' }, 'qq')).toEqual({ case: 'unreachable', operation: 'media', providerId: 'qq', facts: { code: '2', message: 'net::ERR' } });
        expect(mediaFailureOf({ code: 3 }).case).toBe('audio-unplayable');
        expect(mediaFailureOf({ code: 4 }).case).toBe('audio-unplayable');
        expect(mediaFailureOf(null)).toEqual({ case: 'audio-unplayable', operation: 'media', facts: {} });
    });

    it('keeps the browser\'s own words', () => {
        expect(mediaFailureOf({ code: 4, message: 'Format error at https://cdn.example.com/a.mp3' }).facts.message).toBe('Format error at https://cdn.example.com/a.mp3');
    });

    it('classifies HLS fatal networkError without 4xx as unreachable, 429 as retry-later, and 4xx/non-network as audio-unplayable', () => {
        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'networkError',
            details: 'fragLoadError',
            fatal: true,
        })).toEqual({
            case: 'unreachable',
            operation: 'media',
            providerId: 'soundcloud',
            facts: {
                code: 'fragLoadError',
                message: 'networkError: fragLoadError',
            },
        });

        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'networkError',
            details: 'fragLoadError',
            fatal: true,
            httpStatus: 0,
        })).toEqual({
            case: 'unreachable',
            operation: 'media',
            providerId: 'soundcloud',
            facts: {
                code: 'fragLoadError',
                message: 'networkError: fragLoadError',
            },
        });

        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'networkError',
            details: 'fragLoadError',
            fatal: true,
            httpStatus: 503,
        })).toEqual({
            case: 'unreachable',
            operation: 'media',
            providerId: 'soundcloud',
            facts: {
                code: 'fragLoadError',
                httpStatus: 503,
                message: 'networkError: fragLoadError',
            },
        });

        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'networkError',
            details: 'manifestLoadError',
            fatal: true,
            httpStatus: 429,
        })).toEqual({
            case: 'retry-later',
            operation: 'media',
            providerId: 'soundcloud',
            facts: {
                code: 'manifestLoadError',
                httpStatus: 429,
                message: 'networkError: manifestLoadError',
            },
        });

        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'networkError',
            details: 'manifestLoadError',
            fatal: true,
            httpStatus: 403,
        })).toEqual({
            case: 'audio-unplayable',
            operation: 'media',
            providerId: 'soundcloud',
            facts: {
                code: 'manifestLoadError',
                httpStatus: 403,
                message: 'networkError: manifestLoadError',
            },
        });

        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'networkError',
            details: 'manifestLoadError',
            fatal: true,
            httpStatus: 404,
        }).case).toBe('audio-unplayable');

        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'mediaError',
            details: 'bufferStalledError',
            fatal: true,
        }).case).toBe('audio-unplayable');

        expect(mediaFailureOf(null, 'soundcloud', {
            type: 'unsupported',
            details: 'hls-mse-unsupported',
            fatal: true,
        }).case).toBe('audio-unplayable');
    });
});

describe('the table', () => {
    it('stops playback for exactly the refusals the listener can act on, and a platform not configured here', () => {
        const stopping = ONLINE_FAILURE_CASE_IDS.filter(id => stopsPlayback(audio({ case: id })));
        expect(stopping.sort()).toEqual([
            'account-refused', 'entitlement-required', 'not-configured', 'preview-only', 'purchase-required', 'region-restricted', 'sign-in-needed', 'subscription-required',
        ]);
    });

    it('counts down past the refusals of only this song once 「无法播放时自动跳过」 is on, not past a sign-in or a platform not configured', () => {
        const stopping = ONLINE_FAILURE_CASE_IDS.filter(id => stopsPlayback(audio({ case: id }), true));
        expect(stopping.sort()).toEqual(['account-refused', 'not-configured', 'sign-in-needed']);
    });

    it('asks again by itself only where the platform could not be reached, once where the request ran out of time', () => {
        expect(autoRetryDelaysMs(audio({ case: 'unreachable' }))).toEqual([1000, 3000]);
        expect(autoRetryDelaysMs(audio(undefined, new OnlineRequestTimeout(60_000)))).toEqual([2000]);
        expect(ONLINE_FAILURE_CASE_IDS.filter(id => autoRetryDelaysMs(audio({ case: id })).length > 0)).toEqual(['unreachable']);
    });

    it('offers a retry where asking again may help', () => {
        const retrying = ONLINE_FAILURE_CASE_IDS.filter(id => offersRetry(audio({ case: id })));
        expect(retrying.sort()).toEqual(['local-service-stopped', 'refused', 'unknown', 'unreachable']);
    });

    it('unifies network recovery pause decisions for media-originated unreachable failures across media and audio operations', () => {
        const audioUnreachable = audio({ case: 'unreachable' });
        const mediaUnreachable = mediaFailureOf({ code: 2 }, 'netease');
        const audioRefused = audio({ case: 'refused' });

        // Offline always pauses for unreachable regardless of operation or transition context.
        expect(shouldPauseForNetworkRecovery(audioUnreachable, true)).toBe(true);
        expect(shouldPauseForNetworkRecovery(audioUnreachable, true, { hasPendingNetworkTransition: false })).toBe(true);
        expect(shouldPauseForNetworkRecovery(mediaUnreachable, true, { hasPendingNetworkTransition: false })).toBe(true);

        // Online audio failure originating from MEDIA_ERR_NETWORK is treated identically to media failure.
        expect(shouldPauseForNetworkRecovery(audioUnreachable, false)).toBe(false);
        expect(shouldPauseForNetworkRecovery(audioUnreachable, false, { originatedFromMediaNetworkError: true })).toBe(true);
        expect(shouldPauseForNetworkRecovery(mediaUnreachable, false)).toBe(true);

        // Explicit no-transition context prevents online pause without a wake source for both media and audio.
        expect(shouldPauseForNetworkRecovery(audioUnreachable, false, {
            originatedFromMediaNetworkError: true,
            hasPendingNetworkTransition: true,
        })).toBe(true);
        expect(shouldPauseForNetworkRecovery(audioUnreachable, false, {
            originatedFromMediaNetworkError: true,
            hasPendingNetworkTransition: false,
        })).toBe(false);
        expect(shouldPauseForNetworkRecovery(mediaUnreachable, false, {
            hasPendingNetworkTransition: false,
        })).toBe(false);

        // Non-unreachable cases never pause for network recovery.
        expect(shouldPauseForNetworkRecovery(audioRefused, true, { originatedFromMediaNetworkError: true })).toBe(false);
    });
});

describe('the line for maintainers', () => {
    afterEach(() => vi.restoreAllMocks());

    it('holds the case, the platform, the facts, and after them the thrown error itself', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const thrown = new Error('GET https://music.example.com/song/url failed');
        logOnlineFailure(audio({ code: '-462', message: 'risk 203.0.113.7', httpStatus: 200 }), thrown);
        expect(warn).toHaveBeenCalledOnce();
        const [head, fields, error] = warn.mock.calls[0];
        expect(head).toBe('[OnlineFailure] audio netease refused');
        expect(fields).toMatchObject({ operation: 'audio', provider: 'netease', case: 'refused', code: '-462', message: 'risk 203.0.113.7', httpStatus: 200 });
        // The error goes on whole: the session log records its stack.
        expect(error).toBe(thrown);
        logOnlineFailure(audio({ code: '-462' }));
        expect(warn.mock.calls[1]).toHaveLength(2);
    });
});

describe('the shared folder knows no platform', () => {
    // One platform's rule stays with the platform: what a platform's own code means is said in its folder.
    it('names no built-in platform and imports nothing from a platform', async () => {
        const ids = listOnlineMusicProviders().map(provider => provider.id);
        expect(ids.length).toBeGreaterThanOrEqual(6);
        const folder = 'src/services/onlineMusic/failure';
        const files = await readdir(folder);
        expect(files.length).toBeGreaterThanOrEqual(2);
        const imports: string[] = [];
        for (const name of files) {
            const source = await readFile(`${folder}/${name}`, 'utf8');
            const named = ids.filter(id => new RegExp(`(?<![A-Za-z])${id}(?![a-z])`, 'i').test(source));
            expect(named, name).toEqual([]);
            expect(source, name).not.toMatch(/网易|酷狗|波点|QQ|Spotify|YouTube/i);
            imports.push(...[...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(match => match[1]));
        }
        expect(imports.length).toBeGreaterThan(0);
        expect(imports.filter(path => /services|onlineMusic\/[a-z]+\//i.test(path))).toEqual([]);
    });
});
