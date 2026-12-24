import React from 'react';

// src/components/shared/IconButton.tsx
// Thin unstyled native button primitive that requires an accessible name (`aria-label`) at compile time.

export interface IconButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
    /** Required accessible name announced to screen readers. */
    'aria-label': string;
    /** When true and no explicit `title` is provided, mirrors `aria-label` to `title` for tooltip parity. */
    mirrorTitle?: boolean;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
    { type = 'button', mirrorTitle = false, title, 'aria-label': ariaLabel, ...rest },
    ref,
) {
    const resolvedTitle = title ?? (mirrorTitle ? ariaLabel : undefined);
    return (
        <button
            ref={ref}
            type={type}
            aria-label={ariaLabel}
            title={resolvedTitle}
            {...rest}
        />
    );
});

export default IconButton;
