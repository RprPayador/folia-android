import type { SongResult } from '../../types';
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
