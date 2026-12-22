import { SCHEMA_SQL } from './schema';
import { seedCatalog } from './seed';

export type Row = Record<string, unknown>;

export interface Queryable {
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  driver: 'pglite' | 'postgres';
}

async function createPglite(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir !== 'memory://') (await import('node:fs')).mkdirSync(dir, { recursive: true });
  const pg = dir === 'memory://' ? new PGlite() : new PGlite(dir);
  await pg.waitReady;
  // PGlite is single-connection: serialize transactions so concurrent requests never interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const query = async <T>(text: string, params: unknown[] = []) =>
    (await pg.query(text, params)).rows as T[];
  return {
    driver: 'pglite',
    exec: (s) => serial(async () => void (await pg.exec(s))),
    query: (text, params) => serial(() => query(text, params)),
    tx: (fn) =>
      serial(() =>
        pg.transaction(async (t) =>
          fn({ query: async <T>(text: string, params: unknown[] = []) => (await t.query(text, params)).rows as T[] }),
        ),
      ),
  };
}

async function createPostgres(url: string): Promise<Db> {
  const { default: postgres } = await import('postgres');
  const sql = postgres(url, { max: 5, prepare: false, idle_timeout: 20, ssl: url.includes('localhost') ? false : 'require' });
  const wrap = (s: { unsafe: (t: string, p?: never[]) => Promise<unknown> }): Queryable => ({
    query: async <T>(text: string, params: unknown[] = []) => (await s.unsafe(text, params as never[])) as unknown as T[],
  });
  return {
    driver: 'postgres',
    ...wrap(sql as never),
    exec: async (s) => void (await sql.unsafe(s)),
    tx: (fn) => sql.begin((t) => fn(wrap(t as never))) as never,
  };
}

const g = globalThis as unknown as { __twiggyDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!g.__twiggyDb) {
    g.__twiggyDb = (async () => {
      const url = process.env.DATABASE_URL;
      const db = url ? await createPostgres(url) : await createPglite(process.env.PGLITE_DIR || './.data/pglite');
      await db.exec(SCHEMA_SQL);
      await seedCatalog(db);
      return db;
    })().catch((e) => {
      g.__twiggyDb = undefined;
      throw e;
    });
  }
  return g.__twiggyDb;
}

/** For tests/evals: a fresh isolated in-memory database. */
export async function createMemoryDb(): Promise<Db> {
  const db = await createPglite('memory://');
  await db.exec(SCHEMA_SQL);
  await seedCatalog(db);
  return db;
}

export function setDbForProcess(db: Db) {
  g.__twiggyDb = Promise.resolve(db);
}
