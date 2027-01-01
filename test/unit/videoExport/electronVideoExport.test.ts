// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import type { VideoExportPreset } from '../../../src/types/videoExport';
import {
    buildDefaultVideoExportFileName,
    getAudioElementCaptureStream,
    getMainWindowVideoCaptureStream,
    getSupportedVideoExportFormat,
    getVideoExportRecorderOptions,
    installVideoExportCursorGuard,
    stopMediaStream,
    wait,
    waitForExportViewport,
} from '../../../src/services/electronVideoExport';

// test/unit/videoExport/electronVideoExport.test.ts
// Covers all 9 exported helpers of src/services/electronVideoExport.ts deterministically under jsdom + fake timers.

const makePreset = (width: number, height: number, id = 'preset-test'): VideoExportPreset => ({
    id,
    label: `${width} x ${height}`,
    width,
    height,
    orientation: width >= height ? 'landscape' : 'portrait',
});

const makeSong = (name: string): SongResult => ({
    id: 'song-1',
    name,
    artists: [{ id: 'artist-1', name: 'Artist' }],
    album: { id: 'album-1', name: 'Album' },
    durationMs: 180_000,
});

const setViewportMetrics = (innerWidth: number, innerHeight: number, devicePixelRatio: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: innerWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: innerHeight });
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: devicePixelRatio });
};

