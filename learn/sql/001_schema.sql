PRAGMA foreign_keys = ON;

BEGIN IMMEDIATE;

CREATE TABLE IF NOT EXISTS learn_sites (
  site_id    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  domain     TEXT,
  category   TEXT,
  locale     TEXT,
  status     TEXT NOT NULL DEFAULT '学习中'
             CHECK (status IN ('学习中', '稳定', '停用')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS learn_scene_dict (
  scene_id    TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  detect_hint TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 100,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS learn_chains (
  chain_id        TEXT PRIMARY KEY,
  chain_code      TEXT NOT NULL CHECK (length(trim(chain_code)) > 0),
  version         INTEGER NOT NULL CHECK (version > 0),
  site_id         TEXT REFERENCES learn_sites(site_id),
  name            TEXT NOT NULL,
  route           TEXT,
  expected        TEXT,
  entry_cond      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(entry_cond)),
  actions         TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(actions) AND json_type(actions) = 'array'),
  macro_pkg       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(macro_pkg)),
  origin_type     TEXT CHECK (origin_type IS NULL OR origin_type IN
                  ('人工拼装', '系统规划', '跨站借鉴', '版本迭代')),
  source_chain_id TEXT REFERENCES learn_chains(chain_id),
  prev_id         TEXT REFERENCES learn_chains(chain_id),
  change_note     TEXT,
  evidence        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence)),
  status          TEXT NOT NULL DEFAULT '草稿'
                  CHECK (status IN ('草稿', '待验证', '首选', '备选', '已迭代', '停用')),
  tags            TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  methods         TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(methods) AND json_type(methods) = 'array'),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (prev_id IS NULL OR prev_id <> chain_id),
  CHECK (source_chain_id IS NULL OR source_chain_id <> chain_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_learn_chains_template
  ON learn_chains(chain_code, version) WHERE site_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_learn_chains_instance
  ON learn_chains(chain_code, site_id, version) WHERE site_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_learn_chains_code ON learn_chains(chain_code);
CREATE INDEX IF NOT EXISTS ix_learn_chains_site ON learn_chains(site_id);

CREATE TRIGGER IF NOT EXISTS trg_learn_chains_methods_ins
BEFORE INSERT ON learn_chains
FOR EACH ROW
WHEN EXISTS (
       SELECT 1 FROM json_each(NEW.methods)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.key') IS NULL
          OR trim(CAST(json_extract(value, '$.key') AS TEXT)) = ''
          OR json_extract(value, '$.tech') IS NULL
          OR json_extract(value, '$.tech') NOT IN ('API', 'DOM', 'GUI')
     )
  OR (SELECT COUNT(*) FROM json_each(NEW.methods)) <>
     (SELECT COUNT(DISTINCT CAST(json_extract(value, '$.key') AS TEXT)) FROM json_each(NEW.methods))
BEGIN
  SELECT RAISE(ABORT, 'learn_chains.methods: 每个方法需唯一 key，且 tech 只能是 API/DOM/GUI');
END;

CREATE TRIGGER IF NOT EXISTS trg_learn_chains_methods_upd
BEFORE UPDATE OF methods ON learn_chains
FOR EACH ROW
WHEN EXISTS (
       SELECT 1 FROM json_each(NEW.methods)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.key') IS NULL
          OR trim(CAST(json_extract(value, '$.key') AS TEXT)) = ''
          OR json_extract(value, '$.tech') IS NULL
          OR json_extract(value, '$.tech') NOT IN ('API', 'DOM', 'GUI')
     )
  OR (SELECT COUNT(*) FROM json_each(NEW.methods)) <>
     (SELECT COUNT(DISTINCT CAST(json_extract(value, '$.key') AS TEXT)) FROM json_each(NEW.methods))
BEGIN
  SELECT RAISE(ABORT, 'learn_chains.methods: 每个方法需唯一 key，且 tech 只能是 API/DOM/GUI');
END;

CREATE TABLE IF NOT EXISTS learn_actions (
  action_id        TEXT PRIMARY KEY,
  action_code      TEXT NOT NULL CHECK (length(trim(action_code)) > 0),
  version          INTEGER NOT NULL CHECK (version > 0),
  site_id          TEXT REFERENCES learn_sites(site_id),
  goal             TEXT,
  tech_type        TEXT CHECK (tech_type IS NULL OR tech_type IN ('API', '爬虫', 'GUI', '混合')),
  tech_params      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tech_params)),
  param_schema_ver TEXT,
  attr_kind        TEXT CHECK (attr_kind IS NULL OR attr_kind IN ('常规', '捷径', '桥接')),
  risk             TEXT,
  entry_scene      TEXT REFERENCES learn_scene_dict(scene_id),
  exit_scene       TEXT REFERENCES learn_scene_dict(scene_id),
  pre_cond         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(pre_cond)),
  fix_ways         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(fix_ways)),
  post_do          TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(post_do)),
  steps            TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(steps) AND json_type(steps) = 'array'),
  origin_type      TEXT CHECK (origin_type IS NULL OR origin_type IN
                   ('原创', '跨站借鉴', '版本迭代', '复盘固化')),
  source_action_id TEXT REFERENCES learn_actions(action_id),
  prev_id          TEXT REFERENCES learn_actions(action_id),
  change_note      TEXT,
  evidence         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence)),
  status           TEXT NOT NULL DEFAULT '草稿'
                   CHECK (status IN ('草稿', '待验证', '首选', '备选', '已迭代', '停用')),
  tags             TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  methods          TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(methods) AND json_type(methods) = 'array'),
  input_data       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(input_data)),
  out_data         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(out_data)),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (prev_id IS NULL OR prev_id <> action_id),
  CHECK (source_action_id IS NULL OR source_action_id <> action_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_learn_actions_template
  ON learn_actions(action_code, version) WHERE site_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_learn_actions_instance
  ON learn_actions(action_code, site_id, version) WHERE site_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_learn_actions_site ON learn_actions(site_id);
CREATE INDEX IF NOT EXISTS ix_learn_actions_scene ON learn_actions(entry_scene, exit_scene);

CREATE TRIGGER IF NOT EXISTS trg_learn_actions_methods_ins
BEFORE INSERT ON learn_actions
FOR EACH ROW
WHEN EXISTS (
       SELECT 1 FROM json_each(NEW.methods)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.key') IS NULL
          OR trim(CAST(json_extract(value, '$.key') AS TEXT)) = ''
          OR json_extract(value, '$.tech') IS NULL
          OR json_extract(value, '$.tech') NOT IN ('API', 'DOM', 'GUI')
     )
  OR (SELECT COUNT(*) FROM json_each(NEW.methods)) <>
     (SELECT COUNT(DISTINCT CAST(json_extract(value, '$.key') AS TEXT)) FROM json_each(NEW.methods))
  OR EXISTS (
       SELECT 1 FROM json_each(NEW.steps)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.order') IS NULL
          OR json_extract(value, '$.step_code') IS NULL
          OR trim(CAST(json_extract(value, '$.step_code') AS TEXT)) = ''
     )
BEGIN
  SELECT RAISE(ABORT, 'learn_actions: 方法需唯一 key 且 tech 仅 API/DOM/GUI；组装步骤需 order 与 step_code');
END;

CREATE TRIGGER IF NOT EXISTS trg_learn_actions_methods_upd
BEFORE UPDATE OF methods, steps ON learn_actions
FOR EACH ROW
WHEN EXISTS (
       SELECT 1 FROM json_each(NEW.methods)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.key') IS NULL
          OR trim(CAST(json_extract(value, '$.key') AS TEXT)) = ''
          OR json_extract(value, '$.tech') IS NULL
          OR json_extract(value, '$.tech') NOT IN ('API', 'DOM', 'GUI')
     )
  OR (SELECT COUNT(*) FROM json_each(NEW.methods)) <>
     (SELECT COUNT(DISTINCT CAST(json_extract(value, '$.key') AS TEXT)) FROM json_each(NEW.methods))
  OR EXISTS (
       SELECT 1 FROM json_each(NEW.steps)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.order') IS NULL
          OR json_extract(value, '$.step_code') IS NULL
          OR trim(CAST(json_extract(value, '$.step_code') AS TEXT)) = ''
     )
BEGIN
  SELECT RAISE(ABORT, 'learn_actions: 方法需唯一 key 且 tech 仅 API/DOM/GUI；组装步骤需 order 与 step_code');
END;

CREATE TABLE IF NOT EXISTS learn_steps (
  step_id          TEXT PRIMARY KEY,
  step_code        TEXT NOT NULL CHECK (length(trim(step_code)) > 0),
  version          INTEGER NOT NULL CHECK (version > 0),
  name             TEXT NOT NULL,
  exec_scene       TEXT REFERENCES learn_scene_dict(scene_id),
  result_scene     TEXT REFERENCES learn_scene_dict(scene_id),
  expected         TEXT,
  judge_method     TEXT CHECK (judge_method IS NULL OR judge_method IN
                   ('地址', '元素', '接口字段', '模型识别')),
  judge_cost       TEXT CHECK (judge_cost IS NULL OR judge_cost IN ('低', '中', '高')),
  retry_max        INTEGER CHECK (retry_max IS NULL OR retry_max >= 0),
  retry_wait_s     INTEGER CHECK (retry_wait_s IS NULL OR retry_wait_s >= 0),
  need_data        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(need_data)),
  out_data         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(out_data)),
  prev_id          TEXT REFERENCES learn_steps(step_id),
  change_note      TEXT,
  evidence         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence)),
  status           TEXT NOT NULL DEFAULT '草稿'
                   CHECK (status IN ('草稿', '待验证', '首选', '备选', '已迭代', '停用')),
  tags             TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  methods          TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(methods) AND json_type(methods) = 'array'),
  params           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(params)),
  param_schema_ver TEXT,
  behavior         TEXT,
  target_key       TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (prev_id IS NULL OR prev_id <> step_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_learn_steps_code_version
  ON learn_steps(step_code, version);
CREATE INDEX IF NOT EXISTS ix_learn_steps_scene ON learn_steps(exec_scene, result_scene);
CREATE INDEX IF NOT EXISTS ix_learn_steps_align ON learn_steps(step_code, behavior, target_key);

CREATE TRIGGER IF NOT EXISTS trg_learn_steps_methods_ins
BEFORE INSERT ON learn_steps
FOR EACH ROW
WHEN EXISTS (
       SELECT 1 FROM json_each(NEW.methods)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.key') IS NULL
          OR trim(CAST(json_extract(value, '$.key') AS TEXT)) = ''
          OR json_extract(value, '$.tech') IS NULL
          OR json_extract(value, '$.tech') NOT IN ('API', 'DOM', 'GUI')
     )
  OR (SELECT COUNT(*) FROM json_each(NEW.methods)) <>
     (SELECT COUNT(DISTINCT CAST(json_extract(value, '$.key') AS TEXT)) FROM json_each(NEW.methods))
BEGIN
  SELECT RAISE(ABORT, 'learn_steps.methods: 每个方法需唯一 key，且 tech 只能是 API/DOM/GUI');
END;

CREATE TRIGGER IF NOT EXISTS trg_learn_steps_methods_upd
BEFORE UPDATE OF methods ON learn_steps
FOR EACH ROW
WHEN EXISTS (
       SELECT 1 FROM json_each(NEW.methods)
       WHERE json_type(value) <> 'object'
          OR json_extract(value, '$.key') IS NULL
          OR trim(CAST(json_extract(value, '$.key') AS TEXT)) = ''
          OR json_extract(value, '$.tech') IS NULL
          OR json_extract(value, '$.tech') NOT IN ('API', 'DOM', 'GUI')
     )
  OR (SELECT COUNT(*) FROM json_each(NEW.methods)) <>
     (SELECT COUNT(DISTINCT CAST(json_extract(value, '$.key') AS TEXT)) FROM json_each(NEW.methods))
BEGIN
  SELECT RAISE(ABORT, 'learn_steps.methods: 每个方法需唯一 key，且 tech 只能是 API/DOM/GUI');
END;

CREATE TABLE IF NOT EXISTS learn_chain_logs (
  chain_log_id        TEXT PRIMARY KEY,
  chain_id            TEXT REFERENCES learn_chains(chain_id),
  site_id             TEXT NOT NULL REFERENCES learn_sites(site_id),
  mode                TEXT,
  trigger_kind        TEXT,
  experiment_target   TEXT,
  task_input          TEXT,
  started_at          TEXT,
  duration_ms         INTEGER,
  tokens              INTEGER,
  result              TEXT,
  fail_pos            INTEGER,
  source_env          TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(source_env)),
  run_id              TEXT UNIQUE,
  function_code       TEXT,
  failure_source      TEXT,
  ended_at            TEXT,
  execution_time_source TEXT NOT NULL DEFAULT 'unknown'
                      CHECK (execution_time_source IN ('unknown', 'step_raw_timing', 'summary', 'manual')),
  recorded_at         TEXT NOT NULL,
  ingested_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  token_in            INTEGER,
  token_out           INTEGER,
  token_cached        INTEGER,
  cost                TEXT CHECK (cost IS NULL OR json_valid(cost)),
  attribution_status  TEXT NOT NULL DEFAULT 'pending'
                      CHECK (attribution_status IN ('bound', 'pending')),
  attribution_reason  TEXT,
  legacy_json         TEXT CHECK (legacy_json IS NULL OR json_valid(legacy_json)),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (
    (attribution_status = 'bound' AND chain_id IS NOT NULL)
    OR (attribution_status = 'pending' AND chain_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS ix_learn_chain_logs_site_fn
  ON learn_chain_logs(site_id, function_code);
CREATE INDEX IF NOT EXISTS ix_learn_chain_logs_chain
  ON learn_chain_logs(chain_id);
CREATE INDEX IF NOT EXISTS ix_learn_chain_logs_result
  ON learn_chain_logs(result);
CREATE INDEX IF NOT EXISTS ix_learn_chain_logs_recorded
  ON learn_chain_logs(recorded_at);

CREATE TRIGGER IF NOT EXISTS trg_learn_chain_logs_bound_ins
BEFORE INSERT ON learn_chain_logs
FOR EACH ROW
WHEN NEW.attribution_status = 'bound'
 AND NOT EXISTS (
   SELECT 1 FROM learn_chains c
   WHERE c.chain_id = NEW.chain_id
     AND c.site_id IS NOT NULL
     AND c.site_id = NEW.site_id
 )
BEGIN
  SELECT RAISE(ABORT, 'bound 链路日志必须引用本站点实例版本（site_id 非空且与日志站点一致）');
END;

CREATE TRIGGER IF NOT EXISTS trg_learn_chain_logs_bound_upd
BEFORE UPDATE OF attribution_status, chain_id, site_id ON learn_chain_logs
FOR EACH ROW
WHEN NEW.attribution_status = 'bound'
 AND NOT EXISTS (
   SELECT 1 FROM learn_chains c
   WHERE c.chain_id = NEW.chain_id
     AND c.site_id IS NOT NULL
     AND c.site_id = NEW.site_id
 )
BEGIN
  SELECT RAISE(ABORT, 'bound 链路日志必须引用本站点实例版本（site_id 非空且与日志站点一致）');
END;

CREATE TABLE IF NOT EXISTS learn_step_logs (
  step_log_id        TEXT PRIMARY KEY,
  chain_log_id       TEXT REFERENCES learn_chain_logs(chain_log_id),
  chain_pos          INTEGER,
  action_id          TEXT REFERENCES learn_actions(action_id),
  action_pos         INTEGER,
  step_id            TEXT REFERENCES learn_steps(step_id),
  prev_log_id        TEXT REFERENCES learn_step_logs(step_log_id),
  retry_seq          INTEGER,
  prev_attempt_id    TEXT REFERENCES learn_step_logs(step_log_id),
  scene_before       TEXT,
  scene_after        TEXT,
  expected_snap      TEXT,
  actual             TEXT,
  verdict            TEXT CHECK (verdict IS NULL OR verdict IN
                     ('成功', '暂时失败', '失败', '偏离', '无法判定', '未执行')),
  judge_by           TEXT CHECK (judge_by IS NULL OR judge_by IN
                     ('本地规则', '本地模型', '云端模型', '人工')),
  judge_basis        TEXT,
  fail_class         TEXT,
  fail_desc          TEXT,
  model_name         TEXT,
  model_ver          TEXT,
  prompt_actual      TEXT,
  tokens_in          INTEGER,
  tokens_out         INTEGER,
  api_info           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(api_info)),
  gui_info           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(gui_info)),
  crawl_info         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(crawl_info)),
  net_info           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(net_info)),
  started_at         TEXT,
  duration_ms        INTEGER,
  input_text         TEXT,
  error_msg          TEXT,
  record_level       TEXT CHECK (record_level IS NULL OR record_level IN ('完整', '精简')),
  step_code          TEXT,
  behavior           TEXT,
  target_key         TEXT,
  method_owner       TEXT CHECK (method_owner IS NULL OR method_owner IN ('chain', 'action', 'step')),
  method_key         TEXT,
  method_tech        TEXT CHECK (method_tech IS NULL OR method_tech IN ('API', 'DOM', 'GUI')),
  attempt_phase      TEXT CHECK (attempt_phase IS NULL OR attempt_phase IN
                     ('初检', '补足', '复验', '执行')),
  instruction_x      REAL,
  instruction_y      REAL,
  device_touch_x     REAL,
  device_touch_y     REAL,
  target_rect        TEXT CHECK (target_rect IS NULL OR json_valid(target_rect)),
  token_cached       INTEGER,
  result_status      TEXT,
  legacy_seq         INTEGER,
  legacy_at          TEXT,
  legacy_phase       TEXT,
  legacy_action_type TEXT,
  raw_text           TEXT,
  legacy_json        TEXT CHECK (legacy_json IS NULL OR json_valid(legacy_json)),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (prev_log_id IS NULL OR prev_log_id <> step_log_id),
  CHECK (prev_attempt_id IS NULL OR prev_attempt_id <> step_log_id)
);

