import type { DatabaseSync } from "node:sqlite";
import type { ChainDataset, ChainRunRecord, ChainStepRecord } from "../../domain/chain-types.mjs";
import { chainFunctionLabel, chainRunResultLabel, isZeroStepFailed } from "../../domain/chain-slice.mts";
import { METHOD_LABELS, normalizeMethodType } from "../../domain/types.mts";
import { type DbRow, text, numberValue, nullableNumber, jsonObjectOf, chainStepStatus } from "./rows.mts";
import { readChainAssets } from "./catalog.mts";

export function readChainDataset(db: DatabaseSync, code: string): ChainDataset | null {
  const assets = readChainAssets(db, code);
  if (!assets) return null;
  const { versions, actions, stepNameById, actionInfoById, actionAssetByStepCode } = assets;
  const boundJoin = `FROM learn_chain_logs l
    JOIN learn_chains c ON c.chain_id = l.chain_id
    WHERE c.chain_code = ? AND l.attribution_status = 'bound'
      AND c.site_id IS NOT NULL AND c.site_id = l.site_id`;
  const runRows = db
    .prepare(
      `SELECT l.chain_log_id, l.run_id, l.chain_id, c.chain_code, c.version, c.name AS chain_name,
              l.site_id, COALESCE(s.name, l.site_id) AS site_name, l.function_code, l.attribution_status,
              l.mode, l.started_at, l.ended_at, l.recorded_at, l.duration_ms, l.tokens,
              l.token_in, l.token_out, l.result, l.failure_source, l.source_env
         ${boundJoin.replace("WHERE", "LEFT JOIN learn_sites s ON s.site_id = l.site_id WHERE")}
        ORDER BY COALESCE(l.started_at, l.recorded_at) DESC, l.chain_log_id DESC`,
    )
    .all(code) as DbRow[];

  const stepAgg = new Map<string, DbRow>();
  for (const row of db
    .prepare(
      `SELECT sl.chain_log_id AS chain_log_id, COUNT(*) AS step_count,
              SUM(CASE WHEN sl.verdict = '成功' THEN 1 ELSE 0 END) AS step_success_count
         FROM learn_step_logs sl JOIN learn_chain_logs l ON l.chain_log_id = sl.chain_log_id
         JOIN learn_chains c ON c.chain_id = l.chain_id
        WHERE c.chain_code = ? AND l.attribution_status = 'bound'
          AND c.site_id IS NOT NULL AND c.site_id = l.site_id
        GROUP BY sl.chain_log_id`,
    )
    .all(code) as DbRow[]) {
    stepAgg.set(text(row, "chain_log_id"), row);
  }
  const imageAgg = new Map<string, number>();
  for (const row of db
    .prepare(
      `SELECT sl.chain_log_id AS chain_log_id, COUNT(*) AS image_count
         FROM learn_images i
         JOIN learn_step_logs sl ON sl.step_log_id = i.step_log_id
         JOIN learn_chain_logs l ON l.chain_log_id = sl.chain_log_id
         JOIN learn_chains c ON c.chain_id = l.chain_id
        WHERE c.chain_code = ? AND l.attribution_status = 'bound'
          AND c.site_id IS NOT NULL AND c.site_id = l.site_id
          AND i.record_kind = 'step_evidence'
        GROUP BY sl.chain_log_id`,
    )
    .all(code) as DbRow[]) {
    imageAgg.set(text(row, "chain_log_id"), numberValue(row, "image_count"));
  }
  const hitAgg = new Map<string, DbRow>();
  for (const row of db
    .prepare(
      `SELECT ih.chain_log_id AS chain_log_id, COUNT(*) AS issue_hit_count,
              SUM(CASE WHEN ih.step_log_id IS NULL THEN 1 ELSE 0 END) AS run_level_hit_count
         FROM learn_issue_hits ih JOIN learn_chain_logs l ON l.chain_log_id = ih.chain_log_id
         JOIN learn_chains c ON c.chain_id = l.chain_id
        WHERE c.chain_code = ? AND l.attribution_status = 'bound'
          AND c.site_id IS NOT NULL AND c.site_id = l.site_id
        GROUP BY ih.chain_log_id`,
    )
    .all(code) as DbRow[]) {
    hitAgg.set(text(row, "chain_log_id"), row);
  }

  const runs: ChainRunRecord[] = runRows.map((row) => {
    const id = text(row, "chain_log_id");
    const agg = stepAgg.get(id);
    const stepLogCount = numberValue(agg ?? {}, "step_count");
    const tokenIn = nullableNumber(row, "token_in");
    const tokenOut = nullableNumber(row, "token_out");
    const rawTokens = nullableNumber(row, "tokens");
    const tokens = rawTokens !== null ? rawTokens : tokenIn !== null || tokenOut !== null ? (tokenIn ?? 0) + (tokenOut ?? 0) : null;
    const resultRaw = text(row, "result").trim();
    const envObj = jsonObjectOf(row, "source_env");
    const fnRaw = text(row, "function_code").trim();
    const functionCode = fnRaw === "" ? null : fnRaw;
    const hits = hitAgg.get(id);
    return {
      chainLogId: id,
      runId: text(row, "run_id"),
      chainId: text(row, "chain_id"),
      chainCode: text(row, "chain_code"),
      version: numberValue(row, "version"),
      chainName: text(row, "chain_name"),
      siteId: text(row, "site_id"),
      siteName: text(row, "site_name") || text(row, "site_id"),
      functionCode,
      functionLabel: chainFunctionLabel(functionCode),
      attributionStatus: "bound",
      mode: text(row, "mode"),
      startedAt: text(row, "started_at") || null,
      endedAt: text(row, "ended_at") || null,
      recordedAt: text(row, "recorded_at"),
      durationMs: nullableNumber(row, "duration_ms"),
      tokens,
      tokenIn,
      tokenOut,
      result: resultRaw,
      resultLabel: chainRunResultLabel(resultRaw),
      failureSource: text(row, "failure_source"),
      method: METHOD_LABELS[normalizeMethodType(text(envObj, "strategy_type"))],
      strategy: text(envObj, "strategy"),
      deviceModel: text(envObj, "device_model"),
      stepLogCount,
      stepSuccessCount: numberValue(agg ?? {}, "step_success_count"),
      imageCount: imageAgg.get(id) ?? 0,
      issueHitCount: numberValue(hits ?? {}, "issue_hit_count"),
      runLevelHitCount: numberValue(hits ?? {}, "run_level_hit_count"),
      zeroStepFailed: isZeroStepFailed(resultRaw, stepLogCount),
    };
  });

  const stepRowsData = db
    .prepare(
      `SELECT sl.step_log_id, sl.chain_log_id, sl.chain_pos, sl.action_pos, sl.retry_seq, sl.prev_attempt_id,
              sl.step_code, sl.behavior, sl.target_key, sl.step_id, sl.action_id, sl.verdict, sl.actual,
              sl.error_msg, sl.fail_class, sl.started_at, sl.duration_ms, sl.tokens_in, sl.tokens_out,
              sl.method_tech, sl.legacy_seq, sl.legacy_json, sl.gui_info,
              (SELECT COUNT(*) FROM learn_images i WHERE i.step_log_id = sl.step_log_id AND i.record_kind = 'step_evidence') AS image_count,
              (SELECT COUNT(*) FROM learn_issue_hits ih WHERE ih.step_log_id = sl.step_log_id) AS issue_hit_count
         FROM learn_step_logs sl
         JOIN learn_chain_logs l ON l.chain_log_id = sl.chain_log_id
         JOIN learn_chains c ON c.chain_id = l.chain_id
        WHERE c.chain_code = ? AND l.attribution_status = 'bound'
          AND c.site_id IS NOT NULL AND c.site_id = l.site_id
        ORDER BY COALESCE(sl.chain_pos, 999999) ASC, sl.legacy_seq ASC, sl.action_pos ASC, sl.retry_seq ASC, sl.step_log_id ASC`,
    )
    .all(code) as DbRow[];
  const steps: ChainStepRecord[] = stepRowsData.map((row) => {
    const legacy = jsonObjectOf(row, "legacy_json");
    const gui = jsonObjectOf(row, "gui_info");
    const legacySeq = nullableNumber(row, "legacy_seq");
    const chainPos = nullableNumber(row, "chain_pos");
    const seq = legacySeq !== null && legacySeq > 0 ? legacySeq : chainPos ?? 0;
    const verdictRaw = text(row, "verdict").trim();
    const verdict = verdictRaw === "" ? null : verdictRaw;
    const stepCode = text(row, "step_code").trim() || null;
    const stepId = text(row, "step_id");
    const actionId = text(row, "action_id");
    const assetStepName = stepNameById.get(stepId) ?? (stepCode ? actionAssetByStepCode.get(stepCode)?.steps.find((s) => s.stepCode === stepCode)?.name ?? null : null);
    const actionInfo = actionInfoById.get(actionId);
    const fallbackAction = stepCode ? actionAssetByStepCode.get(stepCode) : undefined;
    const instruction = text(legacy, "instruction") || text(gui, "instruction");
    const tokensIn = nullableNumber(row, "tokens_in");
    const tokensOut = nullableNumber(row, "tokens_out");
    return {
      stepLogId: text(row, "step_log_id"),
      chainLogId: text(row, "chain_log_id"),
      chainPos,
      actionPos: nullableNumber(row, "action_pos"),
      retrySeq: nullableNumber(row, "retry_seq"),
      prevAttemptId: text(row, "prev_attempt_id") || null,
      seq,
      stepCode,
      behavior: text(row, "behavior").trim() || null,
      targetKey: text(row, "target_key").trim() || null,
      stepName: assetStepName,
      actionId: actionId || null,
      actionCode: actionInfo?.actionCode ?? fallbackAction?.actionCode ?? null,
      actionName: actionInfo?.goal ?? fallbackAction?.goal ?? null,
      verdict,
      verdictLabel: verdict ?? "未判定",
      status: chainStepStatus(verdict),
      actual: text(row, "actual"),
      error: text(row, "error_msg"),
      failClass: text(row, "fail_class"),
      instruction,
      startedAt: text(row, "started_at") || null,
      durationMs: nullableNumber(row, "duration_ms"),
      tokens: (tokensIn ?? 0) + (tokensOut ?? 0),
      methodTech: text(row, "method_tech").trim() || null,
      imageCount: numberValue(row, "image_count"),
      issueHitCount: numberValue(row, "issue_hit_count"),
    };
  });
  const methodByRun = new Map<string, string>();
  for (const step of steps) {
    if (step.methodTech && !methodByRun.has(step.chainLogId)) methodByRun.set(step.chainLogId, step.methodTech);
  }
  for (const run of runs) {
    if (run.method === METHOD_LABELS.unknown) {
      const fallback = methodByRun.get(run.chainLogId);
      if (fallback) run.method = fallback;
    }
  }

  const chainName = versions.find((v) => v.siteId === null)?.name ?? versions[0]?.name ?? code;
  return { chainCode: code, chainName, versions, actions, runs, steps };
}
