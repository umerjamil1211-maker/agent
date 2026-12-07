import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pool } from './pool.js';
import { logger } from '../lib/logger.js';

export interface Migration {
  id: string;
  sql: string;
}

/**
 * Migrations are discovered from this directory rather than listed by hand, so
 * adding a file cannot be silently forgotten. Each must default-export
 * `{ id, sql }`, and `id` must match the numeric filename prefix.
 */
async function discoverMigrations(): Promise<Migration[]> {
  const dir = resolve(import.meta.dirname, 'migrations');
  const files = (await readdir(dir))
    .filter((name) => /^\d[\w-]*\.(ts|js)$/.test(name) && !name.endsWith('.d.ts'))
    .sort();

  const found: Migration[] = [];
  for (const file of files) {
    const spec = `./migrations/${file.replace(/\.(ts|js)$/, '.js')}`;
    const mod = (await import(spec)) as { default?: Migration };

    if (!mod.default || typeof mod.default.id !== 'string' || typeof mod.default.sql !== 'string') {
      throw new Error(`${file} must default-export { id, sql }`);
    }
    if (!file.startsWith(mod.default.id)) {
      throw new Error(`${file}: id "${mod.default.id}" does not match the filename`);
    }
    found.push(mod.default);
  }
  return found;
}

async function main(): Promise<void> {
  const migrations = await discoverMigrations();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  for (const migration of migrations) {
    const existing = await pool.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [
      migration.id,
    ]);

    if (existing.rowCount && existing.rowCount > 0) {
      logger.info({ migration: migration.id }, 'already applied');
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [migration.id]);
      await client.query('COMMIT');
      logger.info({ migration: migration.id }, 'migration applied');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  await pool.end();
}

main().catch((error: unknown) => {
  logger.error({ err: error }, 'migration failed');
  process.exit(1);
});
