CREATE TABLE IF NOT EXISTS learning_task_revisions (
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  PRIMARY KEY(task_id, revision)
) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS learning_task_latest AS
SELECT t.* FROM learning_task_revisions t
WHERE NOT EXISTS (
  SELECT 1 FROM learning_task_revisions newer
  WHERE newer.task_id=t.task_id AND newer.revision>t.revision
);
