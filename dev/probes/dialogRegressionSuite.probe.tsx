import React, { useCallback, useMemo, useState } from 'react';
import { useMotionValue } from 'framer-motion';
import type { LyricData } from '../../src/types';
import type { ImportPlan } from '../../src/utils/appearanceImportPlan';
import ImportConfirmDialog from '../../src/components/modal/settings/ImportConfirmDialog';
import LyricsTimelineModal from '../../src/components/modal/LyricsTimelineModal';
import LyricFilterSettingsModal, { type LyricFilterDraft } from '../../src/components/modal/LyricFilterSettingsModal';
import {
    DEFAULT_LYRIC_STAFF_ABSORB_MODE,
    DEFAULT_LYRIC_STAFF_MIN_DWELL_SECONDS,
    DEFAULT_LYRIC_STAFF_POLICY,
} from '../../src/utils/lyrics/staffCreditsPolicy';
import PlaylistSelectionDialog, { type PlaylistSelectionDialogItem } from '../../src/components/shared/PlaylistSelectionDialog';
import AudioEqualizerDialog from '../../src/components/panelTab/AudioEqualizerDialog';
import { useAudioSettingsStore } from '../../src/stores/useAudioSettingsStore';
import type { ProbeDefinition } from './definition';

// dev/probes/dialogRegressionSuite.probe.tsx
// Component probe hosting five high-frequency dialogs with real triggers for Playwright interaction and WCAG focus-trap regression tests.

const SAMPLE_IMPORT_PLAN: ImportPlan = {
    groups: ['visualizer'],
    changes: [
        { group: 'visualizer', key: 'visualizerOpacity', from: 0.5, to: 0.9 },
        { group: 'visualizer', key: 'smartBeat', from: false, to: true },
    ],
    unchanged: [
        { group: 'background', key: 'backgroundOpacity', from: 0.8, to: 0.8 },
    ],
};

const SAMPLE_LYRICS: LyricData = {
    lines: [
        { startTime: 0, endTime: 4, fullText: 'Lyricist: Alice', words: [] },
        { startTime: 5, endTime: 12, fullText: 'First verse under starlight', words: [] },
        { startTime: 13, endTime: 22, fullText: 'Second chorus echoes far', words: [] },
    ],
    isWordByWord: false,
};

const INITIAL_PLAYLISTS: PlaylistSelectionDialogItem[] = [
    { id: 'liked', name: 'Liked Songs', kind: 'liked' },
    { id: 'pl-1', name: 'Midnight Jazz', description: '12 tracks', recent: true },
    { id: 'pl-2', name: 'Morning Coffee', description: '8 tracks' },
    { id: 'pl-3', name: 'Study Piano', description: '20 tracks' },
    { id: 'pl-4', name: 'City Pop Drive', description: '15 tracks' },
    { id: 'pl-5', name: 'Rainy Day Acoustic', description: '9 tracks' },
    { id: 'pl-6', name: 'Synthwave Run', description: '14 tracks' },
    { id: 'pl-7', name: 'Ambient Focus', description: '11 tracks' },
];

