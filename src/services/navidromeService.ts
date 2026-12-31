import {
    NavidromeConfig,
    SubsonicResponse,
    SubsonicAlbum,
    SubsonicSong,
    AlbumList2Response,
    AlbumResponse,
    SongResponse,
    PingResponse,
    LyricsResponse,
    Search3Response,
    NavidromeSong,
    LyricsBySongIdResponse,
    StructuredLyric,
    PlaylistsResponse,
    PlaylistResponse,
    CreatePlaylistResponse,
    SubsonicPlaylist,
    RandomSongsResponse,
    Starred2Response,
    ArtistsIndexResponse,
    ArtistResponse,
    SubsonicArtist,
    OpenSubsonicExtension,
    OpenSubsonicExtensionsResponse,
    UserResponse,
    MusicFoldersResponse,
    LicenseResponse,
    NavidromeCapabilities,
    NavidromeServerProfile,
    NavidromeErrorInfo,
    NavidromeSubsonicErrorKind,
} from '../types/navidrome';
import md5 from 'blueimp-md5';
import {
    getStoredBoolean,
    readStoredJson,
    readStoredString,
    removeStoredKey,
    setStoredBoolean,
    setStoredJson,
    setStoredString,
} from '../stores/storagePrimitives';

const SUBSONIC_AUTH_ERROR_CODES = new Set([40, 41, 42, 43, 44, 50]);

export const isNavidromeAuthErrorCode = (code: number | undefined): boolean => (
    typeof code === 'number' && SUBSONIC_AUTH_ERROR_CODES.has(code)
);

/** Structured error thrown by Navidrome / Subsonic requests across read, probe, and write paths. */
export class NavidromeSubsonicError extends Error {
    readonly kind: NavidromeSubsonicErrorKind;
    readonly subsonicCode?: number;
    readonly httpStatus?: number;
    readonly endpoint?: string;

    constructor(info: NavidromeErrorInfo, options?: { cause?: unknown }) {
        super(info.message, options);
        this.name = 'NavidromeSubsonicError';
        this.kind = info.kind;
        this.subsonicCode = info.subsonicCode;
        this.httpStatus = info.httpStatus;
        this.endpoint = info.endpoint;
    }
}

export const isNavidromeSubsonicError = (error: unknown): error is NavidromeSubsonicError => (
    error instanceof NavidromeSubsonicError
);

export const toNavidromeErrorInfo = (error: unknown, endpoint?: string): NavidromeErrorInfo => {
    if (error instanceof NavidromeSubsonicError) {
        return {
            kind: error.kind,
            message: error.message,
            ...(error.subsonicCode !== undefined ? { subsonicCode: error.subsonicCode } : {}),
            ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
            ...(error.endpoint !== undefined ? { endpoint: error.endpoint } : endpoint ? { endpoint } : {}),
        };
    }
    if (error instanceof Error) {
        return {
            kind: 'unknown',
            message: error.message || 'Unknown Navidrome error',
            ...(endpoint ? { endpoint } : {}),
        };
    }
    return {
        kind: 'unknown',
        message: typeof error === 'string' && error.trim() ? error.trim() : 'Unknown Navidrome error',
        ...(endpoint ? { endpoint } : {}),
    };
};

// LocalStorage key for config
const CONFIG_KEY = 'navidrome_config';
const ENABLED_KEY = 'navidrome_enabled';
const SERVER_PROFILE_KEY = 'navidrome_server_profile';
// 配置从哪来：'server' 表示 Docker 预置写入的，缺省是用户自己填的。预置只覆盖前者。
const CONFIG_ORIGIN_KEY = 'navidrome_config_origin';
// 用户在这个浏览器里清除过配置：之后不再自动套用 Docker 预置，免得刚登出一刷新又登回去。
const PRESET_DISMISSED_KEY = 'navidrome_server_preset_dismissed';
const MAX_STABLE_URL_SALT_CACHE_ENTRIES = 512;
type SubsonicParamPrimitive = string | number | boolean;
type SubsonicParamValue = SubsonicParamPrimitive | SubsonicParamPrimitive[];

// Monotonically increasing generation for Navidrome configuration changes (save / clear / preset restore).
let navidromeConfigGeneration = 0;
const navidromeConfigListeners = new Set<() => void>();

