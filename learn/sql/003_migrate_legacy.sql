-- =============================================================================
-- 旧库数据迁移（对应资产 ER 图 / 日志 ER 图）
--   chains  -> learn_chain_logs（旧运行记录；chain_log_id 保留旧 chains.id 文本）
--   steps   -> learn_step_logs （旧操作事件；step_log_id 保留旧 steps.id 文本）
--   images / steps.image_before|after -> learn_images
--
-- 原则：
--   1. 旧 chains 是运行记录、旧 steps 是操作事件；旧 methodologies 保留为策略文档，
--      不当作可执行方法/资产版本。旧库无可信资产版本，因此所有旧运行
--      attribution_status='pending'、chain_id=NULL，单列在 learn_v_unattributed_runs，
--      不混入任何链路编码的统计。
--   2. 事务化、可重复执行：按主键 / source_key 幂等跳过，已迁移行不覆盖。
--   3. 旧表只读不改；缺失值保持 NULL（不把 0 当已知、不回填空路径）。
--   4. 旧行未在 ER 中建模的字段完整保存在 legacy_json，供只读后台兼容映射。
-- =============================================================================
PRAGMA foreign_keys = ON;

BEGIN IMMEDIATE;

-- 0) 补齐旧库出现但配置快照未收录的站点（名称/类别按旧库实际用途，不臆造语言地区）
INSERT OR IGNORE INTO learn_sites(site_id, name, domain, category, locale, status)
SELECT
  trim(c.site),
  trim(c.site),
  trim(c.site),
  (SELECT NULLIF(trim(x.purpose), '') FROM chains x
    WHERE x.site = c.site ORDER BY x.id DESC LIMIT 1),
  NULL,
  '学习中'
FROM chains c
WHERE c.site IS NOT NULL AND trim(c.site) <> '';

-- 1) 旧运行 -> 链路日志
WITH legacy AS (
  SELECT
    c.*,
    (SELECT MIN(
       CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
            THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
     FROM steps s WHERE s.chain_id = c.id) AS raw_start_ms,
    (SELECT MAX(
       CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
            THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END)
     FROM steps s WHERE s.chain_id = c.id) AS raw_end_ms
  FROM chains c
)
INSERT OR IGNORE INTO learn_chain_logs (
  chain_log_id, chain_id, site_id, mode, trigger_kind, experiment_target, task_input,
  started_at, duration_ms, tokens, result, fail_pos, source_env,
  run_id, function_code, failure_source, ended_at, execution_time_source,
  recorded_at, token_in, token_out, token_cached, cost,
  attribution_status, attribution_reason, legacy_json
)
SELECT
  CAST(c.id AS TEXT),
  NULL,
  c.site,
  NULL, NULL, NULL, NULL,
  CASE WHEN c.raw_start_ms IS NOT NULL
       THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.raw_start_ms / 1000.0, 'unixepoch') END,
  COALESCE(NULLIF(c.duration_ms, 0),
    CASE WHEN c.raw_start_ms IS NOT NULL AND c.raw_end_ms IS NOT NULL AND c.raw_end_ms >= c.raw_start_ms
         THEN c.raw_end_ms - c.raw_start_ms END),
  CASE WHEN NULLIF(c.token_in, 0) IS NOT NULL OR NULLIF(c.token_out, 0) IS NOT NULL
       THEN COALESCE(NULLIF(c.token_in, 0), 0) + COALESCE(NULLIF(c.token_out, 0), 0) END,
  CASE lower(trim(COALESCE(c.status, '')))
    WHEN 'success' THEN '成功'
    WHEN 'partial' THEN '部分成功'
    WHEN 'degraded' THEN '模拟降级'
    WHEN 'failed'  THEN '失败'
    ELSE NULLIF(trim(c.status), '')
  END,
  NULL,
  json_object(
    'channel', c.channel,
    'strategy_type', c.strategy_type,
    'strategy', c.strategy,
    'device_model', c.device_model,
    'resolution', c.resolution,
    'dpr', c.dpr,
    'browser', c.browser,
    'url_start', c.url_start,
    'methodology_version', c.methodology_version,
    'case_file', c.case_file,
    'evidence_dir', c.evidence_dir
  ),
  c.run_id,
  NULLIF(trim(c.purpose), ''),
  NULLIF(trim(c.failure_source), ''),
  CASE WHEN c.raw_end_ms IS NOT NULL AND c.raw_start_ms IS NOT NULL AND c.raw_end_ms >= c.raw_start_ms
       THEN strftime('%Y-%m-%dT%H:%M:%fZ', c.raw_end_ms / 1000.0, 'unixepoch') END,
  CASE WHEN c.raw_start_ms IS NOT NULL AND c.raw_end_ms IS NOT NULL AND c.raw_end_ms >= c.raw_start_ms
       THEN 'step_raw_timing' ELSE 'unknown' END,
  c.created_at,
  NULLIF(c.token_in, 0),
  NULLIF(c.token_out, 0),
  NULLIF(c.token_cached, 0),
  CASE WHEN NULLIF(c.duration_ms, 0) IS NOT NULL
         OR NULLIF(c.token_in, 0) IS NOT NULL
         OR NULLIF(c.token_out, 0) IS NOT NULL OR NULLIF(c.token_cached, 0) IS NOT NULL
       THEN json_object(
         'duration_ms', COALESCE(NULLIF(c.duration_ms, 0),
           CASE WHEN c.raw_start_ms IS NOT NULL AND c.raw_end_ms IS NOT NULL AND c.raw_end_ms >= c.raw_start_ms
                THEN c.raw_end_ms - c.raw_start_ms END),
         'token_in', NULLIF(c.token_in, 0),
         'token_out', NULLIF(c.token_out, 0),
         'token_cached', NULLIF(c.token_cached, 0)
       ) END,
  'pending',
  'legacy_run_missing_asset_version',
  json_object(
    'id', c.id, 'run_id', c.run_id, 'created_at', c.created_at, 'site', c.site,
    'purpose', c.purpose, 'status', c.status, 'failure_source', c.failure_source,
    'strategy_type', c.strategy_type, 'strategy', c.strategy,
    'methodology_version', c.methodology_version, 'duration_ms', c.duration_ms,
    'token_in', c.token_in, 'token_out', c.token_out, 'token_cached', c.token_cached,
    'resolution', c.resolution, 'dpr', c.dpr, 'device_model', c.device_model,
    'browser', c.browser, 'channel', c.channel, 'url_start', c.url_start,
    'summary', c.summary, 'evidence_dir', c.evidence_dir, 'case_file', c.case_file,
    'device_id', c.device_id, 'model', c.model, 'model_family', c.model_family,
    'meta', c.meta, 'llm_extract', c.llm_extract, 'api_used', c.api_used, 'path', c.path
  )
FROM legacy c;

