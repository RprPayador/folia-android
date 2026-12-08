import type { SongResult } from '../../types';
import type { AudioQualityPreference } from '../../types/onlineMusic';
import type { OnlineProviderAccountState } from '../../stores/useOnlineProviderAccountStore';
import { omni } from '../../services/onlineMusic/omni';
import { getPlaybackSourceRef, isStagePlaybackSong } from '../../utils/appPlaybackGuards';

// Resolves independent Cloud Heart (online provider account) and Local Favorite (Folia local playlist) states.

export type AndroidCloudLikeDisabledReason =
    | 'no-song'
    | 'stage'
    | 'non-online'
    | 'unsupported'
    | 'signed-out';

export type AndroidLocalLikeDisabledReason = 'no-song' | 'stage';

export interface AndroidCloudLikeState {
    liked: boolean;
    disabled: boolean;
    pending: boolean;
    providerId: string | null;
    providerLabel: string | null;
    disabledReason: AndroidCloudLikeDisabledReason | null;
}

export interface AndroidLocalLikeState {
    liked: boolean;
    disabled: boolean;
    disabledReason: AndroidLocalLikeDisabledReason | null;
}

export interface AndroidDualLikeState {
    cloud: AndroidCloudLikeState;
    local: AndroidLocalLikeState;
}

export interface AndroidDualLikeDeps {
    canLikeSong?: (song: SongResult) => boolean;
    getProviderLabel?: (providerId: string) => string;
}

/** Computes completely separate cloud-account heart and Folia local-favorite states for a track. */
export const resolveAndroidDualLikeState = (
    song: SongResult | null,
    isLocalFavorite: boolean,
    accounts: Record<string, OnlineProviderAccountState | undefined>,
    deps: AndroidDualLikeDeps = {},
): AndroidDualLikeState => {
    if (!song) {
        return {
            cloud: {
                liked: false,
                disabled: true,
                pending: false,
                providerId: null,
                providerLabel: null,
                disabledReason: 'no-song',
            },
            local: {
                liked: false,
                disabled: true,
                disabledReason: 'no-song',
            },
        };
    }

    if (isStagePlaybackSong(song)) {
        return {
            cloud: {
                liked: false,
                disabled: true,
                pending: false,
                providerId: null,
                providerLabel: null,
                disabledReason: 'stage',
            },
            local: {
                liked: false,
                disabled: true,
                disabledReason: 'stage',
            },
        };
    }

    const local: AndroidLocalLikeState = {
        liked: isLocalFavorite,
        disabled: false,
        disabledReason: null,
    };

    const sourceRef = getPlaybackSourceRef(song);
    if (sourceRef.kind !== 'online') {
        return {
            cloud: {
                liked: false,
                disabled: true,
                pending: false,
                providerId: null,
                providerLabel: null,
                disabledReason: 'non-online',
            },
            local,
        };
    }

    const canLikeSong = deps.canLikeSong ?? ((target: SongResult) => omni.canLikeSong(target));
    const getProviderLabel = deps.getProviderLabel ?? ((id: string) => omni.getProviderLabel(id));
    const providerId = sourceRef.providerId;
    const providerLabel = getProviderLabel(providerId);

    if (!canLikeSong(song)) {
        return {
            cloud: {
                liked: false,
                disabled: true,
                pending: false,
                providerId,
                providerLabel,
                disabledReason: 'unsupported',
            },
            local,
        };
    }

    const account = accounts[providerId];
    const isSignedIn = account?.status === 'authenticated' && Boolean(account.user);
    if (!isSignedIn) {
        return {
            cloud: {
                liked: false,
                disabled: true,
                pending: false,
                providerId,
                providerLabel,
                disabledReason: 'signed-out',
            },
            local,
        };
    }

    const mediaKey = String(sourceRef.mediaId);
    const wanted = account.wantedLikes?.[mediaKey];
    const pending = wanted !== undefined;
    const liked = wanted !== undefined
        ? wanted
        : account.likedSongIds.some(id => String(id) === mediaKey);

    return {
        cloud: {
            liked,
            disabled: false,
            pending,
            providerId,
            providerLabel,
            disabledReason: null,
        },
        local,
    };
};

