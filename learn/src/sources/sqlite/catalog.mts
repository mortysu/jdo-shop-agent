import type { DatabaseSync } from "node:sqlite";
import type {
  ChainActionAssetView,
  ChainCatalogEntry,
  ChainCatalogResult,
  ChainPendingRun,
  ChainStepAssetView,
  ChainVersionView,
} from "../../domain/chain-types.mjs";
import { isJsonObject, jsonNumber, jsonString } from "../../domain/types.mts";
import { type DbRow, text, numberValue, jsonArrayText, jsonValueText } from "./rows.mts";

export function readChainAssets(db: DatabaseSync, code: string) {
  const versionRows = db
    .prepare(
      `SELECT chain_id, chain_code, version, site_id, name, actions, status
         FROM learn_chains
        WHERE chain_code = ?
        ORDER BY version ASC, CASE WHEN site_id IS NULL THEN 0 ELSE 1 END, site_id ASC, chain_id ASC`,
    )
    .all(code) as DbRow[];
  if (versionRows.length === 0) return null;

  const versions: ChainVersionView[] = [];
  const actionOrder = new Map<string, number>();
  for (const row of versionRows) {
    versions.push({
      chainId: text(row, "chain_id"),
      version: numberValue(row, "version"),
      siteId: text(row, "site_id") || null,
      name: text(row, "name"),
      status: text(row, "status"),
    });
    for (const item of jsonArrayText(row["actions"])) {
      if (!isJsonObject(item)) continue;
      const actionId = (jsonString(item.action_id) ?? "").trim();
      if (actionId === "") continue;
      const order = jsonNumber(item.order) ?? 999999;
      const existing = actionOrder.get(actionId);
      if (existing === undefined || order < existing) actionOrder.set(actionId, order);
    }
  }

  const actionRows = db
    .prepare(
      `SELECT a.action_id, a.action_code, a.version, a.site_id, a.goal, a.tech_type, a.pre_cond, a.fix_ways,
              a.post_do, a.steps, a.input_data, a.out_data, a.methods, a.status
         FROM learn_actions a
        WHERE a.action_id IN (
          SELECT DISTINCT json_extract(je.value, '$.action_id')
            FROM learn_chains c, json_each(c.actions) je
           WHERE c.chain_code = ?
             AND json_type(je.value) = 'object'
             AND json_extract(je.value, '$.action_id') IS NOT NULL
        )
        ORDER BY a.action_code ASC, a.version ASC, a.action_id ASC`,
    )
    .all(code) as DbRow[];

  const stepRows = db
    .prepare(
      `SELECT step_id, step_code, version, name, exec_scene, result_scene, expected, status,
              behavior, target_key, need_data, out_data, methods, params
         FROM learn_steps
        ORDER BY step_code ASC, version ASC, step_id ASC`,
    )
    .all() as DbRow[];
  const stepRowsByCode = new Map<string, DbRow[]>();
  const stepNameById = new Map<string, string>();
  for (const row of stepRows) {
    const stepCode = text(row, "step_code");
    const list = stepRowsByCode.get(stepCode) ?? [];
    list.push(row);
    stepRowsByCode.set(stepCode, list);
    stepNameById.set(text(row, "step_id"), text(row, "name"));
  }
  const buildStepAsset = (stepCode: string, rows: DbRow[], order: number, fallbackStepId: string): ChainStepAssetView => {
    const latest = rows[rows.length - 1];
    if (!latest) {
      return {
        stepCode, stepId: fallbackStepId, version: 0, versions: 0, order, name: stepCode,
        behavior: null, targetKey: null, expected: null, execScene: null, resultScene: null, status: "",
        needData: null, outData: null, methods: null, params: null,
      };
    }
    return {
      stepCode,
      stepId: text(latest, "step_id"),
      version: numberValue(latest, "version"),
      versions: rows.length,
      order,
      name: text(latest, "name") || stepCode,
      behavior: text(latest, "behavior").trim() || null,
      targetKey: text(latest, "target_key").trim() || null,
      expected: text(latest, "expected") || null,
      execScene: text(latest, "exec_scene") || null,
      resultScene: text(latest, "result_scene") || null,
      status: text(latest, "status"),
      needData: jsonValueText(latest["need_data"]),
      outData: jsonValueText(latest["out_data"]),
      methods: jsonValueText(latest["methods"]),
      params: jsonValueText(latest["params"]),
    };
  };

  const actionAccs = new Map<
    string,
    { rows: DbRow[]; stepRefs: Map<string, { order: number; stepId: string }>; order: number; sourceSiteIds: Set<string>; sourceHasTemplate: boolean }
  >();
  const actionInfoById = new Map<string, { actionCode: string; goal: string }>();
  for (const row of actionRows) {
    const actionCode = text(row, "action_code");
    if (actionCode === "") continue;
    actionInfoById.set(text(row, "action_id"), { actionCode, goal: text(row, "goal") || actionCode });
    let acc = actionAccs.get(actionCode);
    if (!acc) {
      acc = { rows: [], stepRefs: new Map(), order: 999999, sourceSiteIds: new Set(), sourceHasTemplate: false };
      actionAccs.set(actionCode, acc);
    }
    acc.rows.push(row);
    const actionSiteId = text(row, "site_id").trim();
    if (actionSiteId === "") acc.sourceHasTemplate = true;
    else acc.sourceSiteIds.add(actionSiteId);
    const rowOrder = actionOrder.get(text(row, "action_id"));
    if (rowOrder !== undefined && rowOrder < acc.order) acc.order = rowOrder;
    for (const item of jsonArrayText(row["steps"])) {
      if (!isJsonObject(item)) continue;
      const stepCode = (jsonString(item.step_code) ?? "").trim();
      if (stepCode === "") continue;
      const order = jsonNumber(item.order) ?? 999999;
      const stepId = (jsonString(item.step_id) ?? "").trim();
      const existing = acc.stepRefs.get(stepCode);
      if (!existing) acc.stepRefs.set(stepCode, { order, stepId });
      else {
        if (order < existing.order) existing.order = order;
        if (stepId !== "") existing.stepId = stepId;
      }
    }
  }
  const actions: ChainActionAssetView[] = Array.from(actionAccs, ([actionCode, acc]) => {
    const latest = acc.rows[acc.rows.length - 1]!;
    const refs = Array.from(acc.stepRefs, ([stepCode, ref]) => ({ stepCode, order: ref.order, stepId: ref.stepId }))
      .sort((a, b) => a.order - b.order || (a.stepCode < b.stepCode ? -1 : a.stepCode > b.stepCode ? 1 : 0));
    const steps = refs.map((ref) =>
      buildStepAsset(ref.stepCode, stepRowsByCode.get(ref.stepCode) ?? [], ref.order, ref.stepId),
    );
    return {
      actionCode,
      actionId: text(latest, "action_id"),
      version: numberValue(latest, "version"),
      versions: acc.rows.length,
      order: acc.order,
      goal: text(latest, "goal") || actionCode,
      techType: text(latest, "tech_type").trim() || null,
      status: text(latest, "status"),
      preCond: jsonValueText(latest["pre_cond"]),
      fixWays: jsonValueText(latest["fix_ways"]),
      postDo: jsonValueText(latest["post_do"]),
      inputData: jsonValueText(latest["input_data"]),
      outData: jsonValueText(latest["out_data"]),
      methods: jsonValueText(latest["methods"]),
      sourceSiteIds: Array.from(acc.sourceSiteIds).sort(),
      sourceHasTemplate: acc.sourceHasTemplate,
      steps,
    };
  }).sort((a, b) => a.order - b.order || (a.actionCode < b.actionCode ? -1 : a.actionCode > b.actionCode ? 1 : 0));
  const actionAssetByStepCode = new Map<string, ChainActionAssetView>();
  for (const action of actions) {
    for (const step of action.steps) {
      if (!actionAssetByStepCode.has(step.stepCode)) actionAssetByStepCode.set(step.stepCode, action);
    }
  }
  return { versions, actions, stepNameById, actionInfoById, actionAssetByStepCode };
}