-- 2) 旧操作事件 -> 步骤日志
WITH prep AS (
  SELECT
    s.*,
    c.strategy_type AS chain_strategy_type,
    c.device_model  AS chain_device_model,
    c.model         AS chain_model,
    CASE WHEN json_valid(s.raw) THEN 1 ELSE 0 END AS raw_valid,
    CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
         THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END AS raw_start_ms,
    CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
         THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END AS raw_end_ms,
    CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.status') = 'text'
         THEN json_extract(s.raw, '$.status') END AS raw_status
  FROM steps s
  JOIN chains c ON c.id = s.chain_id
),
prep2 AS (
  SELECT p.*,
    COALESCE(p.raw_status, p.result_status) AS eff_result_status,
    COALESCE(NULLIF(p.duration_ms, 0),
      CASE WHEN p.raw_start_ms IS NOT NULL AND p.raw_end_ms IS NOT NULL AND p.raw_end_ms >= p.raw_start_ms
           THEN p.raw_end_ms - p.raw_start_ms END) AS eff_duration_ms
  FROM prep p
)
INSERT OR IGNORE INTO learn_step_logs (
  step_log_id, chain_log_id, chain_pos, action_id, action_pos, step_id,
  prev_log_id, retry_seq, prev_attempt_id, scene_before, scene_after,
  expected_snap, actual, verdict, judge_by, judge_basis, fail_class, fail_desc,
  model_name, model_ver, prompt_actual, tokens_in, tokens_out,
  api_info, gui_info, crawl_info, net_info, started_at, duration_ms, input_text,
  error_msg, record_level,
  step_code, behavior, target_key, method_owner, method_key, method_tech,
  attempt_phase, instruction_x, instruction_y, device_touch_x, device_touch_y,
  target_rect, token_cached, result_status,
  legacy_seq, legacy_at, legacy_phase, legacy_action_type, raw_text, legacy_json
)
SELECT
  CAST(p.id AS TEXT),
  CAST(p.chain_id AS TEXT),
  p.seq,
  NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL,
  NULL,
  NULLIF(trim(p.result_output), ''),
  CASE
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) IN ('finished', 'ok', 'ok(5)') THEN '成功'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'ok(%' THEN '成功'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'http 200%' THEN '成功'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'cancelled%' THEN '未执行'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'http 403%' THEN '暂时失败'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'failed%' THEN '失败'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'err%' THEN '失败'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'http 4%' THEN '失败'
    WHEN lower(trim(COALESCE(p.eff_result_status, ''))) LIKE 'http 5%' THEN '失败'
    ELSE NULL
  END,
  NULL, NULL,
  NULLIF(trim(p.failure_source), ''),
  NULLIF(trim(p.error), ''),
  COALESCE(
    CASE WHEN p.raw_valid = 1 AND json_type(p.raw, '$.usage') = 'object'
         THEN json_extract(p.raw, '$.usage.model_name') END,
    p.chain_model),
  NULL, NULL,
  COALESCE(
    CASE WHEN p.raw_valid = 1 AND json_type(p.raw, '$.usage') = 'object'
         THEN CAST(json_extract(p.raw, '$.usage.prompt_tokens') AS INTEGER) END,
    NULLIF(p.token_in, 0)),
  COALESCE(
    CASE WHEN p.raw_valid = 1 AND json_type(p.raw, '$.usage') = 'object'
         THEN CAST(json_extract(p.raw, '$.usage.completion_tokens') AS INTEGER) END,
    NULLIF(p.token_out, 0)),
  '{}',
  json_object(
    'target_kind', p.target_kind,
    'instruction', p.instruction,
    'element_desc', p.element_desc,
    'center', CASE WHEN p.center_x IS NOT NULL AND (p.center_x <> 0 OR p.center_y <> 0)
                   THEN json_array(p.center_x, p.center_y) END,
    'rect', CASE WHEN p.rect_w IS NOT NULL AND p.rect_h IS NOT NULL AND (p.rect_w <> 0 OR p.rect_h <> 0)
                 THEN json_object('left', p.rect_left, 'top', p.rect_top, 'width', p.rect_w, 'height', p.rect_h) END,
    'shot_size', CASE WHEN p.shot_w IS NOT NULL OR p.shot_h IS NOT NULL
                      THEN json_object('width', p.shot_w, 'height', p.shot_h) END,
    'dpr', p.dpr, 'ratio_x', p.ratio_x, 'ratio_y', p.ratio_y,
    'device_touch', NULL
  ),
  '{}',
  json_object('type', NULL),
  COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', p.raw_start_ms / 1000.0, 'unixepoch'), NULLIF(p.at, '')),
  p.eff_duration_ms,
  NULL,
  NULLIF(trim(p.error), ''),
  '完整',
  NULL, NULL, NULL,
  NULL, NULL,
  CASE lower(COALESCE(p.chain_strategy_type, ''))
    WHEN 'api' THEN 'API' WHEN 'dom' THEN 'DOM' WHEN 'crawler' THEN 'DOM' WHEN 'gui' THEN 'GUI' ELSE NULL END,
  NULL,
  COALESCE(
    CASE WHEN p.raw_valid = 1 AND json_type(p.raw, '$.param.locate.center') = 'array'
              AND json_array_length(p.raw, '$.param.locate.center') = 2
         THEN CAST(json_extract(p.raw, '$.param.locate.center[0]') AS REAL) END,
    CASE WHEN p.center_x IS NOT NULL AND (p.center_x <> 0 OR p.center_y <> 0) THEN p.center_x END),
  COALESCE(
    CASE WHEN p.raw_valid = 1 AND json_type(p.raw, '$.param.locate.center') = 'array'
              AND json_array_length(p.raw, '$.param.locate.center') = 2
         THEN CAST(json_extract(p.raw, '$.param.locate.center[1]') AS REAL) END,
    CASE WHEN p.center_x IS NOT NULL AND (p.center_x <> 0 OR p.center_y <> 0) THEN p.center_y END),
  NULL, NULL,
  CASE
    WHEN p.raw_valid = 1 AND json_type(p.raw, '$.param.locate.rect') = 'object'
    THEN json_extract(p.raw, '$.param.locate.rect')
    WHEN p.rect_w IS NOT NULL AND p.rect_h IS NOT NULL AND (p.rect_w <> 0 OR p.rect_h <> 0)
    THEN json_object('left', p.rect_left, 'top', p.rect_top, 'width', p.rect_w, 'height', p.rect_h)
    ELSE NULL
  END,
  NULLIF(p.token_cached, 0),
  p.result_status,
  p.seq, p.at, p.phase, p.action_type,
  NULLIF(p.raw, ''),
  json_object(
    'target_kind', p.target_kind, 'strategy', p.strategy, 'instruction', p.instruction,
    'element_desc', p.element_desc, 'center_x', p.center_x, 'center_y', p.center_y,
    'rect_left', p.rect_left, 'rect_top', p.rect_top, 'rect_w', p.rect_w, 'rect_h', p.rect_h,
    'shot_w', p.shot_w, 'shot_h', p.shot_h, 'dpr', p.dpr, 'ratio_x', p.ratio_x, 'ratio_y', p.ratio_y,
    'result_output', p.result_output, 'failure_source', p.failure_source, 'error', p.error,
    'screenshot_before', p.screenshot_before, 'screenshot_after', p.screenshot_after,
    'image_before', p.image_before, 'image_after', p.image_after,
    'token_in', p.token_in, 'token_out', p.token_out, 'token_cached', p.token_cached,
    'input_value', p.input_value, 'thought', p.thought, 'extract_params', p.extract_params,
    'extracted_data', p.extracted_data, 'llm_used', p.llm_used
  )
