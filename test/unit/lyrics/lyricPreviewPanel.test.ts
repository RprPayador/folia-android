// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricData, SongResult } from '@/types';
import type { LyricMatchSource } from '@/utils/lyrics/matchResult';

const mocks = vi.hoisted(() => ({
    fetchLyricsForMatchSource: vi.fn<(source: LyricMatchSource, song: SongResult) => Promise<{ lyrics: LyricData | null; isPureMusic?: boolean } | null>>(),
}));

vi.mock('@/utils/lyrics/lyricMatchSources', () => ({
    fetchLyricsForMatchSource: mocks.fetchLyricsForMatchSource,
}));

vi.mock('@/components/shared/LoadingBars', () => ({
    LoadingBars: () => React.createElement('div', { 'data-testid': 'loading-bars' }),
}));

vi.mock('framer-motion', () => {
    const stripMotionProps = (props: Record<string, unknown>) => {
        const rest: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(props)) {
            if (key === 'initial' || key === 'animate' || key === 'exit' || key === 'transition' || key === 'mode') continue;
            rest[key] = value;
        }
        return rest;
    };
    return {
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            div: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('div', stripMotionProps(props), children),
            p: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('p', stripMotionProps(props), children),
        },
    };
});

import i18n from '@/i18n/config';
import { LyricPreviewPanel } from '@/components/modal/lyric-match/LyricPreviewPanel';

// test/unit/lyrics/lyricPreviewPanel.test.ts
// 验证歌词匹配预览面板的空选占位、切歌/切源同步清空、异步竞态取消、纯音乐与错误重试、
// 右上角特征标签与副行回退，以及基于全局播放时间的逐字/单行渐变进度与水平居中滚动计算。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason: Error) => void;
}

const createDeferred = <T,>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

interface MockCurrentTimeSignal {
    get: () => number;
    on: (event: string, cb: (latest: number) => void) => () => void;
    emit: (value: number) => void;
    unsubscribe: ReturnType<typeof vi.fn>;
}

const createMockCurrentTime = (initial = 0): MockCurrentTimeSignal => {
    let value = initial;
    const listeners = new Set<(latest: number) => void>();
    const unsubscribe = vi.fn();
    return {
        get: () => value,
        on: (_event, cb) => {
            listeners.add(cb);
            return () => {
                unsubscribe();
                listeners.delete(cb);
            };
        },
        emit: (next) => {
            value = next;
            listeners.forEach(cb => cb(next));
        },
        unsubscribe,
    };
};

const songA = { id: 'song-a', name: 'Song A', source: 'netease' } as unknown as SongResult;
const songB = { id: 'song-b', name: 'Song B', source: 'netease' } as unknown as SongResult;

