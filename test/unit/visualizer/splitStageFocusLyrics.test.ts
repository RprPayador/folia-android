// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SplitStageFocusLyrics, {
    FOCUS_ANCHOR_VERTICAL_RATIO,
    FOCUS_RAIL_IDLE_RESET_MS,
    FREE_BROWSE_OPACITY_FLOOR,
    LONG_INTERLUDE_THRESHOLD_SECONDS,
    computeFocusTrackOffset,
    resolveFocusLineOpacity,
    shouldInsertSpaceAfterWord,
    shouldShowSplitStageIntroPreview,
    type SplitStageFocusLyricsProps,
} from '../../../src/components/visualizer/classic/SplitStageFocusLyrics';
import type { Line, Theme } from '../../../src/types';

// Unit tests for the refactored full-song continuous SplitStageFocusLyrics rail.

vi.mock('react-i18next', async importOriginal => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, fallback?: string) => (typeof fallback === 'string' ? fallback : key),
        }),
    };
});

const TEST_THEME: Theme = {
    name: 'Split Rail Test Theme',
    backgroundColor: '#12151f',
    primaryColor: '#f8fafc',
    accentColor: '#93c5fd',
    secondaryColor: '#cbd5e1',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const makeLines = (count: number): Line[] =>
    Array.from({ length: count }, (_, idx) => ({
        id: `line-${idx}`,
        startTime: 10 + idx * 5,
        endTime: 14 + idx * 5,
        fullText: `Lyric line number ${idx + 1}`,
        translation: `第 ${idx + 1} 句歌词翻译`,
        words: [
            { text: 'Lyric', startTime: 10 + idx * 5, endTime: 11 + idx * 5 },
            { text: 'line', startTime: 11 + idx * 5, endTime: 12 + idx * 5 },
            { text: `number`, startTime: 12 + idx * 5, endTime: 13 + idx * 5 },
            { text: `${idx + 1}`, startTime: 13 + idx * 5, endTime: 14 + idx * 5 },
        ],
    }));

const mockLineGeometry = (stageEl: HTMLElement, lineHeight = 80, gap = 20, stageHeight = 800) => {
    Object.defineProperty(stageEl, 'clientHeight', { configurable: true, value: stageHeight });
    const items = Array.from(stageEl.querySelectorAll<HTMLElement>('[role="listitem"]'));
    items.forEach((item, index) => {
        Object.defineProperty(item, 'offsetTop', { configurable: true, value: index * (lineHeight + gap) });
        Object.defineProperty(item, 'offsetHeight', { configurable: true, value: lineHeight });
    });
};

describe('SplitStageFocusLyrics pure helpers', () => {
    it('resolves layered opacity ladder for active, upcoming, passed, and free-browsing states', () => {
        expect(resolveFocusLineOpacity(0)).toBe(1);
        expect(resolveFocusLineOpacity(1)).toBeCloseTo(0.58, 2);
        expect(resolveFocusLineOpacity(2)).toBeCloseTo(0.40, 2);
        expect(resolveFocusLineOpacity(3)).toBeCloseTo(0.26, 2);
        expect(resolveFocusLineOpacity(8)).toBeCloseTo(0.26, 2);
        expect(resolveFocusLineOpacity(-1)).toBeCloseTo(0.42, 2);
        expect(resolveFocusLineOpacity(-2)).toBeCloseTo(0.24, 2);
        expect(resolveFocusLineOpacity(-6)).toBeCloseTo(0.24, 2);

        // Free-browsing mode raises non-active readability floor to ~0.62.
        expect(resolveFocusLineOpacity(0, true)).toBe(1);
        expect(resolveFocusLineOpacity(1, true)).toBeCloseTo(FREE_BROWSE_OPACITY_FLOOR, 2);
        expect(resolveFocusLineOpacity(4, true)).toBeCloseTo(FREE_BROWSE_OPACITY_FLOOR, 2);
        expect(resolveFocusLineOpacity(-3, true)).toBeCloseTo(FREE_BROWSE_OPACITY_FLOOR, 2);
    });

    it('computes focus track translateY aligning line center to vertical focus ratio', () => {
        // stageHeight=1000, focusY=440, lineTop=500, lineHeight=80 -> center=540 -> offset=-100
        expect(computeFocusTrackOffset(1000, 500, 80, FOCUS_ANCHOR_VERTICAL_RATIO)).toBe(-100);
        expect(computeFocusTrackOffset(0, 500, 80)).toBe(0);
    });

    it('distinguishes opening intro and long interludes (>= 4s) from short inter-line gaps (< 4s)', () => {
        expect(LONG_INTERLUDE_THRESHOLD_SECONDS).toBe(4);
        // Opening intro: no active line, no recent completed line, intro previews present -> show intro preview.
        expect(shouldShowSplitStageIntroPreview({
            hasActiveLine: false,
            hasRecentCompletedLine: false,
            introPreviewCount: 3,
            introCountdownSeconds: 2.0,
        })).toBe(true);

        // Short inter-line gap (< 4s) after singing a line -> stay in continuous track (do not flash intro preview).
        expect(shouldShowSplitStageIntroPreview({
            hasActiveLine: false,
            hasRecentCompletedLine: true,
            introPreviewCount: 3,
            introCountdownSeconds: 1.8,
        })).toBe(false);

        // Long interlude (>= 4s) after singing a line -> show intro preview with breathing dots.
        expect(shouldShowSplitStageIntroPreview({
            hasActiveLine: false,
            hasRecentCompletedLine: true,
            introPreviewCount: 3,
            introCountdownSeconds: 4.5,
        })).toBe(true);

        // Active line present -> never show intro preview.
        expect(shouldShowSplitStageIntroPreview({
            hasActiveLine: true,
            hasRecentCompletedLine: false,
            introPreviewCount: 3,
            introCountdownSeconds: 10,
        })).toBe(false);
    });

    it('inserts spaces after English words and trailing punctuation without harming CJK or contractions', () => {
        // Standard English words and trailing punctuation
        expect(shouldInsertSpaceAfterWord('Hello,', 'world!')).toBe(true);
        expect(shouldInsertSpaceAfterWord('Wait...', 'really?')).toBe(true);
        expect(shouldInsertSpaceAfterWord('Yes!', 'I')).toBe(true);
        expect(shouldInsertSpaceAfterWord('why?', 'Because')).toBe(true);
        expect(shouldInsertSpaceAfterWord('"Hello,"', 'she')).toBe(true);
        expect(shouldInsertSpaceAfterWord('(oh)', 'yeah')).toBe(true);
        expect(shouldInsertSpaceAfterWord('rockin\'', 'all')).toBe(true);

        // Attached punctuation / contractions / existing spaces / opening brackets
        expect(shouldInsertSpaceAfterWord('Hello', ',')).toBe(false);
        expect(shouldInsertSpaceAfterWord('don', '\'t')).toBe(false);
        expect(shouldInsertSpaceAfterWord('(', 'yeah')).toBe(false);
        expect(shouldInsertSpaceAfterWord('"', 'hello')).toBe(false);
        expect(shouldInsertSpaceAfterWord('Hello ', 'world')).toBe(false);
        expect(shouldInsertSpaceAfterWord('Hello', ' world')).toBe(false);
        expect(shouldInsertSpaceAfterWord('last', undefined)).toBe(false);

        // CJK characters and CJK punctuation must not receive extra spaces
        expect(shouldInsertSpaceAfterWord('你', '好')).toBe(false);
        expect(shouldInsertSpaceAfterWord('好', '，')).toBe(false);
        expect(shouldInsertSpaceAfterWord('，', '世')).toBe(false);
        expect(shouldInsertSpaceAfterWord('君', 'の')).toBe(false);
        expect(shouldInsertSpaceAfterWord('안', '녕')).toBe(false);
    });
});

describe('SplitStageFocusLyrics continuous rail interactions', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.useRealTimers();
    });

    const renderComponent = (overrides: Partial<SplitStageFocusLyricsProps> = {}) => {
        const lines = overrides.lines ?? makeLines(14);
        const props: SplitStageFocusLyricsProps = {
            currentTime: motionValue(26),
            lines,
            activeLine: lines[3] ?? null,
            recentCompletedLine: null,
            introPreviewLines: [],
            introCountdownSeconds: null,
            theme: TEST_THEME,
            upcomingFontSize: '1.35rem',
            translationFontSize: '1.25rem',
            ...overrides,
        };
        act(() => {
            root.render(React.createElement(SplitStageFocusLyrics, props));
        });
        return props;
    };

    it('renders full readableLines without 7-line slicing and aligns active line via translate3d', () => {
        const lines = makeLines(14);
        renderComponent({ lines, activeLine: lines[5] });

        const stage = container.querySelector<HTMLElement>('[data-testid="split-stage-focus-lyrics"]');
        const track = container.querySelector<HTMLElement>('[data-testid="split-stage-lyrics-track"]');
        const buttons = container.querySelectorAll<HTMLButtonElement>('button[data-split-lyric-line="true"]');

        expect(stage).not.toBeNull();
        expect(stage?.className).not.toContain('pointer-events-none');
        expect(stage?.style.touchAction).toBe('none');
        expect(buttons.length).toBe(14);
        expect(track?.style.transform).toContain('translate3d(0,');

        // Mock layout geometry and trigger resize to confirm auto-alignment updates translate3d.
        mockLineGeometry(stage as HTMLElement, 80, 20, 800);
        act(() => {
            window.dispatchEvent(new Event('resize'));
        });

        // Line 5: offsetTop=500, height=80 -> center=540; focusY=800*0.44=352 -> translateY=-188px
        expect(track?.style.transform).toBe('translate3d(0, -188px, 0)');
    });

    it('supports wheel and touch free-browsing with readability boost, 2500ms idle snap-back, and immediate exit on seek or song change', () => {
        const lines = makeLines(14);
        const onSeek = vi.fn();
        renderComponent({ lines, activeLine: lines[5], onLyricLineSeek: onSeek });

        const stage = container.querySelector<HTMLElement>('[data-testid="split-stage-focus-lyrics"]') as HTMLElement;
        const track = container.querySelector<HTMLElement>('[data-testid="split-stage-lyrics-track"]') as HTMLElement;
        mockLineGeometry(stage, 80, 20, 800);
        act(() => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(track.style.transform).toBe('translate3d(0, -188px, 0)');
        expect(stage.getAttribute('data-free-browsing')).toBe('false');

        // Wheel scroll enters free-browsing mode and moves track
        act(() => {
            stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 160, bubbles: true, cancelable: true }));
        });
        expect(stage.getAttribute('data-free-browsing')).toBe('true');
        expect(track.style.transform).toBe('translate3d(0, -348px, 0)');

        // Non-active distant line gets readability floor boost (~0.62) in free-browsing mode
        const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-split-lyric-line="true"]'));
        expect(Number.parseFloat(buttons[12].style.opacity)).toBeCloseTo(FREE_BROWSE_OPACITY_FLOOR, 2);

        // Before 2500ms, still browsing
        act(() => {
            vi.advanceTimersByTime(FOCUS_RAIL_IDLE_RESET_MS - 100);
        });
        expect(stage.getAttribute('data-free-browsing')).toBe('true');

        // At 2500ms, snaps back to active line automatically
        act(() => {
            vi.advanceTimersByTime(100);
        });
        expect(stage.getAttribute('data-free-browsing')).toBe('false');
        expect(track.style.transform).toBe('translate3d(0, -188px, 0)');

        // Touch drag enters free-browsing and disables transition while dragging
        const makeTouchEvent = (type: string, clientY?: number) => {
            const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
            Object.defineProperty(ev, 'touches', {
                value: typeof clientY === 'number' ? [{ clientY }] : [],
            });
            return ev;
        };

        act(() => {
            stage.dispatchEvent(makeTouchEvent('touchstart', 400));
            stage.dispatchEvent(makeTouchEvent('touchmove', 280));
        });
        expect(stage.getAttribute('data-free-browsing')).toBe('true');
        expect(track.className).toContain('split-stage-lyrics-track--dragging');
        expect(track.style.transform).toBe('translate3d(0, -308px, 0)');

        act(() => {
            stage.dispatchEvent(makeTouchEvent('touchend'));
        });
        expect(track.className).not.toContain('split-stage-lyrics-track--dragging');

        // Reset suppressNextClick by clicking a distant line after a new tap/wheel
        act(() => {
            stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true }));
        });
        expect(stage.getAttribute('data-free-browsing')).toBe('true');

        // Clicking a distant line triggers seek and immediately exits free-browsing
        act(() => {
            stage.dispatchEvent(makeTouchEvent('touchstart', 300));
            stage.dispatchEvent(makeTouchEvent('touchend'));
            buttons[10].click();
        });
        expect(onSeek).toHaveBeenCalledWith(lines[10].startTime);
        expect(stage.getAttribute('data-free-browsing')).toBe('false');

        // Song change (new lines array) immediately exits free-browsing
        act(() => {
            stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
        });
        expect(stage.getAttribute('data-free-browsing')).toBe('true');

        const nextSongLines = makeLines(8);
        renderComponent({ lines: nextSongLines, activeLine: nextSongLines[0] });
        expect(stage.getAttribute('data-free-browsing')).toBe('false');
    });

    it('keeps continuous track during short inter-line gap (< 4s) and shows intro preview on opening intro or long interlude (>= 4s)', () => {
        const lines = makeLines(6);

        // Short inter-line gap: activeLine is null, recentCompletedLine is lines[1], introCountdownSeconds is 1.5s
        renderComponent({
            lines,
            activeLine: null,
            recentCompletedLine: lines[1],
            introPreviewLines: lines.slice(2, 5),
            introCountdownSeconds: 1.5,
        });
        expect(container.querySelector('[data-testid="split-stage-lyrics-track"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="split-stage-intro-preview"]')).toBeNull();

        // Long interlude: activeLine is null, recentCompletedLine is lines[1], introCountdownSeconds is 5.2s
        renderComponent({
            lines,
            activeLine: null,
            recentCompletedLine: lines[1],
            introPreviewLines: lines.slice(2, 5),
            introCountdownSeconds: 5.2,
        });
        const introPreview = container.querySelector<HTMLElement>('[data-testid="split-stage-intro-preview"]');
        expect(introPreview).not.toBeNull();
        expect(container.querySelector('[data-testid="split-stage-intro-countdown"]')).not.toBeNull();
        // Unified vertical baseline (no -6vh jump)
        expect(introPreview?.style.transform).not.toContain('-6vh');
    });

    it('renders timed English punctuation words with proper spaces and CJK words without extra spaces', () => {
        const englishLine: Line = {
            id: 'en-punct',
            startTime: 10,
            endTime: 16,
            fullText: 'Hello, world! "Wait..." she asked?',
            words: [
                { text: 'Hello,', startTime: 10, endTime: 11 },
                { text: 'world!', startTime: 11, endTime: 12 },
                { text: '"Wait..."', startTime: 12, endTime: 13.5 },
                { text: 'she', startTime: 13.5, endTime: 14.5 },
                { text: 'asked?', startTime: 14.5, endTime: 16 },
            ],
        };
        renderComponent({ lines: [englishLine], activeLine: englishLine, currentTime: motionValue(12.5) });
        const activeBtn = container.querySelector('[data-lyric-state="active"]');
        expect(activeBtn?.textContent).toBe('Hello, world! "Wait..." she asked?');

        const cjkLine: Line = {
            id: 'cjk-line',
            startTime: 20,
            endTime: 25,
            fullText: '你好，世界！',
            words: [
                { text: '你', startTime: 20, endTime: 21 },
                { text: '好', startTime: 21, endTime: 22 },
                { text: '，', startTime: 22, endTime: 22.5 },
                { text: '世', startTime: 22.5, endTime: 23.5 },
                { text: '界', startTime: 23.5, endTime: 24.5 },
                { text: '！', startTime: 24.5, endTime: 25 },
            ],
        };
        renderComponent({ lines: [cjkLine], activeLine: cjkLine, currentTime: motionValue(22) });
        const cjkActiveBtn = container.querySelector('[data-lyric-state="active"]');
        expect(cjkActiveBtn?.textContent).toBe('你好，世界！');
    });

    it('applies 15%-85% mask fade and reduced-motion transitions in SplitStageFocusLyrics.css', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/visualizer/classic/SplitStageFocusLyrics.css'), 'utf8');
        expect(css).toContain('linear-gradient(to bottom, transparent 0%, #000 15%, #000 85%, transparent 100%)');
        expect(css).toContain('.split-stage-lyrics-track');
        expect(css).toContain('.split-stage-lyrics-track--dragging');
        expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.split-stage-lyrics-track[\s\S]*?transition:\s*none/);
    });
});