FROM prep2 p;

-- 3) 图片库 -> learn_images（library；保留全部旧元数据；不改旧表、不回填空路径）
INSERT OR IGNORE INTO learn_images (
  image_id, step_log_id, scene_id, shot_phase, rel_path, storage, url, thumb_path,
  width, height, size_bytes, shot_at, compress_param, layout_ver, source, masked,
  record_kind, source_key, chain_log_id, overlay_state, content_hash, path_status,
  legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
)
SELECT
  'lib-' || i.id,
  NULL,
  CASE i.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
             WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
  NULL,
  NULLIF(i.path, ''), '本地', NULL, NULL,
  i.width, i.height, i.bytes, i.first_seen_at, NULL, NULL, '自有', 0,
  'library', 'legacy:image:' || i.id, NULL,
  CASE WHEN i.tag IN ('popup', 'loading') THEN i.tag ELSE NULL END,
  i.id,
  CASE WHEN i.path IS NULL OR trim(i.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
  NULL, NULLIF(i.tag, ''), NULLIF(i.dupe_of, ''), i.visual_key, NULL,
  COALESCE(i.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM images i
WHERE NOT EXISTS (SELECT 1 FROM learn_images li WHERE li.source_key = 'legacy:image:' || i.id);

-- 3a) 步骤动作前图 -> learn_images（step_evidence / before）
INSERT OR IGNORE INTO learn_images (
  image_id, step_log_id, scene_id, shot_phase, rel_path, storage, url, thumb_path,
  width, height, size_bytes, shot_at, compress_param, layout_ver, source, masked,
  record_kind, source_key, chain_log_id, overlay_state, content_hash, path_status,
  legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
)
SELECT
  'step-' || s.id || '-before',
  CAST(s.id AS TEXT),
  CASE i.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
             WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
  'before',
  NULLIF(i.path, ''), '本地', NULL, NULL,
  i.width, i.height, i.bytes, i.first_seen_at, NULL, NULL, '自有', 0,
  'step_evidence', 'legacy:step:' || s.id || ':before', NULL,
  CASE WHEN i.tag IN ('popup', 'loading') THEN i.tag ELSE NULL END,
  s.image_before,
  CASE WHEN i.id IS NULL THEN 'missing_in_legacy'
       WHEN i.path IS NULL OR trim(i.path) = '' THEN 'empty_in_legacy'
       ELSE 'recorded' END,
  s.image_before, NULLIF(i.tag, ''), NULLIF(i.dupe_of, ''), i.visual_key,
  CASE WHEN i.id IS NULL THEN 'hash_not_in_old_images' ELSE NULL END,
  COALESCE(i.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM steps s
LEFT JOIN images i ON i.id = s.image_before
WHERE s.image_before IS NOT NULL AND s.image_before <> ''
  AND NOT EXISTS (SELECT 1 FROM learn_images li WHERE li.source_key = 'legacy:step:' || s.id || ':before');

-- 3b) 步骤动作后图 -> learn_images（step_evidence / after）
INSERT OR IGNORE INTO learn_images (
  image_id, step_log_id, scene_id, shot_phase, rel_path, storage, url, thumb_path,
  width, height, size_bytes, shot_at, compress_param, layout_ver, source, masked,
  record_kind, source_key, chain_log_id, overlay_state, content_hash, path_status,
  legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
)
SELECT
  'step-' || s.id || '-after',
  CAST(s.id AS TEXT),
  CASE i.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
             WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
  'after',
  NULLIF(i.path, ''), '本地', NULL, NULL,
  i.width, i.height, i.bytes, i.first_seen_at, NULL, NULL, '自有', 0,
  'step_evidence', 'legacy:step:' || s.id || ':after', NULL,
  CASE WHEN i.tag IN ('popup', 'loading') THEN i.tag ELSE NULL END,
  s.image_after,
  CASE WHEN i.id IS NULL THEN 'missing_in_legacy'
       WHEN i.path IS NULL OR trim(i.path) = '' THEN 'empty_in_legacy'
       ELSE 'recorded' END,
  s.image_after, NULLIF(i.tag, ''), NULLIF(i.dupe_of, ''), i.visual_key,
  CASE WHEN i.id IS NULL THEN 'hash_not_in_old_images' ELSE NULL END,
  COALESCE(i.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM steps s
LEFT JOIN images i ON i.id = s.image_after
WHERE s.image_after IS NOT NULL AND s.image_after <> ''
  AND NOT EXISTS (SELECT 1 FROM learn_images li WHERE li.source_key = 'legacy:step:' || s.id || ':after');

-- 4) 问题树 / 问题命中：旧库没有可靠来源，不臆造，保持为空。
--    零步骤失败保留在 learn_chain_logs（result/failure_source/legacy_json）；
--    后续运行级问题命中以 learn_issue_hits.step_log_id IS NULL 关联。

-- 5) 增量同步触发器：完整迁移完成后安装，旧表后续写入/更新自动同步到 learn_*
--    完成标记写入 PRAGMA user_version=20261219；读取层需同时校验表/触发器/标记。

-- 旧表增量同步到 learn_*（003 完整迁移完成后安装；旧表仍是采集写入口）
-- 原则：新增行按迁移同一映射写入 learn_*；更新旧表时只刷新事实字段，
--       不覆盖 learn_* 已确认的归属（chain_id/attribution_status/attribution_reason）
--       与版本/方法归属字段（action_id/step_id/step_code/behavior/target_key 等）。

