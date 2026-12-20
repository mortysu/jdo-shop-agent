/* ================= 云端操作链路库(db/ops.sqlite,本机=云端) =================
   铁则(用户口径):
   - chains 只新增,绝不删改历史行(重收同 run 跳过);
   - methodologies 只逻辑删除(升优先级/降级兜底/replaced_by,永不 DELETE);
   - steps 与 images 强关联(视觉路径):image_before/after 引用 images.id(内容哈希即图 id);
   - DOM 爬虫路径必须记录:所用 LLM(llm_used/llm_extract)+ 爬取参数与数据(extract_params/extracted_data);
   - API 路径必须记录:api_used(什么网站什么 api 什么参数);
   - 图去重:内容哈希精确去重 + 视觉指纹(仅分辨率差异的图视为同一张,visual_key)。 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DB_PATH = fileURLToPath(new URL("../../db/ops.sqlite", import.meta.url)).replace(/\\/g, "/");

/** 已建库的增量迁移:只加列,不动历史数据 */
function ensureColumns(db: DatabaseSync, table: string, cols: Record<string, string>): void {
  const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(r => r.name));
  for (const [name, ddl] of Object.entries(cols)) if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
}

export function openDb(): DatabaseSync {
  mkdirSync(fileURLToPath(new URL("../../db", import.meta.url)), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS chains (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      site TEXT NOT NULL,
      url_start TEXT,
      purpose TEXT NOT NULL,
      device_model TEXT,
      device_id TEXT,
      resolution TEXT,
      dpr REAL,
      browser TEXT,
      channel TEXT,
      strategy TEXT,
      model TEXT,
      model_family TEXT,
      methodology_version TEXT,
      status TEXT NOT NULL,
      failure_source TEXT,
      duration_ms INTEGER,
      token_in INTEGER, token_out INTEGER, token_cached INTEGER,
      summary TEXT,
      evidence_dir TEXT,
      case_file TEXT,
      meta TEXT
    );
    CREATE TABLE IF NOT EXISTS steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chain_id INTEGER NOT NULL REFERENCES chains(id),
      seq INTEGER NOT NULL,
      at TEXT,
      phase TEXT,
      action_type TEXT,
      target_kind TEXT,
      strategy TEXT,
      instruction TEXT,
      element_desc TEXT,
      center_x REAL, center_y REAL,
      rect_left REAL, rect_top REAL, rect_w REAL, rect_h REAL,
      shot_w INTEGER, shot_h INTEGER,
      dpr REAL,
      ratio_x REAL, ratio_y REAL,
      input_value TEXT,
      result_status TEXT,
      result_output TEXT,
      thought TEXT,
      error TEXT,
      failure_source TEXT,
      screenshot_before TEXT,
      screenshot_after TEXT,
      duration_ms INTEGER,
      token_in INTEGER, token_out INTEGER, token_cached INTEGER,
      raw TEXT
    );
    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY,             /* 内容哈希 = 图 id = 文件名(shots/<id>.jpeg) */
      bytes INTEGER,
      width INTEGER, height INTEGER,   /* 图自身分辨率(当时分辨率记录在案,供复用) */
      visual_key TEXT,                 /* 视觉指纹(仅分辨率差异的图视为同图) */
      path TEXT,
      first_seen_at TEXT,
      ref_count INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS methodologies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      version TEXT NOT NULL UNIQUE,
      source TEXT,
      content TEXT NOT NULL,
      status TEXT NOT NULL,            /* active / fallback / retired(逻辑删除,永不物理删) */
      notes TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_steps_chain ON steps(chain_id);
    CREATE INDEX IF NOT EXISTS idx_chains_site ON chains(site);
  `);
  /* v2 增量列(DOM 爬虫 LLM/参数、API、图强关联、方法论优先级)+ v3(统一路径字段) */
  ensureColumns(db, "chains", {
    llm_extract: "TEXT DEFAULT ''", api_used: "TEXT DEFAULT ''",
    strategy_type: "TEXT DEFAULT 'gui'",   /* gui / crawler / api:字段同构,靠此字段区分 */
    path: "TEXT DEFAULT ''",               /* 统一路径:gui=首开网站;crawler=DOM/选择器路径;api=连接端点 */
  });
  ensureColumns(db, "steps", {
    image_before: "TEXT DEFAULT ''", image_after: "TEXT DEFAULT ''",
    extract_params: "TEXT DEFAULT ''", extracted_data: "TEXT DEFAULT ''", llm_used: "TEXT DEFAULT ''",
  });
  ensureColumns(db, "images", { dupe_of: "TEXT DEFAULT ''" });   /* 视觉同图归并:冗余图标 dupe_of=正本 id */
  ensureColumns(db, "images", { tag: "TEXT DEFAULT ''" });       /* 页面标签:home/list/detail/popup/loading/intermediate */
  ensureColumns(db, "images", { chain_id: "INTEGER DEFAULT 0" }); /* visit 绑定:每次访问每站每标签一张正本 */
  db.exec(`CREATE TABLE IF NOT EXISTS image_conversions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site TEXT NOT NULL,
    visual_key TEXT NOT NULL,
    tag TEXT,
    from_hash TEXT,             /* 该指纹首次观测的图哈希(字节不同但结构一致) */
    canonical_id TEXT NOT NULL, /* 换算目标正本 images.id */
    note TEXT,
    hits INTEGER DEFAULT 0,     /* 换算经验被复用次数 */
    created_at TEXT
  )`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_conv_site_key ON image_conversions(site, visual_key)");
  /* 标签参考:新访问的正本与历史正本对比后,产出"优先参考尝试点"(锚),供坐标校验式提问 */
  db.exec(`CREATE TABLE IF NOT EXISTS tag_references (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site TEXT NOT NULL, tag TEXT NOT NULL,
    new_canonical_id TEXT NOT NULL,   /* 本访问该标签正本 */
    ref_canonical_id TEXT NOT NULL,   /* 对比的历史正本(优先参考点来源) */
    anchors TEXT,                     /* JSON: [{element_desc, ratio_x, ratio_y, instruction}] */
    created_at TEXT
  )`);
  ensureColumns(db, "methodologies", { priority: "INTEGER DEFAULT 100", replaced_by: "TEXT DEFAULT ''" });
  return db;
}

export interface ChainRow {
  runId: string; site: string; urlStart?: string; purpose: string;
  deviceModel?: string; deviceId?: string; resolution?: string; dpr?: number;
  browser?: string; channel?: string; strategy?: string; model?: string; modelFamily?: string;
  methodologyVersion?: string; status: string; failureSource?: string;
  durationMs?: number; tokenIn?: number; tokenOut?: number; tokenCached?: number;
  summary?: string; evidenceDir?: string; caseFile?: string; meta?: string;
  llmExtract?: string; apiUsed?: string;
  strategyType?: string;   /* gui / crawler / api */
  path?: string;           /* 统一路径字段:gui=首开网站,crawler=DOM 路径,api=连接 */
}

export interface StepRow {
  seq: number; at?: string; phase?: string; actionType?: string; targetKind?: string; strategy?: string;
  instruction?: string; elementDesc?: string;
  centerX?: number; centerY?: number;
  rectLeft?: number; rectTop?: number; rectW?: number; rectH?: number;
  shotW?: number; shotH?: number; dpr?: number;
  inputValue?: string; resultStatus?: string; resultOutput?: string; thought?: string;
  error?: string; failureSource?: string;
  screenshotBefore?: string; screenshotAfter?: string;
  imageBefore?: string; imageAfter?: string;
  extractParams?: string; extractedData?: string; llmUsed?: string;
  durationMs?: number; tokenIn?: number; tokenOut?: number; tokenCached?: number; raw?: string;
}

/** chains 只新增:同 run_id 已存在则返回既有 id,跳过(不删不覆盖) */
export function insertChain(db: DatabaseSync, c: ChainRow): { id: number; existed: boolean } {
  const old = db.prepare("SELECT id FROM chains WHERE run_id = ?").get(c.runId) as { id: number } | undefined;
  if (old) return { id: old.id, existed: true };
  const r = db.prepare(`INSERT INTO chains
    (run_id, created_at, site, url_start, purpose, device_model, device_id, resolution, dpr, browser,
     channel, strategy, model, model_family, methodology_version, status, failure_source, duration_ms,
     token_in, token_out, token_cached, summary, evidence_dir, case_file, meta, llm_extract, api_used,
     strategy_type, path)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(c.runId, new Date().toISOString(), c.site, c.urlStart ?? "", c.purpose,
      c.deviceModel ?? "", c.deviceId ?? "", c.resolution ?? "", c.dpr ?? 0, c.browser ?? "",
      c.channel ?? "", c.strategy ?? "", c.model ?? "", c.modelFamily ?? "", c.methodologyVersion ?? "",
      c.status, c.failureSource ?? "", c.durationMs ?? 0, c.tokenIn ?? 0, c.tokenOut ?? 0, c.tokenCached ?? 0,
      c.summary ?? "", c.evidenceDir ?? "", c.caseFile ?? "", c.meta ?? "", c.llmExtract ?? "", c.apiUsed ?? "",
      c.strategyType ?? "gui", c.path ?? "");
  return { id: Number(r.lastInsertRowid), existed: false };
}