const DialogRegressionSuiteProbe: React.FC = () => {
    const [activeDialog, setActiveDialog] = useState<'import' | 'timeline' | 'filter' | 'playlist' | null>(null);
    const [lastAction, setLastAction] = useState('');
    const [selectedPlaylist, setSelectedPlaylist] = useState('');
    const [savedStaffPolicy, setSavedStaffPolicy] = useState('');
    const [playlists, setPlaylists] = useState<PlaylistSelectionDialogItem[]>(INITIAL_PLAYLISTS);
    const [activePane, setActivePane] = useState('folia');
    const [savedFilterRulesCount, setSavedFilterRulesCount] = useState(0);
    const currentTime = useMotionValue(6);
    const eqEnabled = useAudioSettingsStore(state => state.audioEqualizerSettings.enabled);
    const eqPreset = useAudioSettingsStore(state => state.audioEqualizerSettings.preset);

    const loadPreviewLyrics = useCallback(() => Promise.resolve(SAMPLE_LYRICS), []);
    const panes = useMemo(() => [
        { id: 'folia', label: 'Folia' },
        { id: 'netease', label: 'NetEase' },
    ], []);

    return (
        <div
            className="flex min-h-screen flex-col gap-4 p-8 text-zinc-100"
            data-probe-dialog-suite="ready"
            data-probe-last-action={lastAction}
            data-probe-selected-playlist={selectedPlaylist}
            data-probe-saved-staff-policy={savedStaffPolicy}
            data-probe-filter-rules-count={String(savedFilterRulesCount)}
            data-probe-eq-enabled={String(eqEnabled)}
            data-probe-eq-preset={eqPreset}
        >
            <div className="flex flex-wrap gap-3">
                <button
                    type="button"
                    data-probe-trigger="import-confirm"
                    className="rounded-lg bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setActiveDialog('import')}
                >
                    Open Import Confirm
                </button>
                <button
                    type="button"
                    data-probe-trigger="lyrics-timeline"
                    className="rounded-lg bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setActiveDialog('timeline')}
                >
                    Open Lyrics Timeline
                </button>
                <button
                    type="button"
                    data-probe-trigger="lyric-filter"
                    className="rounded-lg bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setActiveDialog('filter')}
                >
                    Open Lyric Filter
                </button>
                <button
                    type="button"
                    data-probe-trigger="playlist-selection"
                    className="rounded-lg bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => setActiveDialog('playlist')}
                >
                    Open Playlist Selection
                </button>
                <button
                    type="button"
                    data-probe-trigger="audio-equalizer"
                    className="rounded-lg bg-zinc-800 px-3 py-2 text-sm"
                    onClick={() => useAudioSettingsStore.getState().openAudioEqualizer()}
                >
                    Open Audio Equalizer
                </button>
            </div>

            <ImportConfirmDialog
                isOpen={activeDialog === 'import'}
                plan={SAMPLE_IMPORT_PLAN}
                isDaylight={false}
                onCancel={() => {
                    setLastAction('import:cancel');
                    setActiveDialog(null);
                }}
                onConfirm={(keys) => {
                    setLastAction(`import:confirm:${keys.join(',')}`);
                    setActiveDialog(null);
                }}
            />

            <LyricsTimelineModal
                isOpen={activeDialog === 'timeline'}
                onClose={() => {
                    setLastAction('timeline:close');
                    setActiveDialog(null);
                }}
                lyrics={SAMPLE_LYRICS}
                duration={180}
                currentTime={currentTime}
                onSeek={(time) => {
                    currentTime.set(time);
                    setLastAction(`timeline:seek:${time}`);
                }}
                isDaylight={false}
            />

            <LyricFilterSettingsModal
                isOpen={activeDialog === 'filter'}
                isDaylight={false}
                currentSongTitle="Starlight Demo"
                initialRules={[]}
                initialStaffPolicy={DEFAULT_LYRIC_STAFF_POLICY}
                initialStaffMinDwellSeconds={DEFAULT_LYRIC_STAFF_MIN_DWELL_SECONDS}
                initialStaffAbsorbMode={DEFAULT_LYRIC_STAFF_ABSORB_MODE}
                initialStaffPattern=""
                loadPreviewLyrics={loadPreviewLyrics}
                onClose={() => {
                    setLastAction('filter:close');
                    setActiveDialog(null);
                }}
                onSave={(draft: LyricFilterDraft) => {
                    setSavedFilterRulesCount(draft.rules.length);
                    setSavedStaffPolicy(draft.staffPolicy);
                    setLastAction(`filter:save:${draft.rules.length}:${draft.staffPolicy}`);
                    setActiveDialog(null);
                }}
            />

            <PlaylistSelectionDialog
                isOpen={activeDialog === 'playlist'}
                title="Add to Playlist"
                description="Choose a destination playlist"
                subject={{ title: 'Starlight Demo', subtitle: 'Folia Artist' }}
                playlists={playlists}
                isDaylight={false}
                panes={panes}
                activePane={activePane}
                onPaneChange={setActivePane}
                onClose={() => {
                    setLastAction('playlist:close');
                    setActiveDialog(null);
                }}
                onSelect={(playlistId) => {
                    setSelectedPlaylist(String(playlistId));
                    setLastAction(`playlist:select:${String(playlistId)}`);
                }}
                onCreateNamed={(name) => {
                    const id = `created-${playlists.length + 1}`;
                    setPlaylists(prev => [...prev, { id, name }]);
                    setLastAction(`playlist:create:${name}`);
                    return Promise.resolve();
                }}
            />

            <AudioEqualizerDialog isDaylight={false} />
        </div>
    );
};

const probe: ProbeDefinition = {
    id: 'dialogRegressionSuite',
    title: 'Dialog Regression Suite',
    description: 'Interactive probe for ImportConfirmDialog, LyricsTimelineModal, LyricFilterSettingsModal, PlaylistSelectionDialog, and AudioEqualizerDialog.',
    Component: DialogRegressionSuiteProbe,
};

export default probe;