CREATE INDEX IF NOT EXISTS ix_learn_step_logs_chain
  ON learn_step_logs(chain_log_id);
CREATE INDEX IF NOT EXISTS ix_learn_step_logs_action ON learn_step_logs(action_id);
CREATE INDEX IF NOT EXISTS ix_learn_step_logs_step ON learn_step_logs(step_id);
CREATE INDEX IF NOT EXISTS ix_learn_step_logs_align
  ON learn_step_logs(step_code, behavior, target_key);

CREATE TRIGGER IF NOT EXISTS trg_learn_step_logs_bound_ins
BEFORE INSERT ON learn_step_logs
FOR EACH ROW
WHEN NEW.chain_log_id IS NOT NULL
 AND (SELECT attribution_status FROM learn_chain_logs WHERE chain_log_id = NEW.chain_log_id) = 'bound'
 AND (NEW.action_id IS NULL OR NEW.step_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'bound 链路日志的步骤日志必须保留 action_id 与 step_id');
END;

CREATE TRIGGER IF NOT EXISTS trg_learn_step_logs_bound_upd
BEFORE UPDATE OF chain_log_id, action_id, step_id ON learn_step_logs
FOR EACH ROW
WHEN NEW.chain_log_id IS NOT NULL
 AND (SELECT attribution_status FROM learn_chain_logs WHERE chain_log_id = NEW.chain_log_id) = 'bound'
 AND (NEW.action_id IS NULL OR NEW.step_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'bound 链路日志的步骤日志必须保留 action_id 与 step_id');
