import type { TFunction } from 'i18next';
import type { NavidromeErrorInfo } from '../types/navidrome';

// src/utils/navidromeErrorText.ts
// Maps structured Navidrome/Subsonic errors to localized user-facing messages without exposing credentials or stack traces.

export const formatNavidromeErrorMessage = (error: NavidromeErrorInfo, t: TFunction): string => {
    switch (error.kind) {
        case 'config':
            return t('navidrome.notConfigured');
        case 'auth':
            if (error.subsonicCode === 40) {
                return t('navidrome.errorAuthInvalidCredentials');
            }
            if (error.subsonicCode === 41) {
                return t('navidrome.errorAuthTokenUnsupported');
            }
            if (error.subsonicCode === 50) {
                return t('navidrome.errorAuthForbidden');
            }
            return t('navidrome.errorAuthFailed');
        case 'http':
            if (typeof error.httpStatus === 'number') {
                return t('navidrome.errorHttpStatus', { status: error.httpStatus });
            }
            return t('navidrome.connectionFailed');
        case 'network':
            return t('navidrome.errorNetwork');
        case 'protocol':
            if (error.message.trim()) {
                return t('navidrome.errorProtocol', { detail: error.message.trim() });
            }
            return t('navidrome.connectionFailed');
        case 'unknown':
            return t('navidrome.connectionFailed');
    }
};