export function readChainCatalog(db: DatabaseSync): ChainCatalogResult {
  const chainRows = db
    .prepare(
      `SELECT c.chain_code AS chain_code,
              COUNT(*) AS versions,
              COUNT(DISTINCT CASE WHEN c.site_id IS NOT NULL THEN c.site_id END) AS site_count,
              (SELECT COUNT(*) FROM learn_chain_logs l
                 JOIN learn_chains c2 ON c2.chain_id = l.chain_id
                WHERE c2.chain_code = c.chain_code
                  AND l.attribution_status = 'bound'
                  AND c2.site_id IS NOT NULL AND c2.site_id = l.site_id) AS bound_runs,
              (SELECT COUNT(DISTINCT l.function_code) FROM learn_chain_logs l
                 JOIN learn_chains c2 ON c2.chain_id = l.chain_id
                WHERE c2.chain_code = c.chain_code
                  AND l.attribution_status = 'bound'
                  AND l.function_code IS NOT NULL AND trim(l.function_code) <> '') AS function_count,
              (SELECT c3.name FROM learn_chains c3
                WHERE c3.chain_code = c.chain_code
                ORDER BY CASE WHEN c3.site_id IS NULL THEN 0 ELSE 1 END, c3.version DESC, c3.chain_id ASC
                LIMIT 1) AS name
       FROM learn_chains c
       GROUP BY c.chain_code
       ORDER BY bound_runs DESC, c.chain_code ASC`,
    )
    .all() as DbRow[];
  const chains: ChainCatalogEntry[] = chainRows.map((row) => ({
    chainCode: text(row, "chain_code"),
    name: text(row, "name") || text(row, "chain_code"),
    versions: numberValue(row, "versions"),
    siteCount: numberValue(row, "site_count"),
    boundRunCount: numberValue(row, "bound_runs"),
    functionCount: numberValue(row, "function_count"),
  }));
  const pendingRows = db
    .prepare(
      `SELECT u.chain_log_id, u.run_id, u.site_id, COALESCE(s.name, u.site_id) AS site_name,
              u.function_code, u.result, u.failure_source, u.recorded_at, u.attribution_reason,
              u.step_log_count, u.issue_hit_count
         FROM learn_v_unattributed_runs u
         LEFT JOIN learn_sites s ON s.site_id = u.site_id
        ORDER BY COALESCE(u.recorded_at, '') DESC, u.chain_log_id DESC`,
    )
    .all() as DbRow[];
  const pending: ChainPendingRun[] = pendingRows.map((row) => {
    const fn = text(row, "function_code").trim();
    return {
      chainLogId: text(row, "chain_log_id"),
      runId: text(row, "run_id"),
      siteId: text(row, "site_id"),
      siteName: text(row, "site_name") || text(row, "site_id"),
      functionCode: fn === "" ? null : fn,
      result: text(row, "result"),
      failureSource: text(row, "failure_source"),
      recordedAt: text(row, "recorded_at"),
      attributionReason: text(row, "attribution_reason"),
      stepLogCount: numberValue(row, "step_log_count"),
      issueHitCount: numberValue(row, "issue_hit_count"),
    };
  });
  return { available: true, reason: "", chains, pending: { count: pending.length, runs: pending } };
}
