import { describe, expect, it } from 'vitest';
import {
    isStartupLatticeDeferred,
    parseLastAppViewSnapshot,
    resolveInitialNavigationPlan,
    resolveStartupView,
    resolvePlayerCapsuleNavigationTarget,
    serializeLastAppViewSnapshot,
    shouldNavigatePlayerBackThroughHistory,
    shouldReplacePlayerNavigation,
    type NavigationHistoryState,
} from '@/hooks/useAppNavigation';

// test/unit/navigation/appNavigationHistory.test.ts
// Guards player-back behavior so collection pages are popped instead of duplicated.

const state = (
    view: NavigationHistoryState['view'],
    appHistoryIndex: number,
): NavigationHistoryState => ({
    view,
    appHistoryIndex,
    search: null,
    collection: null,
});

describe('player navigation history', () => {
    it('returns through browser history when the player was opened from an app page', () => {
        expect(shouldNavigatePlayerBackThroughHistory(state('player', 2))).toBe(true);
    });

    it('uses the direct-home fallback for a player startup entry', () => {
        expect(shouldNavigatePlayerBackThroughHistory(state('player', 0))).toBe(false);
    });

    it('does not treat a home entry as player back navigation', () => {
        expect(shouldNavigatePlayerBackThroughHistory(state('home', 2))).toBe(false);
    });

    it('replaces the current entry when navigating to an already active player', () => {
        expect(shouldReplacePlayerNavigation(state('player', 2))).toBe(true);
    });

    it('pushes a new entry when opening the player from home', () => {
        expect(shouldReplacePlayerNavigation(state('home', 2))).toBe(false);
    });
});

describe('player capsule navigation', () => {
    it('opens Lattice from any non-Lattice page when it is the configured entry view', () => {
        expect(resolvePlayerCapsuleNavigationTarget('home', 'lattice')).toBe('lattice');
        expect(resolvePlayerCapsuleNavigationTarget('player', 'lattice')).toBe('lattice');
    });

    it('does not navigate away when the progress bar already belongs to Lattice', () => {
        expect(resolvePlayerCapsuleNavigationTarget('lattice', 'lattice')).toBeNull();
    });
});

describe('startup view resolution', () => {
    const base = { openPlayerOnLaunch: true, playbackEntryView: 'player' as const, queueLength: 3 };

    it('opens home when the setting is off, whatever the entry preference is', () => {
        expect(resolveStartupView({ ...base, openPlayerOnLaunch: false, playbackEntryView: 'lattice' })).toBe('home');
    });

    it('opens the player when the preference is player', () => {
        expect(resolveStartupView(base)).toBe('player');
    });

    it('opens Lattice when the preference is Lattice and the queue has songs', () => {
        expect(resolveStartupView({ ...base, playbackEntryView: 'lattice' })).toBe('lattice');
    });

    it('falls back to the player on an empty queue', () => {
        expect(resolveStartupView({ ...base, playbackEntryView: 'lattice', queueLength: 0 })).toBe('player');
    });

    it('marks only a Lattice launch as deferrable', () => {
        expect(isStartupLatticeDeferred({ openPlayerOnLaunch: true, playbackEntryView: 'lattice' })).toBe(true);
        expect(isStartupLatticeDeferred({ openPlayerOnLaunch: true, playbackEntryView: 'player' })).toBe(false);
        expect(isStartupLatticeDeferred({ openPlayerOnLaunch: false, playbackEntryView: 'lattice' })).toBe(false);
    });
});

