-- =============================================================================
-- JDO Learn · 十张逻辑表结构（按资产 ER 图与日志 ER 图落地，SQLite 3.35+，JSON1）
-- 表名对应关系（物理名加 learn_ 前缀，避免与旧 chains / steps / images 冲突）：
--   learn_sites        站点
--   learn_scene_dict   场景字典（主页 / 列表页 / 详情页 / 弹窗等）
--   learn_chains       链路（版本行）
--   learn_actions      动作（版本行）
--   learn_steps        步骤（版本行）
--   learn_chain_logs   链路日志
--   learn_step_logs    步骤日志
--   learn_images       图片
--   learn_issues       问题（树）
--   learn_issue_hits   问题命中
-- 原则：
--   1. 只新增 learn_* 表，不修改、不清空旧表 chains / steps / images /
--      methodologies / image_conversions / tag_references。
--   2. 图中列名、类型、FK 关系原样保留；仅按交接约定补缺（统一以“补缺”注释标出）：
--      多标签 tags、链路/动作/步骤方法集 methods、输入输出、归属状态、入库时间、
--      方法归属层/阶段、指令坐标与设备触点分离、业务步骤编号快照、旧记录原文等。
--   3. 不新增动作执行表、评分表或参数字典表；参数规范放版本化配置文件，
--      库内保存参数 JSON 与 param_schema_ver / param_schema_ver 对应版本号。
--   4. 缺失值保持 NULL；pending 日志不伪造资产版本引用。
-- =============================================================================
PRAGMA foreign_keys = ON;

BEGIN IMMEDIATE;

-- -----------------------------------------------------------------------------
-- 1. 站点 learn_sites
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_sites (
  site_id    TEXT PRIMARY KEY,                 -- 站点ID（旧 chains.site 原值）
  name       TEXT NOT NULL,                    -- 名称
  domain     TEXT,                             -- 域名
  category   TEXT,                             -- 业务类别
  locale     TEXT,                             -- 语言地区
  status     TEXT NOT NULL DEFAULT '学习中'
             CHECK (status IN ('学习中', '稳定', '停用')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- -----------------------------------------------------------------------------
-- 2. 场景字典 learn_scene_dict（页面场景：主页 / 列表页 / 详情页 / 弹窗等）
--    detect_hint 为通用识别特征；不用于反推运行的功能用途。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_scene_dict (
  scene_id    TEXT PRIMARY KEY,                -- 场景ID
  name        TEXT NOT NULL,                   -- 名称（主页/列表页/详情页/弹窗等）
  detect_hint TEXT,                            -- 通用识别特征
  sort_order  INTEGER NOT NULL DEFAULT 100,    -- 补缺：展示顺序
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- -----------------------------------------------------------------------------
-- 3. 链路 learn_chains（版本行）
--    chain_id 为版本主键，chain_code 跨站跨版本稳定；site_id 为空=通用模板，
--    有值=本站实例版本。prev_id 上一版，source_chain_id 跨站借鉴来源。
--    唯一性用部分索引：(chain_code, version) WHERE site_id IS NULL；
--                    (chain_code, site_id, version) WHERE site_id IS NOT NULL。
--    actions：有序动作列表 JSON，元素 {"order":1,"action_id":"...","step_codes":["S1"]}
--    补缺：tags 多标签数组、methods 链路级方法集（方法只取 API/DOM/GUI）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_chains (
  chain_id        TEXT PRIMARY KEY,            -- 链路版本ID
  chain_code      TEXT NOT NULL CHECK (length(trim(chain_code)) > 0), -- 链路编码
  version         INTEGER NOT NULL CHECK (version > 0),               -- 版本号
  site_id         TEXT REFERENCES learn_sites(site_id),                -- 站点（NULL=通用模板）
  name            TEXT NOT NULL,               -- 名称
  route           TEXT,                        -- 路线（场景序列）
  expected        TEXT,                        -- 预期结果
  entry_cond      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(entry_cond)), -- 开场入口条件
  actions         TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(actions) AND json_type(actions) = 'array'), -- 有序动作列表
  macro_pkg       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(macro_pkg)),     -- 宏包快照
  origin_type     TEXT CHECK (origin_type IS NULL OR origin_type IN
                  ('人工拼装', '系统规划', '跨站借鉴', '版本迭代')),
  source_chain_id TEXT REFERENCES learn_chains(chain_id), -- 借鉴自哪条链路版本
  prev_id         TEXT REFERENCES learn_chains(chain_id), -- 上一版本ID
  change_note     TEXT,                        -- 变更说明
  evidence        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence)), -- 变更依据（日志、问题ID）
  status          TEXT NOT NULL DEFAULT '草稿'
                  CHECK (status IN ('草稿', '待验证', '首选', '备选', '已迭代', '停用')),
  tags            TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(tags) AND json_type(tags) = 'array'),      -- 补缺：多标签
  methods         TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(methods) AND json_type(methods) = 'array'), -- 补缺：方法集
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

