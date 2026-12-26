import type {
    FoliumSourceError,
    FoliumSourceErrorCode,
    FoliumSourceErrorDetails,
    FoliumSourcePageStore,
    FoliumText,
} from '@folia/folium';

// Environment and transport contract injected into the Bandcamp Folium 2 source core.

export interface BandcampProxyRequest {
    method?: 'GET' | 'POST';
    url: string;
    headers?: Record<string, string>;
    body?: string;
    includeAuth?: boolean;
    timeoutMs?: number;
}

export interface BandcampProxyResponse {
    ok: boolean;
    status: number;
    statusText: string;
    bodyText: string;
    contentType?: string;
    finalUrl?: string;
    errorCode?: string;
    errorMessage?: string;
}

export interface BandcampAuthStatus {
    hasCookie: boolean;
    updatedAt: number | null;
}

export interface BandcampWebLoginResult extends BandcampAuthStatus {
    status: 'authenticated' | 'cancelled' | 'failed';
    errorCode?: string | null;
    errorMessage?: string | null;
    url?: string | null;
}

export interface BandcampTransport {
    request(input: BandcampProxyRequest): Promise<BandcampProxyResponse>;
    getAuthStatus(): Promise<BandcampAuthStatus>;
    saveCookie(cookie: string): Promise<BandcampAuthStatus>;
    clearAuth(): Promise<BandcampAuthStatus>;
    openWebLogin(): Promise<BandcampWebLoginResult>;
}

export interface BandcampSourceEnv {
    modId: string;
    text(key: string, params?: Record<string, string | number>): FoliumText;
    translate(key: string, params?: Record<string, string | number>): string;
    error(code: FoliumSourceErrorCode, message: string, details?: FoliumSourceErrorDetails): FoliumSourceError;
    isPureMusicText(text: string | null | undefined): boolean;
    pageStore(sourceId: string): FoliumSourcePageStore;
    transport?: BandcampTransport;
}

let currentEnv: BandcampSourceEnv | null = null;

export const setBandcampEnv = (env: BandcampSourceEnv): void => {
    currentEnv = env;
};

export const bandcampEnv = (): BandcampSourceEnv => {
    if (!currentEnv) {
        throw new Error('[Bandcamp] Source environment is not initialized');
    }
    return currentEnv;
};

export const bandcampTextKey = (key: string, params?: Record<string, string | number>): FoliumText => (
    bandcampEnv().text(key, params)
);

export const bandcampTranslate = (key: string, params?: Record<string, string | number>): string => (
    bandcampEnv().translate(key, params)
);

export const bandcampError = (
    code: FoliumSourceErrorCode,
    message: string,
    details?: FoliumSourceErrorDetails,
): FoliumSourceError => bandcampEnv().error(code, message, details);
