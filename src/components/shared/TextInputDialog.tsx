import React from 'react';
import { useTranslation } from 'react-i18next';
import { SheetButton } from './Sheet';
import ThemedDialog from './ThemedDialog';

interface TextInputDialogProps {
    isOpen: boolean;
    title: string;
    description?: string;
    inputLabel?: string;
    inputAriaLabel?: string;
    placeholder?: string;
    confirmLabel?: string;
    initialValue?: string;
    isDaylight?: boolean;
    onClose: () => void;
    onConfirm: (value: string) => Promise<void> | void;
}

const TextInputDialog: React.FC<TextInputDialogProps> = ({
    isOpen,
    title,
    description,
    inputLabel,
    inputAriaLabel,
    placeholder,
    confirmLabel,
    initialValue = '',
    isDaylight = false,
    onClose,
    onConfirm,
}) => {
    const { t } = useTranslation();
    const inputId = React.useId();
    const descriptionId = React.useId();
    const [value, setValue] = React.useState(initialValue);
    const [isSubmitting, setIsSubmitting] = React.useState(false);
    const resolvedInputLabel = inputLabel ?? inputAriaLabel ?? placeholder ?? title;

    React.useEffect(() => {
        if (isOpen) {
            setValue(initialValue);
            setIsSubmitting(false);
        }
    }, [initialValue, isOpen]);

    const handleConfirm = async () => {
        const trimmedValue = value.trim();
        if (!trimmedValue) {
            return;
        }

        try {
            setIsSubmitting(true);
            await onConfirm(trimmedValue);
            onClose();
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <ThemedDialog
            isOpen={isOpen}
            onClose={onClose}
            isDaylight={isDaylight}
            title={title}
            description={description}
            descriptionId={description ? descriptionId : undefined}
            footer={(
                <>
                    <SheetButton onClick={onClose} disabled={isSubmitting}>
                        {t('localMusic.cancel')}
                    </SheetButton>
                    <SheetButton variant="primary" onClick={() => { void handleConfirm(); }} disabled={isSubmitting || !value.trim()}>
                        {confirmLabel || t('localMusic.save')}
                    </SheetButton>
                </>
            )}
        >
            <label
                htmlFor={inputId}
                className={inputLabel ? 'mb-1.5 block text-[12px] font-medium text-[color:var(--st-t2)]' : 'sr-only'}
            >
                {resolvedInputLabel}
            </label>
            <input
                // The sheet puts focus here when it opens.
                data-autofocus
                id={inputId}
                type="text"
                value={value}
                aria-describedby={description ? descriptionId : undefined}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        void handleConfirm();
                    }
                }}
                placeholder={placeholder}
                className="st-t-fast h-9 w-full touch-manipulation rounded-lg border border-[var(--st-control-border)] bg-[var(--st-fill)] px-3 text-[13px] text-[color:var(--st-t1)] transition-colors placeholder:text-[color:var(--st-t3)] focus:border-[var(--st-accent)]"
            />
        </ThemedDialog>
    );
};

export default TextInputDialog;
