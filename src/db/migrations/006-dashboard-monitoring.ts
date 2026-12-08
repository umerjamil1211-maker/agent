export default {
  id: '006-dashboard-monitoring',
  sql: `
    ALTER TABLE workflow_activity ADD COLUMN stage_started_at TIMESTAMPTZ;
    CREATE TABLE workflow_workers (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK(status IN ('online','degraded','stopped')),
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX workflow_workers_updated ON workflow_workers(updated_at);
  `,
};
