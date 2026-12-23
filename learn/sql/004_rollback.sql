PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

DROP TRIGGER IF EXISTS learn_sync_chains_ins;
DROP TRIGGER IF EXISTS learn_sync_chains_upd;
DROP TRIGGER IF EXISTS learn_sync_steps_ins;
DROP TRIGGER IF EXISTS learn_sync_steps_upd;
DROP TRIGGER IF EXISTS learn_sync_images_ins;
DROP TRIGGER IF EXISTS learn_sync_images_upd;
PRAGMA user_version = 0;

DROP VIEW IF EXISTS learn_v_unattributed_runs;
DROP VIEW IF EXISTS learn_v_migration_summary;

DROP TABLE IF EXISTS learn_issue_hits;
DROP TABLE IF EXISTS learn_issues;
DROP TABLE IF EXISTS learn_images;
DROP TABLE IF EXISTS learn_step_logs;
DROP TABLE IF EXISTS learn_chain_logs;
DROP TABLE IF EXISTS learn_steps;
DROP TABLE IF EXISTS learn_actions;
DROP TABLE IF EXISTS learn_chains;
DROP TABLE IF EXISTS learn_scene_dict;
DROP TABLE IF EXISTS learn_sites;

COMMIT;

PRAGMA foreign_keys = ON;
