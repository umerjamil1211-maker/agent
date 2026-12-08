export default {
  id: '005-agent-activity',
  sql: `CREATE TABLE workflow_activity (
    event_id TEXT PRIMARY KEY, stage TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT false,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`,
};