export const getNavidromeConfigGeneration = (): number => navidromeConfigGeneration;

export const subscribeNavidromeConfigChanges = (listener: () => void): (() => void) => {
    navidromeConfigListeners.add(listener);
    return () => {
        navidromeConfigListeners.delete(listener);
    };
};

const notifyNavidromeConfigChanged = (): void => {
    navidromeConfigGeneration += 1;
    [...navidromeConfigListeners].forEach((listener) => {
        try {
            listener();
        } catch (error) {
            console.warn('[Navidrome] Config change listener failed:', error);
        }
    });
};

/** Canonical server URL for identity comparison: strips trailing slashes and normalizes origin. */
export const normalizeNavidromeServerUrl = (url: string): string => {
    const trimmed = url.trim().replace(/\/+$/, '');
    try {
        const parsed = new URL(trimmed);
        return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
        return trimmed;
    }
};

/** Canonical identity key for a Navidrome server + username pair. */
export const getNavidromeServerIdentityKey = (
    config: Pick<NavidromeConfig, 'serverUrl' | 'username'> | null | undefined,
): string | null => {
    if (!config) return null;
    return JSON.stringify([normalizeNavidromeServerUrl(config.serverUrl), config.username]);
};

export const isSameNavidromeServerIdentity = (
    a: Pick<NavidromeConfig, 'serverUrl' | 'username'> | null | undefined,
    b: Pick<NavidromeConfig, 'serverUrl' | 'username'> | null | undefined,
): boolean => getNavidromeServerIdentityKey(a) === getNavidromeServerIdentityKey(b);

// Check if Navidrome is enabled
export const isNavidromeEnabled = (): boolean => getStoredBoolean(ENABLED_KEY, false);

// Set Navidrome enabled state
export const setNavidromeEnabled = (enabled: boolean): void => {
    setStoredBoolean(ENABLED_KEY, enabled);
};

// Get stored configuration
export const getNavidromeConfig = (): NavidromeConfig | null => {
    const parsed = readStoredJson(CONFIG_KEY, (error) => {
        console.error('[Navidrome] Failed to parse config:', error);
    });
    return parsed && typeof parsed === 'object' ? parsed as NavidromeConfig : null;
};

export type NavidromeConfigOrigin = 'manual' | 'server';

export const hasNavidromeEnabledPreference = (): boolean => readStoredString(ENABLED_KEY) !== null;

export const getNavidromeConfigOrigin = (): NavidromeConfigOrigin => (
    readStoredString(CONFIG_ORIGIN_KEY) === 'server' ? 'server' : 'manual'
);

export const isNavidromeServerPresetDismissed = (): boolean => readStoredString(PRESET_DISMISSED_KEY) === 'true';

// Save configuration
export const saveNavidromeConfig = (config: NavidromeConfig, origin: NavidromeConfigOrigin = 'manual'): void => {
    const previousConfig = getNavidromeConfig();
    clearStableUrlSaltCache();
    if (!isSameNavidromeServerIdentity(previousConfig, config)) {
        clearNavidromeServerProfile();
    }
    setStoredJson(CONFIG_KEY, config);
    if (origin === 'server') {
        setStoredString(CONFIG_ORIGIN_KEY, 'server');
    } else {
        removeStoredKey(CONFIG_ORIGIN_KEY);
    }
    removeStoredKey(PRESET_DISMISSED_KEY);
    notifyNavidromeConfigChanged();
};

// Clear configuration
export const clearNavidromeConfig = (): void => {
    clearStableUrlSaltCache();
    removeStoredKey(CONFIG_KEY);
    removeStoredKey(CONFIG_ORIGIN_KEY);
    clearNavidromeServerProfile();
    notifyNavidromeConfigChanged();
};

// 只给设置页「清除」按钮用：用户主动登出才算放弃预置，程序内部的清除不该连带关掉它。
export const dismissNavidromeServerPreset = (): void => {
    setStoredString(PRESET_DISMISSED_KEY, 'true');
};

export const getCachedNavidromeServerProfile = (): NavidromeServerProfile | null => {
    const parsed = readStoredJson(SERVER_PROFILE_KEY, (error) => {
        console.error('[Navidrome] Failed to parse server profile:', error);
    });
    return parsed && typeof parsed === 'object' ? parsed as NavidromeServerProfile : null;
};