-- 方法集校验：每个方法有唯一 key 且 tech 只能是 API / DOM / GUI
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

-- -----------------------------------------------------------------------------
-- 4. 动作 learn_actions（版本行）
--    保留前置 pre_cond、补足 fix_ways、收尾 post_do、输入输出（补缺 input_data /
--    out_data）；steps 为有序步骤列表（元素含 order、step_code、step_id、局部参数）。
--    方法集补缺在 methods（可与 tech_type='混合' 共存），tech_params 存实际参数，
--    param_schema_ver 记录参数规范版本（规范正文在版本化配置文件）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_actions (
  action_id        TEXT PRIMARY KEY,           -- 动作版本ID
  action_code      TEXT NOT NULL CHECK (length(trim(action_code)) > 0), -- 动作编码
  version          INTEGER NOT NULL CHECK (version > 0),                -- 版本号
  site_id          TEXT REFERENCES learn_sites(site_id),                -- 站点（NULL=通用模板）
  goal             TEXT,                       -- 动作目标
  tech_type        TEXT CHECK (tech_type IS NULL OR tech_type IN ('API', '爬虫', 'GUI', '混合')),
  tech_params      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tech_params)), -- 技术参数
  param_schema_ver TEXT,                       -- 参数配置版本
  attr_kind        TEXT CHECK (attr_kind IS NULL OR attr_kind IN ('常规', '捷径', '桥接')),
  risk             TEXT,                       -- 风险等级
  entry_scene      TEXT REFERENCES learn_scene_dict(scene_id), -- 入口场景
  exit_scene       TEXT REFERENCES learn_scene_dict(scene_id), -- 出口场景
  pre_cond         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(pre_cond)), -- 前置：场景·数据·参数契约
  fix_ways         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(fix_ways)), -- 前置补足办法
  post_do          TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(post_do)),  -- 后置收尾
  steps            TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(steps) AND json_type(steps) = 'array'), -- 有序步骤列表
  origin_type      TEXT CHECK (origin_type IS NULL OR origin_type IN
                   ('原创', '跨站借鉴', '版本迭代', '复盘固化')),
  source_action_id TEXT REFERENCES learn_actions(action_id), -- 借鉴自哪个动作版本
  prev_id          TEXT REFERENCES learn_actions(action_id), -- 上一版本ID
  change_note      TEXT,                       -- 变更说明
  evidence         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence)), -- 变更依据
  status           TEXT NOT NULL DEFAULT '草稿'
                   CHECK (status IN ('草稿', '待验证', '首选', '备选', '已迭代', '停用')),
  tags             TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(tags) AND json_type(tags) = 'array'),      -- 补缺：多标签
  methods          TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(methods) AND json_type(methods) = 'array'), -- 补缺：方法集
  input_data       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(input_data)), -- 补缺：输入契约
  out_data         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(out_data)),   -- 补缺：输出契约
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

