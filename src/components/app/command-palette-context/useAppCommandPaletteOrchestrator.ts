import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { setIsCommandPaletteOpen } from '../../../stores/useAppViewStore';
import { useSearchNavigationStore } from '../../../stores/useSearchNavigationStore';
import type { CommandPaletteContext } from '../../command-palette/types';
import { useCommandPalette } from '../../command-palette/useCommandPalette';
import { buildCommandPaletteContextSnapshot } from '../../../hooks/useCommandPaletteContext';
import {
    buildAppCommandPaletteContextDeps,
    canUseTransitionPerformance,
    type CommandPaletteHostOptions,
} from './buildAppCommandPaletteContextDeps';

// src/components/app/command-palette-context/useAppCommandPaletteOrchestrator.ts
// 命令面板宿主编排 Hook：在独立宿主 <CommandPaletteHost /> 中管理阻塞态、按需快照、
// 打开态活跃上下文衔接与稳定化的 CommandPalette props，关闭态零面板专属 Store 订阅。

export type UseAppCommandPaletteOrchestratorOptions = CommandPaletteHostOptions;

export const useAppCommandPaletteOrchestrator = (options: UseAppCommandPaletteOrchestratorOptions) => {
    const { t } = useTranslation();
    const isSearchOpen = useSearchNavigationStore(state => state.isSearchOpen);
    const isBlocked = options.isSettingsModalOpen
        || (options.currentView === 'home' && isSearchOpen)
        || options.isLyricMatchOpen
        || options.hasPendingUnavailableReplacement;

    const latestOptionsRef = useRef(options);
    latestOptionsRef.current = options;
    const translateRef = useRef<(key: string, fallback?: string) => string>(
        (key, fallback) => t(key, fallback ?? ''),
    );
    translateRef.current = (key, fallback) => t(key, fallback ?? '');

    const [activeContext, setActiveContext] = useState<CommandPaletteContext | null>(null);

    const getCommandPaletteContextSnapshot = useCallback((): CommandPaletteContext => {
        const current = latestOptionsRef.current;
        return buildCommandPaletteContextSnapshot(
            buildAppCommandPaletteContextDeps(current),
            current.lyricSegmentationActions,
            translateRef.current,
        );
    }, []);

    const commandPalette = useCommandPalette({
        isBlocked,
        context: activeContext ?? undefined,
        getContext: getCommandPaletteContextSnapshot,
    });

    // Keep lightweight open-state atom in sync for PlayerPanel without lifting palette state to App.
    useEffect(() => {
        setIsCommandPaletteOpen(commandPalette.isOpen);
    }, [commandPalette.isOpen]);
    useEffect(() => () => {
        setIsCommandPaletteOpen(false);
    }, []);

    // Only build the fresh deps object for CommandPaletteContextSubscriber while the palette is open.
    const activeContextDeps = commandPalette.isOpen ? buildAppCommandPaletteContextDeps(options) : null;

    // Preserve a valid, reference-stable context for CommandPalette while closed (e.g. during exit
    // animations) without rebuilding snapshots on closed-state renders.
    const lastContextRef = useRef<CommandPaletteContext | null>(null);
    if (activeContext) {
        lastContextRef.current = activeContext;
    } else if (commandPalette.isOpen || !lastContextRef.current) {
        lastContextRef.current = getCommandPaletteContextSnapshot();
    }
    const paletteContext = activeContext ?? lastContextRef.current;

    const { setIsComposing, commitQuery } = commandPalette;
    const handleCompositionStart = useCallback(() => {
        setIsComposing(true);
    }, [setIsComposing]);
    const handleCompositionEnd = useCallback((value: string) => {
        setIsComposing(false);
        commitQuery(value);
    }, [commitQuery, setIsComposing]);

    const commandPaletteProps = useMemo(() => ({
        activeIndex: commandPalette.activeIndex,
        activePreview: commandPalette.activePreview,
        activeCommand: commandPalette.activeCommand,
        availableCommands: commandPalette.availableCommands,
        context: paletteContext,
        isDaylight: options.isDaylight,
        isComposing: commandPalette.isComposing,
        isExecuting: commandPalette.isExecuting,
        isOpen: commandPalette.isOpen,
        matches: commandPalette.matches,
        pinnedCommands: commandPalette.pinnedCommands,
        query: commandPalette.query,
        theme: options.theme,
        onActiveCommandChange: commandPalette.setActiveCommand,
        onActiveIndexChange: commandPalette.setActiveIndex,
        onClose: commandPalette.close,
        onCompositionEnd: handleCompositionEnd,
        onCompositionStart: handleCompositionStart,
        onExecuteActive: commandPalette.executeActive,
        onExecuteMatch: commandPalette.executeMatch,
        onExecutePinnedCommand: commandPalette.executePinnedCommand,
        onQueryChange: commandPalette.setQuery,
        onQueryCommit: commandPalette.commitQuery,
    }), [
        commandPalette.activeIndex,
        commandPalette.activePreview,
        commandPalette.activeCommand,
        commandPalette.availableCommands,
        paletteContext,
        options.isDaylight,
        commandPalette.isComposing,
        commandPalette.isExecuting,
        commandPalette.isOpen,
        commandPalette.matches,
        commandPalette.pinnedCommands,
        commandPalette.query,
        options.theme,
        commandPalette.setActiveCommand,
        commandPalette.setActiveIndex,
        commandPalette.close,
        handleCompositionEnd,
        handleCompositionStart,
        commandPalette.executeActive,
        commandPalette.executeMatch,
        commandPalette.executePinnedCommand,
        commandPalette.setQuery,
        commandPalette.commitQuery,
    ]);

    return {
        canUseTransitionPerformance,
        activeContextDeps,
        getCommandPaletteContextSnapshot,
        commandPalette,
        commandPaletteProps,
        setActiveContext,
    };
};
