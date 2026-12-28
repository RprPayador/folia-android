import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n/config';
import type { FoliumSourceDef, FoliumSourceHandle } from '@/mods/folium/sources/contract';
import { isCoverFetchedThroughProxy } from '@/utils/coverUrl';

// Deterministic unit tests for foliumWebSource registration hub, hostMatcher security boundaries, and pre-bundled web source entries.

const registerFoliumSourceMock = vi.hoisted(() => vi.fn());
const createFoliumPageStoreMock = vi.hoisted(() => vi.fn(() => ({
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
})));

vi.mock('@/mods/folium/registries/sources', () => ({
    registerFoliumSource: registerFoliumSourceMock,
    createFoliumPageStore: createFoliumPageStoreMock,
}));

const { registerFoliumWebSource } = await import('@/services/onlineMusic/web/foliumWebSource');
import type { FoliumWebSource, WebSourceEnv, WebSourcePackage } from '@/services/onlineMusic/web/foliumWebSource';

const createFakePackage = (modId: string, sourceIds: string[] = [modId]): WebSourcePackage => ({
    manifest: {
        id: modId,
        name: `Mod ${modId}`,
        version: '1.0.0',
        sources: sourceIds.map(id => ({ id, name: `Source ${id}` })),
    },
    locales: {
        en: {
            greeting: 'Hello {{name}}',
            plain: 'Simple text',
        },
    },
});

const createFakeSourceDef = (id: string): FoliumSourceDef => ({
    id,
    displayName: `Source ${id}`,
    capabilities: {},
});

describe('foliumWebSource', () => {
    const registeredModIds = new Set<string>();

    const makeMockHandle = (id: string): { handle: FoliumSourceHandle; unregister: ReturnType<typeof vi.fn>; } => {
        const unregister = vi.fn();
        const handle: FoliumSourceHandle = {
            id,
            unregister,
            changed: vi.fn(),
            notify: vi.fn(),
        };
        return { handle, unregister };
    };

    afterEach(() => {
        // Re-registering each mod without proxiedCoverHosts triggers the previous cleanup (undoCovers + unregister).
        for (const modId of registeredModIds) {
            registerFoliumSourceMock.mockImplementation(() => makeMockHandle(modId).handle);
            registerFoliumWebSource({
                package: createFakePackage(modId),
                create: () => [],
            });
        }
        registeredModIds.clear();
        registerFoliumSourceMock.mockReset();
        createFoliumPageStoreMock.mockReset();
        vi.restoreAllMocks();
    });

    it('injects i18n bundles under folium-mod/<id>, supports single and array source defs, and rejects env.call', async () => {
        const singleModId = 'test-single-mod';
        const multiModId = 'test-multi-mod';
        registeredModIds.add(singleModId);
        registeredModIds.add(multiModId);

        let capturedEnv: WebSourceEnv | undefined;
        registerFoliumSourceMock.mockImplementation((_ctx: unknown, def: FoliumSourceDef) => makeMockHandle(def.id).handle);

        const singleIds = registerFoliumWebSource({
            package: createFakePackage(singleModId),
            create: (env) => {
                capturedEnv = env;
                return createFakeSourceDef(singleModId);
            },
        });

        expect(singleIds).toEqual([singleModId]);
        expect(capturedEnv?.modId).toBe(singleModId);
        expect(i18n.hasResourceBundle('en', `folium-mod/${singleModId}`)).toBe(true);
        expect(capturedEnv?.translate('greeting', { name: 'Folia' })).toBe('Hello Folia');
        expect(capturedEnv?.text('plain')).toEqual({ i18nKey: 'plain' });
        await expect(capturedEnv?.call('getPort')).rejects.toThrow(
            `[web] ${singleModId}: no main entry on the web for getPort`,
        );

        const multiIds = registerFoliumWebSource({
            package: createFakePackage(multiModId, ['sub-a', 'sub-b']),
            create: () => [createFakeSourceDef('sub-a'), createFakeSourceDef('sub-b')],
        });

        expect(multiIds).toEqual(['sub-a', 'sub-b']);
    });

    it('enforces hostMatcher protocol, credentials, port, and exact/wildcard host boundaries via isCoverFetchedThroughProxy', () => {
        const modId = 'test-cover-hosts-mod';
        const noCoverModId = 'test-no-cover-mod';
        registeredModIds.add(modId);
        registeredModIds.add(noCoverModId);

        registerFoliumSourceMock.mockImplementation((_ctx: unknown, def: FoliumSourceDef) => makeMockHandle(def.id).handle);

        registerFoliumWebSource({
            package: createFakePackage(noCoverModId),
            create: () => createFakeSourceDef(noCoverModId),
        });
        expect(isCoverFetchedThroughProxy('https://cover.example.org/a.jpg')).toBe(false);

        registerFoliumWebSource({
            package: createFakePackage(modId),
            create: () => createFakeSourceDef(modId),
            proxiedCoverHosts: ['Cover.Example.org', '*.CDN.Sample.net'],
        });

        // Allowed http/https exact and wildcard matches (case-insensitive).
        expect(isCoverFetchedThroughProxy('https://cover.example.org/art.jpg')).toBe(true);
        expect(isCoverFetchedThroughProxy('http://COVER.EXAMPLE.ORG/art.jpg')).toBe(true);
        expect(isCoverFetchedThroughProxy('https://img.cdn.sample.net/pic.png')).toBe(true);
        expect(isCoverFetchedThroughProxy('http://a.b.CDN.SAMPLE.NET/pic.png')).toBe(true);

        // Rejected: non-HTTP protocols, credentials, custom ports, and unauthorized domains/suffixes.
        expect(isCoverFetchedThroughProxy('ftp://cover.example.org/art.jpg')).toBe(false);
        expect(isCoverFetchedThroughProxy('data:image/png;base64,AAAA')).toBe(false);
        expect(isCoverFetchedThroughProxy('https://user@cover.example.org/art.jpg')).toBe(false);
        expect(isCoverFetchedThroughProxy('https://user:pass@cover.example.org/art.jpg')).toBe(false);
        expect(isCoverFetchedThroughProxy('https://cover.example.org:8443/art.jpg')).toBe(false);
        expect(isCoverFetchedThroughProxy('https://cdn.sample.net/pic.png')).toBe(false);
        expect(isCoverFetchedThroughProxy('https://evil-cdn.sample.net/pic.png')).toBe(false);
        expect(isCoverFetchedThroughProxy('https://cover.example.org.evil.com/art.jpg')).toBe(false);
    });

    it('unregisters old handles and revokes old cover proxy rules when re-registering the same modId', () => {
        const modId = 'test-reregister-mod';
        registeredModIds.add(modId);

        const firstHandle = makeMockHandle('first-id');
        const secondHandle = makeMockHandle('second-id');
        registerFoliumSourceMock
            .mockReturnValueOnce(firstHandle.handle)
            .mockReturnValueOnce(secondHandle.handle);

        const firstIds = registerFoliumWebSource({
            package: createFakePackage(modId),
            create: () => createFakeSourceDef('first-id'),
            proxiedCoverHosts: ['old-cover.example.com'],
        });

        expect(firstIds).toEqual(['first-id']);
        expect(isCoverFetchedThroughProxy('https://old-cover.example.com/1.jpg')).toBe(true);
        expect(firstHandle.unregister).not.toHaveBeenCalled();

        const secondIds = registerFoliumWebSource({
            package: createFakePackage(modId),
            create: () => createFakeSourceDef('second-id'),
            proxiedCoverHosts: ['new-cover.example.com'],
        });

        expect(secondIds).toEqual(['second-id']);
        expect(firstHandle.unregister).toHaveBeenCalledTimes(1);
        expect(secondHandle.unregister).not.toHaveBeenCalled();
        expect(isCoverFetchedThroughProxy('https://old-cover.example.com/1.jpg')).toBe(false);
        expect(isCoverFetchedThroughProxy('https://new-cover.example.com/2.jpg')).toBe(true);
    });
});