-- -----------------------------------------------------------------------------
-- 5. 步骤 learn_steps（版本行）
--    每个步骤版本拥有独立方法集 methods 与参数 params（补缺）；
--    behavior + target_key + step_code 为跨站对齐键（业务编号、行为、操作目标）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_steps (
  step_id          TEXT PRIMARY KEY,           -- 步骤版本ID
  step_code        TEXT NOT NULL CHECK (length(trim(step_code)) > 0), -- 步骤编码（跨版本不变）
  version          INTEGER NOT NULL CHECK (version > 0),              -- 版本号
  name             TEXT NOT NULL,              -- 名称
  exec_scene       TEXT REFERENCES learn_scene_dict(scene_id), -- 执行场景
  result_scene     TEXT REFERENCES learn_scene_dict(scene_id), -- 结果场景
  expected         TEXT,                       -- 预期结果
  judge_method     TEXT CHECK (judge_method IS NULL OR judge_method IN
                   ('地址', '元素', '接口字段', '模型识别')),
  judge_cost       TEXT CHECK (judge_cost IS NULL OR judge_cost IN ('低', '中', '高')),
  retry_max        INTEGER CHECK (retry_max IS NULL OR retry_max >= 0),
  retry_wait_s     INTEGER CHECK (retry_wait_s IS NULL OR retry_wait_s >= 0),
  need_data        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(need_data)), -- 需要数据
  out_data         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(out_data)),  -- 产出数据
  prev_id          TEXT REFERENCES learn_steps(step_id), -- 上一版本ID
  change_note      TEXT,                       -- 变更说明
  evidence         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence)), -- 变更依据
  status           TEXT NOT NULL DEFAULT '草稿'
                   CHECK (status IN ('草稿', '待验证', '首选', '备选', '已迭代', '停用')),
  tags             TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(tags) AND json_type(tags) = 'array'),      -- 补缺：多标签
  methods          TEXT NOT NULL DEFAULT '[]'
                   CHECK (json_valid(methods) AND json_type(methods) = 'array'), -- 补缺：方法集
  params           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(params)),        -- 补缺：参数 JSON
  param_schema_ver TEXT,                       -- 补缺：参数规范版本
  behavior         TEXT,                       -- 补缺：行为（跨站对齐）
  target_key       TEXT,                       -- 补缺：操作目标（跨站对齐）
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

-- -----------------------------------------------------------------------------
-- 6. 链路日志 learn_chain_logs
--    旧 chains 运行记录映射到此；chain_log_id 保留旧 chains.id 文本。
--    chain_id 必须引用“本站实例版本”（site_id 非空且与日志 site_id 一致）；
--    旧运行缺资产版本时保持 NULL，attribution_status='pending'，单列不混入统计。
--    补缺：run_id（旧 run_id 关联证据）、function_code（功能分类快照，按任务实际
--    用途记录）、failure_source、ended_at（结束时间）、recorded_at/ingested_at
--    （补录与入库分开）、token_*（Token 分项与总量 tokens 并存）、cost、
--    attribution_status/attribution_reason、legacy_json（旧行未建模字段快照）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_chain_logs (
  chain_log_id        TEXT PRIMARY KEY,        -- 日志ID
  chain_id            TEXT REFERENCES learn_chains(chain_id), -- 链路版本（pending 为 NULL）
  site_id             TEXT NOT NULL REFERENCES learn_sites(site_id), -- 站点
  mode                TEXT,                    -- 学习探索/试跑/宏回放/用户使用
  trigger_kind        TEXT,                    -- 自动选择/探索/人工指定
  experiment_target   TEXT,                    -- 实验目标（候选链路等）
  task_input          TEXT,                    -- 任务输入（脱敏）
  started_at          TEXT,                    -- 开始时间（执行时间，未知 NULL）
  duration_ms         INTEGER,                 -- 总耗时
  tokens              INTEGER,                 -- 总 Token
  result              TEXT,                    -- 成功/部分成功/模拟降级/失败（旧 status 原值）
  fail_pos            INTEGER,                 -- 失败位置序号
  source_env          TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(source_env)), -- 来源与环境（脱敏）
  -- 以下为交接约定补缺字段
  run_id              TEXT UNIQUE,             -- 旧 chains.run_id（关联原始记录目录）
  function_code       TEXT,                    -- 功能分类快照（购物/预约/...，按任务实际用途）
  failure_source      TEXT,                    -- 失败原因摘要（运行级）
  ended_at            TEXT,                    -- 执行结束时间（未知 NULL）
  execution_time_source TEXT NOT NULL DEFAULT 'unknown'
                      CHECK (execution_time_source IN ('unknown', 'step_raw_timing', 'summary', 'manual')),
  recorded_at         TEXT NOT NULL,           -- 入库/补录时间（旧 chains.created_at 原值）
  ingested_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), -- 实际入库时间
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

-- bound 日志只能引用本站点实例版本（模板或跨站引用一律拒绝）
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

