import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Sheet, SheetButton } from '../shared/Sheet';

interface DeleteFolderConfirmModalProps {
    isOpen: boolean;
    folderName: string;
    songCount: number;
    onConfirm: () => void;
    onCancel: () => void;
    isDaylight: boolean;
}

const DeleteFolderConfirmModal: React.FC<DeleteFolderConfirmModalProps> = ({
    isOpen,
    folderName,
    songCount,
    onConfirm,
    onCancel,
    isDaylight
}) => {
    const { t } = useTranslation();

    const textPrimary = isDaylight ? 'text-zinc-900' : 'text-white';
    const textSecondary = isDaylight ? 'text-zinc-500' : 'text-zinc-400';
    const noteBg = isDaylight ? 'bg-blue-500/5 border-blue-500/10' : 'bg-blue-500/10 border-blue-500/20';
    const noteText = isDaylight ? 'text-blue-600' : 'text-blue-200';

    return (
        <Sheet
            isOpen={isOpen}
            onClose={onCancel}
            isDaylight={isDaylight}
            size="s"
            title={t('localMusic.deleteFolderTitle')}
            titleLead={<AlertTriangle size={18} className="shrink-0 text-red-500" />}
            footer={(
                <>
                    <SheetButton onClick={onCancel}>
                        {t('localMusic.cancel')}
                    </SheetButton>
                    <SheetButton
                        variant="danger"
                        onClick={() => {
                            onConfirm();
                            onCancel();
                        }}
                    >
                        {t('localMusic.deleteFromLibrary')}
                    </SheetButton>
                </>
            )}
        >
            <div className="space-y-3">
                <p className={`text-sm ${textPrimary} opacity-85`}>
                    {t('localMusic.deleteFolderMessage', { folderName })}
                </p>

                <p className={`text-xs ${textSecondary}`}>
                    {t('localMusic.deleteFolderCount', { count: songCount })}
                </p>

                <div className={`${noteBg} border rounded-xl p-3.5`}>
                    <p className={`text-xs leading-relaxed opacity-90 ${noteText}`}>
                        {t('localMusic.deleteFolderNote')}
                    </p>
                </div>
            </div>
        </Sheet>
    );
};

export default DeleteFolderConfirmModal;
