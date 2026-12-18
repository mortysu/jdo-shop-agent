import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import type { LearnConfig } from "../config.mts";
import { loadRawRun } from "../domain/evidence.mts";
import { loadStepOverrides } from "../domain/steps.mts";
import {
  categoryGroup,
  isJsonObject,
  jsonArray,
  jsonNumber,
  jsonString,
  type LearningSource,
  type MethodologyRecord,
  type RawRunIndex,
  type RunRecord,
  type SiteConfigEntry,
  type SiteConfigFile,
  type SiteInfo,
  type SourceKind,
  type StepOverrideMap,
  type StepRecord,
} from "../domain/types.mts";

type DbRow = Record<string, unknown>;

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

/** 安全取数字列；非法值回退 0。 */
function numberValue(row: DbRow, key: string): number {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/** 把 chains 行映射为领域运行记录；不读取 device_id、model、meta 等敏感或内部字段。 */
function mapRun(row: DbRow): RunRecord {
  return {
    chainId: numberValue(row, "id"),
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
  return {
    id: numberValue(row, "id"),
    chainId: numberValue(row, "chain_id"),
    seq: numberValue(row, "seq"),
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

/** SQLite 只读数据源：只打开旧库读取，不建表、不迁移、不写入。 */
export class SqliteSource implements LearningSource {
  readonly kind: SourceKind = "sqlite";
  readonly isDemo = false;
  private readonly config: LearnConfig;
  private readonly db: DatabaseSync;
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
    const loadedConfig = readSiteConfig(config.siteConfigPath);
    this.siteConfig = loadedConfig.config;
    const loadedOverrides = loadStepOverrides(config.overridesPath);
    this.overrides = loadedOverrides.map;
    this.warnings = [];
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

  /** 按数字 chainId 或 run_id 查找运行；两者都不匹配返回 null。 */
  getRun(runIdOrChainId: string): RunRecord | null {
    const key = runIdOrChainId.trim();
    if (key === "") return null;
    const row = /^\d+$/.test(key)
      ? (this.db.prepare("SELECT * FROM chains WHERE id = ?").get(Number(key)) as DbRow | undefined)
      : (this.db.prepare("SELECT * FROM chains WHERE run_id = ?").get(key) as DbRow | undefined);
    return row ? mapRun(row) : null;
  }

  /** 读取某次运行的全部步骤；只选白名单列，不读取模型思考与输入原文。 */
  listSteps(chainId: number): StepRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, chain_id, seq, at, phase, action_type, target_kind, strategy, instruction, element_desc,
                center_x, center_y, rect_left, rect_top, rect_w, rect_h, shot_w, shot_h, dpr,
                ratio_x, ratio_y, result_status, result_output, error, failure_source,
                screenshot_before, screenshot_after, image_before, image_after,
                duration_ms, token_in, token_out, token_cached, raw
         FROM steps WHERE chain_id = ? ORDER BY seq ASC`,
      )
      .all(chainId) as DbRow[];
    return rows.map(mapStep);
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

  /** 返回配置/覆盖文件解析告警。 */
  getWarnings(): string[] {
    return [...this.warnings];
  }

  /** 关闭只读连接。 */
  close(): void {
    this.db.close();
  }
}
