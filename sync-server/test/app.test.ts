import { afterEach, describe, expect, it } from 'vitest';
import app, { type Env } from '../src/app.js';
import { D1Emulator } from '../src/d1-emulator.js';
// sync-server/test/app.test.ts：基于内存 SQLite 验证 sync-server 鉴权、健康检查、Dashboard、设置 LWW 与主题分桶同步接口。

const VALID_SYNC_TOKEN = 'test-sync-token-123456';
const VALID_DASHBOARD_TOKEN = 'test-dashboard-token';

const hashSyncString = (value: string) => {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
};

const getExpectedBucketId = (fingerprint: string) => hashSyncString(fingerprint) % 256;

describe('sync-server HTTP API', () => {
    const instances: D1Emulator[] = [];

    const createEnv = (overrides: Partial<Env> = {}): Env => {
        const db = new D1Emulator(':memory:');
        instances.push(db);
        return {
            FOLIA_SYNC_DB: db,
            SYNC_TOKEN: VALID_SYNC_TOKEN,
            DASHBOARD_TOKEN: VALID_DASHBOARD_TOKEN,
            ...overrides,
        };
    };

    const request = (
        env: Env,
        path: string,
        init: RequestInit = {},
    ) => app.fetch(new Request(`http://sync.local${path}`, init), env);

    const authHeaders = (token = VALID_SYNC_TOKEN): Record<string, string> => ({
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
    });

    afterEach(() => {
        while (instances.length > 0) {
            const db = instances.pop();
            db?.close();
        }
    });

    it('GET /health 免鉴权返回 schemaVersion 与 backend', async () => {
        const env = createEnv();
        const res = await request(env, '/health');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            ok: true,
            schemaVersion: 1,
            backend: 'hono-sync',
        });
    });

    it('SYNC_TOKEN 缺失或不足 8 位时返回 500', async () => {
        const missingTokenEnv = createEnv({ SYNC_TOKEN: '' });
        const resMissing = await request(missingTokenEnv, '/health');
        expect(resMissing.status).toBe(500);
        expect(await resMissing.json()).toMatchObject({ ok: false });

        const weakTokenEnv = createEnv({ SYNC_TOKEN: '1234567' });
        const resWeak = await request(weakTokenEnv, '/state', {
            headers: authHeaders('1234567'),
        });
        expect(resWeak.status).toBe(500);
        expect(await resWeak.json()).toMatchObject({ ok: false });
    });

    it('受保护端点对缺失或错误 Bearer 令牌返回 401，正确令牌放行', async () => {
        const env = createEnv();

        const resNoAuth = await request(env, '/state');
        expect(resNoAuth.status).toBe(401);

        const resWrongAuth = await request(env, '/settings', {
            headers: authHeaders('wrong-token-value'),
        });
        expect(resWrongAuth.status).toBe(401);

        const resOk = await request(env, '/state', {
            headers: authHeaders(),
        });
        expect(resOk.status).toBe(200);
        expect(await resOk.json()).toEqual({
            schemaVersion: 1,
            settingsUpdatedAt: null,
            themesUpdatedAt: null,
            themeCount: 0,
        });
    });

    it('多独立 :memory: 实例均可稳定自动建表，不受全局状态耦合影响', async () => {
        const env1 = createEnv();
        const env2 = createEnv();

        const res1 = await request(env1, '/state', { headers: authHeaders() });
        const res2 = await request(env2, '/state', { headers: authHeaders() });
        expect(res1.status).toBe(200);
        expect(res2.status).toBe(200);
    });

    it('Dashboard 路由 / 在 DASHBOARD_TOKEN 缺失或不匹配时返回 404，匹配时返回统计 HTML', async () => {
        const noDashboardEnv = createEnv({ DASHBOARD_TOKEN: undefined });
        expect((await request(noDashboardEnv, '/')).status).toBe(404);

        const env = createEnv();
        expect((await request(env, '/')).status).toBe(404);
        expect((await request(env, '/?token=wrong-token')).status).toBe(404);

        const res = await request(env, `/?token=${VALID_DASHBOARD_TOKEN}`);
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain('Folia Sync Server');
        expect(html).toContain('已同步主题数');
    });

    it('PUT/GET /settings 支持字段校验、持久化与 updatedAt LWW 防旧覆盖', async () => {
        const env = createEnv();

        const initialRes = await request(env, '/settings', { headers: authHeaders() });
        expect(initialRes.status).toBe(200);
        expect(await initialRes.json()).toBeNull();

        // 非法载荷返回 400
        const invalidRes = await request(env, '/settings', {
            method: 'PUT',
            headers: authHeaders(),
            body: JSON.stringify({ schemaVersion: 2, updatedAt: '2026-01-02T00:00:00.000Z', data: {} }),
        });
        expect(invalidRes.status).toBe(400);
        expect(await invalidRes.json()).toEqual({ ok: false, error: 'invalid_settings' });

        // 写入较新设置
        const newerPayload = {
            schemaVersion: 1,
            updatedAt: '2026-01-02T12:00:00.000Z',
            data: { theme: 'dark', blur: 16 },
        };
        const putNewerRes = await request(env, '/settings', {
            method: 'PUT',
            headers: authHeaders(),
            body: JSON.stringify(newerPayload),
        });
        expect(putNewerRes.status).toBe(200);
        expect(await putNewerRes.json()).toEqual({ ok: true });

        // 尝试用较旧时间戳覆盖：接口返回 200，但数据库保持较新版本
        const olderPayload = {
            schemaVersion: 1,
            updatedAt: '2026-01-01T00:00:00.000Z',
            data: { theme: 'light', blur: 0 },
        };
        const putOlderRes = await request(env, '/settings', {
            method: 'PUT',
            headers: authHeaders(),
            body: JSON.stringify(olderPayload),
        });
        expect(putOlderRes.status).toBe(200);

        const afterOlderRes = await request(env, '/settings', { headers: authHeaders() });
        expect(await afterOlderRes.json()).toEqual(newerPayload);

        // 用更新时间戳写入：成功覆盖
        const latestPayload = {
            schemaVersion: 1,
            updatedAt: '2026-01-03T08:30:00.000Z',
            data: { theme: 'amoled', blur: 24 },
        };
        await request(env, '/settings', {
            method: 'PUT',
            headers: authHeaders(),
            body: JSON.stringify(latestPayload),
        });

        const afterLatestRes = await request(env, '/settings', { headers: authHeaders() });
        expect(await afterLatestRes.json()).toEqual(latestPayload);

        const stateRes = await request(env, '/state', { headers: authHeaders() });
        expect(await stateRes.json()).toMatchObject({
            settingsUpdatedAt: latestPayload.updatedAt,
        });
    });

    it('POST /themes/put、GET /themes/manifest 与 POST /themes/get 正确维护 256 桶计数与 XOR 哈希', async () => {
        const env = createEnv();

        // 非法主题与空数组边界
        const badRes = await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ themes: [{ fingerprint: '', theme: {}, updatedAt: '2026-01-01T00:00:00.000Z' }] }),
        });
        expect(badRes.status).toBe(400);

        const emptyRes = await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ themes: [] }),
        });
        expect(emptyRes.status).toBe(200);
        expect(await emptyRes.json()).toEqual({ ok: true, savedCount: 0 });

        // 批量写入两条主题（含未知 source 归一化为 manual）
        const t1 = {
            fingerprint: 'fp-alpha',
            theme: { primary: '#112233' },
            source: 'auto',
            updatedAt: '2026-01-01T10:00:00.000Z',
        };
        const t2 = {
            fingerprint: 'fp-beta',
            theme: { primary: '#445566' },
            source: 'custom-unknown',
            updatedAt: '2026-01-01T11:00:00.000Z',
        };
        const putRes = await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ themes: [t1, t2] }),
        });
        expect(putRes.status).toBe(200);
        expect(await putRes.json()).toEqual({ ok: true, savedCount: 2 });

        // 验证 /themes/get 去重与读取结果
        const getRes = await request(env, '/themes/get', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ fingerprints: ['fp-alpha', 'fp-alpha', '', 123, 'fp-beta'] }),
        });
        expect(getRes.status).toBe(200);
        const getBody = await getRes.json() as { themes: Array<Record<string, unknown>> };
        expect(getBody.themes).toHaveLength(2);
        expect(getBody.themes).toEqual(expect.arrayContaining([
            t1,
            { ...t2, source: 'manual' },
        ]));

        // 验证 /themes/manifest 256 桶结构与 XOR 哈希
        const manifestRes = await request(env, '/themes/manifest', { headers: authHeaders() });
        expect(manifestRes.status).toBe(200);
        const manifest = await manifestRes.json() as {
            schemaVersion: number;
            bucketCount: number;
            buckets: Array<{ bucketId: number; count: number; hash: string; updatedAt: string | null }>;
        };
        expect(manifest.schemaVersion).toBe(1);
        expect(manifest.bucketCount).toBe(256);
        expect(manifest.buckets).toHaveLength(256);

        const b1 = getExpectedBucketId(t1.fingerprint);
        const b2 = getExpectedBucketId(t2.fingerprint);
        const expectedHash1 = hashSyncString(`${t1.fingerprint}\u0000${t1.updatedAt}`);
        const expectedHash2 = hashSyncString(`${t2.fingerprint}\u0000${t2.updatedAt}`);

        if (b1 === b2) {
            expect(manifest.buckets[b1]).toEqual({
                bucketId: b1,
                count: 2,
                hash: String((expectedHash1 ^ expectedHash2) >>> 0),
                updatedAt: t2.updatedAt,
            });
        } else {
            expect(manifest.buckets[b1]).toEqual({
                bucketId: b1,
                count: 1,
                hash: String(expectedHash1),
                updatedAt: t1.updatedAt,
            });
            expect(manifest.buckets[b2]).toEqual({
                bucketId: b2,
                count: 1,
                hash: String(expectedHash2),
                updatedAt: t2.updatedAt,
            });
        }

        // 更新已有主题：计数不变，XOR 哈希按旧值异或消去并异入新值
        const t1Updated = {
            fingerprint: 'fp-alpha',
            theme: { primary: '#778899' },
            source: 'edited',
            updatedAt: '2026-01-02T10:00:00.000Z',
        };
        await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ themes: [t1Updated] }),
        });

        // 尝试以较旧时间戳覆盖，确认不影响已保存数据与桶计数
        await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
                themes: [{
                    fingerprint: 'fp-alpha',
                    theme: { primary: '#000000' },
                    source: 'fallback',
                    updatedAt: '2025-12-31T00:00:00.000Z',
                }],
            }),
        });

        const updatedGetRes = await request(env, '/themes/get', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ fingerprints: ['fp-alpha'] }),
        });
        expect(await updatedGetRes.json()).toEqual({ themes: [t1Updated] });

        const manifestAfter = await (await request(env, '/themes/manifest', { headers: authHeaders() })).json() as {
            buckets: Array<{ bucketId: number; count: number; hash: string; updatedAt: string | null }>;
        };
        const expectedUpdatedHash1 = hashSyncString(`${t1Updated.fingerprint}\u0000${t1Updated.updatedAt}`);
        if (b1 === b2) {
            expect(manifestAfter.buckets[b1]).toEqual({
                bucketId: b1,
                count: 2,
                hash: String((expectedUpdatedHash1 ^ expectedHash2) >>> 0),
                updatedAt: t1Updated.updatedAt,
            });
        } else {
            expect(manifestAfter.buckets[b1]).toEqual({
                bucketId: b1,
                count: 1,
                hash: String(expectedUpdatedHash1),
                updatedAt: t1Updated.updatedAt,
            });
        }

        const stateRes = await request(env, '/state', { headers: authHeaders() });
        expect(await stateRes.json()).toMatchObject({
            themeCount: 2,
            themesUpdatedAt: t1Updated.updatedAt,
        });
    });

    it('POST /themes/put 同批次重复新指纹（同时间戳与不同时间戳）去重后保持分桶计数与 Merkle 哈希一致', async () => {
        const env = createEnv();

        const sameTsFirst = {
            fingerprint: 'fp-dup-same-ts',
            theme: { primary: '#111111' },
            source: 'auto',
            updatedAt: '2026-01-01T10:00:00.000Z',
        };
        const sameTsSecond = {
            fingerprint: 'fp-dup-same-ts',
            theme: { primary: '#222222' },
            source: 'edited',
            updatedAt: '2026-01-01T10:00:00.000Z',
        };
        const newerFirst = {
            fingerprint: 'fp-dup-new-first',
            theme: { primary: '#333333' },
            source: 'edited',
            updatedAt: '2026-01-01T12:00:00.000Z',
        };
        const olderSecond = {
            fingerprint: 'fp-dup-new-first',
            theme: { primary: '#444444' },
            source: 'auto',
            updatedAt: '2026-01-01T08:00:00.000Z',
        };
        const olderFirst = {
            fingerprint: 'fp-dup-old-first',
            theme: { primary: '#555555' },
            source: 'auto',
            updatedAt: '2026-01-01T08:00:00.000Z',
        };
        const newerSecond = {
            fingerprint: 'fp-dup-old-first',
            theme: { primary: '#666666' },
            source: 'manual',
            updatedAt: '2026-01-01T13:00:00.000Z',
        };

        const putRes = await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
                themes: [sameTsFirst, sameTsSecond, newerFirst, olderSecond, olderFirst, newerSecond],
            }),
        });
        expect(putRes.status).toBe(200);
        expect(await putRes.json()).toEqual({ ok: true, savedCount: 3 });

        const expectedWinners = [sameTsSecond, newerFirst, newerSecond];
        const getRes = await request(env, '/themes/get', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ fingerprints: expectedWinners.map(item => item.fingerprint) }),
        });
        const getBody = await getRes.json() as { themes: Array<Record<string, unknown>> };
        expect(getBody.themes).toHaveLength(3);
        expect(getBody.themes).toEqual(expect.arrayContaining(expectedWinners));

        const manifest = await (await request(env, '/themes/manifest', { headers: authHeaders() })).json() as {
            buckets: Array<{ bucketId: number; count: number; hash: string; updatedAt: string | null }>;
        };
        const expectedBuckets = new Map<number, { count: number; hash: number; updatedAt: string }>();
        for (const item of expectedWinners) {
            const bucketId = getExpectedBucketId(item.fingerprint);
            const current = expectedBuckets.get(bucketId) ?? { count: 0, hash: 0, updatedAt: item.updatedAt };
            current.count += 1;
            current.hash = (current.hash ^ hashSyncString(`${item.fingerprint}\u0000${item.updatedAt}`)) >>> 0;
            if (item.updatedAt > current.updatedAt) {
                current.updatedAt = item.updatedAt;
            }
            expectedBuckets.set(bucketId, current);
        }

        for (const [bucketId, expected] of expectedBuckets.entries()) {
            expect(manifest.buckets[bucketId]).toEqual({
                bucketId,
                count: expected.count,
                hash: String(expected.hash),
                updatedAt: expected.updatedAt,
            });
        }

        const totalBucketCount = manifest.buckets.reduce((sum, bucket) => sum + bucket.count, 0);
        expect(totalBucketCount).toBe(3);

        const state = await (await request(env, '/state', { headers: authHeaders() })).json() as {
            themeCount: number;
            themesUpdatedAt: string | null;
        };
        expect(state).toMatchObject({
            themeCount: 3,
            themesUpdatedAt: newerSecond.updatedAt,
        });
    });

    it('POST /themes/put 同批次重复更新已有指纹及旧时间戳覆盖保护不破坏分桶摘要', async () => {
        const env = createEnv();
        const initial = {
            fingerprint: 'fp-dup-existing',
            theme: { primary: '#101010' },
            source: 'auto',
            updatedAt: '2026-01-02T10:00:00.000Z',
        };
        await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ themes: [initial] }),
        });

        // 同批次包含更新时间戳、较旧时间戳及相同更新时间戳的重复项
        const winner = {
            fingerprint: 'fp-dup-existing',
            theme: { primary: '#303030' },
            source: 'edited',
            updatedAt: '2026-01-03T12:00:00.000Z',
        };
        const updateRes = await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
                themes: [
                    { ...winner, theme: { primary: '#202020' }, source: 'manual' },
                    { fingerprint: 'fp-dup-existing', theme: { primary: '#151515' }, source: 'auto', updatedAt: '2026-01-03T09:00:00.000Z' },
                    winner,
                ],
            }),
        });
        expect(updateRes.status).toBe(200);
        expect(await updateRes.json()).toEqual({ ok: true, savedCount: 1 });

        const bucketId = getExpectedBucketId(winner.fingerprint);
        const expectedHash = String(hashSyncString(`${winner.fingerprint}\u0000${winner.updatedAt}`));

        const manifestAfterUpdate = await (await request(env, '/themes/manifest', { headers: authHeaders() })).json() as {
            buckets: Array<{ bucketId: number; count: number; hash: string; updatedAt: string | null }>;
        };
        expect(manifestAfterUpdate.buckets[bucketId]).toEqual({
            bucketId,
            count: 1,
            hash: expectedHash,
            updatedAt: winner.updatedAt,
        });

        // 再次用多条严格旧于数据库的重复指纹尝试覆盖，分桶计数、哈希与记录内容均不得变化
        const staleRes = await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
                themes: [
                    { fingerprint: 'fp-dup-existing', theme: { primary: '#010101' }, source: 'fallback', updatedAt: '2026-01-01T00:00:00.000Z' },
                    { fingerprint: 'fp-dup-existing', theme: { primary: '#020202' }, source: 'fallback', updatedAt: '2026-01-02T00:00:00.000Z' },
                ],
            }),
        });
        expect(staleRes.status).toBe(200);

        const getRes = await request(env, '/themes/get', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ fingerprints: [winner.fingerprint] }),
        });
        expect(await getRes.json()).toEqual({ themes: [winner] });

        const manifestAfterStale = await (await request(env, '/themes/manifest', { headers: authHeaders() })).json() as {
            buckets: Array<{ bucketId: number; count: number; hash: string; updatedAt: string | null }>;
        };
        expect(manifestAfterStale.buckets[bucketId]).toEqual({
            bucketId,
            count: 1,
            hash: expectedHash,
            updatedAt: winner.updatedAt,
        });
    });

    it('POST /themes/bucket 与 POST /themes/list 支持分桶查询、游标分页与上限裁剪', async () => {
        const env = createEnv();

        const items = ['fp-01', 'fp-02', 'fp-03', 'fp-04', 'fp-05'].map((fingerprint, index) => ({
            fingerprint,
            theme: { index },
            source: 'edited',
            updatedAt: `2026-01-01T00:00:0${index}.000Z`,
        }));
        await request(env, '/themes/put', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ themes: items }),
        });

        // 按桶查询并忽略非法 bucketId
        const targetBucket = getExpectedBucketId('fp-03');
        const bucketRes = await request(env, '/themes/bucket', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ bucketIds: [-1, 256, 1.5, 'bad', targetBucket, targetBucket] }),
        });
        expect(bucketRes.status).toBe(200);
        const bucketBody = await bucketRes.json() as { themes: Array<{ fingerprint: string }> };
        expect(bucketBody.themes.some(t => t.fingerprint === 'fp-03')).toBe(true);

        // 全是非法 bucketId 返回空列表
        const emptyBucketRes = await request(env, '/themes/bucket', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ bucketIds: [-5, 999] }),
        });
        expect(await emptyBucketRes.json()).toEqual({ themes: [] });

        // 游标分页（limit=2）
        const page1Res = await request(env, '/themes/list', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ limit: 2 }),
        });
        const page1 = await page1Res.json() as { themes: Array<{ fingerprint: string }>; cursor: string | null };
        expect(page1.themes.map(t => t.fingerprint)).toEqual(['fp-01', 'fp-02']);
        expect(page1.cursor).toBe('fp-02');

        const page2Res = await request(env, '/themes/list', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ cursor: page1.cursor, limit: 2 }),
        });
        const page2 = await page2Res.json() as { themes: Array<{ fingerprint: string }>; cursor: string | null };
        expect(page2.themes.map(t => t.fingerprint)).toEqual(['fp-03', 'fp-04']);
        expect(page2.cursor).toBe('fp-04');

        const page3Res = await request(env, '/themes/list', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ cursor: page2.cursor, limit: 2 }),
        });
        const page3 = await page3Res.json() as { themes: Array<{ fingerprint: string }>; cursor: string | null };
        expect(page3.themes.map(t => t.fingerprint)).toEqual(['fp-05']);
        expect(page3.cursor).toBeNull();

        // limit 下限裁剪到 1、上限裁剪到 1000
        const minLimitRes = await request(env, '/themes/list', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ limit: 0 }),
        });
        const minLimitBody = await minLimitRes.json() as { themes: Array<{ fingerprint: string }>; cursor: string | null };
        expect(minLimitBody.themes.map(t => t.fingerprint)).toEqual(['fp-01']);
        expect(minLimitBody.cursor).toBe('fp-01');

        const maxLimitRes = await request(env, '/themes/list', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ limit: 99999 }),
        });
        const maxLimitBody = await maxLimitRes.json() as { themes: Array<{ fingerprint: string }>; cursor: string | null };
        expect(maxLimitBody.themes).toHaveLength(5);
        expect(maxLimitBody.cursor).toBeNull();
    });
});