CREATE TRIGGER IF NOT EXISTS learn_sync_chains_ins
AFTER INSERT ON chains
FOR EACH ROW
BEGIN
  INSERT OR IGNORE INTO learn_chain_logs (
    chain_log_id, chain_id, site_id, mode, trigger_kind, experiment_target, task_input,
    started_at, duration_ms, tokens, result, fail_pos, source_env,
    run_id, function_code, failure_source, ended_at, execution_time_source,
    recorded_at, token_in, token_out, token_cached, cost,
    attribution_status, attribution_reason, legacy_json
  )
  VALUES (
    CAST(NEW.id AS TEXT), NULL, NEW.site, NULL, NULL, NULL, NULL,
    NULL,
    NULLIF(NEW.duration_ms, 0),
    CASE WHEN NULLIF(NEW.token_in, 0) IS NOT NULL OR NULLIF(NEW.token_out, 0) IS NOT NULL
         THEN COALESCE(NULLIF(NEW.token_in, 0), 0) + COALESCE(NULLIF(NEW.token_out, 0), 0) END,
    CASE lower(trim(COALESCE(NEW.status, '')))
      WHEN 'success' THEN '成功'
      WHEN 'partial' THEN '部分成功'
      WHEN 'degraded' THEN '模拟降级'
      WHEN 'failed' THEN '失败'
      ELSE NULLIF(trim(NEW.status), '')
    END,
    NULL,
    json_object(
      'channel', NEW.channel,
      'strategy_type', NEW.strategy_type,
      'strategy', NEW.strategy,
      'device_model', NEW.device_model,
      'resolution', NEW.resolution,
      'dpr', NEW.dpr,
      'browser', NEW.browser,
      'url_start', NEW.url_start,
      'methodology_version', NEW.methodology_version,
      'case_file', NEW.case_file,
      'evidence_dir', NEW.evidence_dir
    ),
    NEW.run_id,
    NULLIF(trim(NEW.purpose), ''),
    NULLIF(trim(NEW.failure_source), ''),
    NULL,
    'unknown',
    NEW.created_at,
    NULLIF(NEW.token_in, 0),
    NULLIF(NEW.token_out, 0),
    NULLIF(NEW.token_cached, 0),
    CASE WHEN NULLIF(NEW.duration_ms, 0) IS NOT NULL
           OR NULLIF(NEW.token_in, 0) IS NOT NULL
           OR NULLIF(NEW.token_out, 0) IS NOT NULL
           OR NULLIF(NEW.token_cached, 0) IS NOT NULL
         THEN json_object(
           'duration_ms', NULLIF(NEW.duration_ms, 0),
           'token_in', NULLIF(NEW.token_in, 0),
           'token_out', NULLIF(NEW.token_out, 0),
           'token_cached', NULLIF(NEW.token_cached, 0)
         ) END,
    'pending',
    'legacy_run_missing_asset_version',
    json_object(
      'id', NEW.id, 'run_id', NEW.run_id, 'created_at', NEW.created_at, 'site', NEW.site,
      'purpose', NEW.purpose, 'status', NEW.status, 'failure_source', NEW.failure_source,
      'strategy_type', NEW.strategy_type, 'strategy', NEW.strategy,
      'methodology_version', NEW.methodology_version, 'duration_ms', NEW.duration_ms,
      'token_in', NEW.token_in, 'token_out', NEW.token_out, 'token_cached', NEW.token_cached,
      'resolution', NEW.resolution, 'dpr', NEW.dpr, 'device_model', NEW.device_model,
      'browser', NEW.browser, 'channel', NEW.channel, 'url_start', NEW.url_start,
      'summary', NEW.summary, 'evidence_dir', NEW.evidence_dir, 'case_file', NEW.case_file,
      'device_id', NEW.device_id, 'model', NEW.model, 'model_family', NEW.model_family,
      'meta', NEW.meta, 'llm_extract', NEW.llm_extract, 'api_used', NEW.api_used, 'path', NEW.path
    )
  );
END;

CREATE TRIGGER IF NOT EXISTS learn_sync_chains_upd
AFTER UPDATE ON chains
FOR EACH ROW
BEGIN
  UPDATE learn_chain_logs SET
    site_id = CASE WHEN attribution_status = 'pending' AND chain_id IS NULL THEN NEW.site ELSE site_id END,
    duration_ms = CASE WHEN NEW.duration_ms <> 0 THEN NEW.duration_ms ELSE duration_ms END,
    tokens = CASE WHEN NULLIF(NEW.token_in, 0) IS NOT NULL OR NULLIF(NEW.token_out, 0) IS NOT NULL
                  THEN COALESCE(NULLIF(NEW.token_in, 0), 0) + COALESCE(NULLIF(NEW.token_out, 0), 0) END,
    result = CASE lower(trim(COALESCE(NEW.status, '')))
      WHEN 'success' THEN '成功'
      WHEN 'partial' THEN '部分成功'
      WHEN 'degraded' THEN '模拟降级'
      WHEN 'failed' THEN '失败'
      ELSE NULLIF(trim(NEW.status), '')
    END,
    source_env = json_object(
      'channel', NEW.channel,
      'strategy_type', NEW.strategy_type,
      'strategy', NEW.strategy,
      'device_model', NEW.device_model,
      'resolution', NEW.resolution,
      'dpr', NEW.dpr,
      'browser', NEW.browser,
      'url_start', NEW.url_start,
      'methodology_version', NEW.methodology_version,
      'case_file', NEW.case_file,
      'evidence_dir', NEW.evidence_dir
    ),
    function_code = NULLIF(trim(NEW.purpose), ''),
    failure_source = NULLIF(trim(NEW.failure_source), ''),
    recorded_at = NEW.created_at,
    token_in = NULLIF(NEW.token_in, 0),
    token_out = NULLIF(NEW.token_out, 0),
    token_cached = NULLIF(NEW.token_cached, 0),
    cost = CASE WHEN NULLIF(NEW.duration_ms, 0) IS NOT NULL
                   OR NULLIF(NEW.token_in, 0) IS NOT NULL
                   OR NULLIF(NEW.token_out, 0) IS NOT NULL
                   OR NULLIF(NEW.token_cached, 0) IS NOT NULL
                 THEN json_object(
                   'duration_ms', CASE WHEN NEW.duration_ms <> 0 THEN NEW.duration_ms ELSE duration_ms END,
                   'token_in', NULLIF(NEW.token_in, 0),
                   'token_out', NULLIF(NEW.token_out, 0),
                   'token_cached', NULLIF(NEW.token_cached, 0)
                 ) END,
    legacy_json = json_object(
      'id', NEW.id, 'run_id', NEW.run_id, 'created_at', NEW.created_at, 'site', NEW.site,
      'purpose', NEW.purpose, 'status', NEW.status, 'failure_source', NEW.failure_source,
      'strategy_type', NEW.strategy_type, 'strategy', NEW.strategy,
      'methodology_version', NEW.methodology_version, 'duration_ms', NEW.duration_ms,
      'token_in', NEW.token_in, 'token_out', NEW.token_out, 'token_cached', NEW.token_cached,
      'resolution', NEW.resolution, 'dpr', NEW.dpr, 'device_model', NEW.device_model,
      'browser', NEW.browser, 'channel', NEW.channel, 'url_start', NEW.url_start,
      'summary', NEW.summary, 'evidence_dir', NEW.evidence_dir, 'case_file', NEW.case_file,
      'device_id', NEW.device_id, 'model', NEW.model, 'model_family', NEW.model_family,
      'meta', NEW.meta, 'llm_extract', NEW.llm_extract, 'api_used', NEW.api_used, 'path', NEW.path
    )
  WHERE chain_log_id = CAST(NEW.id AS TEXT);
END;