describe('pre-bundled web source entries', () => {
    afterEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
    });

    it('wires bandcamp web entry with its package, COVER_HOSTS, and Android proxy transport', async () => {
        const registerSpy = vi.fn<(config: FoliumWebSource) => string[]>(() => ['bandcamp']);
        const fakeTransport = { request: vi.fn() };
        const proxyClientSpy = vi.fn(() => fakeTransport);
        const createSourceSpy = vi.fn(() => createFakeSourceDef('bandcamp'));
        const coverHosts = ['*.bcbits.com'] as const;

        vi.doMock('@/services/onlineMusic/web/foliumWebSource', () => ({
            registerFoliumWebSource: registerSpy,
        }));
        vi.doMock('@/services/androidSourceProxy', () => ({
            createAndroidSourceProxyClient: proxyClientSpy,
        }));
        vi.doMock('../../../sources/bandcamp/core', () => ({
            COVER_HOSTS: coverHosts,
            createSource: createSourceSpy,
        }));

        const { registerWebSource } = await import('@/services/onlineMusic/web/bandcamp');
        const result = registerWebSource();

        expect(result).toEqual(['bandcamp']);
        expect(registerSpy).toHaveBeenCalledTimes(1);

        const callArg = registerSpy.mock.calls[0][0];
        expect(callArg.package.manifest.id).toBe('bandcamp');
        expect(callArg.proxiedCoverHosts).toBe(coverHosts);

        const fakeEnv = { modId: 'bandcamp' } as WebSourceEnv;
        callArg.create(fakeEnv);
        expect(proxyClientSpy).toHaveBeenCalledWith('bandcamp');
        expect(createSourceSpy).toHaveBeenCalledWith({
            ...fakeEnv,
            transport: fakeTransport,
        });
    });

    it('wires soundcloud web entry with its package, COVER_HOSTS, and Android proxy transport', async () => {
        const registerSpy = vi.fn<(config: FoliumWebSource) => string[]>(() => ['soundcloud']);
        const fakeTransport = { request: vi.fn() };
        const proxyClientSpy = vi.fn(() => fakeTransport);
        const createSourceSpy = vi.fn(() => createFakeSourceDef('soundcloud'));
        const coverHosts = ['*.sndcdn.com'] as const;

        vi.doMock('@/services/onlineMusic/web/foliumWebSource', () => ({
            registerFoliumWebSource: registerSpy,
        }));
        vi.doMock('@/services/androidSourceProxy', () => ({
            createAndroidSourceProxyClient: proxyClientSpy,
        }));
        vi.doMock('../../../sources/soundcloud/core', () => ({
            COVER_HOSTS: coverHosts,
            createSource: createSourceSpy,
        }));

        const { registerWebSource } = await import('@/services/onlineMusic/web/soundcloud');
        const result = registerWebSource();

        expect(result).toEqual(['soundcloud']);
        expect(registerSpy).toHaveBeenCalledTimes(1);

        const callArg = registerSpy.mock.calls[0][0];
        expect(callArg.package.manifest.id).toBe('soundcloud');
        expect(callArg.proxiedCoverHosts).toBe(coverHosts);

        const fakeEnv = { modId: 'soundcloud' } as WebSourceEnv;
        callArg.create(fakeEnv);
        expect(proxyClientSpy).toHaveBeenCalledWith('soundcloud');
        expect(createSourceSpy).toHaveBeenCalledWith({
            ...fakeEnv,
            transport: fakeTransport,
        });
    });
});
