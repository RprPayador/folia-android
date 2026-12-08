import type { FoliumClientApi, FoliumSourceHandle } from '@folia/folium';
import { createSource, disposeSource } from '../core';

// Desktop Folium 2 client entry for the SoundCloud source mod.

export default function activate(folium: FoliumClientApi): () => void {
    let handle: FoliumSourceHandle | null = null;
    handle = folium.sources.register(createSource({
        modId: folium.modId,
        text: (key, params) => folium.i18n.key(key, params),
        translate: (key, params) => folium.i18n.text(key, params),
        error: (code, message, details) => folium.sources.error(code, message, details),
        isPureMusicText: (text) => folium.lyrics.isPureMusicText(text),
        pageStore: (sourceId) => folium.sources.pageStore(sourceId),
    }));
    return () => {
        handle?.unregister();
        handle = null;
        disposeSource();
    };
}
