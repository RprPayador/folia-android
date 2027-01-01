import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCommandPaletteCommandEnabled, rankCommands, COMMAND_PALETTE_COMMANDS } from './commandRegistry';
import { OPEN_HOTKEY_INDEX, openHotkeyStroke } from './commands';
import { findCommandsByTrigger } from './search/commandSearchIndex';
import { useTranslation } from 'react-i18next';
import { isRecordableRecentCommand, readRecentCommandIds, recordRecentCommandId, resolveRecentCommandToRecord } from './recentCommands';
import { readCommandFrequencyState, recordCommandUse, type CommandFrequencyState } from './commandFrequency';
import type { CommandPaletteContext, CommandPaletteCommand, CommandPaletteMatch } from './types';
import { resolvePinnedCommandSlots } from '../../stores/pinnedCommandPreferences';
import { FILTER_VIEW_COMMAND_ID } from './commands/filterViewCommand';
import { isPrimaryModifierPressed, isSecondaryModifierPressed } from '../../utils/platform';
import { useSettingsModalStore } from '../../stores/useSettingsModalStore';
import { useAppViewStore } from '../../stores/useAppViewStore';
import { useInteractionSettingsStore } from '../../stores/useInteractionSettingsStore';
import { resolveCustomShortcutCommand } from './customShortcut';
import { useGlobalShortcuts } from './globalShortcuts/useGlobalShortcuts';
import { runGlobalShortcutCommand } from './globalShortcuts/runGlobalShortcutCommand';
import { usePlayerControlSlotSuggestionStore } from '../floating-player/playerControlSlotSuggestionStore';
import { createSlotSuggestionCandidateTracker, type PaletteSessionSource } from '../floating-player/slotSuggestionCandidateTracker';

// src/components/command-palette/useCommandPalette.ts
import { effectiveKeyCode, hasOpenSheet, isCommandPaletteShortcut, isTextEntryTarget, matchesCharacterShortcut } from '../../utils/keyboardTargets';

// Manages palette state, keyboard opening, and selected autocomplete item.

// 实现已移到 src/utils/keyboardTargets.ts（hooks 层也要用，不能让它依赖命令面板模块）。
// 这里保留再导出，原有的 import 点不必改。
export { isTextEntryTarget };

type UseCommandPaletteParams = {
    isBlocked: boolean;
    context?: CommandPaletteContext;
    getContext?: () => CommandPaletteContext;
};

const EMPTY_COMMANDS: CommandPaletteCommand[] = [];
const EMPTY_PINNED_COMMANDS: Array<CommandPaletteCommand | null> = [];
const EMPTY_MATCHES: CommandPaletteMatch[] = [];