describe('electronVideoExport service helpers', () => {
    const originalMediaRecorder = globalThis.MediaRecorder;
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();

        if (originalMediaRecorder === undefined) {
            delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
        } else {
            Object.defineProperty(globalThis, 'MediaRecorder', {
                configurable: true,
                writable: true,
                value: originalMediaRecorder,
            });
        }

        if (originalMediaDevices) {
            Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
        } else {
            delete (navigator as { mediaDevices?: unknown }).mediaDevices;
        }

        if (originalInnerWidth) {
            Object.defineProperty(window, 'innerWidth', originalInnerWidth);
        }
        if (originalInnerHeight) {
            Object.defineProperty(window, 'innerHeight', originalInnerHeight);
        }
        if (originalDpr) {
            Object.defineProperty(window, 'devicePixelRatio', originalDpr);
        }

        document.head.querySelectorAll('style[data-folia-video-export-cursor-guard]').forEach(node => node.remove());
    });

    describe('wait', () => {
        it('resolves after the specified delay under fake timers', async () => {
            let resolved = false;
            const pending = wait(250).then(() => {
                resolved = true;
            });

            await vi.advanceTimersByTimeAsync(249);
            expect(resolved).toBe(false);

            await vi.advanceTimersByTimeAsync(1);
            await pending;
            expect(resolved).toBe(true);
        });
    });

    describe('getVideoExportRecorderOptions', () => {
        const format = {
            mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
            extension: 'mp4' as const,
            displayName: 'MP4 Video',
        };

        it('selects 50 Mbps for presets with pixelCount >= 3_600_000', () => {
            expect(getVideoExportRecorderOptions(makePreset(3840, 2160), format)).toEqual({
                mimeType: format.mimeType,
                audioBitsPerSecond: 320_000,
                videoBitsPerSecond: 50_000_000,
            });
            // Exact threshold boundary: 2000 * 1800 = 3_600_000
            expect(getVideoExportRecorderOptions(makePreset(2000, 1800), format).videoBitsPerSecond).toBe(50_000_000);
        });

        it('selects 28 Mbps for presets with 1_900_000 <= pixelCount < 3_600_000', () => {
            expect(getVideoExportRecorderOptions(makePreset(1920, 1080), format)).toEqual({
                mimeType: format.mimeType,
                audioBitsPerSecond: 320_000,
                videoBitsPerSecond: 28_000_000,
            });
            // Exact lower boundary: 1900 * 1000 = 1_900_000
            expect(getVideoExportRecorderOptions(makePreset(1900, 1000), format).videoBitsPerSecond).toBe(28_000_000);
            // Just below 3_600_000: 1999 * 1800 = 3_598_200
            expect(getVideoExportRecorderOptions(makePreset(1999, 1800), format).videoBitsPerSecond).toBe(28_000_000);
        });

        it('selects 14 Mbps default tier for presets below 1_900_000 pixels', () => {
            expect(getVideoExportRecorderOptions(makePreset(1280, 720), format)).toEqual({
                mimeType: format.mimeType,
                audioBitsPerSecond: 320_000,
                videoBitsPerSecond: 14_000_000,
            });
            // Just below 1_900_000: 1899 * 1000 = 1_899_000
            expect(getVideoExportRecorderOptions(makePreset(1899, 1000), format).videoBitsPerSecond).toBe(14_000_000);
        });
    });

    describe('buildDefaultVideoExportFileName', () => {
        it('formats trimmed song title with preset dimensions and extension', () => {
            expect(
                buildDefaultVideoExportFileName(makeSong('  Moonlight Sonata  '), makePreset(1920, 1080), 'mp4'),
            ).toBe('Moonlight Sonata-1920x1080.mp4');
        });

        it('falls back to folia-export when song name is empty or whitespace-only', () => {
            expect(
                buildDefaultVideoExportFileName(makeSong('   '), makePreset(1280, 720), 'webm'),
            ).toBe('folia-export-1280x720.webm');
            expect(
                buildDefaultVideoExportFileName(makeSong(''), makePreset(1080, 1920), 'mp4'),
            ).toBe('folia-export-1080x1920.mp4');
        });
    });

    describe('getSupportedVideoExportFormat', () => {
        const expectedCandidates = [
            { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4', displayName: 'MP4 Video' },
            { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4', displayName: 'MP4 Video' },
            { mimeType: 'video/mp4', extension: 'mp4', displayName: 'MP4 Video' },
            { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm', displayName: 'WebM Video' },
            { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm', displayName: 'WebM Video' },
            { mimeType: 'video/webm', extension: 'webm', displayName: 'WebM Video' },
        ] as const;

        it.each(expectedCandidates.map((candidate, index) => [index, candidate] as const))(
            'probes candidates in priority order and falls back to candidate #%i (%s)',
            (targetIndex, expected) => {
                const probed: string[] = [];
                Object.defineProperty(globalThis, 'MediaRecorder', {
                    configurable: true,
                    writable: true,
                    value: {
                        isTypeSupported: (mimeType: string) => {
                            probed.push(mimeType);
                            return mimeType === expected.mimeType;
                        },
                    },
                });

                const result = getSupportedVideoExportFormat();

                expect(result).toEqual(expected);
                expect(probed).toEqual(expectedCandidates.slice(0, targetIndex + 1).map(c => c.mimeType));
            },
        );

        it('returns null when no codec candidate is supported', () => {
            const isTypeSupported = vi.fn(() => false);
            Object.defineProperty(globalThis, 'MediaRecorder', {
                configurable: true,
                writable: true,
                value: { isTypeSupported },
            });

            expect(getSupportedVideoExportFormat()).toBeNull();
            expect(isTypeSupported).toHaveBeenCalledTimes(6);
        });
    });

    describe('waitForExportViewport', () => {
        it('returns true immediately when physical size is within ±4px under varying devicePixelRatio', async () => {
            const preset = makePreset(1920, 1080);

            // dpr = 1, exact +4px / -4px boundary
            setViewportMetrics(1924, 1076, 1);
            await expect(waitForExportViewport(preset)).resolves.toBe(true);

            // dpr = 1.5 -> 1280 * 1.5 = 1920, 722 * 1.5 = 1083 (within +3px)
            setViewportMetrics(1280, 722, 1.5);
            await expect(waitForExportViewport(preset)).resolves.toBe(true);

            // dpr = 2 -> 958 * 2 = 1916 (-4px), 542 * 2 = 1084 (+4px)
            setViewportMetrics(958, 542, 2);
            await expect(waitForExportViewport(preset)).resolves.toBe(true);

            // dpr = 0 falls back to 1
            setViewportMetrics(1920, 1080, 0);
            await expect(waitForExportViewport(preset)).resolves.toBe(true);
        });

        it('polls every 50ms until physical viewport reaches ±4px tolerance', async () => {
            const preset = makePreset(1920, 1080);
            // Outside tolerance (+5px on width)
            setViewportMetrics(1925, 1080, 1);

            let settled: boolean | undefined;
            const promise = waitForExportViewport(preset).then(value => {
                settled = value;
                return value;
            });

            await vi.advanceTimersByTimeAsync(100);
            expect(settled).toBeUndefined();

            // Resize completes at dpr = 2 -> 960 * 2 = 1920, 540 * 2 = 1080
            setViewportMetrics(960, 540, 2);
            await vi.advanceTimersByTimeAsync(50);

            await expect(promise).resolves.toBe(true);
        });

        it('times out after 1500ms, logs a warning, and returns false', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const preset = makePreset(1920, 1080);
            setViewportMetrics(800, 600, 1);

            let settled: boolean | undefined;
            const promise = waitForExportViewport(preset).then(value => {
                settled = value;
                return value;
            });

            await vi.advanceTimersByTimeAsync(1450);
            expect(settled).toBeUndefined();

            await vi.advanceTimersByTimeAsync(50);
            await expect(promise).resolves.toBe(false);
            expect(warnSpy).toHaveBeenCalledWith(
                '[VideoExport] viewport 800x600 did not reach 1920x1080 within 1500ms',
            );
        });
    });

    describe('installVideoExportCursorGuard', () => {
        it('injects the cursor-hiding style element into document.head and removes it on cleanup', () => {
            const removeGuard = installVideoExportCursorGuard();

            const injected = document.head.querySelector('style[data-folia-video-export-cursor-guard="true"]');
            expect(injected).not.toBeNull();
            expect(injected?.textContent).toBe('html, body, body * { cursor: none !important; }');

            removeGuard();
            expect(document.head.querySelector('style[data-folia-video-export-cursor-guard="true"]')).toBeNull();
        });
    });

    describe('stopMediaStream', () => {
        it('stops every track in the stream and safely ignores null', () => {
            const stopA = vi.fn();
            const stopB = vi.fn();
            const stream = {
                getTracks: () => [{ stop: stopA }, { stop: stopB }],
            } as unknown as MediaStream;

            stopMediaStream(stream);
            expect(stopA).toHaveBeenCalledTimes(1);
            expect(stopB).toHaveBeenCalledTimes(1);

            expect(() => stopMediaStream(null)).not.toThrow();
        });
    });

    describe('getAudioElementCaptureStream', () => {
        it('returns stream from captureStream when it provides audio tracks', () => {
            const fakeStream = {
                getAudioTracks: () => [{ kind: 'audio' }],
            } as unknown as MediaStream;
            const audio = document.createElement('audio') as HTMLAudioElement & {
                captureStream?: () => MediaStream;
            };
            audio.captureStream = vi.fn(() => fakeStream);

            expect(getAudioElementCaptureStream(audio)).toBe(fakeStream);
            expect(audio.captureStream).toHaveBeenCalledTimes(1);
        });

        it('falls back to mozCaptureStream when captureStream is unavailable', () => {
            const fakeStream = {
                getAudioTracks: () => [{ kind: 'audio' }],
            } as unknown as MediaStream;
            const audio = document.createElement('audio') as HTMLAudioElement & {
                captureStream?: () => MediaStream;
                mozCaptureStream?: () => MediaStream;
            };
            delete audio.captureStream;
            audio.mozCaptureStream = vi.fn(() => fakeStream);

            expect(getAudioElementCaptureStream(audio)).toBe(fakeStream);
            expect(audio.mozCaptureStream).toHaveBeenCalledTimes(1);
        });

        it('throws when neither capture API exists or the stream has no audio tracks', () => {
            const audioWithoutApi = document.createElement('audio');
            expect(() => getAudioElementCaptureStream(audioWithoutApi)).toThrow(
                'Current audio element cannot provide a recording track.',
            );

            const emptyStream = {
                getAudioTracks: () => [],
            } as unknown as MediaStream;
            const audioWithEmptyStream = document.createElement('audio') as HTMLAudioElement & {
                captureStream?: () => MediaStream;
            };
            audioWithEmptyStream.captureStream = () => emptyStream;
            expect(() => getAudioElementCaptureStream(audioWithEmptyStream)).toThrow(
                'Current audio element cannot provide a recording track.',
            );
        });
    });

    describe('getMainWindowVideoCaptureStream', () => {
        it('throws when navigator.mediaDevices.getDisplayMedia is unavailable', async () => {
            Object.defineProperty(navigator, 'mediaDevices', {
                configurable: true,
                writable: true,
                value: undefined,
            });

            await expect(getMainWindowVideoCaptureStream(makePreset(1920, 1080))).rejects.toThrow(
                'Display capture is not available in this window.',
            );
        });

        it('requests display capture capped at preset + 16px at 60fps and logs track settings', async () => {
            const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
            setViewportMetrics(1920, 1080, 1.5);
            const fakeStream = {
                getVideoTracks: () => [{
                    getSettings: () => ({ width: 1922, height: 1082, frameRate: 60 }),
                }],
            } as unknown as MediaStream;
            const getDisplayMedia = vi.fn(async () => fakeStream);

            Object.defineProperty(navigator, 'mediaDevices', {
                configurable: true,
                writable: true,
                value: { getDisplayMedia },
            });

            const preset = makePreset(1920, 1080);
            const result = await getMainWindowVideoCaptureStream(preset);

            expect(result).toBe(fakeStream);
            expect(getDisplayMedia).toHaveBeenCalledWith({
                audio: false,
                video: {
                    frameRate: { ideal: 60, max: 60 },
                    width: { max: 1920 + 16 },
                    height: { max: 1080 + 16 },
                },
            });
            expect(logSpy).toHaveBeenCalledWith(
                '[VideoExport] self capture -> 1922x1082@60 (preset=1920x1080, dpr=1.5)',
            );
        });
    });
});
