import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import PlayerControlLayoutEditor from '../../src/components/modal/settings/pages/player/PlayerControlLayoutEditor';
import { PolaroidCard } from '../../src/library/suites/grid/shared/PolaroidCard';
import RemoteSheet, { type RemoteSheetTab } from '../../src/components/remote/RemoteSheet';
import RemoteQueue from '../../src/components/remote/RemoteQueue';
import { useRemoteExportChoices } from '../../src/components/remote/useRemoteExportChoices';
import PonderChapterTimeline from '../../src/components/ponder/PonderChapterTimeline';
import { createPonderStageNodes } from '../../src/components/ponder/ponderStageNodes';
import { PlayerState, type Theme } from '../../src/types';
import type { RemoteControlSnapshot, RemoteQueueItem } from '../../src/types/remoteControl';
import { idleVideoExportState } from '../../src/types/videoExport';
import '../../src/components/remote/remote.css';
import '../../src/components/ponder/ponder.css';
import type { ProbeDefinition } from './definition';

// dev/probes/wcagTargetSizeGeometry.probe.tsx
// Component probe hosting PlayerControlLayoutEditor, PolaroidCard, RemoteSheet, RemoteQueue,
// and PonderChapterTimeline for real-browser WCAG 2.2 SC 2.5.8 24px target-size geometry checks.

