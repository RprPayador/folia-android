import type {
    FoliumSourceError,
    FoliumSourceErrorCode,
    FoliumSourceErrorDetails,
    FoliumSourcePageStore,
    FoliumText,
} from '@folia/folium';

// Environment and transport contract injected into the SoundCloud Folium 2 source core.

export interface SoundCloudProxyRequest {
    method?: 'GET' | 'POST';
    url: string;
    headers?: Record<string, string>;
    body?: string;
    includeAuth?: boolean;
    timeoutMs?: number;
}

export interface SoundCloudProxyResponse {
    ok: boolean;
    status: number;
    statusText: string;
    bodyText: string;
    contentType?: string;
    finalUrl?: string;
    errorCode?: string;
    errorMessage?: string;
}

export interface SoundCloudAuthStatus {
    hasCookie: boolean;
    updatedAt: number | null;
}

export interface SoundCloudWebLoginResult extends SoundCloudAuthStatus {
    status: 'authenticated' | 'cancelled' | 'failed';
    errorCode?: string | null;
    errorMessage?: string | null;
    url?: string | null;
}

export interface SoundCloudTransport {
    request(input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse>;
    getAuthStatus(): Promise<SoundCloudAuthStatus>;
    saveCookie(cookie: string): Promise<SoundCloudAuthStatus>;
    clearAuth(): Promise<SoundCloudAuthStatus>;
    openWebLogin(): Promise<SoundCloudWebLoginResult>;
}

export interface SoundCloudSourceEnv {
    modId: string;
    text(key: string, params?: Record<string, string | number>): FoliumText;
    translate(key: string, params?: Record<string, string | number>): string;
    error(code: FoliumSourceErrorCode, message: string, details?: FoliumSourceErrorDetails): FoliumSourceError;
    isPureMusicText(text: string | null | undefined): boolean;
    pageStore(sourceId: string): FoliumSourcePageStore;
    transport?: SoundCloudTransport;
}

let currentEnv: SoundCloudSourceEnv | null = null;

export const setSoundCloudEnv = (env: SoundCloudSourceEnv): void => {
    currentEnv = env;
};

export const soundcloudEnv = (): SoundCloudSourceEnv => {
    if (!currentEnv) {
        throw new Error('[SoundCloud] Source environment is not initialized');
    }
    return currentEnv;
};

export const soundcloudTextKey = (key: string, params?: Record<string, string | number>): FoliumText => (
    soundcloudEnv().text(key, params)
);

export const soundcloudTranslate = (key: string, params?: Record<string, string | number>): string => (
    soundcloudEnv().translate(key, params)
);

export const soundcloudError = (
    code: FoliumSourceErrorCode,
    message: string,
    details?: FoliumSourceErrorDetails,
): FoliumSourceError => soundcloudEnv().error(code, message, details);