END;

CREATE TABLE IF NOT EXISTS learn_images (
  image_id        TEXT PRIMARY KEY,
  step_log_id     TEXT REFERENCES learn_step_logs(step_log_id),
  scene_id        TEXT REFERENCES learn_scene_dict(scene_id),
  shot_phase      TEXT,
  rel_path        TEXT,
  storage         TEXT,
  url             TEXT,
  thumb_path      TEXT,
  width           INTEGER,
  height          INTEGER,
  size_bytes      INTEGER,
  shot_at         TEXT,
  compress_param  TEXT,
  layout_ver      TEXT,
  source          TEXT,
  masked          INTEGER NOT NULL DEFAULT 0 CHECK (masked IN (0, 1)),
  record_kind     TEXT NOT NULL CHECK (record_kind IN ('library', 'step_evidence', 'run_evidence')),
  source_key      TEXT NOT NULL UNIQUE,
  chain_log_id    TEXT REFERENCES learn_chain_logs(chain_log_id),
  overlay_state   TEXT,
  content_hash    TEXT,
  path_status     TEXT NOT NULL DEFAULT 'unknown'
                  CHECK (path_status IN ('recorded', 'empty_in_legacy', 'missing_in_legacy', 'unknown')),
  legacy_ref      TEXT,
  legacy_tag      TEXT,
  dupe_of         TEXT,
  visual_key      TEXT,
  missing_reason  TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (
    (record_kind = 'library' AND step_log_id IS NULL AND chain_log_id IS NULL)
    OR (record_kind = 'step_evidence' AND step_log_id IS NOT NULL AND shot_phase IN ('before', 'after', 'supplement', 'recheck'))
    OR (record_kind = 'run_evidence' AND step_log_id IS NULL AND chain_log_id IS NOT NULL AND shot_phase = 'run')
  )
);

