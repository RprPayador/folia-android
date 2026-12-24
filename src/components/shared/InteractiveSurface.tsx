import React, { useRef } from 'react';

// src/components/shared/InteractiveSurface.tsx
// Composite clickable surface using the sibling overlay button pattern (like settings/kit/Row)
// so keyboard and screen reader users can activate the container without nesting interactive controls.

const NESTED_INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"], [role="listbox"]';

export interface InteractiveSurfaceProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onClick'> {
    /** Called when the surface is activated via pointer click (outside nested controls) or keyboard. */
    onClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    /** Accessible name for the overlay button when no `aria-labelledby` is provided. */
    'aria-label'?: string;
    /** ID of the element naming the overlay button. */
    'aria-labelledby'?: string;
    /** Optional pressed state exposed on the overlay button. */
    'aria-pressed'?: boolean | 'mixed';
    /** Optional current state exposed on the overlay button. */
    'aria-current'?: React.AriaAttributes['aria-current'];
    /** Disables activation for both pointer and keyboard users. */
    disabled?: boolean;
    /** Optional tabIndex override for the overlay button (e.g. roving tabIndex). */
    buttonTabIndex?: number;
    /** Additional classes applied to the full-bleed overlay button (for border radius or focus styling). */
    overlayClassName?: string;
}

export const InteractiveSurface = React.forwardRef<HTMLDivElement, InteractiveSurfaceProps>(function InteractiveSurface(
    {
        onClick,
        'aria-label': ariaLabel,
        'aria-labelledby': ariaLabelledBy,
        'aria-pressed': ariaPressed,
        'aria-current': ariaCurrent,
        disabled = false,
        buttonTabIndex,
        overlayClassName = 'rounded-[inherit]',
        className = '',
        children,
        ...rest
    },
    ref,
) {
    const buttonRef = useRef<HTMLButtonElement>(null);
    const isInteractive = Boolean(onClick) && !disabled;

    const handleContainerClick = (event: React.MouseEvent<HTMLDivElement>) => {
        if (!isInteractive || !onClick) {
            return;
        }
        const target = event.target instanceof Element ? event.target : null;
        const nestedControl = target?.closest(NESTED_INTERACTIVE_SELECTOR);
        if (!nestedControl || nestedControl === buttonRef.current) {
            onClick(event);
        }
    };

    const hasPositioning = /\b(relative|absolute|fixed|sticky)\b/.test(className);
    const containerClassName = hasPositioning ? className : `relative ${className}`.trim();

    return (
        <div
            ref={ref}
            onClick={isInteractive ? handleContainerClick : undefined}
            className={containerClassName}
            {...rest}
        >
            {onClick && (
                <button
                    ref={buttonRef}
                    type="button"
                    disabled={disabled}
                    tabIndex={buttonTabIndex}
                    aria-label={ariaLabel}
                    aria-labelledby={ariaLabelledBy}
                    aria-pressed={ariaPressed}
                    aria-current={ariaCurrent}
                    onKeyDown={(event) => {
                        if (event.repeat && event.key === 'Enter') {
                            event.preventDefault();
                        }
                    }}
                    className={`absolute inset-0 z-0 m-0 border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current/60 focus-visible:ring-inset ${disabled ? 'cursor-default' : 'cursor-pointer'} ${overlayClassName}`.trim()}
                />
            )}
            {children}
        </div>
    );
});

export default InteractiveSurface;
