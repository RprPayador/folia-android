import React, { useCallback, useMemo, useState } from 'react';
import { useMotionValue } from 'framer-motion';
import '../../src/i18n/config';
import ImportConfirmDialog from '../../src/components/modal/settings/ImportConfirmDialog';
import LyricsTimelineModal from '../../src/components/modal/LyricsTimelineModal';
import LyricFilterSettingsModal, { type LyricFilterDraft } from '../../src/components/modal/LyricFilterSettingsModal';
import PlaylistSelectionDialog, { type PlaylistSelectionDialogItem } from '../../src/components/shared/PlaylistSelectionDialog';
import AudioEqualizerDialog from '../../src/components/panelTab/AudioEqualizerDialog';
import { useAudioSettingsStore } from '../../src/stores/useAudioSettingsStore';
import type { LyricData } from '../../src/types';
import type { ImportPlan } from '../../src/utils/appearanceImportPlan';
import {
    DEFAULT_LYRIC_STAFF_ABSORB_MODE,
    DEFAULT_LYRIC_STAFF_MIN_DWELL_SECONDS,
    type LyricStaffPolicy,
} from '../../src/utils/lyrics/staffCreditsPolicy';
import type { ProbeDefinition } from './definition';

// dev/probes/dialogA11yRegression.probe.tsx
// Component probe hosting five high-frequency dialogs (ImportConfirmDialog, LyricsTimelineModal,
// LyricFilterSettingsModal, PlaylistSelectionDialog, AudioEqualizerDialog) for real-browser
// Playwright keyboard focus-trap, Escape restoration, and business-flow regression tests.

const SAMPLE_IMPORT_PLAN: ImportPlan = {
    groups: ['visualizer'],
    changes: [
        {
            group: 'visualizer',
            key: 'visualizerOpacity',
            from: 0.5,
            to: 0.9,
        },
        {
            group: 'visualizer',
            key: 'smartBeat',
            from: false,
            to: true,
        },
    ],
    unchanged: [
        {
            group: 'background',
            key: 'backgroundOpacity',
            from: 0.8,
            to: 0.8,
        },
    ],
};

const SAMPLE_LYRICS: LyricData = {
    title: 'Demo Song',
    lines: [
        { startTime: 5, endTime: 11.5, fullText: 'First line', words: [], translation: '' },
        { startTime: 12, endTime: 19.5, fullText: 'Second line', words: [], translation: '' },
        { startTime: 20, endTime: 28, fullText: 'Third line', words: [], translation: '' },
    ],
};

const SAMPLE_PLAYLISTS_BY_PANE: Record<string, PlaylistSelectionDialogItem[]> = {
    folia: [
        { id: 'liked', name: 'Liked Songs', kind: 'liked' },
        { id: 'pl-1', name: 'Midnight Jazz', description: '12 songs' },
        { id: 'pl-2', name: 'Focus Study', description: '24 songs', recent: true },
        { id: 'pl-3', name: 'Morning Coffee', description: '8 songs' },
        { id: 'pl-4', name: 'Ambient Rain', description: '15 songs' },
        { id: 'pl-5', name: 'Synthwave Drive', description: '19 songs' },
        { id: 'pl-6', name: 'Acoustic Chill', description: '11 songs' },
        { id: 'pl-7', name: 'Late Night Lo-Fi', description: '14 songs' },
    ],
    netease: [
        { id: 'ne-1', name: 'Cloud Favorites', description: '40 songs' },
        { id: 'ne-2', name: 'City Pop', description: '18 songs' },
    ],
};

