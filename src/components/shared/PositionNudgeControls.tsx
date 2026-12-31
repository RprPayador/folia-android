import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react';

// src/components/shared/PositionNudgeControls.tsx
// Shared single-pointer directional nudge buttons and polite aria-live status announcer for positioning toolbars.

export type PositionNudgeAxis = 'vertical' | 'horizontal' | 'both';

export type PositionNudgeBoundary = {
    up?: boolean;
    down?: boolean;
    left?: boolean;
    right?: boolean;
};

export type PositionNudgeLabels = {
    up?: string;
    down?: string;
    left?: string;
    right?: string;
};

export interface PositionNudgeControlsProps {
    axis: PositionNudgeAxis;
    /** Called with unit direction (dx, dy in -1 | 0 | 1) and whether Shift was held for coarse stepping. */
    onNudge: (dx: number, dy: number, coarse: boolean) => void;
    disabled?: PositionNudgeBoundary;
    labels: PositionNudgeLabels;
    /** Polite live-region text announced after discrete position updates. */
    announcement?: string;
    /** Optional class applied to each directional button. */
    buttonClassName?: string;
    /** Optional inline style applied to each directional button. */
    buttonStyle?: React.CSSProperties;
    /** Optional icon size in pixels. Defaults to 15. */
    iconSize?: number;
}

const DEFAULT_BUTTON_CLASS = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-full opacity-75 transition-opacity hover:opacity-100 focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-30';

export const PositionNudgeControls: React.FC<PositionNudgeControlsProps> = ({
    axis,
    onNudge,
    disabled,
    labels,
    announcement,
    buttonClassName = DEFAULT_BUTTON_CLASS,
    buttonStyle,
    iconSize = 15,
}) => {
    const showVertical = axis === 'vertical' || axis === 'both';
    const showHorizontal = axis === 'horizontal' || axis === 'both';

    const buttons: Array<{
        dir: 'up' | 'down' | 'left' | 'right';
        dx: number;
        dy: number;
        label: string;
        isDisabled: boolean;
        Icon: typeof ArrowUp;
    }> = [];

    if (showHorizontal && labels.left) {
        buttons.push({ dir: 'left', dx: -1, dy: 0, label: labels.left, isDisabled: Boolean(disabled?.left), Icon: ArrowLeft });
    }
    if (showVertical && labels.up) {
        buttons.push({ dir: 'up', dx: 0, dy: -1, label: labels.up, isDisabled: Boolean(disabled?.up), Icon: ArrowUp });
    }
    if (showVertical && labels.down) {
        buttons.push({ dir: 'down', dx: 0, dy: 1, label: labels.down, isDisabled: Boolean(disabled?.down), Icon: ArrowDown });
    }
    if (showHorizontal && labels.right) {
        buttons.push({ dir: 'right', dx: 1, dy: 0, label: labels.right, isDisabled: Boolean(disabled?.right), Icon: ArrowRight });
    }

    return (
        <>
            {buttons.map(({ dir, dx, dy, label, isDisabled, Icon }) => (
                <button
                    key={dir}
                    type="button"
                    data-position-nudge={dir}
                    disabled={isDisabled}
                    onClick={(event) => {
                        event.stopPropagation();
                        onNudge(dx, dy, event.shiftKey);
                    }}
                    className={buttonClassName}
                    style={buttonStyle}
                    title={label}
                    aria-label={label}
                >
                    <Icon size={iconSize} aria-hidden="true" />
                </button>
            ))}
            {announcement !== undefined && (
                <span
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                    className="sr-only"
                >
                    {announcement}
                </span>
            )}
        </>
    );
};

export default PositionNudgeControls;
