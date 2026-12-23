import { isJsonObject, type RunRecord, type StepRecord } from "../../domain/types.mts";

export type DbRow = Record<string, unknown>;

export function text(row: DbRow, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

export function numberValue(row: DbRow, key: string): number {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function nullableNumber(row: DbRow, key: string): number | null {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function actionTypeFromBehavior(behavior: string): string {
  const key = behavior.trim().toLowerCase();
  if (["点击", "tap", "click"].includes(key)) return "tap";
  if (["输入", "input", "type", "paste"].includes(key)) return "input";
  if (["定位", "plan", "locate"].includes(key)) return "plan";
  if (["断言", "验证", "assert", "verify", "wait", "等待"].includes(key)) return key === "wait" || key === "等待" ? "wait" : "assert";
  if (["启动", "launch", "open"].includes(key)) return "launch";
  if (["等待", "sleep"].includes(key)) return "wait";
  return "";
}

export function mapRun(row: DbRow): RunRecord {
  return {
    chainId: text(row, "id"),
    runId: text(row, "run_id"),
    site: text(row, "site"),
    purpose: text(row, "purpose"),
    createdAt: text(row, "created_at"),
    status: text(row, "status"),
    failureSource: text(row, "failure_source"),
    strategyType: text(row, "strategy_type") || "gui",
    strategy: text(row, "strategy"),
    methodologyVersion: text(row, "methodology_version"),
    durationMs: numberValue(row, "duration_ms"),
    tokenIn: numberValue(row, "token_in"),
    tokenOut: numberValue(row, "token_out"),
    tokenCached: numberValue(row, "token_cached"),
    resolution: text(row, "resolution"),
    dpr: numberValue(row, "dpr"),
    deviceModel: text(row, "device_model"),
    browser: text(row, "browser"),
    channel: text(row, "channel"),
    urlStart: text(row, "url_start"),
    summary: text(row, "summary"),
    evidenceDir: text(row, "evidence_dir"),
    caseFile: text(row, "case_file"),
  };
}

export function mapStep(row: DbRow): StepRecord {
  const seq = numberValue(row, "seq");
  return {
    id: text(row, "id"),
    chainId: text(row, "chain_id"),
    seq,
    seqKind: "legacy",
    chainPos: seq,
    actionPos: null,
    retrySeq: null,
    prevAttemptId: null,
    stepCodeHint: "",
    beforeImage: null,
    afterImage: null,
    at: text(row, "at"),
    phase: text(row, "phase"),
    actionType: text(row, "action_type"),
    targetKind: text(row, "target_kind"),
    strategy: text(row, "strategy"),
    instruction: text(row, "instruction"),
    elementDesc: text(row, "element_desc"),
    centerX: numberValue(row, "center_x"),
    centerY: numberValue(row, "center_y"),
    rectLeft: numberValue(row, "rect_left"),
    rectTop: numberValue(row, "rect_top"),
    rectW: numberValue(row, "rect_w"),
    rectH: numberValue(row, "rect_h"),
    shotW: numberValue(row, "shot_w"),
    shotH: numberValue(row, "shot_h"),
    dpr: numberValue(row, "dpr"),
    ratioX: numberValue(row, "ratio_x"),
    ratioY: numberValue(row, "ratio_y"),
    resultStatus: text(row, "result_status"),
    resultOutput: text(row, "result_output"),
    error: text(row, "error"),
    failureSource: text(row, "failure_source"),
    screenshotBefore: text(row, "screenshot_before"),
    screenshotAfter: text(row, "screenshot_after"),
    imageBefore: text(row, "image_before"),
    imageAfter: text(row, "image_after"),
    durationMs: numberValue(row, "duration_ms"),
    tokenIn: numberValue(row, "token_in"),
    tokenOut: numberValue(row, "token_out"),
    tokenCached: numberValue(row, "token_cached"),
    raw: text(row, "raw"),
  };
}

export function jsonObjectOf(row: DbRow, key: string): DbRow {
  const value = row[key];
  if (typeof value !== "string" || value.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function pickText(primary: DbRow, primaryKey: string, fallback: DbRow, fallbackKey: string): string {
  const first = text(primary, primaryKey);
  if (first !== "") return first;
  return text(fallback, fallbackKey);
}

function pickNumber(primary: DbRow, primaryKey: string, fallback: DbRow, fallbackKey: string): number {
  const value = primary[primaryKey];
  if (value !== null && value !== undefined && value !== "") return numberValue(primary, primaryKey);
  return numberValue(fallback, fallbackKey);
}

function legacyResultFromEr(result: string): string {
  switch (result) {
    case "成功": return "success";
    case "部分成功": return "partial";
    case "模拟降级": return "degraded";
    case "失败": return "failed";
    default: return result;
  }
}

export function mapRunFromEr(row: DbRow): RunRecord {
  const legacy = jsonObjectOf(row, "legacy_json");
  const env = jsonObjectOf(row, "source_env");
  const erResult = text(row, "result");
  const legacyStatus = pickText(legacy, "status", legacy, "status");
  return {
    chainId: text(row, "chain_log_id"),
    runId: pickText(legacy, "run_id", row, "run_id"),
    site: text(row, "site_id"),
    purpose: pickText(legacy, "purpose", row, "function_code"),
    createdAt: pickText(legacy, "created_at", row, "recorded_at"),
    status: legacyStatus !== "" ? legacyStatus : legacyResultFromEr(erResult),
    failureSource: pickText(legacy, "failure_source", row, "failure_source"),
    strategyType: pickText(legacy, "strategy_type", env, "strategy_type") || "gui",
    strategy: pickText(legacy, "strategy", env, "strategy"),
    methodologyVersion: pickText(legacy, "methodology_version", env, "methodology_version"),
    durationMs: pickNumber(legacy, "duration_ms", row, "duration_ms"),
    tokenIn: pickNumber(legacy, "token_in", row, "token_in"),
    tokenOut: pickNumber(legacy, "token_out", row, "token_out"),
    tokenCached: pickNumber(legacy, "token_cached", row, "token_cached"),
    resolution: pickText(legacy, "resolution", env, "resolution"),
    dpr: pickNumber(legacy, "dpr", env, "dpr"),
    deviceModel: pickText(legacy, "device_model", env, "device_model"),
    browser: pickText(legacy, "browser", env, "browser"),
    channel: pickText(legacy, "channel", env, "channel"),
    urlStart: pickText(legacy, "url_start", env, "url_start"),
    summary: text(legacy, "summary"),
    evidenceDir: pickText(legacy, "evidence_dir", env, "evidence_dir"),
    caseFile: pickText(legacy, "case_file", env, "case_file"),
  };
}

export function mapStepFromEr(row: DbRow): StepRecord {
  const legacy = jsonObjectOf(row, "legacy_json");
  const gui = jsonObjectOf(row, "gui_info");
  const rect = jsonObjectOf(row, "target_rect");
  const center = Array.isArray(gui.center) ? gui.center : [];
  const guiRect = isJsonObject(gui.rect) ? gui.rect : {};
  const shotSize = isJsonObject(gui.shot_size) ? gui.shot_size : {};
  const legacySeq = pickNumber(row, "legacy_seq", legacy, "seq");
  const seq = legacySeq > 0 ? legacySeq : numberValue(row, "chain_pos");
  return {
    id: text(row, "step_log_id"),
    chainId: text(row, "chain_log_id"),
    seq,
    seqKind: legacySeq > 0 ? "legacy" : "position",
    chainPos: nullableNumber(row, "chain_pos"),
    actionPos: nullableNumber(row, "action_pos"),
    retrySeq: nullableNumber(row, "retry_seq"),
    prevAttemptId: text(row, "prev_attempt_id") || null,
    stepCodeHint: text(row, "step_code"),
    beforeImage: null,
    afterImage: null,
    at: pickText(row, "legacy_at", legacy, "at") || text(row, "started_at"),
    phase: pickText(row, "legacy_phase", legacy, "phase"),
    actionType: pickText(row, "legacy_action_type", legacy, "action_type") || actionTypeFromBehavior(text(row, "behavior")),
    targetKind: pickText(legacy, "target_kind", gui, "target_kind"),
    strategy: text(legacy, "strategy"),
    instruction: pickText(legacy, "instruction", gui, "instruction"),
    elementDesc: pickText(legacy, "element_desc", gui, "element_desc"),
    centerX: pickNumber(legacy, "center_x", row, "instruction_x") || (typeof center[0] === "number" ? center[0] : 0),
    centerY: pickNumber(legacy, "center_y", row, "instruction_y") || (typeof center[1] === "number" ? center[1] : 0),
    rectLeft: pickNumber(legacy, "rect_left", rect, "left") || numberValue(guiRect, "left"),
    rectTop: pickNumber(legacy, "rect_top", rect, "top") || numberValue(guiRect, "top"),
    rectW: pickNumber(legacy, "rect_w", rect, "width") || numberValue(guiRect, "width"),
    rectH: pickNumber(legacy, "rect_h", rect, "height") || numberValue(guiRect, "height"),
    shotW: pickNumber(legacy, "shot_w", shotSize, "width"),
    shotH: pickNumber(legacy, "shot_h", shotSize, "height"),
    dpr: pickNumber(legacy, "dpr", gui, "dpr"),
    ratioX: pickNumber(legacy, "ratio_x", gui, "ratio_x"),
    ratioY: pickNumber(legacy, "ratio_y", gui, "ratio_y"),
    resultStatus: pickText(row, "result_status", legacy, "result_status") || text(row, "verdict"),
    resultOutput: pickText(legacy, "result_output", row, "actual"),
    error: pickText(legacy, "error", row, "error_msg"),
    failureSource: pickText(legacy, "failure_source", row, "fail_class"),
    screenshotBefore: text(legacy, "screenshot_before"),
    screenshotAfter: text(legacy, "screenshot_after"),
    imageBefore: text(legacy, "image_before"),
    imageAfter: text(legacy, "image_after"),
    durationMs: pickNumber(legacy, "duration_ms", row, "duration_ms"),
    tokenIn: pickNumber(legacy, "token_in", row, "tokens_in"),
    tokenOut: pickNumber(legacy, "token_out", row, "tokens_out"),
    tokenCached: pickNumber(legacy, "token_cached", row, "token_cached"),
    raw: pickText(row, "raw_text", legacy, "raw"),
  };
}

function parseJsonText(value: unknown): unknown {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function jsonArrayText(value: unknown): unknown[] {
  const parsed = parseJsonText(value);
  return Array.isArray(parsed) ? parsed : [];
}

export function jsonValueText(value: unknown): unknown {
  return parseJsonText(value);
}

export function chainStepStatus(verdict: string | null): "passed" | "failed" | "other" {
  if (verdict === "成功") return "passed";
  if (verdict === "失败" || verdict === "暂时失败") return "failed";
  return "other";
}

export function isLegacyNumericId(key: string): boolean {
  return /^(0|[1-9]\d*)$/.test(key);
}