export const saveNavidromeServerProfile = (profile: NavidromeServerProfile): void => {
    setStoredJson(SERVER_PROFILE_KEY, profile);
};

export const clearNavidromeServerProfile = (): void => {
    removeStoredKey(SERVER_PROFILE_KEY);
};

// For Subsonic API, we need the plain password to compute token = md5(password + salt)
// We store it as-is (Subsonic API requirement - unfortunately cannot pre-hash)
export const hashPassword = (password: string): string => {
    // Return the password as-is - Subsonic requires plain password for token generation
    return password;
};

// Generate random salt
const generateSalt = (): string => {
    const array = new Uint8Array(8);
    crypto.getRandomValues(array);
    return Array.from(array, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const buildAuthParamsWithSalt = (config: NavidromeConfig, salt: string): URLSearchParams => {
    // Subsonic API: token = md5(password + salt) where password is the plain text password
    // config.passwordHash actually contains the plain password (see hashPassword function)
    const token = md5(config.passwordHash + salt);

    const params = new URLSearchParams();
    params.set('u', config.username);
    params.set('t', token);
    params.set('s', salt);
    params.set('v', '1.16.1'); // Subsonic API version
    params.set('c', 'Folia'); // Client identifier
    params.set('f', 'json'); // Response format

    return params;
};

// Build authentication parameters
const buildAuthParams = (config: NavidromeConfig): URLSearchParams => {
    return buildAuthParamsWithSalt(config, generateSalt());
};

const stableUrlSaltCache = new Map<string, string>();

export const clearStableUrlSaltCache = (): void => {
    stableUrlSaltCache.clear();
};

const getStableUrlAuthCacheKey = (config: NavidromeConfig): string => (
    md5(JSON.stringify([config.serverUrl, config.username, config.passwordHash]))
);

const buildStableUrlAuthParams = (config: NavidromeConfig, scope: string): URLSearchParams => {
    const cacheKey = `${getStableUrlAuthCacheKey(config)}:${scope}`;
    let salt = stableUrlSaltCache.get(cacheKey);
    if (salt) {
        stableUrlSaltCache.delete(cacheKey);
        stableUrlSaltCache.set(cacheKey, salt);
        return buildAuthParamsWithSalt(config, salt);
    }

    salt = generateSalt();
    stableUrlSaltCache.set(cacheKey, salt);
    if (stableUrlSaltCache.size > MAX_STABLE_URL_SALT_CACHE_ENTRIES) {
        const oldestKey = stableUrlSaltCache.keys().next().value;
        if (oldestKey) {
            stableUrlSaltCache.delete(oldestKey);
        }
    }

    return buildAuthParamsWithSalt(config, salt);
};

// Generic API fetch function with unified HTTP, network, JSON, and Subsonic protocol error parsing
const fetchSubsonic = async <T>(
    config: NavidromeConfig,
    endpoint: string,
    extraParams?: Record<string, SubsonicParamValue>
): Promise<SubsonicResponse<T>> => {
    let url: URL;
    try {
        url = new URL(`${config.serverUrl}/rest/${endpoint}`);
    } catch (error) {
        throw new NavidromeSubsonicError({
            kind: 'network',
            message: 'Invalid Navidrome server URL',
            endpoint,
        }, { cause: error });
    }
    const authParams = buildAuthParams(config);

    // Add auth params
    authParams.forEach((value, key) => {
        url.searchParams.set(key, value);
    });

    // Add extra params
    if (extraParams) {
        Object.entries(extraParams).forEach(([key, value]) => {
            if (Array.isArray(value)) {
                value.forEach(item => url.searchParams.append(key, String(item)));
                return;
            }

            url.searchParams.set(key, String(value));
        });
    }

    let response: Response;
    try {
        response = await fetch(url.toString());
    } catch (error) {
        throw new NavidromeSubsonicError({
            kind: 'network',
            message: error instanceof Error && error.message ? error.message : 'Network request failed',
            endpoint,
        }, { cause: error });
    }

    if (!response.ok) {
        throw new NavidromeSubsonicError({
            kind: 'http',
            httpStatus: response.status,
            message: `HTTP error: ${response.status}`,
            endpoint,
        });
    }

    let payload: unknown;
    try {
        payload = await response.json();
    } catch (error) {
        throw new NavidromeSubsonicError({
            kind: 'protocol',
            message: 'Invalid Subsonic JSON response',
            endpoint,
        }, { cause: error });
    }

    const parsed = payload as Partial<SubsonicResponse<T>> | null | undefined;
    const subsonicResponse = parsed && typeof parsed === 'object' ? parsed['subsonic-response'] : undefined;
    if (!subsonicResponse || typeof subsonicResponse !== 'object') {
        throw new NavidromeSubsonicError({
            kind: 'protocol',
            message: 'Missing subsonic-response payload',
            endpoint,
        });
    }

    if (subsonicResponse.status !== 'ok') {
        const subsonicCode = typeof subsonicResponse.error?.code === 'number'
            ? subsonicResponse.error.code
            : undefined;
        const serverMessage = typeof subsonicResponse.error?.message === 'string'
            ? subsonicResponse.error.message.trim()
            : '';
        const kind: NavidromeSubsonicErrorKind = isNavidromeAuthErrorCode(subsonicCode) ? 'auth' : 'protocol';
        const fallbackMessage = subsonicCode !== undefined
            ? `Subsonic error ${subsonicCode}`
            : 'Subsonic request failed';
        throw new NavidromeSubsonicError({
            kind,
            subsonicCode,
            message: serverMessage || fallbackMessage,
            endpoint,
        });
    }

    return parsed as SubsonicResponse<T>;
};

const buildNavidromeCapabilities = (
    extensions: OpenSubsonicExtension[],
    openSubsonic: boolean
): NavidromeCapabilities => {
    const extensionVersions = extensions.reduce<Record<string, number[]>>((acc, extension) => {
        acc[extension.name] = extension.versions || [];
        return acc;
    }, {});

    return {
        openSubsonic,
        extensionVersions,
        supportsApiKeyAuthentication: Boolean(extensionVersions.apiKeyAuthentication),
        supportsFormPost: Boolean(extensionVersions.formPost),
        supportsPlaybackReport: Boolean(extensionVersions.playbackReport),
        supportsSongLyrics: Boolean(extensionVersions.songLyrics),
        supportsTranscoding: Boolean(extensionVersions.transcoding),
    };
};

const isSameStoredNavidromeConfig = (a: NavidromeConfig | null, b: NavidromeConfig): boolean => (
    a !== null
    && a.serverUrl === b.serverUrl
    && a.username === b.username
    && a.passwordHash === b.passwordHash
);

export const refreshNavidromeServerProfile = async (
    config: NavidromeConfig
): Promise<NavidromeServerProfile | null> => {
    const generation = getNavidromeConfigGeneration();
    const profile = await navidromeApi.getServerProfile(config);
    if (generation !== getNavidromeConfigGeneration() || !isSameStoredNavidromeConfig(getNavidromeConfig(), config)) {
        return null;
    }
    saveNavidromeServerProfile(profile);
    return profile;
};

// API Methods
export const navidromeApi = {
    // Test connection with structured failure details (used by settings connection test)
    pingDetailed: async (
        config: NavidromeConfig
    ): Promise<{ ok: true } | { ok: false; error: NavidromeSubsonicError }> => {
        try {
            await fetchSubsonic<PingResponse>(config, 'ping');
            return { ok: true };
        } catch (error) {
            console.error('[Navidrome] Ping failed:', error);
            const structured = isNavidromeSubsonicError(error)
                ? error
                : new NavidromeSubsonicError(toNavidromeErrorInfo(error, 'ping'), { cause: error });
            return { ok: false, error: structured };
        }
    },

    // Test connection (legacy boolean contract)
    ping: async (config: NavidromeConfig): Promise<boolean> => {
        const result = await navidromeApi.pingDetailed(config);
        return result.ok;
    },

    getOpenSubsonicExtensions: async (config: NavidromeConfig): Promise<OpenSubsonicExtension[]> => {
        try {
            const res = await fetchSubsonic<OpenSubsonicExtensionsResponse>(config, 'getOpenSubsonicExtensions');
            if (res['subsonic-response'].status === 'ok') {
                return res['subsonic-response'].openSubsonicExtensions || [];
            }
        } catch (e) {
            console.warn('[Navidrome] getOpenSubsonicExtensions failed:', e);
        }
        return [];
    },

    getUser: async (config: NavidromeConfig) => {
        try {
            const res = await fetchSubsonic<UserResponse>(config, 'getUser', {
                username: config.username,
            });
            if (res['subsonic-response'].status === 'ok') {
                return res['subsonic-response'].user || null;
            }
        } catch (e) {
            console.warn('[Navidrome] getUser failed:', e);
        }
        return null;
    },

    getMusicFolders: async (config: NavidromeConfig) => {
        try {
            const res = await fetchSubsonic<MusicFoldersResponse>(config, 'getMusicFolders');
            if (res['subsonic-response'].status === 'ok') {
                return res['subsonic-response'].musicFolders?.musicFolder || [];
            }
        } catch (e) {
            console.warn('[Navidrome] getMusicFolders failed:', e);
        }
        return [];
    },

    getLicense: async (config: NavidromeConfig) => {
        try {
            const res = await fetchSubsonic<LicenseResponse>(config, 'getLicense');
            if (res['subsonic-response'].status === 'ok') {
                return res['subsonic-response'].license || null;
            }
        } catch (e) {
            console.warn('[Navidrome] getLicense failed:', e);
        }
        return null;
    },

    getServerProfile: async (config: NavidromeConfig): Promise<NavidromeServerProfile> => {
        const [pingResult, extensions, user, musicFolders, license] = await Promise.all([
            fetchSubsonic<PingResponse>(config, 'ping').catch((error) => {
                console.warn('[Navidrome] profile ping failed:', error);
                return null;
            }),
            navidromeApi.getOpenSubsonicExtensions(config),
            navidromeApi.getUser(config),
            navidromeApi.getMusicFolders(config),
            navidromeApi.getLicense(config),
        ]);
        const pingBody = pingResult?.['subsonic-response'];
        const openSubsonic = Boolean(pingBody?.openSubsonic || extensions.length > 0);

        return {
            fetchedAt: Date.now(),
            apiVersion: pingBody?.version,
            serverType: pingBody?.type,
            serverVersion: pingBody?.serverVersion,
            openSubsonic,
            openSubsonicExtensions: extensions,
            capabilities: buildNavidromeCapabilities(extensions, openSubsonic),
            user,
            musicFolders,
            license,
        };
    },

    // Get album list (propagates NavidromeSubsonicError on failure)
    getAlbumList2: async (
        config: NavidromeConfig,
        type: 'alphabeticalByName' | 'alphabeticalByArtist' | 'newest' | 'recent' | 'frequent' | 'random' = 'alphabeticalByName',
        size: number = 50,
        offset: number = 0
    ): Promise<SubsonicAlbum[]> => {
        const res = await fetchSubsonic<AlbumList2Response>(config, 'getAlbumList2', {
            type,
            size: size.toString(),
            offset: offset.toString(),
        });
        return res['subsonic-response'].albumList2?.album || [];
    },

    // Get album details with songs (propagates NavidromeSubsonicError on failure or missing payload)
    getAlbumOrThrow: async (config: NavidromeConfig, id: string): Promise<SubsonicAlbum> => {
        const res = await fetchSubsonic<Partial<AlbumResponse>>(config, 'getAlbum', { id });
        const album = res['subsonic-response'].album;
        if (!album) {
            throw new NavidromeSubsonicError({
                kind: 'protocol',
                message: 'Navidrome did not return the requested album',
                endpoint: 'getAlbum',
            });
        }
        return album;
    },

    // Get album details with songs (legacy null-returning wrapper)
    getAlbum: async (config: NavidromeConfig, id: string): Promise<SubsonicAlbum | null> => {
        try {
            return await navidromeApi.getAlbumOrThrow(config, id);
        } catch (e) {
            console.error('[Navidrome] getAlbum failed:', e);
        }
        return null;
    },

    // Get playlists (propagates NavidromeSubsonicError on failure)
    getPlaylists: async (config: NavidromeConfig): Promise<SubsonicPlaylist[]> => {
        const res = await fetchSubsonic<PlaylistsResponse>(config, 'getPlaylists');
        return res['subsonic-response'].playlists?.playlist || [];
    },

    // Get playlist details (propagates NavidromeSubsonicError on failure or missing payload)
    getPlaylistOrThrow: async (config: NavidromeConfig, id: string): Promise<SubsonicPlaylist> => {
        const res = await fetchSubsonic<Partial<PlaylistResponse>>(config, 'getPlaylist', { id });
        const playlist = res['subsonic-response'].playlist;
        if (!playlist) {
            throw new NavidromeSubsonicError({
                kind: 'protocol',
                message: 'Navidrome did not return the requested playlist',
                endpoint: 'getPlaylist',
            });
        }
        return playlist;
    },

    getPlaylist: async (config: NavidromeConfig, id: string): Promise<SubsonicPlaylist | null> => {
        try {
            return await navidromeApi.getPlaylistOrThrow(config, id);
        } catch (e) {
            console.error('[Navidrome] getPlaylist failed:', e);
        }
        return null;
    },

    // Throwing playlist write APIs: preserve structured Subsonic/HTTP/network errors for mutation ports and controllers.
    createPlaylistOrThrow: async (
        config: NavidromeConfig,
        name: string,
        songIds: string[] = []
    ): Promise<SubsonicPlaylist> => {
        const res = await fetchSubsonic<CreatePlaylistResponse>(config, 'createPlaylist', {
            name,
            songId: songIds,
        });
        const playlist = res['subsonic-response'].playlist;
        if (!playlist) {
            throw new NavidromeSubsonicError({
                kind: 'protocol',
                message: 'Navidrome did not return the created playlist',
                endpoint: 'createPlaylist',
            });
        }
        return playlist;
    },

    deletePlaylistOrThrow: async (config: NavidromeConfig, playlistId: string): Promise<void> => {
        await fetchSubsonic<Record<string, never>>(config, 'deletePlaylist', {
            id: playlistId,
        });
    },

    updatePlaylistOrThrow: async (
        config: NavidromeConfig,
        playlistId: string,
        options: {
            name?: string;
            comment?: string;
            public?: boolean;
            songIdsToAdd?: string[];
            songIndexesToRemove?: number[];
        }
    ): Promise<void> => {
        await fetchSubsonic<Record<string, never>>(config, 'updatePlaylist', {
            playlistId,
            ...(options.name ? { name: options.name } : {}),
            ...(options.comment ? { comment: options.comment } : {}),
            ...(typeof options.public === 'boolean' ? { public: options.public } : {}),
            ...(options.songIdsToAdd?.length ? { songIdToAdd: options.songIdsToAdd } : {}),
            ...(options.songIndexesToRemove?.length ? { songIndexToRemove: options.songIndexesToRemove } : {}),
        });
    },

    // Legacy null/boolean-returning playlist write wrappers kept for backwards compatibility;
    // mutation ports and interactive callers should use *OrThrow above to preserve structured error details.
    createPlaylist: async (
        config: NavidromeConfig,
        name: string,
        songIds: string[] = []
    ): Promise<SubsonicPlaylist | null> => {
        try {
            return await navidromeApi.createPlaylistOrThrow(config, name, songIds);
        } catch (e) {
            console.error('[Navidrome] createPlaylist failed:', e);
        }
        return null;
    },

    deletePlaylist: async (config: NavidromeConfig, playlistId: string): Promise<boolean> => {
        try {
            await navidromeApi.deletePlaylistOrThrow(config, playlistId);
            return true;
        } catch (e) {
            console.error('[Navidrome] deletePlaylist failed:', e);
        }
        return false;
    },

    updatePlaylist: async (
        config: NavidromeConfig,
        playlistId: string,
        options: {
            name?: string;
            comment?: string;
            public?: boolean;
            songIdsToAdd?: string[];
            songIndexesToRemove?: number[];
        }
    ): Promise<boolean> => {
        try {
            await navidromeApi.updatePlaylistOrThrow(config, playlistId, options);
            return true;
        } catch (e) {
            console.error('[Navidrome] updatePlaylist failed:', e);
        }
        return false;
    },

    // Get random songs (propagates NavidromeSubsonicError on failure; empty list means the server returned none).
    getRandomSongs: async (config: NavidromeConfig, size: number = 100): Promise<SubsonicSong[]> => {
        const res = await fetchSubsonic<RandomSongsResponse>(config, 'getRandomSongs', {
            size: size.toString(),
        });
        return res['subsonic-response'].randomSongs?.song || [];
    },

    // Get starred songs (propagates NavidromeSubsonicError on failure; empty list means the server returned none).
    getStarred2: async (config: NavidromeConfig): Promise<SubsonicSong[]> => {
        const res = await fetchSubsonic<Starred2Response>(config, 'getStarred2');
        return res['subsonic-response'].starred2?.song || [];
    },

    // Star a song on the Navidrome server (propagates NavidromeSubsonicError on failure)
    starOrThrow: async (config: NavidromeConfig, songId: string): Promise<void> => {
        await fetchSubsonic<Record<string, never>>(config, 'star', { id: songId });
    },

    // Unstar a song on the Navidrome server (propagates NavidromeSubsonicError on failure)
    unstarOrThrow: async (config: NavidromeConfig, songId: string): Promise<void> => {
        await fetchSubsonic<Record<string, never>>(config, 'unstar', { id: songId });
    },

    // Star a song on the Navidrome server (legacy boolean wrapper)
    star: async (config: NavidromeConfig, songId: string): Promise<boolean> => {
        try {
            await navidromeApi.starOrThrow(config, songId);
            return true;
        } catch (e) {
            console.error('[Navidrome] star failed:', e);
        }
        return false;
    },

    // Unstar a song on the Navidrome server (legacy boolean wrapper)
    unstar: async (config: NavidromeConfig, songId: string): Promise<boolean> => {
        try {
            await navidromeApi.unstarOrThrow(config, songId);
            return true;
        } catch (e) {
            console.error('[Navidrome] unstar failed:', e);
        }
        return false;
    },

    scrobble: async (
        config: NavidromeConfig,
        songId: string,
        options: {
            time?: number;
            submission?: boolean;
        } = {}
    ): Promise<boolean> => {
        try {
            const res = await fetchSubsonic<Record<string, never>>(config, 'scrobble', {
                id: songId,
                time: options.time ?? Date.now(),
                submission: options.submission ?? true,
            });
            return res['subsonic-response'].status === 'ok';
        } catch (e) {
            console.warn('[Navidrome] scrobble failed:', e);
        }
        return false;
    },

    // Get artists (propagates NavidromeSubsonicError on failure)
    getArtists: async (config: NavidromeConfig): Promise<SubsonicArtist[]> => {
        const res = await fetchSubsonic<ArtistsIndexResponse>(config, 'getArtists');
        const indexes = res['subsonic-response'].artists?.index || [];
        return indexes.flatMap(index => index.artist || []);
    },

    // Get artist details (propagates NavidromeSubsonicError on failure or missing payload)
    getArtistOrThrow: async (config: NavidromeConfig, id: string): Promise<SubsonicArtist & { album?: SubsonicAlbum[] }> => {
        const res = await fetchSubsonic<Partial<ArtistResponse>>(config, 'getArtist', { id });
        const artist = res['subsonic-response'].artist;
        if (!artist) {
            throw new NavidromeSubsonicError({
                kind: 'protocol',
                message: 'Navidrome did not return the requested artist',
                endpoint: 'getArtist',
            });
        }
        return artist;
    },

    getArtist: async (config: NavidromeConfig, id: string): Promise<(SubsonicArtist & { album?: SubsonicAlbum[]; }) | null> => {
        try {
            return await navidromeApi.getArtistOrThrow(config, id);
        } catch (e) {
            console.error('[Navidrome] getArtist failed:', e);
        }
        return null;
    },

    // Fetches the full OpenSubsonic song payload, including ReplayGain when supported by the server.
    getSong: async (config: NavidromeConfig, id: string): Promise<SubsonicSong | null> => {
        try {
            const res = await fetchSubsonic<SongResponse>(config, 'getSong', { id });
            if (res['subsonic-response'].status === 'ok') {
                return res['subsonic-response'].song || null;
            }
        } catch (e) {
            console.warn('[Navidrome] getSong failed:', e);
        }
        return null;
    },

    // Get streaming URL
    getStreamUrl: (config: NavidromeConfig, songId: string, format?: string): string => {
        const url = new URL(`${config.serverUrl}/rest/stream`);
        const authParams = buildStableUrlAuthParams(config, `stream:${songId}:${format || ''}`);

        authParams.forEach((value, key) => {
            url.searchParams.set(key, value);
        });

        url.searchParams.set('id', songId);
        if (format) {
            url.searchParams.set('format', format);
        }

        return url.toString();
    },

    // Get cover art URL
    getCoverArtUrl: (config: NavidromeConfig, coverArtId: string, size?: number): string => {
        const url = new URL(`${config.serverUrl}/rest/getCoverArt`);
        const authParams = buildStableUrlAuthParams(config, `cover:${coverArtId}:${size || ''}`);

        authParams.forEach((value, key) => {
            url.searchParams.set(key, value);
        });

        url.searchParams.set('id', coverArtId);
        if (size) {
            url.searchParams.set('size', size.toString());
        }

        return url.toString();
    },

    // Get lyrics (from Navidrome)
    getLyrics: async (
        config: NavidromeConfig,
        artist: string,
        title: string
    ): Promise<string | null> => {
        try {
            const res = await fetchSubsonic<LyricsResponse>(config, 'getLyrics', {
                artist,
                title,
            });
            if (res['subsonic-response'].status === 'ok' && res['subsonic-response'].lyrics?.value) {
                return res['subsonic-response'].lyrics.value;
            }
        } catch (e) {
            console.error('[Navidrome] getLyrics failed:', e);
        }
        return null;
    },

    // Get lyrics by song ID (OpenSubsonic)
    getLyricsBySongId: async (
        config: NavidromeConfig,
        id: string
    ): Promise<StructuredLyric[] | null> => {
        try {
            const res = await fetchSubsonic<LyricsBySongIdResponse>(config, 'getLyricsBySongId', {
                id,
                enhanced: true,
            });
            if (res['subsonic-response'].status === 'ok' && res['subsonic-response'].lyricsList?.structuredLyrics) {
                return res['subsonic-response'].lyricsList.structuredLyrics;
            }
        } catch (e) {
            console.error('[Navidrome] getLyricsBySongId failed:', e);
        }
        return null;
    },

    // Search (propagates NavidromeSubsonicError on failure)
    search: async (
        config: NavidromeConfig,
        query: string,
        artistCount: number = 5,
        albumCount: number = 10,
        songCount: number = 20,
        songOffset: number = 0,
        albumOffset: number = 0
    ): Promise<Search3Response['searchResult3']> => {
        const res = await fetchSubsonic<Search3Response>(config, 'search3', {
            query,
            artistCount: artistCount.toString(),
            albumCount: albumCount.toString(),
            songCount: songCount.toString(),
            songOffset: songOffset.toString(),
            albumOffset: albumOffset.toString(),
        });
        return res['subsonic-response'].searchResult3 || {};
    },

    // Convert SubsonicSong to NavidromeSong (for playback)
    toNavidromeSong: (
        config: NavidromeConfig,
        song: SubsonicSong,
        album?: SubsonicAlbum
    ): NavidromeSong => {
        const coverArtId = song.coverArt || album?.coverArt;
        const coverArtUrl = coverArtId
            ? navidromeApi.getCoverArtUrl(config, coverArtId, 600)
            : undefined;

        const displayArtists = [{ id: 0, name: song.artist }];
        const displayAlbum = {
            id: 0,
            name: song.album,
            coverUrl: coverArtUrl,
        };

        return {
            // Use negative ID to avoid conflicts with Netease IDs
            id: -Math.abs(parseInt(song.id.replace(/\D/g, ''), 10) || Date.now()),
            name: song.title,
            artists: displayArtists,
            album: displayAlbum,
            durationMs: song.duration * 1000, // Convert to milliseconds
            isNavidrome: true,
            sourceRef: { kind: 'navidrome', mediaId: song.id },
            navidromeData: {
                id: song.id,
                streamUrl: navidromeApi.getStreamUrl(config, song.id),
                coverArtUrl,
                albumId: song.albumId,
                artistId: song.artistId,
                path: song.path,
                bitRate: song.bitRate,
                suffix: song.suffix,
                contentType: song.contentType,
                bitDepth: song.bitDepth,
                samplingRate: song.samplingRate,
                channelCount: song.channelCount,
                starred: song.starred,
                replayGain: song.replayGain,
            },
        };
    },
};
