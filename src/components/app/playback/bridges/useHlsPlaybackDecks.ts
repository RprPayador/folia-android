import { useEffect, useRef, useState } from 'react';
import {
    destroyHlsDeckElement,
    isHlsAudioUrl,
    syncHlsDeckElement,
} from '../../../../services/hlsAudioPlayback';

// Synchronizes Folia's dual automix `<audio>` decks with `hls.js` when a deck receives an HLS stream URL,
// ensuring immediate teardown on track change, stop, or unmount while keeping non-HLS streams on native `<audio>`.

interface UseHlsPlaybackDecksParams {
    deckAElement: HTMLAudioElement | null;
    deckBElement: HTMLAudioElement | null;
    deckASrc: string | undefined;
    deckBSrc: string | undefined;
    onActiveDeckFatalError?: (element: HTMLAudioElement, sourceUrl: string) => void;
}

export function useHlsPlaybackDecks({
    deckAElement,
    deckBElement,
    deckASrc,
    deckBSrc,
    onActiveDeckFatalError,
}: UseHlsPlaybackDecksParams) {
    const [hlsReadyRevision, setHlsReadyRevision] = useState(0);
    const fatalRef = useRef(onActiveDeckFatalError);
    fatalRef.current = onActiveDeckFatalError;

    const prevDeckARef = useRef<HTMLAudioElement | null>(null);
    const prevDeckBRef = useRef<HTMLAudioElement | null>(null);

    useEffect(() => {
        if (prevDeckARef.current && prevDeckARef.current !== deckAElement) {
            destroyHlsDeckElement(prevDeckARef.current);
        }
        prevDeckARef.current = deckAElement;

        if (!deckAElement) return;
        syncHlsDeckElement(deckAElement, deckASrc, {
            onManifestParsed: () => setHlsReadyRevision(rev => rev + 1),
            onFatalError: () => {
                if (deckASrc) fatalRef.current?.(deckAElement, deckASrc);
            },
        });
    }, [deckAElement, deckASrc]);

    useEffect(() => {
        if (prevDeckBRef.current && prevDeckBRef.current !== deckBElement) {
            destroyHlsDeckElement(prevDeckBRef.current);
        }
        prevDeckBRef.current = deckBElement;

        if (!deckBElement) return;
        syncHlsDeckElement(deckBElement, deckBSrc, {
            onManifestParsed: () => setHlsReadyRevision(rev => rev + 1),
            onFatalError: () => {
                if (deckBSrc) fatalRef.current?.(deckBElement, deckBSrc);
            },
        });
    }, [deckBElement, deckBSrc]);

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