CREATE INDEX IF NOT EXISTS ix_learn_images_step_phase
  ON learn_images(step_log_id, shot_phase);
CREATE INDEX IF NOT EXISTS ix_learn_images_chain
  ON learn_images(chain_log_id);
CREATE INDEX IF NOT EXISTS ix_learn_images_hash
  ON learn_images(content_hash);
CREATE INDEX IF NOT EXISTS ix_learn_images_scene
  ON learn_images(scene_id);

CREATE TABLE IF NOT EXISTS learn_issues (
  issue_id          TEXT PRIMARY KEY,
  parent_id         TEXT REFERENCES learn_issues(issue_id),
  root_id           TEXT REFERENCES learn_issues(issue_id),
  issue_code        TEXT UNIQUE,
  title             TEXT NOT NULL,
  tags              TEXT NOT NULL DEFAULT '[]'
                    CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  recognition_basis TEXT,
  solution          TEXT,
  status            TEXT NOT NULL DEFAULT '待确认'
                    CHECK (status IN ('待确认', '已确认', '已解决', '不处理')),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (parent_id IS NULL OR parent_id <> issue_id),
  CHECK (root_id IS NULL OR root_id <> issue_id)
);

CREATE INDEX IF NOT EXISTS ix_learn_issues_parent ON learn_issues(parent_id);
CREATE INDEX IF NOT EXISTS ix_learn_issues_root ON learn_issues(root_id);

