import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import type { LearnConfig } from "../config.mts";
import type {
  ChainActionAssetView,
  ChainCatalogEntry,
  ChainCatalogResult,
  ChainDataset,
  ChainPendingRun,
  ChainRunRecord,
  ChainStepAssetView,
  ChainStepRecord,
  ChainVersionView,
} from "../domain/chain-types.mts";
import { chainFunctionLabel, chainRunResultLabel, isZeroStepFailed } from "../domain/chain-slice.mts";
import { loadRawRun } from "../domain/evidence.mts";
import { loadStepOverrides } from "../domain/steps.mts";
import {
  categoryGroup,
  compareChainIds,
  isJsonObject,
  jsonArray,
  jsonNumber,
  jsonString,
  METHOD_LABELS,
  normalizeMethodType,
  purposeLabel,
  type LearningSource,
  type MethodologyRecord,
  type RawRunIndex,
  type RunRecord,
  type SiteConfigEntry,
  type SiteConfigFile,
  type SiteInfo,
  type SourceKind,
  type StepImageRecord,
  type StepOverrideMap,
  type StepRecord,
} from "../domain/types.mts";

type DbRow = Record<string, unknown>;

/** 完整迁移完成标记（PRAGMA user_version）：003 在安装增量同步触发器后写入。 */
const LEARN_MIGRATION_VERSION = 20261219;
/** 旧表 → learn_* 增量同步触发器：缺任意一个都说明 learn_* 可能过期，禁止切换读取。 */
const LEARN_SYNC_TRIGGERS = [
  "learn_sync_chains_ins",
  "learn_sync_chains_upd",
  "learn_sync_steps_ins",
  "learn_sync_steps_upd",
  "learn_sync_images_ins",
  "learn_sync_images_upd",
] as const;
/** 副本试跑提示（表存在但未完成迁移/缺少增量同步时显示，不静默切换）。 */
const TRIAL_COPY_WARNING = "检测到 learn_* 表仅为副本试跑：迁移未完成或增量同步触发器缺失，保持旧表为权威读源，未切换读取";

interface LoadedSiteConfig {
  config: SiteConfigFile;
  warning: string | null;
}

/** 读取站点配置表；文件缺失或格式异常时回退空配置并保留告警。 */
function readSiteConfig(path: string): LoadedSiteConfig {
  const empty: SiteConfigFile = {
    version: 1,
    updated: "",
    description: "",
    rules: {},
    sites: [],
  };
  if (!existsSync(path)) return { config: empty, warning: "站点配置表不存在，矩阵只展示有运行记录的站点" };
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isJsonObject(parsed)) return { config: empty, warning: "站点配置表顶层不是对象，已忽略" };
    const rules: Record<string, string> = {};
    if (isJsonObject(parsed.rules)) {
      for (const [key, value] of Object.entries(parsed.rules)) {
        const text = jsonString(value);
        if (text !== null) rules[key] = text;
      }
    }
    const sites: SiteConfigEntry[] = [];
    for (const rawSite of jsonArray(parsed.sites)) {
      if (!isJsonObject(rawSite)) continue;
      const id = jsonString(rawSite.id);
      const name = jsonString(rawSite.name);
      const category = jsonString(rawSite.category);
      if (!id || !name || !category) continue;
      const domains = jsonArray(rawSite.domains)
        .map((domain) => jsonString(domain))
        .filter((domain): domain is string => Boolean(domain));
      const actions = jsonArray(rawSite.actions)
        .map((action) => jsonString(action))
        .filter((action): action is string => Boolean(action));
      const stopFlags = jsonArray(rawSite.stopFlags)
        .map((flag) => jsonString(flag))
        .filter((flag): flag is string => Boolean(flag));
      sites.push({
        id,
        name,
        category,
        channel: jsonString(rawSite.channel) ?? "browser",
        domains,
        entry: jsonString(rawSite.entry) ?? "",
        readTier: jsonString(rawSite.readTier) ?? "",
        actions,
        stopFlags,
        status: jsonString(rawSite.status) ?? "",
        api: jsonString(rawSite.api) ?? undefined,
        protection: jsonString(rawSite.protection) ?? undefined,
      });
    }
    return {
      config: {
        version: jsonNumber(parsed.version) ?? 1,
        updated: jsonString(parsed.updated) ?? "",
        description: jsonString(parsed.description) ?? "",
        rules,
        sites,
      },
      warning: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { config: empty, warning: `站点配置表解析失败：${message}` };
  }
}