export function insertSteps(db: DatabaseSync, chainId: number, steps: StepRow[]): void {
  const stmt = db.prepare(`INSERT INTO steps
    (chain_id, seq, at, phase, action_type, target_kind, strategy, instruction, element_desc,
     center_x, center_y, rect_left, rect_top, rect_w, rect_h, shot_w, shot_h, dpr,
     ratio_x, ratio_y, input_value, result_status, result_output, thought, error, failure_source,
     screenshot_before, screenshot_after, image_before, image_after,
     extract_params, extracted_data, llm_used,
     duration_ms, token_in, token_out, token_cached, raw)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const s of steps) {
    const rx = s.centerX != null && s.shotW ? s.centerX / s.shotW : undefined;
    const ry = s.centerY != null && s.shotH ? s.centerY / s.shotH : undefined;
    stmt.run(chainId, s.seq, s.at ?? "", s.phase ?? "", s.actionType ?? "", s.targetKind ?? "", s.strategy ?? "",
      s.instruction ?? "", s.elementDesc ?? "",
      s.centerX ?? 0, s.centerY ?? 0, s.rectLeft ?? 0, s.rectTop ?? 0, s.rectW ?? 0, s.rectH ?? 0,
      s.shotW ?? 0, s.shotH ?? 0, s.dpr ?? 0,
      rx ?? 0, ry ?? 0, s.inputValue ?? "", s.resultStatus ?? "", s.resultOutput ?? "", s.thought ?? "",
      s.error ?? "", s.failureSource ?? "", s.screenshotBefore ?? "", s.screenshotAfter ?? "",
      s.imageBefore ?? "", s.imageAfter ?? "",
      s.extractParams ?? "", s.extractedData ?? "", s.llmUsed ?? "",
      s.durationMs ?? 0, s.tokenIn ?? 0, s.tokenOut ?? 0, s.tokenCached ?? 0, s.raw ?? "");
  }
}

export interface ImageRow { id: string; bytes?: number; width?: number; height?: number; visualKey?: string; path?: string }

/** 图入库(内容哈希为 id,精确去重);visual_key 由调用方计算后 UPDATE(仅分辨率差异可归同图) */
export function upsertImage(db: DatabaseSync, img: ImageRow): void {
  db.prepare(`INSERT INTO images (id, bytes, width, height, visual_key, path, first_seen_at)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO NOTHING`)
    .run(img.id, img.bytes ?? 0, img.width ?? 0, img.height ?? 0, img.visualKey ?? "", img.path ?? "", new Date().toISOString());
}
export function setVisualKey(db: DatabaseSync, id: string, visualKey: string): void {
  db.prepare("UPDATE images SET visual_key = ? WHERE id = ?").run(visualKey, id);
}
export function bumpImageRefs(db: DatabaseSync, ids: string[]): void {
  const counts = new Map<string, number>();
  for (const id of ids) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  const stmt = db.prepare("UPDATE images SET ref_count = ref_count + ? WHERE id = ?");
  for (const [id, c] of counts) stmt.run(c, id);
}
export function imageIdsWithoutVisualKey(db: DatabaseSync, limit = 512): Array<{ id: string; path: string }> {
  return db.prepare("SELECT id, path FROM images WHERE visual_key = '' OR visual_key IS NULL LIMIT ?").all(limit) as Array<{ id: string; path: string }>;
}

/** 方法论:只逻辑升降级——新版本插 active+最高优先级,旧版本降 fallback(不删,replaced_by 记新版本) */
export function insertMethodology(db: DatabaseSync, version: string, source: string, content: string, status: string, notes?: string, priority?: number): void {
  const old = db.prepare("SELECT id, version, status, priority FROM methodologies WHERE version = ?").get(version) as { id: number; version: string; status: string; priority: number } | undefined;
  if (old) {
    db.prepare("UPDATE methodologies SET content = ?, source = ?, status = ?, notes = ?, priority = ? WHERE id = ?")
      .run(content, source, status, notes ?? "", priority ?? 1, old.id);
    return;
  }
  if (status === "active" && (priority ?? 1) <= 1) {
    /* 新方法论登顶:既有 active 降为 fallback(逻辑延后,不删除) */
    db.prepare("UPDATE methodologies SET status = 'fallback', replaced_by = ? WHERE status = 'active' AND version != ?").run(version, version);
  }
  db.prepare("INSERT INTO methodologies (created_at, version, source, content, status, notes, priority, replaced_by) VALUES (?,?,?,?,?,?,?,'')")
    .run(new Date().toISOString(), version, source, content, status, notes ?? "", priority ?? 1);
}

/** 优先级重排:更好的提前,其余顺延兜底(全逻辑,不删行) */
export function reorderMethodology(db: DatabaseSync, orderedVersions: string[]): void {
  const stmt = db.prepare("UPDATE methodologies SET priority = ?, status = CASE WHEN ? = 1 THEN 'active' ELSE status END WHERE version = ?");
  orderedVersions.forEach((v, i) => stmt.run(i + 1, i + 1, v));
}

/* ---- 成功优先选择器(跑站前必查;失败只留记录,永不作为候选) ---- */

/** 站点成功方法论(菜谱):按方法论优先级从先到后,取该站最新成功链(含全部步骤锚/图引用)。
 *  未命中 → 走通用方法论新分析;命中 → 按菜谱复用(路径/坐标/图),不重复分析 */
export interface Recipe {
  chain: Record<string, unknown>;
  steps: Array<Record<string, unknown>>;
  methodology: { version: string; priority: number } | null;
}
export function findRecipe(db: DatabaseSync, site: string): Recipe | null {
  const row = db.prepare(`SELECT c.* FROM chains c
    LEFT JOIN methodologies m ON m.version = c.methodology_version
    WHERE c.site = ? AND c.status = 'success'
    ORDER BY COALESCE(m.priority, 100) ASC, c.id DESC LIMIT 1`).get(site) as Record<string, unknown> | undefined;
  if (!row) return null;
  const steps = db.prepare("SELECT * FROM steps WHERE chain_id = ? ORDER BY seq").all(row.id as number) as Array<Record<string, unknown>>;
  const m = db.prepare("SELECT version, priority FROM methodologies WHERE version = ?")
    .get(String(row.methodology_version ?? "")) as { version: string; priority: number } | undefined;
  return { chain: row, steps, methodology: m ?? null };
}

/** 图匹配复用:当前截图的 visual_key 命中该站成功链的历史图 → 直接返回旧坐标/比率锚,跳过模型定位 */
export function findStepByVisualKey(db: DatabaseSync, site: string, visualKey: string): Record<string, unknown> | null {
  return (db.prepare(`SELECT s.* FROM steps s
    JOIN chains c ON c.id = s.chain_id AND c.site = ? AND c.status = 'success'
    JOIN images i ON i.id = s.image_before AND i.visual_key = ?
    ORDER BY c.id DESC, s.seq DESC LIMIT 1`).get(site, visualKey) as Record<string, unknown> | undefined) ?? null;
}

/* ---- 标签制图库(每站每标签一张正本)+ 换算经验(visual_key→正本,字节不同的不入库只记经验) ---- */

/** 从步骤上下文推断页面标签(结果导向:步骤目的定义图的角色) */
export function inferTag(texts: string[]): string {
  const t = texts.join(" ").toLowerCase();
  if (/popup|dialog|overlay|浮层|弹窗|同意|cookie|consent|captcha|验证/.test(t)) return "popup";
  if (/detail|詳細|商品详情/.test(t)) return "detail";
  if (/result|検索結果|商品一覧|list|结果列表|搜索结果/.test(t)) return "list";
  if (/still-loading|blank|正在载入|loading/.test(t)) return "loading";
  if (/top page|homepage|首页|home|initial/.test(t)) return "home";
  return "intermediate";
}

export function setImageTag(db: DatabaseSync, id: string, tag: string): void {
  db.prepare("UPDATE images SET tag = ? WHERE id = ?").run(tag, id);
}

/** 记录/复用换算经验:(site, visual_key) → 正本;命中即换算,不重复分析 */
export function findConversion(db: DatabaseSync, site: string, visualKey: string): { canonical_id: string; tag: string; hits: number } | null {
  const r = db.prepare("SELECT canonical_id, tag, hits FROM image_conversions WHERE site = ? AND visual_key = ?")
    .get(site, visualKey) as { canonical_id: string; tag: string; hits: number } | undefined;
  return r ?? null;
}

export function addConversion(db: DatabaseSync, e: { site: string; visualKey: string; tag: string; fromHash: string; canonicalId: string; note?: string }): void {
  db.prepare(`INSERT INTO image_conversions (site, visual_key, tag, from_hash, canonical_id, note, hits, created_at)
    VALUES (?,?,?,?,?,?,0,?)
    ON CONFLICT(site, visual_key) DO UPDATE SET hits = hits + 1`)
    .run(e.site, e.visualKey, e.tag, e.fromHash, e.canonicalId, e.note ?? "", new Date().toISOString());
}

/** 新访问正本与历史正本对比 → 记录优先参考点(锚) */
export function addTagReference(db: DatabaseSync, e: { site: string; tag: string; newCanonicalId: string; refCanonicalId: string; anchors: string }): void {
  db.prepare("INSERT INTO tag_references (site, tag, new_canonical_id, ref_canonical_id, anchors, created_at) VALUES (?,?,?,?,?,?)")
    .run(e.site, e.tag, e.newCanonicalId, e.refCanonicalId, e.anchors, new Date().toISOString());
}

export interface TagAnchor { seq: number; elementDesc: string; ratioX: number; ratioY: number; instruction: string; imageId: string }

/** 该站该标签的优先参考锚(最新成功链上带坐标的步骤,按序去重)——坐标校验式提问的数据源 */
export function findAnchorsForTag(db: DatabaseSync, site: string, tag: string): TagAnchor[] {
  const rows = db.prepare(`SELECT s.seq, s.element_desc, s.ratio_x, s.ratio_y, s.instruction, s.image_before AS image_id
    FROM steps s JOIN chains c ON c.id = s.chain_id AND c.site = ? AND c.status = 'success'
    JOIN images i ON i.id = s.image_before AND i.tag = ?
    WHERE s.center_x > 0 ORDER BY c.id DESC, s.seq ASC`).all(site, tag) as Array<Record<string, unknown>>;
  const seen = new Set<string>();
  return rows.map(r => ({
    seq: Number(r.seq), elementDesc: String(r.element_desc ?? ""), ratioX: Number(r.ratio_x ?? 0), ratioY: Number(r.ratio_y ?? 0),
    instruction: String(r.instruction ?? ""), imageId: String(r.image_id ?? ""),
  })).filter(a => {
    if (!(a.ratioX > 0 && a.ratioY > 0)) return false;
    const k = `${a.elementDesc}|${a.ratioX.toFixed(3)}|${a.ratioY.toFixed(3)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 坐标校验式提问生成(省 token 的定位方式):拿换算后的坐标问"是不是 XX",代替开放式 grounding */
export function buildAnchorQuestions(db: DatabaseSync, site: string, tag: string, viewport: { w: number; h: number }): Array<{ question: string; elementDesc: string; px: number; py: number; ratioX: number; ratioY: number }> {
  return findAnchorsForTag(db, site, tag).map(a => {
    const px = Math.round(a.ratioX * viewport.w);
    const py = Math.round(a.ratioY * viewport.h);
    return {
      question: `Is "${a.elementDesc}" located at approximately (${px}, ${py}) on the current screen? Answer yes, or give the corrected center coordinates if it moved.`,
      elementDesc: a.elementDesc, px, py, ratioX: a.ratioX, ratioY: a.ratioY,
    };
  });
}

export { DB_PATH };
