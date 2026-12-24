import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalSong } from '../../types';
import type { LocalLibraryEntity } from '../../types/localLibrary';
import {
  mergeEntities,
  moveEntityMembersToExistingEntity,
  setEntityDisplayName,
  splitArtistEntityToTargets,
  splitEntity,
} from '../../services/localLibraryCatalogService';
import { EntityEditorWorkspace } from '../local-library-entity/EntityEditorWorkspace';
import { Sheet } from '../shared/Sheet';

// src/components/modal/LocalLibraryEntityPanel.tsx
// Orchestrates entity mutations in Folia's context-aware editor.

interface LocalLibraryEntityPanelProps {
  entity: LocalLibraryEntity;
  sameKindEntities: LocalLibraryEntity[];
  memberSongs: LocalSong[];
  isDaylight: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
}

type EntityEditorFeedback = {
  type: 'success' | 'error';
  text: string;
};

export const LocalLibraryEntityPanel = ({
  entity,
  sameKindEntities,
  memberSongs,
  isDaylight,
  onClose,
  onChanged,
}: LocalLibraryEntityPanelProps) => {
  const { t } = useTranslation();
  const entityKindLabel = entity.kind === 'artist'
    ? t('localMusic.artistLabel')
    : t('localMusic.albumLabel');
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<EntityEditorFeedback | null>(null);

  // Runs one mutation at a time and keeps operation feedback inside the editor.
  const run = async (operation: () => Promise<unknown>, successMessage: string): Promise<boolean> => {
    setPending(true);
    setFeedback(null);
    try {
      await operation();
      await onChanged();
      setFeedback({ type: 'success', text: successMessage });
      return true;
    } catch (error) {
      console.error('[LocalLibraryEntityPanel] Entity mutation failed:', error);
      setFeedback({ type: 'error', text: t('localMusic.entityOperationFailed') });
      return false;
    } finally {
      setPending(false);
    }
  };

  return (
    <Sheet
      isOpen
      onClose={onClose}
      isDaylight={isDaylight}
      size="l"
      body="scroll"
      title={entity.displayName}
      subtitle={`${entityKindLabel} · ${t('localMusic.entityMemberCount', { count: memberSongs.length })}`}
    >
      <AnimatePresence>
        {feedback && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="overflow-hidden"
          >
            <div
              className={`mb-4 flex shrink-0 items-center gap-3 rounded-2xl border px-4 py-3 text-sm font-semibold shadow-sm backdrop-blur-md ${
                feedback.type === 'success'
                  ? (isDaylight ? 'border-emerald-500/30 bg-emerald-50 text-emerald-700' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400')
                  : (isDaylight ? 'border-rose-500/30 bg-rose-50 text-rose-700' : 'border-rose-500/30 bg-rose-500/10 text-rose-400')
              }`}
              role="status"
            >
              {feedback.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
              {feedback.text}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="-mx-6 -mt-3">
        <EntityEditorWorkspace
          entity={entity}
          sameKindEntities={sameKindEntities}
          memberSongs={memberSongs}
          isDaylight={isDaylight}
          pending={pending}
          onRename={displayName => run(
            () => setEntityDisplayName(entity.id, displayName),
            t('localMusic.entitySaved'),
          )}
          onMerge={(candidateId, mergeIntoCurrent) => run(
            async () => {
              if (mergeIntoCurrent) {
                await mergeEntities(entity.id, [candidateId]);
              } else {
                await mergeEntities(candidateId, [entity.id]);
                setTimeout(onClose, 1500); // Close after showing feedback briefly
              }
            },
            t('localMusic.entityMerged', { kind: entityKindLabel }),
          )}
          onSplit={(songIds, targets, artistMode) => {
            const target = targets[0];
            return run(
              () => entity.kind === 'artist'
                ? splitArtistEntityToTargets(entity.id, songIds, targets, artistMode)
                : target?.entityId
                  ? moveEntityMembersToExistingEntity(entity.id, target.entityId, songIds)
                  : splitEntity(entity.id, songIds, target?.displayName || ''),
              entity.kind === 'artist'
                ? t(artistMode === 'append'
                  ? 'localMusic.artistsAppended'
                  : 'localMusic.artistsReplaced')
                : target?.entityId
                  ? t('localMusic.entityMembersMoved', { kind: entityKindLabel })
                  : t('localMusic.entitySplitDone', { kind: entityKindLabel }),
            );
          }}
        />
      </div>
    </Sheet>
  );
};
