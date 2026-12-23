import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import type { LearnConfig } from "../config.mts";
import type { ChainCatalogResult, ChainDataset } from "../domain/chain-types.mjs";
import { loadRawRun } from "../domain/evidence.mts";
import { loadStepOverrides } from "../domain/steps.mts";
import {
  compareChainIds,
  type LearningSource,
  type MethodologyRecord,
  type RawRunIndex,
  type RunRecord,
  type SiteConfigFile,
  type SiteInfo,
  type SourceKind,
  type StepImageRecord,
  type StepOverrideMap,
  type StepRecord,
} from "../domain/types.mts";
import {
  type DbRow,
  text,
  numberValue,
  nullableNumber,
  mapRun,
  mapStep,
  mapRunFromEr,
  mapStepFromEr,
  isLegacyNumericId,
} from "./sqlite/rows.mts";
import { readSiteConfig, collectSiteInfos } from "./sqlite/sites.mts";
import { readChainDataset } from "./sqlite/dataset.mts";
import { readChainCatalog } from "./sqlite/catalog.mts";

const LEARN_MIGRATION_VERSION = 20261219;

const LEARN_SYNC_TRIGGERS = [
  "learn_sync_chains_ins",
  "learn_sync_chains_upd",
  "learn_sync_steps_ins",
  "learn_sync_steps_upd",
  "learn_sync_images_ins",
  "learn_sync_images_upd",
] as const;

const TRIAL_COPY_WARNING = "检测到 learn_* 表仅为副本试跑：迁移未完成或增量同步触发器缺失，保持旧表为权威读源，未切换读取";

export class SqliteSource implements LearningSource {
  readonly kind: SourceKind = "sqlite";
  readonly isDemo = false;
  private readonly config: LearnConfig;
  private readonly db: DatabaseSync;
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

  listSiteInfos(): SiteInfo[] {
    return collectSiteInfos(this.siteConfig, this.listRuns());
  }

  getSiteInfo(site: string): SiteInfo | null {
    return this.listSiteInfos().find((info) => info.site === site) ?? null;
  }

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

  getRun(runIdOrChainId: string): RunRecord | null {
    const key = runIdOrChainId.trim();
    if (key === "") return null;
    if (this.schema === "learn") {
      const byId = this.db.prepare("SELECT * FROM learn_chain_logs WHERE chain_log_id = ?").get(key) as DbRow | undefined;
      if (byId) return mapRunFromEr(byId);
      const byRunId = this.db.prepare("SELECT * FROM learn_chain_logs WHERE run_id = ?").get(key) as DbRow | undefined;
      return byRunId ? mapRunFromEr(byRunId) : null;
    }
    const byId = isLegacyNumericId(key)
      ? (this.db.prepare("SELECT * FROM chains WHERE id = ?").get(key) as DbRow | undefined)
      : undefined;
    if (byId) return mapRun(byId);
    const byRunId = this.db.prepare("SELECT * FROM chains WHERE run_id = ?").get(key) as DbRow | undefined;
    return byRunId ? mapRun(byRunId) : null;
  }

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

  getRawRun(runId: string): RawRunIndex {
    const cached = this.rawCache.get(runId);
    if (cached) return cached;
    const index = loadRawRun(this.config, runId);
    this.rawCache.set(runId, index);
    return index;
  }

  getStepOverrides(): StepOverrideMap {
    return this.overrides;
  }

  getSiteConfig(): SiteConfigFile {
    return this.siteConfig;
  }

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

  getSchemaKind(): "learn" | "legacy" {
    return this.schema;
  }

  getChainCatalog(): ChainCatalogResult {
    if (this.schema !== "learn") {
      return {
        available: false,
        reason: "旧库尚未完成 learn_* 迁移与绑定，尚无已归属数据；仍可查看原始运行（原始运行未纳入链路统计）。",
        chains: [],
        pending: { count: 0, runs: [] },
      };
    }
    return readChainCatalog(this.db);
  }

  getChainDataset(chainCode: string): ChainDataset | null {
    if (this.schema !== "learn") return null;
    const code = chainCode.trim();
    return code ? readChainDataset(this.db, code) : null;
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  close(): void {
    this.db.close();
  }
}