describe('last app view snapshot normalization and initial navigation plan', () => {
    it('serializes and parses versioned view snapshots including latticeSource', () => {
        expect(parseLastAppViewSnapshot(serializeLastAppViewSnapshot('home'))).toEqual({ v: 1, view: 'home' });
        expect(parseLastAppViewSnapshot(serializeLastAppViewSnapshot('player'))).toEqual({ v: 1, view: 'player' });
        expect(parseLastAppViewSnapshot(serializeLastAppViewSnapshot('lattice', 'explore'))).toEqual({
            v: 1,
            view: 'lattice',
            latticeSource: 'explore',
        });
        expect(parseLastAppViewSnapshot(serializeLastAppViewSnapshot('lattice'))).toEqual({
            v: 1,
            view: 'lattice',
            latticeSource: 'queue',
        });
    });

    it('accepts legacy plain string values and rejects corrupted or unknown payloads', () => {
        expect(parseLastAppViewSnapshot('player')).toEqual({ v: 1, view: 'player' });
        expect(parseLastAppViewSnapshot('lattice')).toEqual({ v: 1, view: 'lattice', latticeSource: 'queue' });
        expect(parseLastAppViewSnapshot(null)).toBeNull();
        expect(parseLastAppViewSnapshot('')).toBeNull();
        expect(parseLastAppViewSnapshot('{broken')).toBeNull();
        expect(parseLastAppViewSnapshot(JSON.stringify({ v: 2, view: 'player' }))).toBeNull();
        expect(parseLastAppViewSnapshot(JSON.stringify({ v: 1, view: 'unknown' }))).toBeNull();
        expect(parseLastAppViewSnapshot(JSON.stringify({ v: 1, view: 'lattice', latticeSource: 'bad' }))).toBeNull();
    });

    it('restores view snapshot only on Android savedInstanceState recreation without pending external intent', () => {
        const restoredExplore = resolveInitialNavigationPlan({
            isAndroid: true,
            isRestoredFromSavedState: true,
            hasPendingExternalIntent: false,
            lastAppViewSnapshot: { v: 1, view: 'lattice', latticeSource: 'explore' },
            openPlayerOnLaunch: false,
            playbackEntryView: 'player',
            queueLength: 0,
        });
        expect(restoredExplore).toEqual({
            view: 'lattice',
            latticeSource: 'explore',
            shouldRestoreAndroidUiSnapshot: true,
            shouldClearAndroidUiSnapshot: false,
            shouldResetLocalNavigationContext: false,
            deferLatticeUpgrade: false,
        });

        const deferredQueueLattice = resolveInitialNavigationPlan({
            isAndroid: true,
            isRestoredFromSavedState: true,
            hasPendingExternalIntent: false,
            lastAppViewSnapshot: { v: 1, view: 'lattice', latticeSource: 'queue' },
            openPlayerOnLaunch: false,
            playbackEntryView: 'player',
            queueLength: 0,
        });
        expect(deferredQueueLattice).toEqual({
            view: 'player',
            shouldRestoreAndroidUiSnapshot: true,
            shouldClearAndroidUiSnapshot: false,
            shouldResetLocalNavigationContext: false,
            deferLatticeUpgrade: true,
        });

        const externalIntentPriority = resolveInitialNavigationPlan({
            isAndroid: true,
            isRestoredFromSavedState: true,
            hasPendingExternalIntent: true,
            lastAppViewSnapshot: { v: 1, view: 'player' },
            openPlayerOnLaunch: false,
            playbackEntryView: 'player',
            queueLength: 2,
        });
        expect(externalIntentPriority).toEqual({
            view: 'home',
            shouldRestoreAndroidUiSnapshot: false,
            shouldClearAndroidUiSnapshot: true,
            shouldResetLocalNavigationContext: true,
            deferLatticeUpgrade: false,
        });

        const coldStart = resolveInitialNavigationPlan({
            isAndroid: true,
            isRestoredFromSavedState: false,
            hasPendingExternalIntent: false,
            lastAppViewSnapshot: { v: 1, view: 'player' },
            openPlayerOnLaunch: false,
            playbackEntryView: 'player',
            queueLength: 2,
        });
        expect(coldStart).toEqual({
            view: 'home',
            shouldRestoreAndroidUiSnapshot: false,
            shouldClearAndroidUiSnapshot: true,
            shouldResetLocalNavigationContext: true,
            deferLatticeUpgrade: false,
        });
    });
});