CREATE TABLE IF NOT EXISTS learn_issue_hits (
  hit_id         TEXT PRIMARY KEY,
  chain_log_id   TEXT NOT NULL REFERENCES learn_chain_logs(chain_log_id),
  step_log_id    TEXT REFERENCES learn_step_logs(step_log_id),
  issue_id       TEXT NOT NULL REFERENCES learn_issues(issue_id),
  hit_stage      TEXT NOT NULL
                 CHECK (hit_stage IN ('发现', '疑似责任', '补足', '复验通过', '复验失败')),
  evidence       TEXT CHECK (evidence IS NULL OR json_valid(evidence)),
  note           TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_learn_issue_hits_stage
  ON learn_issue_hits(issue_id, chain_log_id, COALESCE(step_log_id, ''), hit_stage);
CREATE INDEX IF NOT EXISTS ix_learn_issue_hits_log ON learn_issue_hits(chain_log_id);
CREATE INDEX IF NOT EXISTS ix_learn_issue_hits_step ON learn_issue_hits(step_log_id);

CREATE TRIGGER IF NOT EXISTS trg_learn_issue_hits_step_ins
BEFORE INSERT ON learn_issue_hits
FOR EACH ROW
WHEN NEW.step_log_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM learn_step_logs sl
   WHERE sl.step_log_id = NEW.step_log_id AND sl.chain_log_id = NEW.chain_log_id
 )
