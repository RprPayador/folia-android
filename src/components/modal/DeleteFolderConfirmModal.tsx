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

    return (
        <Sheet
            isOpen={isOpen}
            onClose={onCancel}
            isDaylight={isDaylight}
            size="s"
            title={t('localMusic.deleteFolderTitle')}
            titleLead={<AlertTriangle size={18} className="shrink-0 text-[color:var(--st-err)]" />}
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
                <p className="text-sm leading-5 text-[color:var(--st-t1)]">
                    {t('localMusic.deleteFolderMessage', { folderName })}
                </p>

                <p className="text-xs leading-[18px] text-[color:var(--st-t2)]">
                    {t('localMusic.deleteFolderCount', { count: songCount })}
                </p>

                <div className="rounded-xl border border-[var(--st-line)] bg-[var(--st-fill)] p-3.5 shadow-[inset_3px_0_0_0_var(--st-accent)]">
                    <p className="text-xs leading-relaxed text-[color:var(--st-t2)]">
                        {t('localMusic.deleteFolderNote')}
                    </p>
                </div>
            </div>
        </Sheet>
    );
};

export default DeleteFolderConfirmModal;
