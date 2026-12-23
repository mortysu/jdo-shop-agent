CREATE TABLE IF NOT EXISTS local_trials (
  trial_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  report TEXT NOT NULL CHECK (json_valid(report)),
  FOREIGN KEY (task_id,revision) REFERENCES learning_task_revisions(task_id,revision)
);
CREATE INDEX IF NOT EXISTS local_trials_by_task ON local_trials(task_id,started_at DESC);
