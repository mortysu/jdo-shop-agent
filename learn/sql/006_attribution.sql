-- 仅在独立的归属库内执行。每个修订追加一条，撤回保留上一版判断和理由。
CREATE TABLE IF NOT EXISTS review_events (
  run_key TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  op TEXT NOT NULL CHECK (op IN ('bind', 'revoke')),
  saved_at TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (json_valid(decision)),
  PRIMARY KEY (run_key, revision)
) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS current_reviews AS
SELECT e.* FROM review_events e
WHERE NOT EXISTS (SELECT 1 FROM review_events n WHERE n.run_key=e.run_key AND n.revision>e.revision);
