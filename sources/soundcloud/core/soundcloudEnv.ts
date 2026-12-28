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

// Environment and transport contract injected into the SoundCloud Folium 2 source core.

export type SoundCloudProxyRequest = BridgeProxyRequest;
export type SoundCloudProxyResponse = BridgeProxyResponse;
export type SoundCloudAuthStatus = BridgeAuthStatus;
export type SoundCloudWebLoginResult = BridgeWebLoginResult;
export type SoundCloudTransport = BridgeSourceTransport;
export type SoundCloudSourceEnv = BridgeSourceEnv<FoliumText, FoliumSourceError, FoliumSourcePageStore>;

const envHandle = createBridgeSourceEnv<FoliumText, FoliumSourceError, FoliumSourcePageStore>('SoundCloud');

export const setSoundCloudEnv = envHandle.setEnv;
export const soundcloudEnv = envHandle.getEnv;
export const soundcloudTextKey = envHandle.textKey;
export const soundcloudTranslate = envHandle.translate;
export const soundcloudError = envHandle.error;
