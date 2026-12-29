import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    SyncClientError,
    getRemoteSettings,
    getRemoteState,
    getRemoteThemeManifest,
    getRemoteThemes,
    getRemoteThemesByBuckets,
    listRemoteThemes,
    putRemoteSettings,
    putRemoteThemes,
    testSyncConnection,
} from '@/services/sync/syncClient';
import {
    SYNC_PROVIDER,
    SYNC_SCHEMA_VERSION,
    type SyncProviderConfig,
    type SyncedSettingsRecord,
    type SyncedThemeRecord,
} from '@/services/sync/syncTypes';

// test/unit/sync/syncClient.test.ts
// Verifies HTTP request formatting, error handling, HTTP 204 / null response resilience, and short-circuit paths for syncClient.

const createConfig = (overrides: Partial<SyncProviderConfig> = {}): SyncProviderConfig => ({
    provider: SYNC_PROVIDER,
    enabled: true,
    workerBaseUrl: 'https://sync.example.com///',
    authToken: 'secret-token',
    ...overrides,
});

const createJsonResponse = (body: unknown, status = 200): Response => ({
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
} as unknown as Response);

const createNoContentResponse = (): Response => ({
    ok: true,
    status: 204,
    json: vi.fn().mockRejectedValue(new Error('204 responses must not parse JSON')),
} as unknown as Response);

const createThemeRecord = (fingerprint = 'netease:id:123'): SyncedThemeRecord => ({
    fingerprint,
    theme: {
        light: {
            name: 'Light',
            backgroundColor: '#ffffff',
            primaryColor: '#111111',
            secondaryColor: '#333333',
            accentColor: '#555555',
            fontStyle: 'sans',
            animationIntensity: 'normal',
        },
        dark: {
            name: 'Dark',
            backgroundColor: '#111111',
            primaryColor: '#ffffff',
            secondaryColor: '#dddddd',
            accentColor: '#aaaaaa',
            fontStyle: 'sans',
            animationIntensity: 'normal',
        },
    },
    updatedAt: '2026-07-08T00:00:00.000Z',
    source: 'manual',
});

