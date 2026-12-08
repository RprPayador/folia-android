import source from 'virtual:folia-source/soundcloud';
import { COVER_HOSTS, createSource } from '../../../../sources/soundcloud/core';
import { createAndroidSourceProxyClient } from '../../androidSourceProxy';
import { registerFoliumWebSource } from './foliumWebSource';

// Web and Android build registration for SoundCloud, backed by the generic Android native source HTTP proxy
// and same-origin proxied covers (*.sndcdn.com) for CORS-safe Canvas color extraction.

/** Registers SoundCloud on the web/Android build; hands back its host ids. */
export const registerWebSource = (): string[] => registerFoliumWebSource({
    package: source,
    create: env => createSource({
        ...env,
        transport: createAndroidSourceProxyClient(source.manifest.id),
    }),
    proxiedCoverHosts: COVER_HOSTS,
});
