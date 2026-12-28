import type {
    FoliumSourceError,
    FoliumSourcePageStore,
    FoliumText,
} from '@folia/folium';
import {
    createBridgeSourceEnv,
    type BridgeAuthStatus,
    type BridgeProxyRequest,
    type BridgeProxyResponse,
    type BridgeSourceEnv,
    type BridgeSourceTransport,
    type BridgeWebLoginResult,
} from '@folia/folium-source-kit';

// Environment and transport contract injected into the Bandcamp Folium 2 source core.

export type BandcampProxyRequest = BridgeProxyRequest;
export type BandcampProxyResponse = BridgeProxyResponse;
export type BandcampAuthStatus = BridgeAuthStatus;
export type BandcampWebLoginResult = BridgeWebLoginResult;
export type BandcampTransport = BridgeSourceTransport;
export type BandcampSourceEnv = BridgeSourceEnv<FoliumText, FoliumSourceError, FoliumSourcePageStore>;

const envHandle = createBridgeSourceEnv<FoliumText, FoliumSourceError, FoliumSourcePageStore>('Bandcamp');

export const setBandcampEnv = envHandle.setEnv;
export const bandcampEnv = envHandle.getEnv;
export const bandcampTextKey = envHandle.textKey;
export const bandcampTranslate = envHandle.translate;
export const bandcampError = envHandle.error;
