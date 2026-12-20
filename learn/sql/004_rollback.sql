-- =============================================================================
-- 回滚：只删除本轮新增的 learn_* 表、视图与索引/触发器；
-- 旧表 chains / steps / images / methodologies / image_conversions / tag_references
-- 及旧 sqlite_sequence 一律不动。可重复执行。
-- 注意：回滚会丢弃迁移后写入 learn_* 的数据；正式切换后请先备份或导出。
-- =============================================================================
PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

-- 先移除挂在旧表上的增量同步触发器与完成标记，避免旧库继续写入时引用已删除的 learn_* 表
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