BEGIN
  SELECT RAISE(ABORT, '问题命中的步骤日志不属于该链路日志');
END;

CREATE TRIGGER IF NOT EXISTS trg_learn_issue_hits_step_upd
BEFORE UPDATE OF chain_log_id, step_log_id ON learn_issue_hits
FOR EACH ROW
WHEN NEW.step_log_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM learn_step_logs sl
   WHERE sl.step_log_id = NEW.step_log_id AND sl.chain_log_id = NEW.chain_log_id
 )
BEGIN
  SELECT RAISE(ABORT, '问题命中的步骤日志不属于该链路日志');
END;

DROP VIEW IF EXISTS learn_v_unattributed_runs;
CREATE VIEW learn_v_unattributed_runs AS
SELECT
  cl.chain_log_id,
  cl.run_id,
  cl.site_id,
  cl.function_code,
  cl.result,
  cl.failure_source,
  cl.recorded_at,
  cl.attribution_status,
  cl.attribution_reason,
  (SELECT COUNT(*) FROM learn_step_logs sl WHERE sl.chain_log_id = cl.chain_log_id) AS step_log_count,
  (SELECT COUNT(*) FROM learn_issue_hits ih WHERE ih.chain_log_id = cl.chain_log_id) AS issue_hit_count
FROM learn_chain_logs cl
WHERE cl.attribution_status = 'pending';

