import { pool } from './pool.js';
import { logger } from '../lib/logger.js';
import { migration001Init } from './migrations/001-init.js';

const migrations = [migration001Init];

async function main(): Promise<void> {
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