describe('LyricPreviewPanel', () => {
    let container: HTMLDivElement;
    let root: Root;
    let rafCallbacks: FrameRequestCallback[];

    const flushRaf = () => {
        const queued = rafCallbacks.splice(0, rafCallbacks.length);
        act(() => {
            queued.forEach(cb => cb(0));
        });
    };

    const flushMicrotasks = async () => {
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
    };

    const setGlobalTime = (signal: MockCurrentTimeSignal | undefined) => {
        (window as { __folia_current_time?: MockCurrentTimeSignal }).__folia_current_time = signal;
    };

    beforeEach(() => {
        mocks.fetchLyricsForMatchSource.mockReset();
        rafCallbacks = [];
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        });
        setGlobalTime(undefined);

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        setGlobalTime(undefined);
        vi.restoreAllMocks();
    });

    it('renders empty selection placeholder and synchronously clears old lyrics into loading state when track or source changes', async () => {
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: null,
                source: 'netease',
                isDaylight: false,
            }));
        });
        expect(container.textContent).toContain(i18n.t('localMusic.noSelection'));
        expect(mocks.fetchLyricsForMatchSource).not.toHaveBeenCalled();

        // Load lyrics for songA
        const timeSignal = createMockCurrentTime(1);
        setGlobalTime(timeSignal);
        const loadedLyrics: LyricData = {
            lines: [{ startTime: 0, endTime: 5, fullText: 'First Track Line', words: [] }],
        };
        mocks.fetchLyricsForMatchSource.mockResolvedValueOnce({ lyrics: loadedLyrics });

        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songA,
                source: 'netease',
                isDaylight: false,
            }));
        });
        await flushMicrotasks();
        expect(container.textContent).toContain('First Track Line');

        // Switching selectedResult synchronously clears old lyrics and enters loading
        const pendingB = createDeferred<{ lyrics: LyricData | null } | null>();
        mocks.fetchLyricsForMatchSource.mockReturnValueOnce(pendingB.promise);
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songB,
                source: 'netease',
                isDaylight: false,
            }));
        });
        expect(container.textContent).toContain(i18n.t('localMusic.loadingLyrics'));
        expect(container.textContent).not.toContain('First Track Line');

        // Switching source also re-enters loading
        const pendingQq = createDeferred<{ lyrics: LyricData | null } | null>();
        mocks.fetchLyricsForMatchSource.mockReturnValueOnce(pendingQq.promise);
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songB,
                source: 'qq',
                isDaylight: false,
            }));
        });
        expect(container.textContent).toContain(i18n.t('localMusic.loadingLyrics'));
        expect(mocks.fetchLyricsForMatchSource).toHaveBeenLastCalledWith('qq', songB);
    });

    it('ignores stale responses via isCancelled when switching tracks before an earlier request settles', async () => {
        const timeSignal = createMockCurrentTime(1);
        setGlobalTime(timeSignal);

        const reqA = createDeferred<{ lyrics: LyricData | null } | null>();
        const reqB = createDeferred<{ lyrics: LyricData | null } | null>();
        mocks.fetchLyricsForMatchSource
            .mockReturnValueOnce(reqA.promise)
            .mockReturnValueOnce(reqB.promise);

        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songA,
                source: 'netease',
                isDaylight: false,
            }));
        });

        // Switch to songB before reqA resolves
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songB,
                source: 'netease',
                isDaylight: false,
            }));
        });

        // Resolve songB first
        reqB.resolve({
            lyrics: { lines: [{ startTime: 0, endTime: 10, fullText: 'Fresh Song B Lyrics', words: [] }] },
        });
        await flushMicrotasks();
        expect(container.textContent).toContain('Fresh Song B Lyrics');

        // Now resolve stale songA -> must be ignored
        reqA.resolve({
            lyrics: { lines: [{ startTime: 0, endTime: 10, fullText: 'Stale Song A Lyrics', words: [] }] },
        });
        await flushMicrotasks();
        expect(container.textContent).toContain('Fresh Song B Lyrics');
        expect(container.textContent).not.toContain('Stale Song A Lyrics');
    });

    it('renders pure music placeholder, no-lyrics / exception errors, and retries fetch on reload click', async () => {
        const timeSignal = createMockCurrentTime(1);
        setGlobalTime(timeSignal);

        // Pure music
        mocks.fetchLyricsForMatchSource.mockResolvedValueOnce({ lyrics: null, isPureMusic: true });
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songA,
                source: 'netease',
                isDaylight: false,
            }));
        });
        await flushMicrotasks();
        expect(container.textContent).toContain(i18n.t('status.bestLyricsPureMusic'));

        // No lyrics available -> error + retry button
        mocks.fetchLyricsForMatchSource.mockResolvedValueOnce(null);
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songB,
                source: 'netease',
                isDaylight: false,
            }));
        });
        await flushMicrotasks();
        expect(container.textContent).toContain(i18n.t('localMusic.noLyricsAvailable'));

        // Clicking reload triggers a new fetch; simulate rejection -> matchFailed
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mocks.fetchLyricsForMatchSource.mockRejectedValueOnce(new Error('upstream timeout'));
        const reloadBtn = Array.from(container.querySelectorAll('button'))
            .find(btn => btn.textContent === i18n.t('localMusic.reload'));
        if (!reloadBtn) throw new Error('expected reload button');
        act(() => {
            reloadBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        await flushMicrotasks();
        expect(container.textContent).toContain(i18n.t('localMusic.matchFailed'));
        expect(mocks.fetchLyricsForMatchSource).toHaveBeenCalledTimes(3);

        // Retry again -> succeeds
        mocks.fetchLyricsForMatchSource.mockResolvedValueOnce({
            lyrics: { lines: [{ startTime: 0, endTime: 10, fullText: 'Recovered Lyric', words: [] }] },
        });
        const retryBtn = Array.from(container.querySelectorAll('button'))
            .find(btn => btn.textContent === i18n.t('localMusic.reload'));
        if (!retryBtn) throw new Error('expected retry button');
        act(() => {
            retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        await flushMicrotasks();
        expect(container.textContent).toContain('Recovered Lyric');
    });

    it('displays feature badges and switches sub-line between current translation and next line fallback', async () => {
        const timeSignal = createMockCurrentTime(2);
        setGlobalTime(timeSignal);

        const richLyrics: LyricData = {
            isWordByWord: true,
            lines: [
                {
                    startTime: 0,
                    endTime: 5,
                    fullText: 'Line One Original',
                    translation: 'Line One Translation',
                    romanization: 'Line One Romaji',
                    words: [
                        { startTime: 0, endTime: 2.5, text: 'Line' },
                        { startTime: 2.5, endTime: 5, text: 'One' },
                    ],
                },
                {
                    startTime: 5,
                    endTime: 10,
                    fullText: 'Line Two Original',
                    words: [],
                },
                {
                    startTime: 10,
                    endTime: 15,
                    fullText: 'Line Three Original',
                    words: [],
                },
            ],
        };

        mocks.fetchLyricsForMatchSource.mockResolvedValueOnce({ lyrics: richLyrics });
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songA,
                source: 'netease',
                isDaylight: false,
            }));
        });
        await flushMicrotasks();

        // Top-right badges
        expect(container.textContent).toContain(i18n.t('localMusic.wordByWord'));
        expect(container.textContent).toContain(i18n.t('localMusic.hasTranslation'));
        expect(container.textContent).toContain(i18n.t('localMusic.hasRomanization'));

        // Line 1 has translation -> sub-line shows translation
        expect(container.textContent).toContain('Line One Translation');

        // Advance into Line 2 (no translation) -> sub-line falls back to Line 3 fullText
        act(() => {
            timeSignal.emit(6);
        });
        expect(container.textContent).toContain('Line Two Original');
        expect(container.textContent).toContain('Line Three Original');
    });

    it('updates word-by-word and single-line gradient progress, centers scrollLeft on overflow, and unsubscribes on unmount', async () => {
        const timeSignal = createMockCurrentTime(0);
        setGlobalTime(timeSignal);

        const lyrics: LyricData = {
            isWordByWord: true,
            lines: [
                {
                    startTime: 0,
                    endTime: 10,
                    fullText: 'Hello World',
                    words: [
                        { startTime: 0, endTime: 4, text: 'Hello' },
                        { startTime: 4, endTime: 10, text: 'World' },
                    ],
                },
                {
                    startTime: 10,
                    endTime: 20,
                    fullText: 'Single Line Overflow',
                    words: [],
                },
            ],
        };

        mocks.fetchLyricsForMatchSource.mockResolvedValueOnce({ lyrics });
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songA,
                source: 'netease',
                isDaylight: false,
            }));
        });
        await flushMicrotasks();

        const wordNodes = Array.from(container.querySelectorAll<HTMLSpanElement>('span[data-start]'));
        expect(wordNodes).toHaveLength(2);
        const scrollHost = wordNodes[0]?.parentElement as HTMLDivElement | null;
        if (!scrollHost) throw new Error('expected scroll container');

        // Configure overflowing dimensions: clientWidth=100, scrollWidth=300 => maxScroll=200
        Object.defineProperty(scrollHost, 'clientWidth', { value: 100, configurable: true });
        Object.defineProperty(scrollHost, 'scrollWidth', { value: 300, configurable: true });
        Object.defineProperty(wordNodes[0], 'offsetLeft', { value: 10, configurable: true });
        Object.defineProperty(wordNodes[0], 'offsetWidth', { value: 60, configurable: true });
        Object.defineProperty(wordNodes[1], 'offsetLeft', { value: 160, configurable: true });
        Object.defineProperty(wordNodes[1], 'offsetWidth', { value: 80, configurable: true });

        // Re-render with same props to repopulate inline wordRefs after initial currentLine effect, then measure on resize
        act(() => {
            root.render(React.createElement(LyricPreviewPanel, {
                selectedResult: songA,
                source: 'netease',
                isDaylight: false,
            }));
        });
        flushRaf();
        act(() => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(scrollHost.style.textAlign).toBe('left');

        // Advance time to 7s -> word 0 is 100%, word 1 (4..10) is 50%, center = 160 + 40 = 200 => scrollLeft = 200 - 50 = 150
        act(() => {
            timeSignal.emit(7);
        });
        expect(wordNodes[0].style.backgroundImage).toContain('100%');
        expect(wordNodes[1].style.backgroundImage).toContain('50%');
        expect(scrollHost.scrollLeft).toBe(150);

        // Advance into single-line lyric (10..20) at 15s -> 50% gradient & scrollLeft = 0.5 * maxScroll
        act(() => {
            timeSignal.emit(15);
        });
        const singleSpan = container.querySelector<HTMLSpanElement>('span[data-start="10"]');
        if (!singleSpan) throw new Error('expected single-line span');
        const singleHost = singleSpan.parentElement as HTMLDivElement | null;
        if (!singleHost) throw new Error('expected single-line scroll host');
        Object.defineProperty(singleHost, 'clientWidth', { value: 100, configurable: true });
        Object.defineProperty(singleHost, 'scrollWidth', { value: 300, configurable: true });

        flushRaf();
        expect(singleSpan.style.backgroundImage).toContain('50%');
        expect(singleHost.scrollLeft).toBe(100);

        // Unmount unsubscribes from __folia_current_time
        act(() => {
            root.unmount();
        });
        expect(timeSignal.unsubscribe).toHaveBeenCalledTimes(1);
    });
});