DROP VIEW IF EXISTS learn_v_migration_summary;
CREATE VIEW learn_v_migration_summary AS
SELECT 'learn_sites' AS object_name, COUNT(*) AS row_count FROM learn_sites
UNION ALL SELECT 'learn_scene_dict', COUNT(*) FROM learn_scene_dict
UNION ALL SELECT 'learn_chains', COUNT(*) FROM learn_chains
UNION ALL SELECT 'learn_actions', COUNT(*) FROM learn_actions
UNION ALL SELECT 'learn_steps', COUNT(*) FROM learn_steps
UNION ALL SELECT 'learn_chain_logs', COUNT(*) FROM learn_chain_logs
UNION ALL SELECT 'learn_chain_logs_bound', COUNT(*) FROM learn_chain_logs WHERE attribution_status = 'bound'
UNION ALL SELECT 'learn_chain_logs_pending', COUNT(*) FROM learn_chain_logs WHERE attribution_status = 'pending'
UNION ALL SELECT 'learn_step_logs', COUNT(*) FROM learn_step_logs
UNION ALL SELECT 'learn_images', COUNT(*) FROM learn_images
UNION ALL SELECT 'learn_issues', COUNT(*) FROM learn_issues
UNION ALL SELECT 'learn_issue_hits', COUNT(*) FROM learn_issue_hits;

COMMIT;