const SAMPLE_THEME: Theme = {
    name: 'WCAG Probe Theme',
    backgroundColor: '#121216',
    primaryColor: '#ffffff',
    accentColor: '#3b82f6',
    secondaryColor: '#a1a1aa',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const SAMPLE_REMOTE_SNAPSHOT: RemoteControlSnapshot = {
    hasTrack: true,
    trackKey: 'probe:track-1',
    title: 'Midnight Echo',
    artist: 'Folia Ensemble',
    coverUrl: null,
    currentTime: 24,
    duration: 210,
    playerState: PlayerState.PLAYING,
    loopMode: 'off',
    canGoPrevious: true,
    canGoNext: true,
    prevTrackKey: null,
    prevTrackTitle: null,
    prevTrackArtist: null,
    prevTrackCoverUrl: null,
    nextTrackKey: null,
    nextTrackTitle: null,
    nextTrackArtist: null,
    nextTrackCoverUrl: null,
    trackTransition: null,
    controlsDisabled: false,
    isStageActive: false,
    transparentModeEnabled: false,
    mainWindowClickThroughEnabled: false,
    mainWindowAlwaysOnTop: false,
    mainWindowBorderVisible: false,
    playerChromeHidden: false,
    playerChromeVisibilityMode: 'auto-hide',
    exportState: idleVideoExportState(),
    isDaylight: false,
    isLiked: false,
    canLike: true,
    subtitleContentMode: 'translation',
    updatedAt: 0,
};

const SAMPLE_REMOTE_QUEUE: RemoteQueueItem[] = [
    { key: 'probe:q1', title: 'Midnight Echo', artist: 'Folia Ensemble', tag: '', searchText: 'midnight echo folia ensemble' },
    { key: 'probe:q2', title: 'Morning Mist', artist: 'Studio Quartet', tag: '', searchText: 'morning mist studio quartet' },
    { key: 'probe:q3', title: 'Starlight Drift', artist: 'Night Owl', tag: '', searchText: 'starlight drift night owl' },
];

const NOOP = () => {};

const WcagTargetSizeGeometryProbe: React.FC = () => {
    const { t } = useTranslation();
    const [sheetTab, setSheetTab] = useState<RemoteSheetTab>('window');
    const [queueQuery, setQueueQuery] = useState('Midnight');
    const [selectedChapter, setSelectedChapter] = useState(1);
    const [lastTickClicked, setLastTickClicked] = useState(-1);
    const choices = useRemoteExportChoices();
    const ponderNodesRef = useRef(createPonderStageNodes());

    const polaroidItem = useMemo(() => ({
        id: 'probe-track-1',
        name: 'Midnight Echo',
        description: 'Folia Ensemble',
        rawTrack: {
            id: 'probe-track-1',
            name: 'Midnight Echo',
            artists: [{ id: 'artist-1', name: 'Folia Ensemble' }],
            album: { id: 'album-1', name: 'Nocturne' },
            durationMs: 210_000,
        },
    }), []);

    return (
        <div
            className="flex min-h-screen flex-col gap-10 bg-zinc-950 p-6 text-zinc-100"
            data-probe-wcag-target-size="ready"
            data-last-tick-clicked={String(lastTickClicked)}
        >
            <section data-probe-section="player-control-layout-editor" className="max-w-xl">
                <PlayerControlLayoutEditor />
            </section>

            <section data-probe-section="polaroid-cards" className="flex flex-wrap gap-6">
                <div data-probe-polaroid="full-bleed">
                    <PolaroidCard
                        item={polaroidItem}
                        isDaylight={false}
                        theme={SAMPLE_THEME}
                        onSelect={NOOP}
                        onCenter={NOOP}
                        mode="tracks"
                        t={t}
                        cardWidth={220}
                        cardHeight={280}
                        isFocused={true}
                        fullBleedCover={true}
                        onSelectArtist={NOOP}
                        onSelectAlbum={NOOP}
                        onEditLocalMetadata={NOOP}
                    />
                </div>
                <div data-probe-polaroid="framed">
                    <PolaroidCard
                        item={polaroidItem}
                        isDaylight={false}
                        theme={SAMPLE_THEME}
                        onSelect={NOOP}
                        onCenter={NOOP}
                        mode="tracks"
                        t={t}
                        cardWidth={220}
                        cardHeight={280}
                        isFocused={true}
                        fullBleedCover={false}
                        onSelectArtist={NOOP}
                        onSelectAlbum={NOOP}
                        onEditLocalMetadata={NOOP}
                    />
                </div>
            </section>

            <section data-probe-section="remote-sheet">
                <div
                    className="remote-window relative overflow-visible"
                    data-bg="default"
                    data-theme="dark"
                    style={{ width: 420, height: 140 }}
                >
                    <RemoteSheet
                        tab={sheetTab}
                        snapshot={SAMPLE_REMOTE_SNAPSHOT}
                        alwaysOnTopSupported={true}
                        choices={choices}
                        primaryDisabled={false}
                        reduceMotion={true}
                        onTabChange={setSheetTab}
                        onClose={NOOP}
                    />
                </div>
            </section>

            <section data-probe-section="remote-queue">
                <div
                    className="remote-window relative overflow-visible"
                    data-bg="default"
                    data-theme="dark"
                    data-queue="down"
                    style={{ width: 460, height: 420 }}
                >
                    <RemoteQueue
                        direction="down"
                        height={200}
                        items={SAMPLE_REMOTE_QUEUE}
                        currentKey="probe:q1"
                        playingKey="probe:q1"
                        readOnly={false}
                        disabled={false}
                        query={queueQuery}
                        onQueryChange={setQueueQuery}
                        reduceMotion={true}
                    />
                </div>
            </section>

            <section data-probe-section="ponder-timeline" className="w-full max-w-lg py-6">
                <PonderChapterTimeline
                    chapters={['Intro', 'Controls', 'Shortcuts']}
                    current={selectedChapter}
                    ticks={[0.1, 0.28, 0.52, 0.85]}
                    nodes={ponderNodesRef.current}
                    onSelectChapter={setSelectedChapter}
                    onSeekToTick={setLastTickClicked}
                />
            </section>
        </div>
    );
};

export default {
    id: 'wcagTargetSizeGeometry',
    title: 'WCAG 2.2 Target Size Geometry',
    description: 'Real-browser 24x24px hit-box and unoccluded hit-testing harness for compact controls.',
    Component: WcagTargetSizeGeometryProbe,
} satisfies ProbeDefinition;