/**
 * Returns true when the current track's source does not support cloud-account hearts (e.g. Bandcamp,
 * SoundCloud, or local tracks), so the Android player should surface an active "Add to Playlist" action
 * alongside Local Favorite instead of a permanently disabled cloud-heart button.
 */
export const shouldReplaceCloudLikeWithAddToPlaylist = (cloud: AndroidCloudLikeState): boolean => (
    cloud.disabledReason === 'unsupported' || cloud.disabledReason === 'non-online'
);

export interface AndroidQualityOption {
    id: AudioQualityPreference;
    labelKey: string;
}

// 音质档位的文案用 account.quality*（语言文件里现成的一组，AccountTab 用的也是它，四种语言齐全）。
export const ANDROID_QUALITY_OPTIONS: ReadonlyArray<AndroidQualityOption> = [
    { id: 'standard', labelKey: 'account.qualityStandard' },
    { id: 'high', labelKey: 'account.qualityExhigh' },
    { id: 'ultra', labelKey: 'account.qualityUltra' },
    { id: 'lossless', labelKey: 'account.qualityLossless' },
    { id: 'hires', labelKey: 'account.qualityHires' },
];

export interface AndroidQualityPickerState {
    providerId: string | null;
    providerLabel: string | null;
    options: readonly AndroidQualityOption[];
    activeQuality: AudioQualityPreference;
    isOnlineTrack: boolean;
}

export interface AndroidQualityPickerDeps {
    getAudioQualityLevels?: (providerId: string) => readonly AudioQualityPreference[];
    resolveAudioQuality?: (providerId: string, preferred: AudioQualityPreference) => AudioQualityPreference;
    getProviderLabel?: (providerId: string) => string;
    getActiveProviderId?: () => string;
}

/**
 * Filters the Android Player quality sheet to the quality levels declared by the current track's
 * streaming provider (`omni.getAudioQualityLevels`), and resolves the effective highlighted tier.
 */
export const resolveAndroidQualityPickerState = (
    song: SongResult | null,
    preferredQuality: AudioQualityPreference,
    deps: AndroidQualityPickerDeps = {},
): AndroidQualityPickerState => {
    const getLevels = deps.getAudioQualityLevels ?? ((id: string) => omni.getAudioQualityLevels(id));
    const resolveQuality = deps.resolveAudioQuality ?? ((id: string, pref: AudioQualityPreference) => omni.resolveAudioQuality(id, pref));
    const getProviderLabel = deps.getProviderLabel ?? ((id: string) => omni.getProviderLabel(id));
    const getActiveProviderId = deps.getActiveProviderId ?? (() => omni.getActiveProviderSummary()?.providerId ?? '');

    const sourceRef = song ? getPlaybackSourceRef(song) : null;
    if (song && (!sourceRef || sourceRef.kind !== 'online')) {
        return {
            providerId: null,
            providerLabel: null,
            options: [],
            activeQuality: preferredQuality,
            isOnlineTrack: false,
        };
    }

    const providerId = sourceRef?.kind === 'online' ? sourceRef.providerId : getActiveProviderId();
    if (!providerId) {
        return {
            providerId: null,
            providerLabel: null,
            options: ANDROID_QUALITY_OPTIONS,
            activeQuality: preferredQuality,
            isOnlineTrack: Boolean(sourceRef),
        };
    }

    const declaredLevels = getLevels(providerId);
    const options = ANDROID_QUALITY_OPTIONS.filter(opt => declaredLevels.includes(opt.id));
    const activeQuality = resolveQuality(providerId, preferredQuality);
    return {
        providerId,
        providerLabel: getProviderLabel(providerId),
        options: options.length > 0 ? options : [ANDROID_QUALITY_OPTIONS[0]],
        activeQuality,
        isOnlineTrack: true,
    };
};
