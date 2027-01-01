import { useCallback, useMemo, useRef, type RefObject } from 'react';
import { openCommandPaletteCommand } from '../../../stores/useAppViewStore';
import { useSearchNavigationStore } from '../../../stores/useSearchNavigationStore';
import { buildCommandPaletteContextSnapshot } from '../../../hooks/useCommandPaletteContext';
import { COMMAND_PALETTE_COMMANDS, isCommandPaletteCommandEnabled } from '../../command-palette/commandRegistry';
import { buildAppCommandPaletteContextDeps, type CommandPaletteHostOptions } from './buildAppCommandPaletteContextDeps';
import { fmModeCommandIdNow } from './personalFmPicker';

// src/components/app/command-palette-context/useAppCommandPaletteBridge.ts
// Lightweight command bridge for App-level consumers (AppOverlays, LatticePlaybackProvider,
// WallToolsDockHost, FoliumMainWindowHost). Resolves single commands by id against on-demand
// snapshots without subscribing App to any palette-exclusive Zustand stores.

export type CommandPaletteHostBridge = {
    invokeCommandById: (commandId: string) => void;
    isExecutingRef: RefObject<boolean>;
};

export const useAppCommandPaletteBridge = (options: CommandPaletteHostOptions) => {
    const isSearchOpen = useSearchNavigationStore(state => state.isSearchOpen);
    const isBlocked = options.isSettingsModalOpen
        || (options.currentView === 'home' && isSearchOpen)
        || options.isLyricMatchOpen
        || options.hasPendingUnavailableReplacement;

    const latestOptionsRef = useRef(options);
    latestOptionsRef.current = options;
    const bridgeRef = useRef<CommandPaletteHostBridge | null>(null);

    const getSnapshot = useCallback(() => {
        const current = latestOptionsRef.current;
        return buildCommandPaletteContextSnapshot(
            buildAppCommandPaletteContextDeps(current),
            current.lyricSegmentationActions,
        );
    }, []);

    const canInvokeCommandById = useCallback((commandId: string) => {
        const command = COMMAND_PALETTE_COMMANDS.find(entry => entry.id === commandId);
        if (!command) {
            return false;
        }
        if (!isCommandPaletteCommandEnabled(command, getSnapshot())) {
            return false;
        }
        return command.surface
            ? !isBlocked && !(bridgeRef.current?.isExecutingRef.current ?? false)
            : true;
    // Keyed only on coarse gating state (isBlocked, currentView) so button disabled states update
    // immediately on view/modal changes while keeping stable references across volume/setting ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- options.currentView invalidates view-gated slots
    }, [getSnapshot, isBlocked, options.currentView]);

    const invokeCommandById = useCallback((commandId: string) => {
        if (bridgeRef.current) {
            bridgeRef.current.invokeCommandById(commandId);
            return;
        }
        const command = COMMAND_PALETTE_COMMANDS.find(entry => entry.id === commandId);
        if (!command) {
            return;
        }
        const snapshot = getSnapshot();
        if (!isCommandPaletteCommandEnabled(command, snapshot)) {
            return;
        }
        if (command.surface) {
            openCommandPaletteCommand(commandId);
            return;
        }
        void command.execute('', snapshot);
    }, [getSnapshot]);

    const handleOpenFmModePicker = useMemo(() => (
        options.isPersonalFmModeSupported ? () => openCommandPaletteCommand(fmModeCommandIdNow()) : undefined
    ), [options.isPersonalFmModeSupported]);

    return {
        bridgeRef,
        canInvokeCommandById,
        invokeCommandById,
        handleOpenFmModePicker,
    };
};
