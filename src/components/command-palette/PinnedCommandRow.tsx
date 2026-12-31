import React from 'react';
import { Command } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Theme } from '../../types';
import { isAndroidRuntime } from '../../platform/runtime';
import type { CommandPaletteCommand } from './types';
import { getCommandTitle } from './commandText';

// src/components/command-palette/PinnedCommandRow.tsx
// Renders the three positional shortcuts below the command palette panel.

type PinnedCommandRowProps = {
    commands: Array<CommandPaletteCommand | null>;
    isDaylight: boolean;
    isExecuting: boolean;
    theme: Theme;
    onExecute: (command: CommandPaletteCommand) => void;
    /** Under the panel in the overlay; above it when the panel grows up out of the player bar. */
    placement?: 'below' | 'above';
    /** The panel's own fill and edge, so the three buttons read as pieces of the same glass. */
    surfaceClassName: string;
    borderColor: string;
};

const COMPACT_GRID_COLS: Record<number, string> = {
    1: 'grid-cols-1',
    2: 'grid-cols-2',
    3: 'grid-cols-3',
};

const isNarrowPinnedViewport = () => typeof window !== 'undefined' && window.innerWidth < 640;

const PinnedCommandRow: React.FC<PinnedCommandRowProps> = ({
    commands,
    isDaylight,
    isExecuting,
    theme,
    onExecute,
    placement = 'below',
    surfaceClassName,
    borderColor,
}) => {
    const { t } = useTranslation();
    const visibleSlots = commands.slice(0, 3);
    const activeCommands = visibleSlots.filter((command): command is CommandPaletteCommand => Boolean(command));

    if (activeCommands.length === 0) {
        return null;
    }

    const isAndroid = isAndroidRuntime();
    const useDynamicColumns = isAndroid || isNarrowPinnedViewport();
    const renderedSlots: Array<CommandPaletteCommand | null> = useDynamicColumns ? activeCommands : visibleSlots;
    const gridColsClass = useDynamicColumns
        ? (COMPACT_GRID_COLS[activeCommands.length] ?? 'grid-cols-3')
        : 'grid-cols-3';

    return (
        <div
            className={`${placement === 'above' ? 'mb-3' : 'mt-4'} grid ${gridColsClass} ${useDynamicColumns ? 'gap-2 px-1 sm:gap-3 sm:px-5' : 'gap-3 px-2 sm:px-5'}`}
            data-testid="command-palette-pinned-row"
            data-pinned-columns={useDynamicColumns ? String(activeCommands.length) : '3'}
        >
            {renderedSlots.map((command, index) => {
                if (!command) {
                    return <div key={`empty-${index}`} aria-hidden="true" />;
                }

                const Icon = command.icon ?? Command;
                const title = getCommandTitle(command, t);
                return (
                    <button
                        key={`${index}-${command.id}`}
                        type="button"
                        disabled={isExecuting}
                        onClick={() => onExecute(command)}
                        className={`flex min-w-0 touch-manipulation items-center justify-center gap-2 rounded-full border px-3 py-2 text-xs font-medium shadow-2xl transition-[filter] disabled:pointer-events-none disabled:opacity-45 ${
                            isAndroid ? 'min-h-[44px]' : ''
                        } ${surfaceClassName} ${
                            isDaylight ? 'hover:brightness-95' : 'hover:brightness-125'
                        }`}
                        style={{
                            borderColor,
                            color: 'var(--text-primary)',
                        }}
                        aria-label={t('commandPalette.runPinnedCommand', { command: title })}
                        title={title}
                    >
                        <Icon size={15} className="shrink-0" style={{ color: theme.accentColor }} />
                        <span className="min-w-0 truncate">{title}</span>
                    </button>
                );
            })}
        </div>
    );
};

export default PinnedCommandRow;
