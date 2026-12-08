export default {
  id: '003-workflow',
  sql: `
    CREATE TABLE workflow_runs (
      event_id TEXT PRIMARY KEY,
      seed JSONB NOT NULL,
      policy JSONB,
      lead_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      notes TEXT[] NOT NULL DEFAULT '{}',
      usage JSONB NOT NULL DEFAULT '[]',
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE workflow_tasks (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('lead','discovery','review')),
      event_id TEXT NOT NULL,
      payload JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','done','failed','blocked')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX workflow_tasks_pending ON workflow_tasks(status, next_attempt_at);
    CREATE INDEX workflow_tasks_run ON workflow_tasks(event_id);
    CREATE INDEX workflow_runs_status ON workflow_runs(status, updated_at);
    CREATE TABLE workflow_budgets (
      bucket TEXT PRIMARY KEY,
      reserved BIGINT NOT NULL CHECK(reserved >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE workflow_usage (
      id BIGSERIAL PRIMARY KEY,
      event_id TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `,
};
