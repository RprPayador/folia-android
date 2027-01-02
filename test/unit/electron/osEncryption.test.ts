import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const rootDir = path.resolve(__dirname, '../../../');
const require = createRequire(import.meta.url);
const { getEncryptionDiagnostics } = require(
    path.join(rootDir, 'electron/osEncryption.cjs'),
) as {
    getEncryptionDiagnostics: (
        safeStorage: {
            isEncryptionAvailable: () => boolean;
            getSelectedStorageBackend?: () => string;
        } | null | undefined,
        platform?: NodeJS.Platform,
    ) => { available: boolean; backend: string | null };
};

describe('getEncryptionDiagnostics', () => {
    it('reports available=false and backend="basic_text" when Linux uses basic_text', () => {
        const result = getEncryptionDiagnostics({
            isEncryptionAvailable: () => true,
            getSelectedStorageBackend: () => 'basic_text',
        }, 'linux');

        expect(result).toEqual({ available: false, backend: 'basic_text' });
    });

    it('reports available=false when safeStorage reports encryption unavailable', () => {
        const result = getEncryptionDiagnostics({
            isEncryptionAvailable: () => false,
            getSelectedStorageBackend: () => 'gnome_libsecret',
        }, 'linux');

        expect(result).toEqual({ available: false, backend: 'gnome_libsecret' });
    });

    it('reports available=true and backend name when Linux has a real keyring backend', () => {
        const result = getEncryptionDiagnostics({
            isEncryptionAvailable: () => true,
            getSelectedStorageBackend: () => 'gnome_libsecret',
        }, 'linux');

        expect(result).toEqual({ available: true, backend: 'gnome_libsecret' });
    });

    it('reports backend=null when getSelectedStorageBackend is unavailable or non-Linux', () => {
        expect(getEncryptionDiagnostics({
            isEncryptionAvailable: () => true,
        }, 'linux')).toEqual({ available: true, backend: null });

        expect(getEncryptionDiagnostics({
            isEncryptionAvailable: () => true,
            getSelectedStorageBackend: () => 'keychain',
        }, 'darwin')).toEqual({ available: true, backend: null });
    });

    it('returns safe defaults when safeStorage is null or throws', () => {
        expect(getEncryptionDiagnostics(null, 'linux')).toEqual({ available: false, backend: null });
        expect(getEncryptionDiagnostics({
            isEncryptionAvailable: () => {
                throw new Error('broken');
            },
            getSelectedStorageBackend: () => {
                throw new Error('broken');
            },
        }, 'linux')).toEqual({ available: false, backend: null });
    });
});
