SELECT
  l.chain_log_id, l.run_id, l.chain_id, c.chain_code, c.version, c.name AS chain_name,
  l.site_id, l.function_code, l.mode, l.started_at, l.ended_at, l.duration_ms,
  l.tokens, l.result, l.failure_source, l.cost, l.source_env, l.recorded_at
FROM learn_chain_logs l
JOIN learn_chains c ON c.chain_id = l.chain_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND (:site_id IS NULL OR :site_id = '' OR l.site_id = :site_id)
  AND (:function_code IS NULL OR :function_code = '' OR l.function_code = :function_code)
ORDER BY l.recorded_at DESC, l.chain_log_id DESC;

SELECT DISTINCT l.site_id, s.name AS site_name
FROM learn_chain_logs l
JOIN learn_chains c ON c.chain_id = l.chain_id
LEFT JOIN learn_sites s ON s.site_id = l.site_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND (:function_code IS NULL OR :function_code = '' OR l.function_code = :function_code)
ORDER BY l.site_id;

SELECT DISTINCT l.function_code
FROM learn_chain_logs l
JOIN learn_chains c ON c.chain_id = l.chain_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND l.function_code IS NOT NULL AND trim(l.function_code) <> ''
  AND (:site_id IS NULL OR :site_id = '' OR l.site_id = :site_id)
ORDER BY l.function_code;

WITH step_agg AS (
  SELECT chain_log_id,
         COUNT(*) AS step_log_count,
         SUM(CASE WHEN verdict = '成功' THEN 1 ELSE 0 END) AS step_success_count
  FROM learn_step_logs
  GROUP BY chain_log_id
),
image_agg AS (
  SELECT sl.chain_log_id, COUNT(*) AS step_image_count
  FROM learn_images i
  JOIN learn_step_logs sl ON sl.step_log_id = i.step_log_id
  WHERE i.record_kind = 'step_evidence'
  GROUP BY sl.chain_log_id
),
hit_agg AS (
  SELECT chain_log_id,
         COUNT(*) AS issue_hit_count,
         SUM(CASE WHEN step_log_id IS NULL THEN 1 ELSE 0 END) AS run_level_hit_count
  FROM learn_issue_hits
  GROUP BY chain_log_id
)
SELECT
  l.site_id,
  l.function_code,
  COUNT(*) AS run_count,
  SUM(CASE WHEN l.result = '成功' THEN 1 ELSE 0 END) AS success_runs,
  SUM(CASE WHEN l.result IN ('失败', '部分成功') THEN 1 ELSE 0 END) AS failed_runs,
  SUM(CASE WHEN l.result <> '成功' AND COALESCE(sa.step_log_count, 0) = 0 THEN 1 ELSE 0 END) AS zero_step_failed_runs,
  COALESCE(SUM(sa.step_log_count), 0) AS step_log_total,
  COALESCE(SUM(sa.step_success_count), 0) AS step_success_total,
  COALESCE(SUM(ia.step_image_count), 0) AS step_image_total,
  COALESCE(SUM(ha.issue_hit_count), 0) AS issue_hit_total,
  COALESCE(SUM(ha.run_level_hit_count), 0) AS run_level_hit_total,
  SUM(l.tokens) AS token_total,
  SUM(l.duration_ms) AS duration_ms_total
FROM learn_chain_logs l
JOIN learn_chains c ON c.chain_id = l.chain_id
LEFT JOIN step_agg sa ON sa.chain_log_id = l.chain_log_id
LEFT JOIN image_agg ia ON ia.chain_log_id = l.chain_log_id
LEFT JOIN hit_agg ha ON ha.chain_log_id = l.chain_log_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND (:site_id IS NULL OR :site_id = '' OR l.site_id = :site_id)
  AND (:function_code IS NULL OR :function_code = '' OR l.function_code = :function_code)
GROUP BY l.site_id, l.function_code
ORDER BY l.site_id, l.function_code;

SELECT
  l.chain_log_id, l.run_id, l.site_id, l.function_code, l.result,
  l.failure_source, l.recorded_at, l.source_env,
  (SELECT COUNT(*) FROM learn_issue_hits ih
    WHERE ih.chain_log_id = l.chain_log_id AND ih.step_log_id IS NULL) AS run_level_hit_count