/** 安全取字符串列。 */
function text(row: DbRow, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

/** 安全取数字列；非法值回退 0。仅用于耗时、坐标、Token 等度量列，不用于主键/运行编号。 */
function numberValue(row: DbRow, key: string): number {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/** 可空数值列：缺失或非法返回 null（不当作 0），用于位置/重试等可选展示字段。 */
function nullableNumber(row: DbRow, key: string): number | null {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** 原生 behavior 快照只能辅助识别动作类型；未知值保持空串，不猜造。 */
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

/** 把 chains 行映射为领域运行记录；主键以文本保存，不读取 device_id、model、meta 等敏感或内部字段。 */
function mapRun(row: DbRow): RunRecord {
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

/** 把 steps 行映射为领域步骤；显式排除 thought、input_value 等字段。 */
function mapStep(row: DbRow): StepRecord {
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

/** 安全解析 JSON 对象列；非法或缺失返回空对象，不抛出。 */
function jsonObjectOf(row: DbRow, key: string): DbRow {
  const value = row[key];
  if (typeof value !== "string" || value.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 从两个对象按“新值优先、旧值回退”取字符串。 */
function pickText(primary: DbRow, primaryKey: string, fallback: DbRow, fallbackKey: string): string {
  const first = text(primary, primaryKey);
  if (first !== "") return first;
  return text(fallback, fallbackKey);
}

/** 从两个对象按“新值优先、旧值回退”取数字；新值为 null/缺失时回退旧值。 */
function pickNumber(primary: DbRow, primaryKey: string, fallback: DbRow, fallbackKey: string): number {
  const value = primary[primaryKey];
  if (value !== null && value !== undefined && value !== "") return numberValue(primary, primaryKey);
  return numberValue(fallback, fallbackKey);
}

/** ER 中文结果快照 -> 领域旧枚举（兼容现有矩阵/详情判定）。 */
function legacyResultFromEr(result: string): string {
  switch (result) {
    case "成功": return "success";
    case "部分成功": return "partial";
    case "模拟降级": return "degraded";
    case "失败": return "failed";
    default: return result;
  }
}

/**
 * 把 learn_chain_logs 行（ER 新结构）映射为领域运行记录。
 * ER 中未建模的展示字段来自 source_env / legacy_json；缺失值保持空或 0，不猜测。
 */
function mapRunFromEr(row: DbRow): RunRecord {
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

/**
 * 把 learn_step_logs 行（ER 新结构）映射为领域步骤记录。
 * 旧库迁移行优先使用 legacy_json 中的历史展示字段；新写入行回退 ER 的
 * gui_info / target_rect / 顶层字段。raw 原文来自 raw_text。
 */
function mapStepFromEr(row: DbRow): StepRecord {
  const legacy = jsonObjectOf(row, "legacy_json");
  const gui = jsonObjectOf(row, "gui_info");
  const rect = jsonObjectOf(row, "target_rect");
  const center = Array.isArray(gui.center) ? gui.center : [];
  const guiRect = isJsonObject(gui.rect) ? gui.rect : {};
  const shotSize = isJsonObject(gui.shot_size) ? gui.shot_size : {};
  const legacySeq = pickNumber(row, "legacy_seq", legacy, "seq");
  // 缺少 legacy_seq 时 chain_pos 只作展示/排列序号，主键始终是 step_log_id。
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

/** 解析 JSON 文本列；非法或缺失返回 null，不抛出。 */
function parseJsonText(value: unknown): unknown {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** 从 JSON 文本列解析数组；非数组回退空数组（只用于展示资产配置）。 */
function jsonArrayText(value: unknown): unknown[] {
  const parsed = parseJsonText(value);
  return Array.isArray(parsed) ? parsed : [];
}

/** 从 JSON 文本列解析任意值；缺失或非法返回 null（不伪造空对象/空数组）。 */
function jsonValueText(value: unknown): unknown {
  return parseJsonText(value);
}

/** 步骤判定到比较状态的映射：只认明确成功/失败，其余保持其他/待判定。 */
function chainStepStatus(verdict: string | null): "passed" | "failed" | "other" {
  if (verdict === "成功") return "passed";
  if (verdict === "失败" || verdict === "暂时失败") return "failed";
  return "other";
}

/** 旧库整数主键的规范十进制写法：不接受前导零、正负号、空白或非数字。 */
function isLegacyNumericId(key: string): boolean {
  return /^(0|[1-9]\d*)$/.test(key);
}

/** SQLite 只读数据源：只打开旧库读取，不建表、不迁移、不写入。 */
export class SqliteSource implements LearningSource {
  readonly kind: SourceKind = "sqlite";
  readonly isDemo = false;
  private readonly config: LearnConfig;
  private readonly db: DatabaseSync;
  /** 表结构版本：仅当迁移完成标记与全部增量同步触发器齐全时才走 ER 新表；否则旧表权威。 */
  private readonly schema: "learn" | "legacy";
  private readonly siteConfig: SiteConfigFile;
  private readonly warnings: string[];
  private readonly overrides: StepOverrideMap;
  private readonly rawCache = new Map<string, RawRunIndex>();

  constructor(config: LearnConfig) {
    this.config = config;
    if (!existsSync(config.dbPath)) {
      throw new Error(`旧库不存在：${config.dbPath}`);
    }
    this.db = new DatabaseSync(config.dbPath, { readOnly: true });
    this.warnings = [];
    this.schema = this.detectSchema();
    const loadedConfig = readSiteConfig(config.siteConfigPath);
    this.siteConfig = loadedConfig.config;
    const loadedOverrides = loadStepOverrides(config.overridesPath);
    this.overrides = loadedOverrides.map;
    if (loadedConfig.warning) this.warnings.push(loadedConfig.warning);
    if (loadedOverrides.warning) this.warnings.push(loadedOverrides.warning);
  }

  /** 返回配置站点与有运行记录站点的并集；未运行站点也进入矩阵。 */
  listSiteInfos(): SiteInfo[] {
    const runs = this.listRuns();
    const runsBySite = new Map<string, RunRecord[]>();
    for (const run of runs) {
      const list = runsBySite.get(run.site) ?? [];
      list.push(run);
      runsBySite.set(run.site, list);
    }
    const infos: SiteInfo[] = [];
    const usedKeys = new Set<string>();
    for (const site of this.siteConfig.sites) {
      const key = site.domains.find((domain) => runsBySite.has(domain)) ?? site.domains[0] ?? site.id;
      if (usedKeys.has(key)) continue;
      usedKeys.add(key);
      infos.push({
        site: key,
        name: site.name,
        category: site.category,
        categoryGroup: categoryGroup(site.category),
        channel: site.channel,
        entry: site.entry,
        domains: site.domains,
        configured: true,
        runCount: runsBySite.get(key)?.length ?? 0,
        statusText: site.status,
      });
    }
    for (const [siteKey, siteRuns] of runsBySite) {
      if (usedKeys.has(siteKey)) continue;
      const latest = siteRuns[siteRuns.length - 1];
      const purpose = latest?.purpose ?? "";
      const category = purpose === "shopping" ? "shopping" : purpose.startsWith("reservation") ? purpose : "unknown";
      infos.push({
        site: siteKey,
        name: siteKey,
        category,
        categoryGroup: categoryGroup(category),
        channel: latest?.channel || "browser",
        entry: latest?.urlStart ?? "",
        domains: [siteKey],
        configured: false,
        runCount: siteRuns.length,
        statusText: "有运行记录，未在站点配置表中",
      });
    }
    return infos;
  }

  /** 按站点键查站点信息。 */
  getSiteInfo(site: string): SiteInfo | null {
    return this.listSiteInfos().find((info) => info.site === site) ?? null;
  }

  /** 读取全部运行，按创建时间升序；矩阵与详情再自行排序。 */
  listRuns(): RunRecord[] {
    if (this.schema === "learn") {
      const rows = this.db
        .prepare(
          `SELECT l.chain_log_id, l.run_id, l.site_id, l.function_code, l.result, l.failure_source,
                  l.recorded_at, l.duration_ms, l.token_in, l.token_out, l.token_cached,
                  l.source_env, l.legacy_json
           FROM learn_chain_logs l
           ORDER BY l.recorded_at ASC, l.chain_log_id ASC`,
        )
        .all() as DbRow[];
      return rows
        .map(mapRunFromEr)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || compareChainIds(a.chainId, b.chainId));
    }
    const rows = this.db
      .prepare(
        `SELECT id, run_id, site, purpose, created_at, status, failure_source, strategy_type, strategy,
                methodology_version, duration_ms, token_in, token_out, token_cached, resolution, dpr,
                device_model, browser, channel, url_start, summary, evidence_dir, case_file
         FROM chains ORDER BY created_at ASC, id ASC`,
      )
      .all() as DbRow[];
    return rows.map(mapRun);
  }

  /** 按运行主键或 run_id 查找运行；两者都不匹配返回 null。
   * TEXT 主键（含非数字、前导零）一律精确匹配，禁止 Number 强转或回退 0；
   * 多种键同时可命中时，运行主键优先于 run_id。旧表 id 为整数，只接受规范十进制字符串。 */
  getRun(runIdOrChainId: string): RunRecord | null {
    const key = runIdOrChainId.trim();
    if (key === "") return null;
    if (this.schema === "learn") {
      const byId = this.db.prepare("SELECT * FROM learn_chain_logs WHERE chain_log_id = ?").get(key) as DbRow | undefined;
      if (byId) return mapRunFromEr(byId);
      const byRunId = this.db.prepare("SELECT * FROM learn_chain_logs WHERE run_id = ?").get(key) as DbRow | undefined;
      return byRunId ? mapRunFromEr(byRunId) : null;
    }
    // 旧表只把规范十进制数字当作历史数字链接（如 "3"）；"03" 不得当作 #3 命中。
    const byId = isLegacyNumericId(key)
      ? (this.db.prepare("SELECT * FROM chains WHERE id = ?").get(key) as DbRow | undefined)
      : undefined;
    if (byId) return mapRun(byId);
    const byRunId = this.db.prepare("SELECT * FROM chains WHERE run_id = ?").get(key) as DbRow | undefined;
    return byRunId ? mapRun(byRunId) : null;
  }

  /** 读取某次运行的全部步骤；只选白名单列，不读取模型思考与输入原文。
   * 主键按字符串精确绑定到 chain_log_id（新表）或规范数字 chain_id（旧表），排序不依赖数值强转。 */
  listSteps(chainId: string): StepRecord[] {
    if (this.schema === "learn") {
      const rows = this.db
        .prepare(
          `SELECT step_log_id, chain_log_id, chain_pos, action_pos, retry_seq, prev_attempt_id,
                  attempt_phase, step_code, behavior, target_key, legacy_seq, legacy_at, legacy_phase,
                  legacy_action_type, gui_info, target_rect, instruction_x, instruction_y,
                  verdict, result_status, actual, error_msg, fail_class, duration_ms,
                  tokens_in, tokens_out, token_cached, started_at, raw_text, legacy_json
           FROM learn_step_logs WHERE chain_log_id = ?`,
        )
        .all(chainId) as DbRow[];
      // 原生图片证据按 step_log_id + shot_phase 精确关联；旧迁移空路径行不当作新引用。
      const imageRows = this.db
        .prepare(
          `SELECT step_log_id, shot_phase, rel_path, width, height, shot_at
           FROM learn_images
           WHERE record_kind = 'step_evidence'
             AND shot_phase IN ('before', 'after')
             AND rel_path IS NOT NULL AND trim(rel_path) <> ''
             AND step_log_id IN (SELECT step_log_id FROM learn_step_logs WHERE chain_log_id = ?)
           ORDER BY step_log_id ASC, shot_phase ASC, image_id ASC`,
        )
        .all(chainId) as DbRow[];
      const imagesByStep = new Map<string, { before: StepImageRecord | null; after: StepImageRecord | null }>();
      for (const image of imageRows) {
        const stepId = text(image, "step_log_id");
        const entry = imagesByStep.get(stepId) ?? { before: null, after: null };
        const ref: StepImageRecord = {
          relPath: text(image, "rel_path"),
          width: nullableNumber(image, "width"),
          height: nullableNumber(image, "height"),
          shotAt: text(image, "shot_at") || null,
        };
        if (text(image, "shot_phase") === "before" && !entry.before) entry.before = ref;
        if (text(image, "shot_phase") === "after" && !entry.after) entry.after = ref;
        imagesByStep.set(stepId, entry);
      }
      return rows
        .map((row) => {
          const mapped = mapStepFromEr(row);
          // 仅原生记录（缺少 legacy_seq）使用 learn_images 关联；迁移的旧记录继续走旧截图/raw 规则，保持 ER 与旧库读取一致。
          const images = mapped.seqKind === "position" ? imagesByStep.get(mapped.id) : undefined;
          return images ? { ...mapped, beforeImage: images.before, afterImage: images.after } : mapped;
        })
        .sort((a, b) => a.seq - b.seq
          || (a.chainPos ?? 0) - (b.chainPos ?? 0)
          || (a.actionPos ?? 0) - (b.actionPos ?? 0)
          || (a.retrySeq ?? 0) - (b.retrySeq ?? 0)
          || compareChainIds(a.id, b.id));
    }
    if (!isLegacyNumericId(chainId)) return [];
    const rows = this.db
      .prepare(
        `SELECT id, chain_id, seq, at, phase, action_type, target_kind, strategy, instruction, element_desc,
                center_x, center_y, rect_left, rect_top, rect_w, rect_h, shot_w, shot_h, dpr,
                ratio_x, ratio_y, result_status, result_output, error, failure_source,
                screenshot_before, screenshot_after, image_before, image_after,
                duration_ms, token_in, token_out, token_cached, raw
         FROM steps WHERE chain_id = ? ORDER BY seq ASC, id ASC`,
      )
      .all(chainId) as DbRow[];
    return rows.map(mapStep).sort((a, b) => a.seq - b.seq || compareChainIds(a.id, b.id));
  }

  /** 读取方法论文档行；第一阶段只用于核对版本，不展示为可执行方法。 */
  listMethodologies(): MethodologyRecord[] {
    const rows = this.db
      .prepare("SELECT id, version, source, status, priority, replaced_by, notes, content FROM methodologies ORDER BY id ASC")
      .all() as DbRow[];
    return rows.map((row) => ({
      id: numberValue(row, "id"),
      version: text(row, "version"),
      source: text(row, "source"),
      status: text(row, "status"),
      priority: numberValue(row, "priority"),
      replacedBy: text(row, "replaced_by"),
      notes: text(row, "notes"),
      content: text(row, "content"),
    }));
  }

  /** 读取并缓存原始运行记录；只读文件系统，不写回。 */
  getRawRun(runId: string): RawRunIndex {
    const cached = this.rawCache.get(runId);
    if (cached) return cached;
    const index = loadRawRun(this.config, runId);
    this.rawCache.set(runId, index);
    return index;
  }

  /** 返回人工确认的步骤覆盖。 */
  getStepOverrides(): StepOverrideMap {
    return this.overrides;
  }

  /** 返回站点配置表内容。 */
  getSiteConfig(): SiteConfigFile {
    return this.siteConfig;
  }

  /**
   * 检测读取模式。切换条件必须同时满足：
   * 1) learn_* 核心表存在；2) PRAGMA user_version 等于迁移完成标记；
   * 3) 旧表上的增量同步触发器全部存在（保证旧入口新写入会实时进入 learn_*）。
   * 仅有表或表非空都不算完成；不满足时保持旧表权威并给出“副本试跑”提示。
   */
  private detectSchema(): "learn" | "legacy" {
    const rows = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('learn_chain_logs', 'learn_step_logs', 'learn_chains')")
      .all() as DbRow[];
    const names = new Set(rows.map((row) => text(row, "name")));
    const hasTables = names.has("learn_chain_logs") && names.has("learn_step_logs") && names.has("learn_chains");
    if (!hasTables) return "legacy";
    const versionRow = this.db.prepare("PRAGMA user_version").get() as DbRow | undefined;
    const version = numberValue(versionRow ?? {}, "user_version");
    const placeholders = LEARN_SYNC_TRIGGERS.map(() => "?").join(", ");
    const triggerRows = this.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (${placeholders})`)
      .all(...LEARN_SYNC_TRIGGERS) as DbRow[];
    const triggers = new Set(triggerRows.map((row) => text(row, "name")));
    const missingTriggers = LEARN_SYNC_TRIGGERS.filter((name) => !triggers.has(name));
    if (version === LEARN_MIGRATION_VERSION && missingTriggers.length === 0) return "learn";
    this.warnings.push(`${TRIAL_COPY_WARNING}（完成标记=${version}，缺失触发器=${missingTriggers.join(",") || "无"}）`);
    return "legacy";
  }

  /** 返回配置/迁移告警之外的只读源提示。 */
  getSchemaKind(): "learn" | "legacy" {
    return this.schema;
  }

  /**
   * 链路目录：按 chain_code 合并模板/各站实例/各版本为一个入口；只统计 bound 日志。
   * 旧库未迁移或缺少绑定信息时返回 available=false，由界面明确显示“尚无已归属数据”并保留原始运行入口。
   */
  getChainCatalog(): ChainCatalogResult {
    if (this.schema !== "learn") {
      return {
        available: false,
        reason: "旧库尚未完成 learn_* 迁移与绑定，尚无已归属数据；仍可查看原始运行（原始运行未纳入链路统计）。",
        chains: [],
        pending: { count: 0, runs: [] },
      };
    }
    const chainRows = this.db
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
    const pendingRows = this.db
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

  /**
   * 读取指定 chain_code 的已归属数据：链路版本、动作/步骤资产（跨版本合并）、
   * bound 运行（显式携带 chain_code / 实例版本 / site_id / function_code / attribution_status）
   * 与这些运行的步骤日志。步骤/图片/问题各自聚合，不做多表乘算；pending 运行不在此集合。
   */
  getChainDataset(chainCode: string): ChainDataset | null {
    if (this.schema !== "learn") return null;
    const code = chainCode.trim();
    if (code === "") return null;
    const versionRows = this.db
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

    const actionRows = this.db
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

    const stepRows = this.db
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
      // 逐版本记录动作来源：NULL 只代表通用模板，非空 site_id 保留实际实例归属，不由展示站点反推。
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

    const boundJoin = `FROM learn_chain_logs l
      JOIN learn_chains c ON c.chain_id = l.chain_id
      WHERE c.chain_code = ? AND l.attribution_status = 'bound'
        AND c.site_id IS NOT NULL AND c.site_id = l.site_id`;
    const runRows = this.db
      .prepare(
        `SELECT l.chain_log_id, l.run_id, l.chain_id, c.chain_code, c.version, c.name AS chain_name,
                l.site_id, COALESCE(s.name, l.site_id) AS site_name, l.function_code, l.attribution_status,
                l.mode, l.started_at, l.ended_at, l.recorded_at, l.duration_ms, l.tokens,
                l.token_in, l.token_out, l.result, l.failure_source, l.source_env
           ${boundJoin.replace("WHERE", "LEFT JOIN learn_sites s ON s.site_id = l.site_id WHERE")}
          ORDER BY COALESCE(l.started_at, l.recorded_at) DESC, l.chain_log_id DESC`,
      )
      .all(code) as DbRow[];

    // 步骤/图片/问题分别按 chain_log_id 预聚合，再与运行 1:1 关联，避免多对多乘算。
    const stepAgg = new Map<string, DbRow>();
    for (const row of this.db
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
    for (const row of this.db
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
    for (const row of this.db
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

    const stepRowsData = this.db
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
    // 运行方法未从 source_env 采集时，回退到步骤日志 method_tech（仍不猜测）。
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

  /** 返回配置/覆盖文件解析告警。 */
  getWarnings(): string[] {
    return [...this.warnings];
  }

  /** 关闭只读连接。 */
  close(): void {
    this.db.close();
  }
}