const DialogA11yRegressionProbe: React.FC = () => {
    const [importOpen, setImportOpen] = useState(false);
    const [importResult, setImportResult] = useState('');

    const [timelineOpen, setTimelineOpen] = useState(false);
    const [seekResult, setSeekResult] = useState('');
    const currentTime = useMotionValue(12);

    const [filterOpen, setFilterOpen] = useState(false);
    const [filterSavedCount, setFilterSavedCount] = useState(0);
    const [filterPolicy, setFilterPolicy] = useState<LyricStaffPolicy>('smart');

    const [playlistOpen, setPlaylistOpen] = useState(false);
    const [activePane, setActivePane] = useState('folia');
    const [selectedPlaylist, setSelectedPlaylist] = useState('');
    const [createdPlaylist, setCreatedPlaylist] = useState('');

    const openEq = useAudioSettingsStore(state => state.openAudioEqualizer);
    const eqSettings = useAudioSettingsStore(state => state.audioEqualizerSettings);

    const loadPreviewLyrics = useCallback(async () => SAMPLE_LYRICS, []);
    const playlists = useMemo(() => SAMPLE_PLAYLISTS_BY_PANE[activePane] ?? [], [activePane]);

    const handleFilterSave = useCallback((draft: LyricFilterDraft) => {
        setFilterPolicy(draft.staffPolicy);
        setFilterSavedCount(count => count + 1);
    }, []);

    return (
        <div
            className="flex flex-col gap-4 p-8 text-zinc-100"
            data-probe-dialog-a11y="ready"
            data-import-result={importResult}
            data-seek-result={seekResult}
            data-filter-saved={String(filterSavedCount)}
            data-filter-policy={filterPolicy}
            data-playlist-selected={selectedPlaylist}
            data-playlist-created={createdPlaylist}
            data-eq-enabled={String(eqSettings.enabled)}
            data-eq-preset={eqSettings.preset}
        >
            <div className="flex flex-wrap gap-3">
                <button
                    type="button"
                    data-probe-trigger="import-confirm"
                    className="rounded bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setImportOpen(true)}
                >
                    Open ImportConfirmDialog
                </button>
                <button
                    type="button"
                    data-probe-trigger="lyrics-timeline"
                    className="rounded bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setTimelineOpen(true)}
                >
                    Open LyricsTimelineModal
                </button>
                <button
                    type="button"
                    data-probe-trigger="lyric-filter"
                    className="rounded bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setFilterOpen(true)}
                >
                    Open LyricFilterSettingsModal
                </button>
                <button
                    type="button"
                    data-probe-trigger="playlist-selection"
                    className="rounded bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setPlaylistOpen(true)}
                >
                    Open PlaylistSelectionDialog
                </button>
                <button
                    type="button"
                    data-probe-trigger="audio-equalizer"
                    className="rounded bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => openEq()}
                >
                    Open AudioEqualizerDialog
                </button>
            </div>

            <ImportConfirmDialog
                isOpen={importOpen}
                plan={SAMPLE_IMPORT_PLAN}
                isDaylight={false}
                onCancel={() => setImportOpen(false)}
                onConfirm={(keys) => {
                    setImportResult(keys.join(','));
                    setImportOpen(false);
                }}
            />

            <LyricsTimelineModal
                isOpen={timelineOpen}
                onClose={() => setTimelineOpen(false)}
                lyrics={SAMPLE_LYRICS}
                duration={180}
                currentTime={currentTime}
                onSeek={(time) => setSeekResult(String(time))}
                isDaylight={false}
            />

            <LyricFilterSettingsModal
                isOpen={filterOpen}
                isDaylight={false}
                currentSongTitle="Demo Song"
                initialRules={[]}
                initialStaffPolicy={filterPolicy}
                initialStaffMinDwellSeconds={DEFAULT_LYRIC_STAFF_MIN_DWELL_SECONDS}
                initialStaffAbsorbMode={DEFAULT_LYRIC_STAFF_ABSORB_MODE}
                initialStaffPattern=""
                loadPreviewLyrics={loadPreviewLyrics}
                onClose={() => setFilterOpen(false)}
                onSave={handleFilterSave}
            />

            <PlaylistSelectionDialog
                isOpen={playlistOpen}
                title="Add to playlist"
                description="Choose a playlist for this track"
                subject={{ title: 'Moonlit Notes', subtitle: 'Folia Trio' }}
                playlists={playlists}
                isDaylight={false}
                onClose={() => setPlaylistOpen(false)}
                onSelect={async (id) => {
                    setSelectedPlaylist(String(id));
                }}
                onCreateNamed={async (name) => {
                    setCreatedPlaylist(name);
                }}
                panes={[
                    { id: 'folia', label: 'Folia' },
                    { id: 'netease', label: 'NetEase' },
                ]}
                activePane={activePane}
                onPaneChange={setActivePane}
            />

            <AudioEqualizerDialog isDaylight={false} />
        </div>
    );
};

const probe: ProbeDefinition = {
    id: 'dialogA11yRegression',
    title: 'Dialogs · 高频弹窗焦点与回归探针',
    description: '挂载 ImportConfirmDialog、LyricsTimelineModal、LyricFilterSettingsModal、PlaylistSelectionDialog 与 AudioEqualizerDialog 验证焦点循环、Escape 归位与交互状态重置。',
    Component: DialogA11yRegressionProbe,
};

export default probe;