CREATE TRIGGER IF NOT EXISTS learn_sync_steps_ins
AFTER INSERT ON steps
FOR EACH ROW
BEGIN
  INSERT OR IGNORE INTO learn_step_logs (
    step_log_id, chain_log_id, chain_pos, action_id, action_pos, step_id,
    prev_log_id, retry_seq, prev_attempt_id, scene_before, scene_after,
    expected_snap, actual, verdict, judge_by, judge_basis, fail_class, fail_desc,
    model_name, model_ver, prompt_actual, tokens_in, tokens_out,
    api_info, gui_info, crawl_info, net_info, started_at, duration_ms, input_text,
    error_msg, record_level,
    step_code, behavior, target_key, method_owner, method_key, method_tech,
    attempt_phase, instruction_x, instruction_y, device_touch_x, device_touch_y,
    target_rect, token_cached, result_status,
    legacy_seq, legacy_at, legacy_phase, legacy_action_type, raw_text, legacy_json
  )
  VALUES (
    CAST(NEW.id AS TEXT),
    CAST(NEW.chain_id AS TEXT),
    NEW.seq,
    NULL, NULL, NULL,
    NULL, NULL, NULL, NULL, NULL,
    NULL,
    NULLIF(trim(NEW.result_output), ''),
    CASE
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) IN ('finished', 'ok', 'ok(5)') THEN '成功'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'ok(%' THEN '成功'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 200%' THEN '成功'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'cancelled%' THEN '未执行'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 403%' THEN '暂时失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'failed%' THEN '失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'err%' THEN '失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 4%' THEN '失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 5%' THEN '失败'
      ELSE NULL
    END,
    NULL, NULL,
    NULLIF(trim(NEW.failure_source), ''),
    NULLIF(trim(NEW.error), ''),
    COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.usage') = 'object'
           THEN json_extract(NEW.raw, '$.usage.model_name') END,
      (SELECT c.model FROM chains c WHERE c.id = NEW.chain_id)
    ),
    NULL, NULL,
    COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.usage') = 'object'
           THEN CAST(json_extract(NEW.raw, '$.usage.prompt_tokens') AS INTEGER) END,
      NULLIF(NEW.token_in, 0)
    ),
    COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.usage') = 'object'
           THEN CAST(json_extract(NEW.raw, '$.usage.completion_tokens') AS INTEGER) END,
      NULLIF(NEW.token_out, 0)
    ),
    '{}',
    json_object(
      'target_kind', NEW.target_kind,
      'instruction', NEW.instruction,
      'element_desc', NEW.element_desc,
      'center', CASE WHEN NEW.center_x IS NOT NULL AND (NEW.center_x <> 0 OR NEW.center_y <> 0)
                     THEN json_array(NEW.center_x, NEW.center_y) END,
      'rect', CASE WHEN NEW.rect_w IS NOT NULL AND NEW.rect_h IS NOT NULL AND (NEW.rect_w <> 0 OR NEW.rect_h <> 0)
                   THEN json_object('left', NEW.rect_left, 'top', NEW.rect_top, 'width', NEW.rect_w, 'height', NEW.rect_h) END,
      'shot_size', CASE WHEN NEW.shot_w IS NOT NULL OR NEW.shot_h IS NOT NULL
                        THEN json_object('width', NEW.shot_w, 'height', NEW.shot_h) END,
      'dpr', NEW.dpr, 'ratio_x', NEW.ratio_x, 'ratio_y', NEW.ratio_y,
      'device_touch', NULL
    ),
    '{}',
    json_object('type', NULL),
    COALESCE(
      strftime('%Y-%m-%dT%H:%M:%fZ',
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.timing.start') IN ('integer', 'real')
             THEN CAST(json_extract(NEW.raw, '$.timing.start') AS INTEGER) END / 1000.0, 'unixepoch'),
      NULLIF(NEW.at, '')
    ),
    COALESCE(
      NULLIF(NEW.duration_ms, 0),
      CASE WHEN json_valid(NEW.raw)
                AND json_type(NEW.raw, '$.timing.start') IN ('integer', 'real')
                AND json_type(NEW.raw, '$.timing.end') IN ('integer', 'real')
                AND CAST(json_extract(NEW.raw, '$.timing.end') AS INTEGER) >= CAST(json_extract(NEW.raw, '$.timing.start') AS INTEGER)
           THEN CAST(json_extract(NEW.raw, '$.timing.end') AS INTEGER) - CAST(json_extract(NEW.raw, '$.timing.start') AS INTEGER) END
    ),
    NULL,
    NULLIF(trim(NEW.error), ''),
    '完整',
    NULL, NULL, NULL,
    NULL, NULL,
    CASE lower(COALESCE((SELECT c.strategy_type FROM chains c WHERE c.id = NEW.chain_id), ''))
      WHEN 'api' THEN 'API' WHEN 'dom' THEN 'DOM' WHEN 'crawler' THEN 'DOM' WHEN 'gui' THEN 'GUI' ELSE NULL END,
    NULL,
    COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.param.locate.center') = 'array'
                AND json_array_length(NEW.raw, '$.param.locate.center') = 2
           THEN CAST(json_extract(NEW.raw, '$.param.locate.center[0]') AS REAL) END,
      CASE WHEN NEW.center_x IS NOT NULL AND (NEW.center_x <> 0 OR NEW.center_y <> 0) THEN NEW.center_x END
    ),
    COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.param.locate.center') = 'array'
                AND json_array_length(NEW.raw, '$.param.locate.center') = 2
           THEN CAST(json_extract(NEW.raw, '$.param.locate.center[1]') AS REAL) END,
      CASE WHEN NEW.center_x IS NOT NULL AND (NEW.center_x <> 0 OR NEW.center_y <> 0) THEN NEW.center_y END
    ),
    NULL, NULL,
    CASE
      WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.param.locate.rect') = 'object'
      THEN json_extract(NEW.raw, '$.param.locate.rect')
      WHEN NEW.rect_w IS NOT NULL AND NEW.rect_h IS NOT NULL AND (NEW.rect_w <> 0 OR NEW.rect_h <> 0)
      THEN json_object('left', NEW.rect_left, 'top', NEW.rect_top, 'width', NEW.rect_w, 'height', NEW.rect_h)
      ELSE NULL
    END,
    NULLIF(NEW.token_cached, 0),
    NEW.result_status,
    NEW.seq, NEW.at, NEW.phase, NEW.action_type,
    NULLIF(NEW.raw, ''),
    json_object(
      'target_kind', NEW.target_kind, 'strategy', NEW.strategy, 'instruction', NEW.instruction,
      'element_desc', NEW.element_desc, 'center_x', NEW.center_x, 'center_y', NEW.center_y,
      'rect_left', NEW.rect_left, 'rect_top', NEW.rect_top, 'rect_w', NEW.rect_w, 'rect_h', NEW.rect_h,
      'shot_w', NEW.shot_w, 'shot_h', NEW.shot_h, 'dpr', NEW.dpr, 'ratio_x', NEW.ratio_x, 'ratio_y', NEW.ratio_y,
      'result_output', NEW.result_output, 'failure_source', NEW.failure_source, 'error', NEW.error,
      'screenshot_before', NEW.screenshot_before, 'screenshot_after', NEW.screenshot_after,
      'image_before', NEW.image_before, 'image_after', NEW.image_after,
      'token_in', NEW.token_in, 'token_out', NEW.token_out, 'token_cached', NEW.token_cached,
      'input_value', NEW.input_value, 'thought', NEW.thought, 'extract_params', NEW.extract_params,
      'extracted_data', NEW.extracted_data, 'llm_used', NEW.llm_used
    )
  );

  INSERT INTO learn_images (
    image_id, step_log_id, scene_id, shot_phase, rel_path, storage, width, height, size_bytes,
    shot_at, source, masked, record_kind, source_key, overlay_state, content_hash,
    path_status, legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
  )
  SELECT
    'step-' || NEW.id || '-before', CAST(NEW.id AS TEXT),
    CASE i.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
               WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    'before', NULLIF(i.path, ''), '本地', i.width, i.height, i.bytes, i.first_seen_at, '自有', 0,
    'step_evidence', 'legacy:step:' || NEW.id || ':before',
    CASE WHEN i.tag IN ('popup', 'loading') THEN i.tag ELSE NULL END,
    NEW.image_before,
    CASE WHEN i.id IS NULL THEN 'missing_in_legacy'
         WHEN i.path IS NULL OR trim(i.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    NEW.image_before, NULLIF(i.tag, ''), NULLIF(i.dupe_of, ''), i.visual_key,
    CASE WHEN i.id IS NULL THEN 'hash_not_in_old_images' ELSE NULL END,
    COALESCE(i.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  FROM (SELECT 1) LEFT JOIN images i ON i.id = NEW.image_before
  WHERE NEW.image_before IS NOT NULL AND NEW.image_before <> ''
  ON CONFLICT(source_key) DO UPDATE SET
    rel_path = excluded.rel_path, scene_id = excluded.scene_id, width = excluded.width,
    height = excluded.height, size_bytes = excluded.size_bytes, shot_at = excluded.shot_at,
    overlay_state = excluded.overlay_state, content_hash = excluded.content_hash,
    path_status = excluded.path_status, legacy_ref = excluded.legacy_ref,
    legacy_tag = excluded.legacy_tag, dupe_of = excluded.dupe_of, visual_key = excluded.visual_key,
    missing_reason = excluded.missing_reason;

  INSERT INTO learn_images (
    image_id, step_log_id, scene_id, shot_phase, rel_path, storage, width, height, size_bytes,
    shot_at, source, masked, record_kind, source_key, overlay_state, content_hash,
    path_status, legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
  )
  SELECT
    'step-' || NEW.id || '-after', CAST(NEW.id AS TEXT),
    CASE i.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
               WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    'after', NULLIF(i.path, ''), '本地', i.width, i.height, i.bytes, i.first_seen_at, '自有', 0,
    'step_evidence', 'legacy:step:' || NEW.id || ':after',
    CASE WHEN i.tag IN ('popup', 'loading') THEN i.tag ELSE NULL END,
    NEW.image_after,
    CASE WHEN i.id IS NULL THEN 'missing_in_legacy'
         WHEN i.path IS NULL OR trim(i.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    NEW.image_after, NULLIF(i.tag, ''), NULLIF(i.dupe_of, ''), i.visual_key,
    CASE WHEN i.id IS NULL THEN 'hash_not_in_old_images' ELSE NULL END,
    COALESCE(i.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  FROM (SELECT 1) LEFT JOIN images i ON i.id = NEW.image_after
  WHERE NEW.image_after IS NOT NULL AND NEW.image_after <> ''
  ON CONFLICT(source_key) DO UPDATE SET
    rel_path = excluded.rel_path, scene_id = excluded.scene_id, width = excluded.width,
    height = excluded.height, size_bytes = excluded.size_bytes, shot_at = excluded.shot_at,
    overlay_state = excluded.overlay_state, content_hash = excluded.content_hash,
    path_status = excluded.path_status, legacy_ref = excluded.legacy_ref,
    legacy_tag = excluded.legacy_tag, dupe_of = excluded.dupe_of, visual_key = excluded.visual_key,
    missing_reason = excluded.missing_reason;

  UPDATE learn_chain_logs SET
    started_at = CASE WHEN (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                             THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                             FROM steps s WHERE s.chain_id = NEW.chain_id) IS NOT NULL
                      THEN strftime('%Y-%m-%dT%H:%M:%fZ',
                             (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                              THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                              FROM steps s WHERE s.chain_id = NEW.chain_id) / 1000.0, 'unixepoch') END,
    ended_at = CASE WHEN (SELECT MAX(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
                                           THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END)
                           FROM steps s WHERE s.chain_id = NEW.chain_id) IS NOT NULL
                    THEN strftime('%Y-%m-%dT%H:%M:%fZ',
                           (SELECT MAX(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
                                            THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END)
                            FROM steps s WHERE s.chain_id = NEW.chain_id) / 1000.0, 'unixepoch') END,
    execution_time_source = CASE WHEN (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                                       THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                                       FROM steps s WHERE s.chain_id = NEW.chain_id) IS NOT NULL
                                      AND (SELECT MAX(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
                                                           THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END)
                                           FROM steps s WHERE s.chain_id = NEW.chain_id) >=
                                          (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                                           THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                                           FROM steps s WHERE s.chain_id = NEW.chain_id)
                                 THEN 'step_raw_timing' ELSE 'unknown' END
  WHERE chain_log_id = CAST(NEW.chain_id AS TEXT);
END;

CREATE TRIGGER IF NOT EXISTS learn_sync_steps_upd
AFTER UPDATE ON steps
FOR EACH ROW
BEGIN
  UPDATE learn_step_logs SET
    chain_pos = NEW.seq,
    actual = NULLIF(trim(NEW.result_output), ''),
    verdict = CASE
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) IN ('finished', 'ok', 'ok(5)') THEN '成功'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'ok(%' THEN '成功'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 200%' THEN '成功'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'cancelled%' THEN '未执行'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 403%' THEN '暂时失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'failed%' THEN '失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'err%' THEN '失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 4%' THEN '失败'
      WHEN lower(trim(COALESCE(
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.status') = 'text'
             THEN json_extract(NEW.raw, '$.status') END, NEW.result_status, ''))) LIKE 'http 5%' THEN '失败'
      ELSE NULL
    END,
    fail_class = NULLIF(trim(NEW.failure_source), ''),
    fail_desc = NULLIF(trim(NEW.error), ''),
    model_name = COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.usage') = 'object'
           THEN json_extract(NEW.raw, '$.usage.model_name') END,
      (SELECT c.model FROM chains c WHERE c.id = NEW.chain_id)
    ),
    tokens_in = COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.usage') = 'object'
           THEN CAST(json_extract(NEW.raw, '$.usage.prompt_tokens') AS INTEGER) END,
      NULLIF(NEW.token_in, 0)
    ),
    tokens_out = COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.usage') = 'object'
           THEN CAST(json_extract(NEW.raw, '$.usage.completion_tokens') AS INTEGER) END,
      NULLIF(NEW.token_out, 0)
    ),
    gui_info = json_object(
      'target_kind', NEW.target_kind,
      'instruction', NEW.instruction,
      'element_desc', NEW.element_desc,
      'center', CASE WHEN NEW.center_x IS NOT NULL AND (NEW.center_x <> 0 OR NEW.center_y <> 0)
                     THEN json_array(NEW.center_x, NEW.center_y) END,
      'rect', CASE WHEN NEW.rect_w IS NOT NULL AND NEW.rect_h IS NOT NULL AND (NEW.rect_w <> 0 OR NEW.rect_h <> 0)
                   THEN json_object('left', NEW.rect_left, 'top', NEW.rect_top, 'width', NEW.rect_w, 'height', NEW.rect_h) END,
      'shot_size', CASE WHEN NEW.shot_w IS NOT NULL OR NEW.shot_h IS NOT NULL
                        THEN json_object('width', NEW.shot_w, 'height', NEW.shot_h) END,
      'dpr', NEW.dpr, 'ratio_x', NEW.ratio_x, 'ratio_y', NEW.ratio_y,
      'device_touch', NULL
    ),
    started_at = COALESCE(
      strftime('%Y-%m-%dT%H:%M:%fZ',
        CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.timing.start') IN ('integer', 'real')
             THEN CAST(json_extract(NEW.raw, '$.timing.start') AS INTEGER) END / 1000.0, 'unixepoch'),
      NULLIF(NEW.at, '')
    ),
    duration_ms = COALESCE(
      NULLIF(NEW.duration_ms, 0),
      CASE WHEN json_valid(NEW.raw)
                AND json_type(NEW.raw, '$.timing.start') IN ('integer', 'real')
                AND json_type(NEW.raw, '$.timing.end') IN ('integer', 'real')
                AND CAST(json_extract(NEW.raw, '$.timing.end') AS INTEGER) >= CAST(json_extract(NEW.raw, '$.timing.start') AS INTEGER)
           THEN CAST(json_extract(NEW.raw, '$.timing.end') AS INTEGER) - CAST(json_extract(NEW.raw, '$.timing.start') AS INTEGER) END
    ),
    error_msg = NULLIF(trim(NEW.error), ''),
    instruction_x = COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.param.locate.center') = 'array'
                AND json_array_length(NEW.raw, '$.param.locate.center') = 2
           THEN CAST(json_extract(NEW.raw, '$.param.locate.center[0]') AS REAL) END,
      CASE WHEN NEW.center_x IS NOT NULL AND (NEW.center_x <> 0 OR NEW.center_y <> 0) THEN NEW.center_x END
    ),
    instruction_y = COALESCE(
      CASE WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.param.locate.center') = 'array'
                AND json_array_length(NEW.raw, '$.param.locate.center') = 2
           THEN CAST(json_extract(NEW.raw, '$.param.locate.center[1]') AS REAL) END,
      CASE WHEN NEW.center_x IS NOT NULL AND (NEW.center_x <> 0 OR NEW.center_y <> 0) THEN NEW.center_y END
    ),
    target_rect = CASE
      WHEN json_valid(NEW.raw) AND json_type(NEW.raw, '$.param.locate.rect') = 'object'
      THEN json_extract(NEW.raw, '$.param.locate.rect')
      WHEN NEW.rect_w IS NOT NULL AND NEW.rect_h IS NOT NULL AND (NEW.rect_w <> 0 OR NEW.rect_h <> 0)
      THEN json_object('left', NEW.rect_left, 'top', NEW.rect_top, 'width', NEW.rect_w, 'height', NEW.rect_h)
      ELSE NULL
    END,
    token_cached = NULLIF(NEW.token_cached, 0),
    result_status = NEW.result_status,
    legacy_seq = NEW.seq, legacy_at = NEW.at, legacy_phase = NEW.phase, legacy_action_type = NEW.action_type,
    raw_text = NULLIF(NEW.raw, ''),
    legacy_json = json_object(
      'target_kind', NEW.target_kind, 'strategy', NEW.strategy, 'instruction', NEW.instruction,
      'element_desc', NEW.element_desc, 'center_x', NEW.center_x, 'center_y', NEW.center_y,
      'rect_left', NEW.rect_left, 'rect_top', NEW.rect_top, 'rect_w', NEW.rect_w, 'rect_h', NEW.rect_h,
      'shot_w', NEW.shot_w, 'shot_h', NEW.shot_h, 'dpr', NEW.dpr, 'ratio_x', NEW.ratio_x, 'ratio_y', NEW.ratio_y,
      'result_output', NEW.result_output, 'failure_source', NEW.failure_source, 'error', NEW.error,
      'screenshot_before', NEW.screenshot_before, 'screenshot_after', NEW.screenshot_after,
      'image_before', NEW.image_before, 'image_after', NEW.image_after,
      'token_in', NEW.token_in, 'token_out', NEW.token_out, 'token_cached', NEW.token_cached,
      'input_value', NEW.input_value, 'thought', NEW.thought, 'extract_params', NEW.extract_params,
      'extracted_data', NEW.extracted_data, 'llm_used', NEW.llm_used
    )
  WHERE step_log_id = CAST(NEW.id AS TEXT);

  DELETE FROM learn_images
  WHERE source_key = 'legacy:step:' || NEW.id || ':before'
    AND (NEW.image_before IS NULL OR NEW.image_before = '');
  DELETE FROM learn_images
  WHERE source_key = 'legacy:step:' || NEW.id || ':after'
    AND (NEW.image_after IS NULL OR NEW.image_after = '');

  INSERT INTO learn_images (
    image_id, step_log_id, scene_id, shot_phase, rel_path, storage, width, height, size_bytes,
    shot_at, source, masked, record_kind, source_key, overlay_state, content_hash,
    path_status, legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
  )
  SELECT
    'step-' || NEW.id || '-before', CAST(NEW.id AS TEXT),
    CASE i.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
               WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    'before', NULLIF(i.path, ''), '本地', i.width, i.height, i.bytes, i.first_seen_at, '自有', 0,
    'step_evidence', 'legacy:step:' || NEW.id || ':before',
    CASE WHEN i.tag IN ('popup', 'loading') THEN i.tag ELSE NULL END,
    NEW.image_before,
    CASE WHEN i.id IS NULL THEN 'missing_in_legacy'
         WHEN i.path IS NULL OR trim(i.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    NEW.image_before, NULLIF(i.tag, ''), NULLIF(i.dupe_of, ''), i.visual_key,
    CASE WHEN i.id IS NULL THEN 'hash_not_in_old_images' ELSE NULL END,
    COALESCE(i.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  FROM (SELECT 1) LEFT JOIN images i ON i.id = NEW.image_before
  WHERE NEW.image_before IS NOT NULL AND NEW.image_before <> ''
  ON CONFLICT(source_key) DO UPDATE SET
    step_log_id = excluded.step_log_id, scene_id = excluded.scene_id, shot_phase = excluded.shot_phase,
    rel_path = excluded.rel_path, width = excluded.width, height = excluded.height,
    size_bytes = excluded.size_bytes, shot_at = excluded.shot_at, overlay_state = excluded.overlay_state,
    content_hash = excluded.content_hash, path_status = excluded.path_status,
    legacy_ref = excluded.legacy_ref, legacy_tag = excluded.legacy_tag,
    dupe_of = excluded.dupe_of, visual_key = excluded.visual_key,
    missing_reason = excluded.missing_reason;

  INSERT INTO learn_images (
    image_id, step_log_id, scene_id, shot_phase, rel_path, storage, width, height, size_bytes,
    shot_at, source, masked, record_kind, source_key, overlay_state, content_hash,
    path_status, legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
  )
  SELECT
    'step-' || NEW.id || '-after', CAST(NEW.id AS TEXT),
    CASE i.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
               WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    'after', NULLIF(i.path, ''), '本地', i.width, i.height, i.bytes, i.first_seen_at, '自有', 0,
    'step_evidence', 'legacy:step:' || NEW.id || ':after',
    CASE WHEN i.tag IN ('popup', 'loading') THEN i.tag ELSE NULL END,
    NEW.image_after,
    CASE WHEN i.id IS NULL THEN 'missing_in_legacy'
         WHEN i.path IS NULL OR trim(i.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    NEW.image_after, NULLIF(i.tag, ''), NULLIF(i.dupe_of, ''), i.visual_key,
    CASE WHEN i.id IS NULL THEN 'hash_not_in_old_images' ELSE NULL END,
    COALESCE(i.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  FROM (SELECT 1) LEFT JOIN images i ON i.id = NEW.image_after
  WHERE NEW.image_after IS NOT NULL AND NEW.image_after <> ''
  ON CONFLICT(source_key) DO UPDATE SET
    step_log_id = excluded.step_log_id, scene_id = excluded.scene_id, shot_phase = excluded.shot_phase,
    rel_path = excluded.rel_path, width = excluded.width, height = excluded.height,
    size_bytes = excluded.size_bytes, shot_at = excluded.shot_at, overlay_state = excluded.overlay_state,
    content_hash = excluded.content_hash, path_status = excluded.path_status,
    legacy_ref = excluded.legacy_ref, legacy_tag = excluded.legacy_tag,
    dupe_of = excluded.dupe_of, visual_key = excluded.visual_key,
    missing_reason = excluded.missing_reason;

  UPDATE learn_chain_logs SET
    started_at = CASE WHEN (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                             THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                             FROM steps s WHERE s.chain_id = NEW.chain_id) IS NOT NULL
                      THEN strftime('%Y-%m-%dT%H:%M:%fZ',
                             (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                              THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                              FROM steps s WHERE s.chain_id = NEW.chain_id) / 1000.0, 'unixepoch') END,
    ended_at = CASE WHEN (SELECT MAX(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
                                           THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END)
                           FROM steps s WHERE s.chain_id = NEW.chain_id) IS NOT NULL
                    THEN strftime('%Y-%m-%dT%H:%M:%fZ',
                           (SELECT MAX(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
                                            THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END)
                            FROM steps s WHERE s.chain_id = NEW.chain_id) / 1000.0, 'unixepoch') END,
    execution_time_source = CASE WHEN (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                                       THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                                       FROM steps s WHERE s.chain_id = NEW.chain_id) IS NOT NULL
                                      AND (SELECT MAX(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.end') IN ('integer', 'real')
                                                           THEN CAST(json_extract(s.raw, '$.timing.end') AS INTEGER) END)
                                           FROM steps s WHERE s.chain_id = NEW.chain_id) >=
                                          (SELECT MIN(CASE WHEN json_valid(s.raw) AND json_type(s.raw, '$.timing.start') IN ('integer', 'real')
                                                           THEN CAST(json_extract(s.raw, '$.timing.start') AS INTEGER) END)
                                           FROM steps s WHERE s.chain_id = NEW.chain_id)
                                 THEN 'step_raw_timing' ELSE 'unknown' END
  WHERE chain_log_id = CAST(NEW.chain_id AS TEXT);
END;

CREATE TRIGGER IF NOT EXISTS learn_sync_images_ins
AFTER INSERT ON images
FOR EACH ROW
BEGIN
  INSERT OR IGNORE INTO learn_images (
    image_id, step_log_id, scene_id, shot_phase, rel_path, storage, url, thumb_path,
    width, height, size_bytes, shot_at, compress_param, layout_ver, source, masked,
    record_kind, source_key, chain_log_id, overlay_state, content_hash, path_status,
    legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
  )
  VALUES (
    'lib-' || NEW.id,
    NULL,
    CASE NEW.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
                 WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    NULL,
    NULLIF(NEW.path, ''), '本地', NULL, NULL,
    NEW.width, NEW.height, NEW.bytes, NEW.first_seen_at, NULL, NULL, '自有', 0,
    'library', 'legacy:image:' || NEW.id, NULL,
    CASE WHEN NEW.tag IN ('popup', 'loading') THEN NEW.tag ELSE NULL END,
    NEW.id,
    CASE WHEN NEW.path IS NULL OR trim(NEW.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    NULL, NULLIF(NEW.tag, ''), NULLIF(NEW.dupe_of, ''), NEW.visual_key, NULL,
    COALESCE(NEW.first_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  UPDATE learn_images SET
    rel_path = NULLIF(NEW.path, ''),
    scene_id = CASE NEW.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
                            WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    overlay_state = CASE WHEN NEW.tag IN ('popup', 'loading') THEN NEW.tag ELSE NULL END,
    width = NEW.width, height = NEW.height, size_bytes = NEW.bytes, shot_at = NEW.first_seen_at,
    path_status = CASE WHEN NEW.path IS NULL OR trim(NEW.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    legacy_tag = NULLIF(NEW.tag, ''), dupe_of = NULLIF(NEW.dupe_of, ''),
    visual_key = NEW.visual_key, missing_reason = NULL
  WHERE record_kind = 'step_evidence' AND legacy_ref = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS learn_sync_images_upd
AFTER UPDATE ON images
FOR EACH ROW
BEGIN
  UPDATE learn_images SET
    rel_path = NULLIF(NEW.path, ''),
    scene_id = CASE NEW.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
                            WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    overlay_state = CASE WHEN NEW.tag IN ('popup', 'loading') THEN NEW.tag ELSE NULL END,
    width = NEW.width, height = NEW.height, size_bytes = NEW.bytes, shot_at = NEW.first_seen_at,
    path_status = CASE WHEN NEW.path IS NULL OR trim(NEW.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    legacy_tag = NULLIF(NEW.tag, ''), dupe_of = NULLIF(NEW.dupe_of, ''),
    visual_key = NEW.visual_key
  WHERE source_key = 'legacy:image:' || NEW.id;

  UPDATE learn_images SET
    rel_path = NULLIF(NEW.path, ''),
    scene_id = CASE NEW.tag WHEN 'home' THEN 'home' WHEN 'list' THEN 'list' WHEN 'detail' THEN 'detail'
                            WHEN 'popup' THEN 'popup' WHEN 'loading' THEN 'loading' ELSE NULL END,
    overlay_state = CASE WHEN NEW.tag IN ('popup', 'loading') THEN NEW.tag ELSE NULL END,
    width = NEW.width, height = NEW.height, size_bytes = NEW.bytes, shot_at = NEW.first_seen_at,
    path_status = CASE WHEN NEW.path IS NULL OR trim(NEW.path) = '' THEN 'empty_in_legacy' ELSE 'recorded' END,
    legacy_tag = NULLIF(NEW.tag, ''), dupe_of = NULLIF(NEW.dupe_of, ''),
    visual_key = NEW.visual_key
  WHERE record_kind = 'step_evidence' AND legacy_ref = NEW.id;
END;

PRAGMA user_version = 20261219;

COMMIT;