FROM learn_chain_logs l
JOIN learn_chains c ON c.chain_id = l.chain_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND l.result <> '成功'
  AND NOT EXISTS (SELECT 1 FROM learn_step_logs sl WHERE sl.chain_log_id = l.chain_log_id)
  AND (:site_id IS NULL OR :site_id = '' OR l.site_id = :site_id)
  AND (:function_code IS NULL OR :function_code = '' OR l.function_code = :function_code)
ORDER BY l.recorded_at DESC, l.chain_log_id DESC;

SELECT
  sl.step_log_id, sl.chain_log_id, sl.chain_pos, sl.action_pos, sl.step_code,
  sl.behavior, sl.target_key, sl.step_id, sl.action_id, sl.step_code AS business_code,
  sl.verdict, sl.judge_by, sl.judge_basis, sl.fail_class, sl.fail_desc,
  sl.model_name, sl.model_ver, sl.tokens_in, sl.tokens_out, sl.started_at, sl.duration_ms,
  sl.retry_seq, sl.prev_attempt_id, sl.attempt_phase, sl.method_owner, sl.method_key,
  sl.method_tech, sl.instruction_x, sl.instruction_y, sl.device_touch_x, sl.device_touch_y,
  sl.scene_before, sl.scene_after, sl.expected_snap, sl.actual, sl.error_msg,
  sl.result_status, sl.legacy_seq, sl.raw_text,
  (SELECT COUNT(*) FROM learn_issue_hits ih WHERE ih.step_log_id = sl.step_log_id) AS issue_hit_count,
  (SELECT COUNT(*) FROM learn_images i WHERE i.step_log_id = sl.step_log_id) AS image_count
FROM learn_step_logs sl
WHERE sl.chain_log_id = :chain_log_id
ORDER BY COALESCE(sl.chain_pos, 999999), sl.legacy_seq, sl.step_log_id;

SELECT
  sl.step_code, sl.behavior, sl.target_key, l.site_id,
  COUNT(*) AS attempt_count,
  SUM(CASE WHEN sl.verdict = '成功' THEN 1 ELSE 0 END) AS success_count,
  SUM(CASE WHEN sl.verdict = '失败' THEN 1 ELSE 0 END) AS fail_count,
  AVG(sl.duration_ms) AS avg_duration_ms
FROM learn_step_logs sl
JOIN learn_chain_logs l ON l.chain_log_id = sl.chain_log_id
JOIN learn_chains c ON c.chain_id = l.chain_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND sl.step_code IS NOT NULL
  AND (:site_id IS NULL OR :site_id = '' OR l.site_id = :site_id)
  AND (:function_code IS NULL OR :function_code = '' OR l.function_code = :function_code)
GROUP BY sl.step_code, sl.behavior, sl.target_key, l.site_id
ORDER BY sl.step_code, sl.behavior, sl.target_key, l.site_id;

SELECT
  ih.hit_id, ih.chain_log_id, ih.step_log_id, ih.issue_id, ih.hit_stage,
  ih.evidence, ih.note, i.title AS issue_title, i.tags AS issue_tags,
  l.site_id, l.function_code
FROM learn_issue_hits ih
JOIN learn_chain_logs l ON l.chain_log_id = ih.chain_log_id
JOIN learn_chains c ON c.chain_id = l.chain_id
LEFT JOIN learn_issues i ON i.issue_id = ih.issue_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND (:site_id IS NULL OR :site_id = '' OR l.site_id = :site_id)
  AND (:function_code IS NULL OR :function_code = '' OR l.function_code = :function_code)
ORDER BY l.recorded_at DESC, ih.hit_id;

SELECT
  i.image_id, i.step_log_id, sl.chain_log_id, i.record_kind, i.shot_phase,
  i.scene_id, sc.name AS scene_name, i.overlay_state, i.rel_path, i.path_status,
  i.width, i.height, i.size_bytes, i.shot_at, i.layout_ver, i.masked
FROM learn_images i
LEFT JOIN learn_step_logs sl ON sl.step_log_id = i.step_log_id
LEFT JOIN learn_scene_dict sc ON sc.scene_id = i.scene_id
LEFT JOIN learn_chain_logs l ON l.chain_log_id = sl.chain_log_id
LEFT JOIN learn_chains c ON c.chain_id = l.chain_id
WHERE c.chain_code = :chain_code
  AND l.attribution_status = 'bound'
  AND (:site_id IS NULL OR :site_id = '' OR l.site_id = :site_id)
  AND (:function_code IS NULL OR :function_code = '' OR l.function_code = :function_code)
ORDER BY i.step_log_id, i.shot_phase, i.image_id;