-- -----------------------------------------------------------------------------
-- 7. 步骤日志 learn_step_logs
--    旧 steps 操作事件映射到此；step_log_id 保留旧 steps.id 文本；旧 steps 原表保留。
--    每次尝试一条：chain_pos / action_pos 两层位置 + step_code 业务编号快照；
--    prev_attempt_id 前次尝试；attempt_phase 阶段；method_owner/method_key 方法归属层与键；
--    指令坐标 Instruction_x/y 与设备实际触点 device_touch_x/y 分开（无回报为 NULL）。
--    api_info / gui_info / crawl_info / net_info 保留各方法层事实；
--    raw_text 保存旧 raw 原文（含非 JSON 原文）；legacy_json 保存旧行其余字段。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_step_logs (
  step_log_id        TEXT PRIMARY KEY,         -- 步骤日志ID
  chain_log_id       TEXT REFERENCES learn_chain_logs(chain_log_id), -- 所属链路日志，单步试跑可空
  chain_pos          INTEGER,                  -- 链路内位置序号
  action_id          TEXT REFERENCES learn_actions(action_id), -- 动作版本
  action_pos         INTEGER,                  -- 动作内位置序号
  step_id            TEXT REFERENCES learn_steps(step_id),     -- 步骤版本（冗余，便于统计）
  prev_log_id        TEXT REFERENCES learn_step_logs(step_log_id), -- 上一条日志（同一次尝试序列）
  retry_seq          INTEGER,                  -- 重试序号
  prev_attempt_id    TEXT REFERENCES learn_step_logs(step_log_id), -- 上次尝试
  scene_before       TEXT,                     -- 执行前场景（实际检测）
  scene_after        TEXT,                     -- 执行后场景（实际检测）
  expected_snap      TEXT,                     -- 预期结果快照
  actual             TEXT,                     -- 实际结果
  verdict            TEXT CHECK (verdict IS NULL OR verdict IN
                     ('成功', '暂时失败', '失败', '偏离', '无法判定', '未执行')),
  judge_by           TEXT CHECK (judge_by IS NULL OR judge_by IN
                     ('本地规则', '本地模型', '云端模型', '人工')),
  judge_basis        TEXT,                     -- 判定依据
  fail_class         TEXT,                     -- 本步失败原因（当时记录）
  fail_desc          TEXT,                     -- 失败现象
  model_name         TEXT,                     -- 模型名称
  model_ver          TEXT,                     -- 模型版本
  prompt_actual      TEXT,                     -- 实际提示词
  tokens_in          INTEGER,                  -- 输入 Token
  tokens_out         INTEGER,                  -- 输出 Token
  api_info           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(api_info)),   -- 接口：地址·方式·状态码·摘要
  gui_info           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(gui_info)),   -- GUI：控件·定位·坐标·分辨率
  crawl_info         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(crawl_info)), -- 爬虫：页面·选择器·脚本版本
  net_info           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(net_info)),   -- 网络：类型·压缩参数·上传耗时
  started_at         TEXT,                     -- 开始时间
  duration_ms        INTEGER,                  -- 耗时（毫秒）
  input_text         TEXT,                     -- 输入内容（脱敏）
  error_msg          TEXT,                     -- 错误信息
  record_level       TEXT CHECK (record_level IS NULL OR record_level IN ('完整', '精简')),
  -- 以下为交接约定补缺字段
  step_code          TEXT,                     -- 业务步骤编号快照（跨站对齐）
  behavior           TEXT,                     -- 行为快照（跨站对齐）
  target_key         TEXT,                     -- 操作目标快照（跨站对齐）
  method_owner       TEXT CHECK (method_owner IS NULL OR method_owner IN ('chain', 'action', 'step')),
  method_key         TEXT,                     -- 方法键
  method_tech        TEXT CHECK (method_tech IS NULL OR method_tech IN ('API', 'DOM', 'GUI')),
  attempt_phase      TEXT CHECK (attempt_phase IS NULL OR attempt_phase IN
                     ('初检', '补足', '复验', '执行')),
  instruction_x      REAL,                     -- 指令目标点 X
  instruction_y      REAL,                     -- 指令目标点 Y
  device_touch_x     REAL,                     -- 设备回报触点 X（无回报 NULL）
  device_touch_y     REAL,                     -- 设备回报触点 Y（无回报 NULL）
  target_rect        TEXT CHECK (target_rect IS NULL OR json_valid(target_rect)),
  token_cached       INTEGER,                  -- 缓存 Token（旧库列）
  result_status      TEXT,                     -- 旧 result_status 原值
  legacy_seq         INTEGER,                  -- 旧 seq：原始操作序号，不等同业务步骤编号
  legacy_at          TEXT,                     -- 旧 steps.at 原值
  legacy_phase       TEXT,                     -- 旧 steps.phase 原值
  legacy_action_type TEXT,                     -- 旧 steps.action_type 原值
  raw_text           TEXT,                     -- 旧 raw 原文（含非 JSON 原文）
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

