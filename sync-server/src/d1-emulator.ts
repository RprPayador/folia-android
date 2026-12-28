import Database from 'better-sqlite3';
import type { D1Database, D1PreparedStatement } from './app.js';

const toError = (error: unknown): Error => (
    error instanceof Error ? error : new Error(String(error))
);

export class D1Emulator implements D1Database {
    private db: Database.Database;
    private readonly syncRunners = new WeakMap<D1PreparedStatement, () => void>();

    constructor(filename: string) {
        this.db = new Database(filename);
        this.db.pragma('journal_mode = WAL');
    }

    prepare(query: string): D1PreparedStatement {
        const createBoundStatement = (boundValues: unknown[]): D1PreparedStatement => {
            const runSync = () => {
                const stmt = this.db.prepare(query);
                stmt.run(...boundValues);
            };
            const prepared: D1PreparedStatement = {
                bind: (...values: unknown[]) => createBoundStatement(values),
                first: <T = Record<string, unknown>>() => {
                    try {
                        const stmt = this.db.prepare(query);
                        const result = stmt.get(...boundValues) as T | undefined;
                        return Promise.resolve(result ?? null);
                    } catch (error) {
                        return Promise.reject(toError(error));
                    }
                },
                all: () => {
                    try {
                        const stmt = this.db.prepare(query);
                        const results = stmt.all(...boundValues) as Record<string, unknown>[];
                        return Promise.resolve({ results });
                    } catch (error) {
                        return Promise.reject(toError(error));
                    }
                },
                run: () => {
                    try {
                        runSync();
                        return Promise.resolve({});
                    } catch (error) {
                        return Promise.reject(toError(error));
                    }
                },
            };
            this.syncRunners.set(prepared, runSync);
            return prepared;
        };
        return createBoundStatement([]);
    }

    batch(statements: D1PreparedStatement[]): Promise<unknown[]> {
        try {
            const results: unknown[] = [];
            const transaction = this.db.transaction(() => {
                for (const stmt of statements) {
                    const runSync = this.syncRunners.get(stmt);
                    if (!runSync) {
                        throw new Error('D1Emulator.batch only accepts statements prepared by this D1Emulator instance.');
                    }
                    runSync();
                    results.push({});
                }
            });
            transaction();
            return Promise.resolve(results);
        } catch (error) {
            return Promise.reject(toError(error));
        }
    }

    close(): void {
        this.db.close();
    }
}
