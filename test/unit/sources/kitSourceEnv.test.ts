import { describe, expect, it, vi } from 'vitest';
import {
    createBridgeSourceEnv,
    createSourceTransportEnv,
    type BridgeSourceEnv,
    type SourceErrorCode,
    type SourceTransportEnv,
} from '@folia/folium-source-kit';

// test/unit/sources/kitSourceEnv.test.ts
// 校验 createSourceTransportEnv 与 createBridgeSourceEnv 闭包工厂的守卫与隔离行为。

const makeError = (code: SourceErrorCode, message: string): Error => Object.assign(new Error(message), { code });

describe('createSourceTransportEnv', () => {
    it('throws with source label before connect and isolates separate instances', () => {
        const first = createSourceTransportEnv<SourceTransportEnv>('SourceA');
        const second = createSourceTransportEnv<SourceTransportEnv>('SourceB');

        expect(() => first.host()).toThrow('[SourceA] the transport is not connected (activate has not run)');
        expect(() => second.host()).toThrow('[SourceB] the transport is not connected (activate has not run)');

        const envA: SourceTransportEnv = {
            call: async <T>() => ({ ok: true }) as T,
            error: vi.fn((code, message) => makeError(code, message)),
        };
        first.connect(envA);

        expect(first.host()).toBe(envA);
        expect(() => second.host()).toThrow('[SourceB] the transport is not connected (activate has not run)');
        expect(first.normalizeErrorCode('not-public')).toBe('not-public');
        expect(first.normalizeErrorCode('UNKNOWN')).toBe('invalid-response');
    });
});

describe('createBridgeSourceEnv', () => {
    it('throws with source label before setEnv, forwards helpers after init, and isolates instances', () => {
        const first = createBridgeSourceEnv<{ key: string }, Error, { get: (k: string) => string | null }>('BridgeA');
        const second = createBridgeSourceEnv<{ key: string }, Error, { get: (k: string) => string | null }>('BridgeB');

        expect(() => first.getEnv()).toThrow('[BridgeA] Source environment is not initialized');
        expect(() => first.translate('hello')).toThrow('[BridgeA] Source environment is not initialized');

        const envA: BridgeSourceEnv<{ key: string }, Error, { get: (k: string) => string | null }> = {
            modId: 'bridge-a',
            text: vi.fn((key) => ({ key })),
            translate: vi.fn((key) => `tr:${key}`),
            error: vi.fn((code, message) => makeError(code, message)),
            isPureMusicText: vi.fn(() => false),
            pageStore: vi.fn(() => ({ get: () => null })),
        };
        first.setEnv(envA);

        expect(first.getEnv()).toBe(envA);
        expect(first.textKey('auth.title')).toEqual({ key: 'auth.title' });
        expect(first.translate('auth.title')).toBe('tr:auth.title');
        expect(first.error('network', 'offline')).toMatchObject({ code: 'network', message: 'offline' });
        expect(() => second.getEnv()).toThrow('[BridgeB] Source environment is not initialized');
    });
});
