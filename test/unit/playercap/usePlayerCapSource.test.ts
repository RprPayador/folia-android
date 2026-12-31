// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayerCapSource, type PlayerCapSource, type UsePlayerCapSourceOptions } from '../../../src/hooks/usePlayerCapSource';
import type { PlayerCapAllLyricsData, PlayerCapEvent, PlayerCapServiceStatusData } from '../../../src/types/playerCap';

// test/unit/playercap/usePlayerCapSource.test.ts
// 覆盖 usePlayerCapSource 的 enabled 生命周期、host/player 热切换不重建、players 浅比较引用稳定、sticky/timeBasis 歌词缓存重映射与 getCurrentTimeSec 引用稳定性。

const flushMicrotasks = async () => {
    for (let i = 0; i < 8; i += 1) {
        await Promise.resolve();
    }
};

class FakeWebSocket {
    static instances: FakeWebSocket[] = [];

    readonly url: string;
    onopen: ((ev: Event) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    onclose: ((ev: Event) => void) | null = null;
    closeCount = 0;

    constructor(url: string) {
        this.url = url;
        FakeWebSocket.instances.push(this);
    }

    close(): void {
        this.closeCount += 1;
    }

    emitOpen(): void {
        this.onopen?.(new Event('open'));
    }

    emitEvent(event: PlayerCapEvent): void {
        this.onmessage?.({ data: JSON.stringify(event) });
    }

    emitClose(): void {
        this.onclose?.(new Event('close'));
    }

    static reset(): void {
        FakeWebSocket.instances = [];
    }
}

const makeJsonResponse = (data: PlayerCapServiceStatusData): Response => ({
    ok: true,
    json: async () => ({ code: 0, msg: 'ok', data }),
}) as unknown as Response;

const sampleAllLyrics: PlayerCapAllLyricsData = {
    title: 'Test Track',
    duration: 200,
    position: 10,
    progress: 0.05,
    count: 2,
    lyrics: [
        { index: 0, timestamp: 12.5, play_time: 12.0, text: 'Line 1', sub_text: '', text_detailed: {} },
        { index: 1, timestamp: 18.5, play_time: 18.0, text: 'Line 2', sub_text: '', text_detailed: {} },
    ],
    lyrics_detailed: [],
};

describe('usePlayerCapSource', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: PlayerCapSource;
    let observedStatuses: string[];

    const Harness: React.FC<UsePlayerCapSourceOptions> = (props) => {
        const result = usePlayerCapSource(props);
        latest = result;
        if (observedStatuses[observedStatuses.length - 1] !== result.state.connectionStatus) {
            observedStatuses.push(result.state.connectionStatus);
        }
        return null;
    };

    const renderHarness = (props: UsePlayerCapSourceOptions) => {
        act(() => {
            root.render(React.createElement(Harness, props));
        });
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-29T10:00:00.000Z'));
        FakeWebSocket.reset();
        vi.stubGlobal('WebSocket', FakeWebSocket);
        observedStatuses = [];
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        FakeWebSocket.reset();
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('manages enabled lifecycle: stays idle when disabled, connects when enabled, and destroys on disable/unmount', async () => {
        const fetchMock = vi.fn(async () => makeJsonResponse({ player_support: ['wesing'] }));
        vi.stubGlobal('fetch', fetchMock);

        renderHarness({ enabled: false, host: 'localhost:8765', player: '', timeBasis: 'play_time' });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(0);
        expect(latest.state.connectionStatus).toBe('idle');

        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'play_time' });
        await act(async () => {
            await flushMicrotasks();
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(FakeWebSocket.instances).toHaveLength(1);
        act(() => {
            FakeWebSocket.instances[0].emitOpen();
        });
        expect(latest.state.connectionStatus).toBe('connected');

        // Disabling destroys the provider and transitions back to idle.
        renderHarness({ enabled: false, host: 'localhost:8765', player: '', timeBasis: 'play_time' });
        expect(FakeWebSocket.instances[0].closeCount).toBe(1);
        expect(latest.state.connectionStatus).toBe('idle');

        // No reconnect after timers advance.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5000);
        });
        expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('applies host and player changes incrementally without destroying and recreating the provider', async () => {
        const fetchMock = vi.fn(async () => makeJsonResponse({ player_support: ['wesing', 'cloudmusic'] }));
        vi.stubGlobal('fetch', fetchMock);

        renderHarness({ enabled: true, host: '127.0.0.1:8765', player: '', timeBasis: 'play_time' });
        await act(async () => {
            await flushMicrotasks();
        });
        act(() => {
            FakeWebSocket.instances[0].emitOpen();
        });
        expect(FakeWebSocket.instances[0].url).toBe('ws://127.0.0.1:8765/ws');

        // Clear recorded statuses after initial connect to verify hot-switch never passes through 'idle' (which destroy() emits).
        observedStatuses = [];

        renderHarness({ enabled: true, host: '127.0.0.1:9999', player: 'wesing', timeBasis: 'play_time' });
        await act(async () => {
            await flushMicrotasks();
        });
        act(() => {
            FakeWebSocket.instances[FakeWebSocket.instances.length - 1].emitOpen();
        });

        expect(FakeWebSocket.instances[0].closeCount).toBe(1);
        expect(FakeWebSocket.instances[FakeWebSocket.instances.length - 1].url).toBe('ws://127.0.0.1:9999/wesing/ws');
        expect(observedStatuses).not.toContain('idle');
        expect(latest.state.connectionStatus).toBe('connected');
    });

    it('keeps players array reference stable when player_support contents are shallowly equal and updates when changed', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(makeJsonResponse({ player_support: ['wesing', 'cloudmusic'] }))
            .mockResolvedValueOnce(makeJsonResponse({ player_support: ['wesing', 'cloudmusic'] }))
            .mockResolvedValueOnce(makeJsonResponse({ player_support: ['wesing', 'qqmusic'] }));
        vi.stubGlobal('fetch', fetchMock);

        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'play_time' });
        await act(async () => {
            await flushMicrotasks();
        });
        const firstPlayersRef = latest.players;
        expect(firstPlayersRef).toEqual(['wesing', 'cloudmusic']);

        // Force reconnect to re-probe with a distinct array instance having identical elements.
        act(() => {
            FakeWebSocket.instances[0].emitClose();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
            await flushMicrotasks();
        });
        expect(latest.players).toBe(firstPlayersRef);

        // Next re-probe returns different player_support contents -> reference updates.
        act(() => {
            FakeWebSocket.instances[1].emitClose();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
            await flushMicrotasks();
        });
        expect(latest.players).not.toBe(firstPlayersRef);
        expect(latest.players).toEqual(['wesing', 'qqmusic']);
    });

    it('remaps cached all_lyrics on timeBasis change and respects sticky vs non-sticky clear rules', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ player_support: ['wesing', 'cloudmusic'] })));

        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'play_time', sticky: true });
        await act(async () => {
            await flushMicrotasks();
        });
        const ws = FakeWebSocket.instances[0];
        act(() => {
            ws.emitOpen();
            ws.emitEvent({ type: 'all_lyrics', player: 'wesing', data: sampleAllLyrics });
        });

        const line1Start = () => latest.state.lyrics?.lines.find((l) => l.fullText === 'Line 1')?.startTime;

        expect(line1Start()).toBe(12.0);

        // Switching timeBasis remaps from lastAllLyricsRef without needing a new WS message.
        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'timestamp', sticky: true });
        expect(line1Start()).toBe(12.5);

        // Under sticky=true, player_clear, player_switch(to=''), and lyric_idle keep both state.lyrics and lastAllLyricsRef.
        act(() => {
            ws.emitEvent({ type: 'player_clear', player: 'wesing', data: {} });
            ws.emitEvent({ type: 'player_switch', player: 'wesing', data: { from: 'wesing', to: '' } });
            ws.emitEvent({ type: 'lyric_idle', player: 'wesing', data: {} });
        });
        expect(line1Start()).toBe(12.5);

        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'play_time', sticky: true });
        expect(line1Start()).toBe(12.0);

        // A real source switch (non-empty `to`) always clears lyrics and lastAllLyricsRef even under sticky=true.
        act(() => {
            ws.emitEvent({ type: 'player_switch', player: 'cloudmusic', data: { from: 'wesing', to: 'cloudmusic' } });
        });
        expect(latest.state.lyrics).toBeNull();
        expect(latest.state.activePlayer).toBe('cloudmusic');

        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'timestamp', sticky: true });
        expect(latest.state.lyrics).toBeNull();

        // Under sticky=false, player_clear wipes both lyrics and lastAllLyricsRef.
        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'play_time', sticky: false });
        act(() => {
            ws.emitEvent({ type: 'all_lyrics', player: 'cloudmusic', data: sampleAllLyrics });
        });
        expect(line1Start()).toBe(12.0);

        act(() => {
            ws.emitEvent({ type: 'player_clear', player: 'cloudmusic', data: {} });
        });
        expect(latest.state.lyrics).toBeNull();

        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'timestamp', sticky: false });
        expect(latest.state.lyrics).toBeNull();
    });

    it('keeps getCurrentTimeSec callback identity stable across clock events while reading latest clock', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => makeJsonResponse({ player_support: ['wesing'] })));

        renderHarness({ enabled: true, host: 'localhost:8765', player: '', timeBasis: 'play_time' });
        await act(async () => {
            await flushMicrotasks();
        });
        const initialGetCurrentTimeSec = latest.getCurrentTimeSec;
        const ws = FakeWebSocket.instances[0];
        const baseNow = Date.now();

        act(() => {
            ws.emitOpen();
            ws.emitEvent({ type: 'status_update', player: 'wesing', data: { status: 'playing', detail: '' } });
            ws.emitEvent({ type: 'all_lyrics', player: 'wesing', data: sampleAllLyrics });
        });

        expect(latest.getCurrentTimeSec).toBe(initialGetCurrentTimeSec);
        expect(latest.getCurrentTimeSec(baseNow + 2500)).toBeCloseTo(12.5, 3);

        act(() => {
            ws.emitEvent({ type: 'playback_pause', player: 'wesing', data: { position: 30, progress: 0.15 } });
        });
        expect(latest.getCurrentTimeSec).toBe(initialGetCurrentTimeSec);
        expect(latest.getCurrentTimeSec(baseNow + 10_000)).toBeCloseTo(30, 3);

        act(() => {
            vi.setSystemTime(baseNow + 5000);
            ws.emitEvent({ type: 'playback_resume', player: 'wesing', data: { position: 40, progress: 0.2 } });
        });
        expect(latest.getCurrentTimeSec).toBe(initialGetCurrentTimeSec);
        expect(latest.getCurrentTimeSec(baseNow + 8000)).toBeCloseTo(43, 3);
    });
});