-- bound 链路日志下的步骤日志必须保留动作及步骤版本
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

-- -----------------------------------------------------------------------------
-- 8. 图片 learn_images
--    按步骤日志和证据阶段（shot_phase）关联；scene_id 指向页面主分类（主页/列表页/
--    详情页等），弹窗等叠加状态存 overlay_state；零步骤失败可挂运行级 chain_log_id。
--    补缺：source_key 幂等键、record_kind、content_hash、log 级归属、path_status、
--    legacy_tag、dupe_of（旧值仅保存不追踪）、visual_key。
--    旧空路径保持 NULL 并标 empty_in_legacy，不批量回填。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_images (
  image_id        TEXT PRIMARY KEY,            -- 图片ID
  step_log_id     TEXT REFERENCES learn_step_logs(step_log_id), -- 步骤日志
  scene_id        TEXT REFERENCES learn_scene_dict(scene_id),   -- 页面类型
  shot_phase      TEXT,                        -- 操作前/操作后/补足/复验/运行级
  rel_path        TEXT,                        -- 相对路径，不写本机绝对路径
  storage         TEXT,                        -- 本地/云对象存储
  url             TEXT,                        -- Web 回显地址
  thumb_path      TEXT,                        -- 缩略图路径
  width           INTEGER,                     -- 宽
  height          INTEGER,                     -- 高
  size_bytes      INTEGER,                     -- 文件大小
  shot_at         TEXT,                        -- 拍摄时间
  compress_param  TEXT,                        -- 压缩参数（上传云端的那张）
  layout_ver      TEXT,                        -- 布局版本
  source          TEXT,                        -- 自有/用户
  masked          INTEGER NOT NULL DEFAULT 0 CHECK (masked IN (0, 1)), -- 是否已遮罩
  -- 以下为交接约定补缺字段
  record_kind     TEXT NOT NULL CHECK (record_kind IN ('library', 'step_evidence', 'run_evidence')),
  source_key      TEXT NOT NULL UNIQUE,        -- 幂等键：legacy:image:<id> / legacy:step:<id>:before|after
  chain_log_id    TEXT REFERENCES learn_chain_logs(chain_log_id), -- 运行级图片
  overlay_state   TEXT,                        -- 叠加状态（弹窗/加载态/键盘等）
  content_hash    TEXT,                        -- 旧 images.id 或步骤图片引用哈希
  path_status     TEXT NOT NULL DEFAULT 'unknown'
                  CHECK (path_status IN ('recorded', 'empty_in_legacy', 'missing_in_legacy', 'unknown')),
  legacy_ref      TEXT,                        -- 旧步骤 image_before/after 引用值
  legacy_tag      TEXT,                        -- 旧 images.tag 原值
  dupe_of         TEXT,                        -- 旧 dupe_of 原值（仅保存不追踪）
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

-- -----------------------------------------------------------------------------
-- 9. 问题 learn_issues（问题树）
--    保留父节点 parent_id、根节点 root_id、多标签、识别依据与解决方案。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS learn_issues (
  issue_id          TEXT PRIMARY KEY,
  parent_id         TEXT REFERENCES learn_issues(issue_id),
  root_id           TEXT REFERENCES learn_issues(issue_id),
  issue_code        TEXT UNIQUE,
  title             TEXT NOT NULL,
  tags              TEXT NOT NULL DEFAULT '[]'
                    CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  recognition_basis TEXT,                      -- 识别依据
  solution          TEXT,                      -- 解决方案
  status            TEXT NOT NULL DEFAULT '待确认'
                    CHECK (status IN ('待确认', '已确认', '已解决', '不处理')),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (parent_id IS NULL OR parent_id <> issue_id),
  CHECK (root_id IS NULL OR root_id <> issue_id)
);

CREATE INDEX IF NOT EXISTS ix_learn_issues_parent ON learn_issues(parent_id);
CREATE INDEX IF NOT EXISTS ix_learn_issues_root ON learn_issues(root_id);

-- -----------------------------------------------------------------------------
-- 10. 问题命中 learn_issue_hits
--     一条日志可命中多个问题；step_log_id 为空表示零步骤失败的运行级关联。
--     hit_stage：发现 / 疑似责任 / 补足 / 复验通过 / 复验失败。
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 只读视图：无法归属的旧运行单列；迁移汇总
-- -----------------------------------------------------------------------------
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
