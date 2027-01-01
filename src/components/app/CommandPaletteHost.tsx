import { useLayoutEffect, useRef, type RefObject } from 'react';
import CommandPalette from '../command-palette/CommandPalette';
import { CommandPaletteContextSubscriber } from '../../hooks/useCommandPaletteContext';
import { useAppCommandPaletteOrchestrator } from './command-palette-context/useAppCommandPaletteOrchestrator';
import type { CommandPaletteHostOptions } from './command-palette-context/buildAppCommandPaletteContextDeps';
import type { CommandPaletteHostBridge } from './command-palette-context/useAppCommandPaletteBridge';

// src/components/app/CommandPaletteHost.tsx
// Independent sibling host of AddToPlaylistHost that isolates command palette orchestration,
// keyboard/global shortcut listeners, and open-only Zustand subscriptions away from App.

export type CommandPaletteHostProps = {
    options: CommandPaletteHostOptions;
    bridgeRef: RefObject<CommandPaletteHostBridge | null>;
};

export const CommandPaletteHost = ({ options, bridgeRef }: CommandPaletteHostProps) => {
    const {
        activeContextDeps,
        commandPalette,
        commandPaletteProps,
        setActiveContext,
    } = useAppCommandPaletteOrchestrator(options);

    const isExecutingRef = useRef(commandPalette.isExecuting);
    isExecutingRef.current = commandPalette.isExecuting;

    useLayoutEffect(() => {
        bridgeRef.current = {
            invokeCommandById: commandPalette.invokeCommandById,
            isExecutingRef,
        };
        return () => {
            bridgeRef.current = null;
        };
    }, [bridgeRef, commandPalette.invokeCommandById]);

    return (
        <>
            {commandPalette.isOpen && activeContextDeps && (
                <CommandPaletteContextSubscriber
                    deps={activeContextDeps}
                    lyricSegmentationActions={options.lyricSegmentationActions}
                    onContextChange={setActiveContext}
                />
            )}
            <CommandPalette {...commandPaletteProps} />
        </>
    );
};

export default CommandPaletteHost;