describe('syncClient', () => {
    let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

    beforeEach(() => {
        fetchMock = vi.fn<typeof fetch>();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('normalizes trailing slashes, sends Bearer Authorization, and omits Content-Type when there is no request body', async () => {
        fetchMock.mockResolvedValueOnce(createJsonResponse({ ok: true, schemaVersion: SYNC_SCHEMA_VERSION }));

        const result = await testSyncConnection(createConfig({ workerBaseUrl: 'https://sync.example.com///' }));

        expect(result).toEqual({ ok: true, schemaVersion: SYNC_SCHEMA_VERSION });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://sync.example.com/health');
        expect(init.headers).toEqual({
            Accept: 'application/json',
            Authorization: 'Bearer secret-token',
        });
        expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    });

    it('includes Content-Type: application/json when a request body is sent', async () => {
        fetchMock.mockResolvedValueOnce(createNoContentResponse());
        const record: SyncedSettingsRecord = {
            schemaVersion: SYNC_SCHEMA_VERSION,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: { visualizerMode: 'classic' },
        };

        await putRemoteSettings(createConfig(), record);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://sync.example.com/settings');
        expect(init.method).toBe('PUT');
        expect(init.headers).toEqual({
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: 'Bearer secret-token',
        });
        expect(init.body).toBe(JSON.stringify(record));
    });

    it('throws SyncClientError with HTTP status on non-2xx responses', async () => {
        fetchMock.mockResolvedValueOnce(createJsonResponse({ error: 'unauthorized' }, 401));

        await expect(getRemoteState(createConfig())).rejects.toMatchObject({
            name: 'SyncClientError',
            status: 401,
            message: 'Sync request failed: 401',
        });

        fetchMock.mockResolvedValueOnce(createJsonResponse({ error: 'server error' }, 503));
        try {
            await testSyncConnection(createConfig());
            expect.unreachable('Expected SyncClientError to be thrown');
        } catch (error) {
            expect(error).toBeInstanceOf(SyncClientError);
            expect((error as SyncClientError).status).toBe(503);
        }
    });

    it('parses valid responses for state, manifest, settings, themes, buckets, and list endpoints', async () => {
        const config = createConfig({ workerBaseUrl: 'https://sync.example.com' });
        const theme = createThemeRecord('netease:id:42');

        fetchMock
            .mockResolvedValueOnce(createJsonResponse({
                schemaVersion: SYNC_SCHEMA_VERSION,
                settingsUpdatedAt: '2026-07-08T00:00:00.000Z',
                themesUpdatedAt: '2026-07-08T01:00:00.000Z',
                themeCount: 3,
            }))
            .mockResolvedValueOnce(createJsonResponse({
                schemaVersion: SYNC_SCHEMA_VERSION,
                bucketCount: 16,
                buckets: [{ bucketId: 0, count: 1, hash: 'abc', updatedAt: '2026-07-08T01:00:00.000Z' }],
            }))
            .mockResolvedValueOnce(createJsonResponse({
                schemaVersion: SYNC_SCHEMA_VERSION,
                updatedAt: '2026-07-08T00:00:00.000Z',
                data: { visualizerMode: 'classic' },
            }))
            .mockResolvedValueOnce(createJsonResponse({ themes: [theme] }))
            .mockResolvedValueOnce(createJsonResponse({ themes: [theme] }))
            .mockResolvedValueOnce(createJsonResponse({ themes: [theme], cursor: 'cursor-2' }));

        await expect(getRemoteState(config)).resolves.toEqual({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: '2026-07-08T00:00:00.000Z',
            themesUpdatedAt: '2026-07-08T01:00:00.000Z',
            themeCount: 3,
        });
        await expect(getRemoteThemeManifest(config)).resolves.toEqual({
            schemaVersion: SYNC_SCHEMA_VERSION,
            bucketCount: 16,
            buckets: [{ bucketId: 0, count: 1, hash: 'abc', updatedAt: '2026-07-08T01:00:00.000Z' }],
        });
        await expect(getRemoteSettings(config)).resolves.toEqual({
            schemaVersion: SYNC_SCHEMA_VERSION,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: { visualizerMode: 'classic' },
        });
        await expect(getRemoteThemes(config, ['netease:id:42'])).resolves.toHaveLength(1);
        await expect(getRemoteThemesByBuckets(config, [0])).resolves.toHaveLength(1);
        await expect(listRemoteThemes(config)).resolves.toMatchObject({
            cursor: 'cursor-2',
        });
    });

    it.each([
        ['HTTP 204', createNoContentResponse],
        ['JSON null', () => createJsonResponse(null)],
    ])('handles %s responses safely across all read endpoints without throwing', async (_label, makeResponse) => {
        const config = createConfig();
        fetchMock.mockImplementation(() => Promise.resolve(makeResponse()));

        await expect(testSyncConnection(config)).resolves.toBeNull();
        await expect(getRemoteState(config)).resolves.toBeNull();
        await expect(getRemoteThemeManifest(config)).resolves.toBeNull();
        await expect(getRemoteSettings(config)).resolves.toBeNull();
        await expect(getRemoteThemes(config, ['netease:id:1'])).resolves.toEqual([]);
        await expect(getRemoteThemesByBuckets(config, [1])).resolves.toEqual([]);
        await expect(listRemoteThemes(config)).resolves.toEqual({ themes: [], cursor: null });
    });

    it('handles non-object JSON responses safely in theme query endpoints', async () => {
        const config = createConfig();
        fetchMock
            .mockResolvedValueOnce(createJsonResponse('unexpected-string'))
            .mockResolvedValueOnce(createJsonResponse(42))
            .mockResolvedValueOnce(createJsonResponse(['array-not-object']));

        await expect(getRemoteThemes(config, ['netease:id:1'])).resolves.toEqual([]);
        await expect(getRemoteThemesByBuckets(config, [1])).resolves.toEqual([]);
        await expect(listRemoteThemes(config)).resolves.toEqual({ themes: [], cursor: null });
    });

    it('deduplicates and filters fingerprints in getRemoteThemes and short-circuits on empty input', async () => {
        const config = createConfig();

        await expect(getRemoteThemes(config, [])).resolves.toEqual([]);
        await expect(getRemoteThemes(config, ['', ''])).resolves.toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(createJsonResponse({ themes: [] }));
        await getRemoteThemes(config, ['fp-a', '', 'fp-b', 'fp-a']);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://sync.example.com/themes/get');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({ fingerprints: ['fp-a', 'fp-b'] });
    });

    it('short-circuits putRemoteThemes on empty input and posts non-empty payloads', async () => {
        const config = createConfig();

        await putRemoteThemes(config, []);
        expect(fetchMock).not.toHaveBeenCalled();

        const record = createThemeRecord();
        fetchMock.mockResolvedValueOnce(createNoContentResponse());
        await putRemoteThemes(config, [record]);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://sync.example.com/themes/put');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({ themes: [record] });
    });

    it('filters non-integers, deduplicates bucketIds in getRemoteThemesByBuckets, and short-circuits when none remain', async () => {
        const config = createConfig();

        await expect(getRemoteThemesByBuckets(config, [])).resolves.toEqual([]);
        await expect(getRemoteThemesByBuckets(config, [1.5, Number.NaN, Number.POSITIVE_INFINITY])).resolves.toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(createJsonResponse({ themes: [] }));
        await getRemoteThemesByBuckets(config, [2, 1.5, 0, 2, Number.NaN, 5]);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://sync.example.com/themes/bucket');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({ bucketIds: [2, 0, 5] });
    });

    it('sends default and custom pagination options in listRemoteThemes and normalizes empty cursor to null', async () => {
        const config = createConfig();
        fetchMock
            .mockResolvedValueOnce(createJsonResponse({ themes: [], cursor: '' }))
            .mockResolvedValueOnce(createJsonResponse({ themes: [createThemeRecord()], cursor: 'next-cursor' }));

        const defaultPage = await listRemoteThemes(config);
        expect(defaultPage).toEqual({ themes: [], cursor: null });
        const [, defaultInit] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(JSON.parse(defaultInit.body as string)).toEqual({ cursor: null, limit: 500 });

        const customPage = await listRemoteThemes(config, { cursor: 'page-1', limit: 25 });
        expect(customPage.themes).toHaveLength(1);
        expect(customPage.cursor).toBe('next-cursor');
        const [, customInit] = fetchMock.mock.calls[1] as [string, RequestInit];
        expect(JSON.parse(customInit.body as string)).toEqual({ cursor: 'page-1', limit: 25 });
    });
});
