/**
 * SQL lives in TypeScript rather than .sql files so the compiled `dist/` needs no
 * asset copying and the build stays a plain `tsc`.
 */
export const migration001Init = {
  id: '001-init',
  sql: `
    -- Inbound CRM event de-duplication. A repeated event must never reach the queue twice.
    CREATE TABLE IF NOT EXISTS processed_events (
      event_id     TEXT PRIMARY KEY,
      received_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- One row per workflow run. event_id is unique so a retried job cannot open a second run.
    CREATE TABLE IF NOT EXISTS runs (
      run_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id     TEXT NOT NULL UNIQUE,
      lead_key     TEXT NOT NULL,
      status       TEXT NOT NULL,
      current_step TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS runs_lead_key_idx ON runs (lead_key);
  `,
};
