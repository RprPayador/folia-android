import { useEffect, useRef, useState } from 'react';
import {
    destroyHlsDeckElement,
    isHlsAudioUrl,
    syncHlsDeckElement,
    type HlsFatalErrorDetail,
} from '../../../../services/hlsAudioPlayback';
import type { AutomixDeckId } from '../../../../services/automix/automixSession';

// Synchronizes Folia's dual automix `<audio>` decks with `hls.js` when a deck receives an HLS stream URL,
// ensuring immediate teardown on track change, stop, or unmount while keeping non-HLS streams on native `<audio>`.

interface UseHlsPlaybackDecksParams {
    deckAElement: HTMLAudioElement | null;
    deckBElement: HTMLAudioElement | null;
    deckASrc: string | undefined;
    deckBSrc: string | undefined;
    activeDeck?: AutomixDeckId;
    reloadToken?: number;
    onActiveDeckFatalError?: (element: HTMLAudioElement, sourceUrl: string, detail: HlsFatalErrorDetail) => void;
}

export function useHlsPlaybackDecks({
    deckAElement,
    deckBElement,
    deckASrc,
    deckBSrc,
    activeDeck,
    reloadToken = 0,
    onActiveDeckFatalError,
}: UseHlsPlaybackDecksParams) {
    const [hlsReadyRevision, setHlsReadyRevision] = useState(0);
    const fatalRef = useRef(onActiveDeckFatalError);
    fatalRef.current = onActiveDeckFatalError;

    const prevDeckARef = useRef<HTMLAudioElement | null>(null);
    const prevDeckBRef = useRef<HTMLAudioElement | null>(null);
    const prevDeckASrcRef = useRef<string | undefined>(undefined);
    const prevDeckBSrcRef = useRef<string | undefined>(undefined);
    const prevDeckAReloadTokenRef = useRef<number>(reloadToken);
    const prevDeckBReloadTokenRef = useRef<number>(reloadToken);

    useEffect(() => {
        const elementChanged = prevDeckARef.current !== deckAElement;
        const srcChanged = prevDeckASrcRef.current !== deckASrc;
        const reloadRequested = prevDeckAReloadTokenRef.current !== reloadToken;
        prevDeckAReloadTokenRef.current = reloadToken;
        const forceReload = reloadRequested && (activeDeck === undefined || activeDeck === 'A');

        if (prevDeckARef.current && elementChanged) {
            destroyHlsDeckElement(prevDeckARef.current);
        }
        prevDeckARef.current = deckAElement;
        prevDeckASrcRef.current = deckASrc;

        if (!deckAElement) return;
        if (!elementChanged && !srcChanged && !forceReload) return;
        syncHlsDeckElement(deckAElement, deckASrc, {
            onManifestParsed: () => setHlsReadyRevision(rev => rev + 1),
            onFatalError: (detail) => {
                if (deckASrc) fatalRef.current?.(deckAElement, deckASrc, detail);
            },
        }, { forceReload });
    }, [activeDeck, deckAElement, deckASrc, reloadToken]);

    useEffect(() => {
        const elementChanged = prevDeckBRef.current !== deckBElement;
        const srcChanged = prevDeckBSrcRef.current !== deckBSrc;
        const reloadRequested = prevDeckBReloadTokenRef.current !== reloadToken;
        prevDeckBReloadTokenRef.current = reloadToken;
        const forceReload = reloadRequested && (activeDeck === undefined || activeDeck === 'B');

        if (prevDeckBRef.current && elementChanged) {
            destroyHlsDeckElement(prevDeckBRef.current);
        }
        prevDeckBRef.current = deckBElement;
        prevDeckBSrcRef.current = deckBSrc;

        if (!deckBElement) return;
        if (!elementChanged && !srcChanged && !forceReload) return;
        syncHlsDeckElement(deckBElement, deckBSrc, {
            onManifestParsed: () => setHlsReadyRevision(rev => rev + 1),
            onFatalError: (detail) => {
                if (deckBSrc) fatalRef.current?.(deckBElement, deckBSrc, detail);
            },
        }, { forceReload });
    }, [activeDeck, deckBElement, deckBSrc, reloadToken]);

    useEffect(() => () => {
        destroyHlsDeckElement(prevDeckARef.current);
        destroyHlsDeckElement(prevDeckBRef.current);
    }, []);

    return {
        hlsReadyRevision,
        isDeckAHls: isHlsAudioUrl(deckASrc),
        isDeckBHls: isHlsAudioUrl(deckBSrc),
    };
}
