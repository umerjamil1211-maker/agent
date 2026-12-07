/**
 * 002 — agent run bookkeeping.
 *
 * `runs` gains the columns the graph needs to be resumable and auditable:
 * the verdict, who approved it, and the CRM's proof of delivery. The checkpointer
 * creates its own tables separately; nothing here overlaps with them.
 */
export default {
  id: '002-agent-runs',
  sql: `
    ALTER TABLE runs
      ADD COLUMN IF NOT EXISTS verdict              TEXT,
      ADD COLUMN IF NOT EXISTS approved_by          TEXT,
      ADD COLUMN IF NOT EXISTS approved_at          TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS mail_sent_config_id  INTEGER,
      ADD COLUMN IF NOT EXISTS mail_sent_record_id  INTEGER,
      ADD COLUMN IF NOT EXISTS notes                TEXT[] NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS finished_at          TIMESTAMPTZ;

    -- What the recovery sweep has to scan: parked runs and unproven sends.
    CREATE INDEX IF NOT EXISTS runs_status_updated_at_idx ON runs (status, updated_at);

    -- The CRM's send record is the only proof an email left the building, so it
    -- must not be attributable to two different runs.
    CREATE UNIQUE INDEX IF NOT EXISTS runs_mail_sent_record_id_key
      ON runs (mail_sent_record_id)
      WHERE mail_sent_record_id IS NOT NULL;
  `,
};
