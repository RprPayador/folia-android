import { afterEach, describe, expect, it } from 'vitest';
import { D1Emulator } from '../src/d1-emulator.js';
// sync-server/test/d1Emulator.test.ts：验证 D1Emulator 在内存 SQLite 下的查询、批处理事务原子回滚与句柄释放行为。

describe('D1Emulator', () => {
    const instances: D1Emulator[] = [];

    const createMemoryDb = () => {
        const db = new D1Emulator(':memory:');
        instances.push(db);
        return db;
    };

    afterEach(() => {
        while (instances.length > 0) {
            const db = instances.pop();
            db?.close();
        }
    });

    it('支持预编译语句的参数绑定与 first/all/run 基础读写', async () => {
        const db = createMemoryDb();
        await db.prepare('CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT NOT NULL)').run();
        await db.prepare('INSERT INTO items (id, name) VALUES (?, ?)').bind('a', 'Alpha').run();
        await db.prepare('INSERT INTO items (id, name) VALUES (?, ?)').bind('b', 'Beta').run();

        const firstRow = await db
            .prepare('SELECT id, name FROM items WHERE id = ?')
            .bind('a')
            .first<{ id: string; name: string }>();
        expect(firstRow).toEqual({ id: 'a', name: 'Alpha' });

        const missingRow = await db
            .prepare('SELECT id, name FROM items WHERE id = ?')
            .bind('missing')
            .first<{ id: string; name: string }>();
        expect(missingRow).toBeNull();

        const allRows = await db
            .prepare('SELECT id, name FROM items ORDER BY id ASC')
            .all();
        expect(allRows.results).toEqual([
            { id: 'a', name: 'Alpha' },
            { id: 'b', name: 'Beta' },
        ]);
    });

    it('batch 成功时原子提交全部语句', async () => {
        const db = createMemoryDb();
        await db.prepare('CREATE TABLE records (id INTEGER PRIMARY KEY, val TEXT NOT NULL)').run();

        const results = await db.batch([
            db.prepare('INSERT INTO records (id, val) VALUES (?, ?)').bind(1, 'one'),
            db.prepare('INSERT INTO records (id, val) VALUES (?, ?)').bind(2, 'two'),
        ]);

        expect(results).toHaveLength(2);
        const rows = await db
            .prepare('SELECT id, val FROM records ORDER BY id ASC')
            .all();
        expect(rows.results).toEqual([
            { id: 1, val: 'one' },
            { id: 2, val: 'two' },
        ]);
    });

    it('batch 中途语句失败时整批原子回滚并拒绝 Promise 且无未捕获拒绝', async () => {
        const db = createMemoryDb();
        await db.prepare('CREATE TABLE records (id INTEGER PRIMARY KEY, val TEXT NOT NULL)').run();
        await db.prepare('INSERT INTO records (id, val) VALUES (?, ?)').bind(1, 'existing').run();

        const unhandledRejections: unknown[] = [];
        const onUnhandledRejection = (reason: unknown) => {
            unhandledRejections.push(reason);
        };
        process.on('unhandledRejection', onUnhandledRejection);

        try {
            await expect(db.batch([
                db.prepare('INSERT INTO records (id, val) VALUES (?, ?)').bind(2, 'should-rollback'),
                // 故意触发主键冲突，验证同批前一条写入也被完整回滚
                db.prepare('INSERT INTO records (id, val) VALUES (?, ?)').bind(1, 'duplicate-pk'),
                db.prepare('INSERT INTO records (id, val) VALUES (?, ?)').bind(3, 'never-runs'),
            ])).rejects.toThrow();

            // 让微任务队列排空，确认不存在悬空 Promise 导致的 unhandledRejection
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(unhandledRejections).toEqual([]);

            const rows = await db
                .prepare('SELECT id, val FROM records ORDER BY id ASC')
                .all();
            expect(rows.results).toEqual([{ id: 1, val: 'existing' }]);
        } finally {
            process.off('unhandledRejection', onUnhandledRejection);
        }
    });

    it('batch 拒绝非当前实例创建的预编译语句', async () => {
        const dbA = createMemoryDb();
        const dbB = createMemoryDb();
        await dbA.prepare('CREATE TABLE records (id INTEGER PRIMARY KEY)').run();
        await dbB.prepare('CREATE TABLE records (id INTEGER PRIMARY KEY)').run();

        const foreignStmt = dbB.prepare('INSERT INTO records (id) VALUES (?)').bind(1);
        await expect(dbA.batch([foreignStmt])).rejects.toThrow(/D1Emulator\.batch/);
    });

    it('close() 关闭数据库连接后后续查询抛出错误', async () => {
        const db = new D1Emulator(':memory:');
        db.close();
        await expect(db.prepare('SELECT 1').first()).rejects.toThrow();
    });
});
