import { useMemo, useState } from 'react';
import { Tags } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalSong } from '../../types';
import type { LocalLibraryAssignment } from '../../types/localLibrary';
import { FolderAutoMatchEditor } from '../local-library-entity/FolderAutoMatchEditor';
import { Sheet } from '../shared/Sheet';
import { LocalSongMetadataMatchDialog } from './LocalSongMetadataMatchDialog';

// src/components/modal/LocalFolderSongInfoPanel.tsx
// Hosts explicit folder-scoped automatic and per-song online matching workflows.

interface LocalFolderSongInfoPanelProps {
    folderName: string;
    songs: LocalSong[];
    assignments: LocalLibraryAssignment[];
    isDaylight: boolean;
    onClose: () => void;
    onChanged: () => Promise<void>;
}

export const LocalFolderSongInfoPanel = ({ folderName, songs, assignments, isDaylight, onClose, onChanged }: LocalFolderSongInfoPanelProps) => {
    const { t } = useTranslation();
    const [manualMatchSong, setManualMatchSong] = useState<LocalSong | null>(null);
    const assignmentBySongId = useMemo(() => new Map(assignments.map(item => [item.songId, item])), [assignments]);

    return (
        <>
            <Sheet
                isOpen
                onClose={onClose}
                isDaylight={isDaylight}
                size="xl"
                body="scroll"
                title={folderName}
                titleLead={<Tags size={16} className="shrink-0 opacity-60" />}
                subtitle={`${t('localMusic.organizeSongInfo')} · ${t('localMusic.folderSongInfoHint', { count: songs.length })}`}
            >
                <FolderAutoMatchEditor
                    songs={songs}
                    assignments={assignments}
                    isDaylight={isDaylight}
                    onManualMatch={setManualMatchSong}
                    onChanged={onChanged}
                />
            </Sheet>
            {manualMatchSong && (
                <LocalSongMetadataMatchDialog
                    song={manualMatchSong}
                    assignment={assignmentBySongId.get(manualMatchSong.id)}
                    isDaylight={isDaylight}
                    onClose={() => setManualMatchSong(null)}
                    onChanged={onChanged}
                />
            )}
        </>
    );
};
