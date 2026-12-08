import source from 'virtual:folia-source/bandcamp';
import { COVER_HOSTS, createSource } from '../../../../sources/bandcamp/core';
import { createAndroidSourceProxyClient } from '../../androidSourceProxy';
import { registerFoliumWebSource } from './foliumWebSource';

// Web and Android build registration for Bandcamp, backed by the generic Android native source HTTP proxy
// and same-origin proxied covers (*.bcbits.com) for CORS-safe Canvas color extraction.

/** Registers Bandcamp on the web/Android build; hands back its host ids. */
export const registerWebSource = (): string[] => registerFoliumWebSource({
    package: source,
    create: env => createSource({
        ...env,
        transport: createAndroidSourceProxyClient(source.manifest.id),
    }),
    proxiedCoverHosts: COVER_HOSTS,
});