export const useCommandPalette = ({
    isBlocked,
    context,
    getContext,
}: UseCommandPaletteParams) => {
    // The search index carries the active locale's title and description alongside English
    // and the generated pinyin, so it is bucketed per language. Only the language tag is read
    // here — displayed text still goes through getCommandTitle / getCommandDescription.
    const { i18n } = useTranslation();
    const locale = i18n.language;
    // Opt-in: `s` normally goes to the filter like any other letter, and the listener who wants it
    // back for the command list has to say so.
    const paletteHotkeyOnFilteringSurface = useInteractionSettingsStore(state => state.gridCommandPaletteHotkey);
    const customShortcutLetter = useInteractionSettingsStore(state => state.customShortcutLetter);
    const customShortcutCommandId = useInteractionSettingsStore(state => state.customShortcutCommandId);
    const customShortcutCommand = useMemo(() => resolveCustomShortcutCommand(
        customShortcutLetter,
        customShortcutCommandId,
        COMMAND_PALETTE_COMMANDS,
    ), [customShortcutLetter, customShortcutCommandId]);
    const [isOpen, setIsOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [matchQuery, setMatchQuery] = useState('');
    const [isComposing, setIsComposing] = useState(false);
    const [activeIndex, setActiveIndex] = useState(0);
    const [activeCommand, setActiveCommand] = useState<CommandPaletteCommand | null>(null);
    const [isExecuting, setIsExecuting] = useState(false);
    const [recentCommandIds, setRecentCommandIds] = useState<string[]>(() => readRecentCommandIds());
    // 使用频次，独立于上面那份 MRU 列表。只在命令执行成功后写一次，读取只发生在挂载时。
    const [frequencyState, setFrequencyState] = useState<CommandFrequencyState>(() => readCommandFrequencyState());
    // 哪一次使用算「在面板里常用」，好拿去问要不要放上进度条；规则见 slotSuggestionCandidateTracker。
    const [slotSuggestionTracker] = useState(createSlotSuggestionCandidateTracker);
    const close = useCallback(() => {
        slotSuggestionTracker.closeSession();
        setIsOpen(false);
        setQuery('');
        setMatchQuery('');
        setIsComposing(false);
        setActiveIndex(0);
        setActiveCommand(null);
        setIsExecuting(false);
    }, [slotSuggestionTracker]);
    const pinnedCommandIds = useSettingsModalStore(state => state.pinnedCommandIds);
    // Event handlers read the live context from here, so their identities do not follow every
    // context tick. While closed, `context` is omitted and `getContext` builds a fresh snapshot on demand.
    const contextRef = useRef<CommandPaletteContext | undefined>(context);
    contextRef.current = context;
    const getContextRef = useRef<(() => CommandPaletteContext) | undefined>(getContext);
    getContextRef.current = getContext;
    const getLiveContext = useCallback((): CommandPaletteContext => {
        if (contextRef.current) {
            return contextRef.current;
        }
        if (getContextRef.current) {
            return getContextRef.current();
        }
        throw new Error('[CommandPalette] Either context or getContext must be provided');
    }, []);
    // Only resolve a render-time context while the palette is open; closed renders stay snapshot-free.
    const resolvedContext = isOpen ? (context ?? getContext?.()) : context;
    /**
     * The available set, with a stable identity.
     *
     * Short-circuited while the palette is closed so background state changes never scan all ~125
     * commands. While open, re-runs on every context change and open to honour getter-backed
     * `isAvailable` predicates, returning the previous array when the enabled set is unchanged.
     */
    const enabledCommandsRef = useRef<CommandPaletteCommand[]>(EMPTY_COMMANDS);
    const enabledCommands = useMemo(() => {
        if (!isOpen || !resolvedContext) {
            enabledCommandsRef.current = EMPTY_COMMANDS;
            return EMPTY_COMMANDS;
        }
        const next = COMMAND_PALETTE_COMMANDS.filter(command => isCommandPaletteCommandEnabled(command, resolvedContext));
        const previous = enabledCommandsRef.current;
        if (next.length === previous.length && next.every((command, index) => command === previous[index])) {
            return previous;
        }
        enabledCommandsRef.current = next;
        return next;
    }, [resolvedContext, isOpen]);
    const availableCommands = useMemo(
        () => (isOpen ? enabledCommands.filter(command => !command.hidden) : EMPTY_COMMANDS),
        [enabledCommands, isOpen],
    );
    const pinnedCommands = useMemo(
        () => (isOpen ? resolvePinnedCommandSlots(pinnedCommandIds, availableCommands) : EMPTY_PINNED_COMMANDS),
        [availableCommands, isOpen, pinnedCommandIds],
    );
    const surface = activeCommand?.surface ?? null;
    // Surfaces drive the input themselves, so they may need the raw value and a way to write
    // both the visible query and the match query at once.
    const commitQuery = useCallback((next: string) => {
        setQuery(next);
        setMatchQuery(next);
        setActiveIndex(0);
    }, []);

    // The three ways a match list gets produced, split apart so that only the one that genuinely
    // needs the live context depends on it, and all three short-circuit when the palette is closed.
    const defaultMatches = useMemo(() => (
        !isOpen || activeCommand
            ? null
            : rankCommands(matchQuery, availableCommands, recentCommandIds, locale, frequencyState.counts)
    ), [isOpen, activeCommand, matchQuery, availableCommands, recentCommandIds, locale, frequencyState]);

    const surfaceMatches = useMemo(() => (
        isOpen && resolvedContext && activeCommand && surface?.buildMatches
            ? surface.buildMatches({ context: resolvedContext, query })
            : null
    ), [isOpen, activeCommand, surface, resolvedContext, query]);

    const inputModeMatches = useMemo(() => {
        if (!isOpen || !activeCommand || surface?.buildMatches) {
            return null;
        }
        const activeInput = surface?.useLiveQuery ? query : matchQuery;
        const activeMatch: CommandPaletteMatch = {
            command: activeCommand,
            score: 100,
            input: activeInput,
        };
        const otherMatches: CommandPaletteMatch[] = COMMAND_PALETTE_COMMANDS
            .filter(cmd => cmd.requiresInput)
            .filter(cmd => cmd.id !== activeCommand.id)
            .filter(cmd => {
                if (cmd.id === 'search-current') return true;
                return false;
            })
            .map((cmd, idx) => ({
                command: cmd,
                score: 90 - idx,
                input: activeInput,
            }));
        return [activeMatch, ...otherMatches];
    }, [isOpen, activeCommand, surface, query, matchQuery]);

    // The preview pass is the only part that has to see the live context, and it is bounded by
    // MAX_COMMAND_MATCHES — short-circuited to a stable empty array while closed.
    const matches = useMemo(() => {
        if (!isOpen || !resolvedContext) {
            return EMPTY_MATCHES;
        }
        const list = defaultMatches ?? surfaceMatches ?? inputModeMatches ?? [];
        return list.map(match => {
            let previewText: string | null = null;
            if (match.command.getPreview && (!match.command.requiresInput || match.input)) {
                previewText = match.command.getPreview(match.input, resolvedContext);
            }
            return {
                ...match,
                previewText,
            };
        });
    }, [isOpen, defaultMatches, surfaceMatches, inputModeMatches, resolvedContext]);

    const activePreview = useMemo(() => {
        if (!isOpen) {
            return null;
        }
        const match = matches[activeIndex];
        return match?.previewText || null;
    }, [isOpen, activeIndex, matches]);

    const open = useCallback(() => {
        if (isBlocked) {
            return;
        }
        slotSuggestionTracker.openSession('user');
        setIsOpen(true);
        setActiveIndex(0);
    }, [isBlocked, slotSuggestionTracker]);

    const recordRecentCommand = useCallback((command: CommandPaletteCommand) => {
        if (isRecordableRecentCommand(command, COMMAND_PALETTE_COMMANDS)) {
            setRecentCommandIds(currentCommandIds => recordRecentCommandId(command.id, currentCommandIds));
            setFrequencyState(currentState => recordCommandUse(command.id, currentState));
            slotSuggestionTracker.recordUse(command.id);
        }
    }, [slotSuggestionTracker]);

    useEffect(() => {
        const commandId = slotSuggestionTracker.takeCandidate(isOpen);
        if (commandId) {
            usePlayerControlSlotSuggestionStore.getState().noteCommandUse(commandId, frequencyState.counts[commandId] ?? 0);
        }
    }, [frequencyState, isOpen, slotSuggestionTracker]);

    const activateInputCommand = useCallback((command: CommandPaletteCommand) => {
        const initialInput = command.getInitialInput?.(getLiveContext()) ?? '';
        recordRecentCommand(command);
        setActiveCommand(command);
        setQuery(initialInput);
        setMatchQuery(initialInput);
        setActiveIndex(0);
    }, [getLiveContext, recordRecentCommand]);

    // Opens the palette straight into one command, used by the per-command openHotkey entries.
    // `source` says who asked: a button outside the palette opening its surface is 'external'.
    const openCommand = useCallback((command: CommandPaletteCommand, source: PaletteSessionSource = 'user') => {
        if (isBlocked || isExecuting) {
            return;
        }

        slotSuggestionTracker.openSession(source);
        setIsOpen(true);
        setIsComposing(false);
        activateInputCommand(command);
    }, [activateInputCommand, isBlocked, isExecuting, slotSuggestionTracker]);

    // Lets a UI surface outside the palette jump straight into one command, without having to
    // import the registry or know how a command is activated.
    const openCommandById = useCallback((commandId: string) => {
        const command = COMMAND_PALETTE_COMMANDS.find(entry => entry.id === commandId);
        if (command) {
            openCommand(command, 'external');
        }
    }, [openCommand]);

    /** Uses the palette's platform, scope and availability gates for buttons outside the palette. */
    const canInvokeCommandById = useCallback((commandId: string) => {
        const command = COMMAND_PALETTE_COMMANDS.find(entry => entry.id === commandId);
        if (!command || !isCommandPaletteCommandEnabled(command, getLiveContext())) {
            return false;
        }
        return command.surface ? !isBlocked && !isExecuting : true;
    }, [getLiveContext, isBlocked, isExecuting]);

    /** Opens surface commands in the palette and directly executes commands without a surface. */
    // Re-asks availability against the live context at click time; `openCommand` applies the
    // blocked / executing gate for surface commands.
    const invokeCommandById = useCallback((commandId: string) => {
        const liveContext = getLiveContext();
        const command = COMMAND_PALETTE_COMMANDS.find(entry => entry.id === commandId);
        if (!command || !isCommandPaletteCommandEnabled(command, liveContext)) {
            return;
        }

        if (command.surface) {
            openCommand(command, 'external');
            return;
        }

        recordRecentCommand(command);
        void command.execute('', liveContext);
    }, [getLiveContext, openCommand, recordRecentCommand]);

    // The desktop app's system-wide playback shortcuts. Asked against the live context like a pinned
    // command, but not recorded: volume and next track pressed dozens of times a day would push
    // everything else out of the palette's recent list and its ranking.
    // Mod commands bound there run through their palette entry like the host's (runGlobalShortcutCommand).
    const runGlobalShortcut = useCallback((commandId: string) => {
        runGlobalShortcutCommand(commandId, getLiveContext());
    }, [getLiveContext]);
    useGlobalShortcuts(runGlobalShortcut);

    const executeMatch = useCallback(async (index: number) => {
        if (isExecuting) {
            return false;
        }

        const match = matches[index];
        if (!match) {
            return false;
        }

        const input = match.input;
        if (match.command.requiresInput && !activeCommand) {
            if (!input) {
                activateInputCommand(match.command);
                return false;
            }
        }

        if (match.command.requiresInput && !input) {
            return false;
        }

        setIsExecuting(true);
        try {
            const didExecute = await match.command.execute(input, getLiveContext());
            if (didExecute) {
                recordRecentCommand(resolveRecentCommandToRecord(match.command, activeCommand));
                if (match.command.closeAfterExecute !== false) {
                    close();
                }
            }
            return didExecute;
        } finally {
            setIsExecuting(false);
        }
    }, [activateInputCommand, close, getLiveContext, activeCommand, matches, isExecuting, recordRecentCommand]);

    const executeCommand = useCallback(async (command: CommandPaletteCommand) => {
        if (isExecuting) {
            return false;
        }
        if (command.requiresInput) {
            activateInputCommand(command);
            return false;
        }

        setIsExecuting(true);
        try {
            const didExecute = await command.execute('', getLiveContext());
            if (didExecute) {
                recordRecentCommand(command);
                if (command.closeAfterExecute !== false) {
                    close();
                }
            }
            return didExecute;
        } finally {
            setIsExecuting(false);
        }
    }, [activateInputCommand, close, getLiveContext, isExecuting, recordRecentCommand]);

    /**
     * Runs one command from outside the palette. A command that takes input or draws its own panel
     * needs the palette on screen to do either; everything else should just happen, without an
     * overlay opening and closing around it.
     */
    const invokeCommand = useCallback((command: CommandPaletteCommand) => {
        if (command.requiresInput || command.surface) {
            openCommand(command);
            return;
        }
        void executeCommand(command);
    }, [executeCommand, openCommand]);

    const executeActive = useCallback(async () => {
        const handled = await surface?.onSubmit?.({
            context: getLiveContext(),
            query,
            setQuery: commitQuery,
            matches,
            activeIndex,
            setActiveIndex,
            isExecuting,
            executeMatch,
            executeCommand,
            close,
        });
        if (handled !== null && handled !== undefined) {
            return handled;
        }
        return executeMatch(activeIndex);
    }, [activeIndex, close, commitQuery, executeCommand, executeMatch, getLiveContext, isExecuting, matches, query, surface]);
    // Surface match lists use live input, so their selection must reset with that same query.
    const selectionQuery = surface?.buildMatches || surface?.useLiveQuery ? query : matchQuery;
    useEffect(() => {
        setActiveIndex(0);
    }, [selectionQuery]);

    // A surface can ask the palette for something without knowing anything about it — a grid
    // restoring a view it had filtered, a click that used to dismiss the box, a button pointed at
    // the command list. Keyed on the request object alone: everything else is read when it fires,
    // and re-running on their identity would reopen the box every time a grid re-registered.
    const paletteRequest = useAppViewStore(state => state.commandPaletteRequest);
    useEffect(() => {
        if (!paletteRequest.seq) {
            return;
        }
        if (paletteRequest.kind === 'root') {
            open();
            return;
        }
        if (paletteRequest.kind === 'command') {
            openCommandById(paletteRequest.commandId);
            return;
        }
        if (paletteRequest.kind === 'filter') {
            const liveFilter = getLiveContext().scope.filter;
            // A surface with its own input (the bravais seam) puts that up instead of the palette's inline box.
            const ownInput = liveFilter?.ownInput;
            if (ownInput) {
                ownInput.open();
                return;
            }
            const liveFilterCommand = liveFilter
                ? COMMAND_PALETTE_COMMANDS.find(command => command.id === FILTER_VIEW_COMMAND_ID) ?? null
                : null;
            if (liveFilterCommand) {
                openCommand(liveFilterCommand);
            }
            return;
        }
        // Only ever takes down the filter box. A request must not close a palette the listener
        // opened for something else.
        if (activeCommand?.surface?.presentation === 'inline') {
            close();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [paletteRequest]);

    // An inline surface is a stand-in for a control that belongs to something else on screen. When
    // that something goes away — a card played from a grid takes the app to the player, and the grid
    // unmounts under the box — there is nothing left to filter, and the palette would otherwise fall
    // back to the full overlay carrying a filter pill that now points at nothing.
    const resolvedScopeFilter = resolvedContext?.scope.filter ?? null;
    useEffect(() => {
        if (!isOpen || resolvedScopeFilter) {
            return;
        }
        if (activeCommand?.surface?.presentation !== 'inline') {
            return;
        }
        close();
    }, [activeCommand, close, resolvedScopeFilter, isOpen]);

    // Execute mode fires as soon as the buffer is unambiguous, so the surface gets a chance to
    // act on every keystroke. The ref keeps one buffer from being judged twice.
    const handledQueryRef = useRef<string | null>(null);
    useEffect(() => {
        if (!isOpen || !resolvedContext || !surface?.onQueryChange) {
            handledQueryRef.current = null;
            return;
        }
        if (handledQueryRef.current === query) {
            return;
        }
        handledQueryRef.current = query;
        void surface.onQueryChange({
            context: resolvedContext,
            query,
            setQuery: commitQuery,
            matches,
            activeIndex,
            setActiveIndex,
            isExecuting,
            executeMatch,
            executeCommand,
            close,
        });
    }, [activeIndex, close, commitQuery, executeCommand, executeMatch, isExecuting, isOpen, matches, query, resolvedContext, surface]);

    // Space-to-pill conversion for commands requiring input
    useEffect(() => {
        if (!isOpen || !resolvedContext || isComposing || activeCommand) {
            return;
        }

        if (query.endsWith(' ')) {
            const trimmed = query.trim();
            if (trimmed) {
                // This effect is not behind the 120ms match debounce — it fires on every raw
                // keystroke — so it must not scan the registry. Going through the search index
                // means the terms that turn into a pill are exactly the terms the `input` tier
                // matches on; the old keyword scan and the ranker could disagree.
                const matchedCmd = findCommandsByTrigger(availableCommands, trimmed, locale)
                    .find(cmd => cmd.requiresInput && isCommandPaletteCommandEnabled(cmd, resolvedContext));
                if (matchedCmd) {
                    activateInputCommand(matchedCmd);
                }
            }
        }
    }, [activateInputCommand, availableCommands, resolvedContext, locale, query, isComposing, isOpen, activeCommand]);

    useEffect(() => {
        if (!isOpen || isComposing) {
            return undefined;
        }

        const timer = window.setTimeout(() => {
            setMatchQuery(query);
        }, 120);

        return () => window.clearTimeout(timer);
    }, [isComposing, isOpen, query]);

    useEffect(() => {
        if (activeIndex >= matches.length) {
            // Preserve a query reset already queued by the effect above before clamping the index.
            setActiveIndex(current => Math.min(current, Math.max(0, matches.length - 1)));
        }
    }, [activeIndex, matches.length]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            // A dialog is drawn over the palette and has the keyboard: under it no key opens the
            // palette or runs a command.
            if (hasOpenSheet()) {
                return;
            }

            let snapshot: CommandPaletteContext | null = null;
            const readContext = () => {
                if (!snapshot) {
                    snapshot = getLiveContext();
                }
                return snapshot;
            };

            // Ordered by who has the stronger claim on the keystroke, not by how the palette is
            // built. A modifier shortcut can never be mistaken for input, so it goes first; a
            // surface that reads bare characters outranks every modifier-free palette key, or the
            // same press would do two things at once.

            // The listener's own shortcut. First, like the other modifier entries, and resolved
            // through the same function the settings picker uses — a binding the picker would
            // refuse cannot fire from a value left in storage.
            const matchesCustomShortcutKey = customShortcutLetter !== null && (
                effectiveKeyCode(event) === `Key${customShortcutLetter.toUpperCase()}`
                || event.key.toLowerCase() === customShortcutLetter
            );
            if (customShortcutCommand
                && event.altKey
                && !isPrimaryModifierPressed(event)
                && !isSecondaryModifierPressed(event)
                && !event.shiftKey
                && matchesCustomShortcutKey
                && isCommandPaletteCommandEnabled(customShortcutCommand, readContext())
            ) {
                if (isBlocked) {
                    return;
                }

                event.preventDefault();
                invokeCommand(customShortcutCommand);
                return;
            }

            // Works everywhere, because it carries a modifier.
            // Software-injected shortcuts may provide the key without a physical key code.
            if (isCommandPaletteShortcut(event)) {
                if (isBlocked) {
                    return;
                }

                event.preventDefault();
                open();
                return;
            }

            // Read the active filter owner and character-key policy lazily; only needed for bare-key and filter dispatch.
            const characterKeyShortcutMode = useInteractionSettingsStore.getState().characterKeyShortcutMode;
            const liveFilter = (contextRef.current ? contextRef.current.scope.filter : useAppViewStore.getState().commandFilter);
            const liveOwnsBareKeys = !liveFilter;
            const liveFilterCommand = liveFilter
                ? COMMAND_PALETTE_COMMANDS.find(command => command.id === FILTER_VIEW_COMMAND_ID) ?? null
                : null;

            // A surface that reads typed characters gets them, whatever they are. This is the home
            // grids' type-to-filter, except that the palette now holds the input — which is what
            // lets one command, one box and one keyword list serve all three of them.
            // Only active when single-character shortcuts are enabled; in `disabled` or `require-modifier`
            // modes, bare typing must not hijack input — users can still open filter via Ctrl/Cmd+K or the UI.
            if (characterKeyShortcutMode === 'enabled' && liveFilterCommand && !isOpen && !event.ctrlKey && !event.altKey && !event.metaKey && !isTextEntryTarget(event.target)) {
                // A surface that draws its own input (the bravais seam) takes the typing itself; the palette only
                // keeps the keys it owns outright (`:` and the opt-in `s`, below).
                const ownInput = liveFilter?.ownInput;
                // An IME announces itself with 'Process' before it has any text; open and let the
                // composition land in the box.
                if (event.key === 'Process' || event.key === 'Unidentified') {
                    if (ownInput) {
                        ownInput.takeKey(event);
                        return;
                    }
                    openCommand(liveFilterCommand);
                    return;
                }
                if (event.key.length === 1) {
                    // A key a command declares as its bare entry — `:` for execute mode — is that
                    // command, not a filter character. Without this the grids swallowed the colon
                    // and execute mode could not be reached from them at all. Checked here rather
                    // than left to the dispatch below, which refuses bare keys wherever a filter
                    // owns them.
                    const bareHotkeyCommand = OPEN_HOTKEY_INDEX.get(openHotkeyStroke({ key: event.key }));
                    if (bareHotkeyCommand && isCommandPaletteCommandEnabled(bareHotkeyCommand, readContext())) {
                        event.preventDefault();
                        invokeCommand(bareHotkeyCommand);
                        return;
                    }
                    if (ownInput) {
                        if (paletteHotkeyOnFilteringSurface && effectiveKeyCode(event) === 'KeyS' && !event.shiftKey) {
                            event.preventDefault();
                            open();
                            return;
                        }
                        // The surface decides whether the keystroke lands in its input or is dropped; a key it
                        // refuses (Space, a reserved key) is left for whoever else listens.
                        ownInput.takeKey(event);
                        return;
                    }
                    // The opening keystroke is deliberately dropped rather than seeded into the
                    // box. Replaying it would put a stray latin character in front of an IME
                    // composition that the same press is already starting — the grids swallowed it
                    // for exactly this reason, and the palette has to keep doing so.
                    event.preventDefault();
                    if (paletteHotkeyOnFilteringSurface && effectiveKeyCode(event) === 'KeyS' && !event.shiftKey) {
                        open();
                        return;
                    }
                    openCommand(liveFilterCommand);
                    return;
                }
            }

            // Commands declare their own entry shortcut; the palette just dispatches them.
            // `ctrl` in a declaration means the platform's primary modifier, so the same entry is
            // Ctrl+P on Windows/Linux and Cmd+P on macOS. Availability is honoured here too, or a
            // hotkey would still reach a command the current state has withdrawn — the queue's
            // ctrl+p during Personal FM, say.
            const isColonKey = (effectiveKeyCode(event) === 'Semicolon' && event.shiftKey) || event.key === ':';
            const colonCommand = isColonKey ? OPEN_HOTKEY_INDEX.get(openHotkeyStroke({ key: ':' })) : undefined;
            if (
                colonCommand
                && matchesCharacterShortcut(event, characterKeyShortcutMode, { allowShift: true, checkBlockingWindow: false })
                && isCommandPaletteCommandEnabled(colonCommand, readContext())
            ) {
                if (isBlocked) {
                    return;
                }

                event.preventDefault();
                invokeCommand(colonCommand);
                return;
            }

            const stroke = openHotkeyStroke({
                key: event.key,
                ctrl: isPrimaryModifierPressed(event),
                alt: event.altKey,
            });
            const strokeCommand = isSecondaryModifierPressed(event) ? undefined : OPEN_HOTKEY_INDEX.get(stroke);
            const hotkeyCommand = strokeCommand && isCommandPaletteCommandEnabled(strokeCommand, readContext())
                ? strokeCommand
                : undefined;
            if (hotkeyCommand) {
                const isBareCharacterHotkey = !hotkeyCommand.openHotkey?.ctrl && !hotkeyCommand.openHotkey?.alt;
                if (isBareCharacterHotkey && !matchesCharacterShortcut(event, characterKeyShortcutMode, { allowShift: true, checkBlockingWindow: false })) {
                    return;
                }
                const needsIdleFocus = !hotkeyCommand.openHotkey?.ctrl;
                if (isBlocked || (needsIdleFocus && !liveOwnsBareKeys) || (needsIdleFocus && isTextEntryTarget(event.target))) {
                    return;
                }

                event.preventDefault();
                invokeCommand(hotkeyCommand);
                return;
            }

            if (effectiveKeyCode(event) !== 'KeyS') {
                return;
            }
            if (!matchesCharacterShortcut(event, characterKeyShortcutMode, { checkBlockingWindow: false })) {
                return;
            }
            if (isBlocked) {
                return;
            }
            if (characterKeyShortcutMode === 'enabled' && !liveOwnsBareKeys) {
                return;
            }

            event.preventDefault();
            open();
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [customShortcutCommand, customShortcutLetter, getLiveContext, invokeCommand, isBlocked, isOpen, open, openCommand, paletteHotkeyOnFilteringSurface]);

    return {
        activeIndex,
        activePreview,
        activeCommand,
        openCommandById,
        canInvokeCommandById,
        invokeCommandById,
        availableCommands,
        setActiveCommand,
        isExecuting,
        close,
        executeActive,
        executeMatch,
        isOpen,
        isComposing,
        matches,
        open,
        pinnedCommands,
        query,
        commitQuery,
        setActiveIndex,
        setIsComposing,
        setMatchQuery,
        setQuery,
        executeCommand,
        executePinnedCommand: executeCommand,
    };
};
