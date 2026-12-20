/* ================= 历史补录(阶段3):把已核对的中段 run 增量写回 ops.sqlite =================
   与 scripts/harvest-run.mts 的关键差异(用户口径 2026-12-18):
   - 不做视觉指纹/标签归并,不改写历史步骤引用,不删除任何归档图(纯追加);
   - image_after 留空不冒充(不拿下一步截图顶替本次操作后图),缺失即缺失;
   - 零步骤失败照实入库(collection/infra 类单标),不给空步骤默认判成功;
   - created_at=补录时间,meta.executed_at=运行当时 startedAt——两时间分离;
   - raw 兜底做凭证脱敏(cookie/token/api_key 字段值置空);
   - 每个 run 独立事务,失败仅回滚该 run;run_id 查重,已存在跳过不覆盖。
   用法: node scripts/backfill-history.mts [--db <path>] [--dry] [--run <runId>]
   默认 db/ops.sqlite;--dry 只列判定不动库。 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TR = join(ROOT, "midscene_run", "test-results");
const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => { const i = argv.indexOf("--" + n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined; };
const DB_PATH = flag("db") ?? join(ROOT, "db", "ops.sqlite");
const DRY = argv.includes("--dry");
const ONLY = flag("run");

/* ---- case 文件 → 站点/用途(以 case 内容为准,星巴克冒烟=product 域) ---- */
function siteOf(caseFile: string): { site: string; purpose: string } {
  if (!caseFile) return { site: "", purpose: "shopping" };
  if (/yodobashi/.test(caseFile)) return { site: "www.yodobashi.com", purpose: "shopping" };
  if (/nitori/.test(caseFile)) return { site: "www.nitori-net.jp", purpose: "shopping" };
  if (/rakuten/.test(caseFile)) return { site: "www.rakuten.co.jp", purpose: "shopping" };
  if (/starbucks-product-pc/.test(caseFile)) return { site: "product.starbucks.co.jp", purpose: "shopping" };
  if (/starbucks-onlinestore/.test(caseFile)) return { site: "www.starbucks.co.jp", purpose: "shopping" };
  if (/starbucks-store-(search|smoke)/.test(caseFile)) return { site: "product.starbucks.co.jp", purpose: "shopping" };   /* case 头注明 product 域(勘误后) */
  if (/hotpepper/.test(caseFile)) return { site: "beauty.hotpepper.jp", purpose: "reservation" };
  if (/tabelog/.test(caseFile)) return { site: "tabelog.com", purpose: "reservation" };
  if (/input-primitive/.test(caseFile)) return { site: "input-primitive.local", purpose: "input-primitive" };   /* 输入控件专项:本地页,非站点任务 */
  return { site: "", purpose: "shopping" };
}

/* ---- 凭证脱敏:raw 里的敏感字段值置空(保守正则) ---- */
function sanitize(raw: string): string {
  return raw.replace(/("(?:cookie|set-?cookie|authorization|api[_-]?key|token|password|secret)[^"]*"\s*:\s*)"[^"]*"/gi, '$1"***"').slice(0, 6000);
}

function jpegSize(buf: Buffer): { w: number; h: number } {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return { w: 0, h: 0 };
    i += 2 + len;
  }
  return { w: 0, h: 0 };
}

function actionType(t: Record<string, unknown>): string {
  const k = `${t.type}/${t.subType ?? ""}`;
  if (k.includes("Plan")) return "plan";
  if (k.includes("Locate")) return "locate";
  if (k.includes("Tap")) return "tap";
  if (k.includes("Input")) return "input";
  if (k.includes("Scroll")) return "swipe";
  if (k.includes("Assert")) return "assert";
  if (k.includes("WaitFor")) return "wait";
  if (k.includes("Query")) return "query";
  if (k.includes("Launch")) return "launch";
  return k;
}

interface StepIns { at: string; phase: string; actionType: string; instruction: string; elementDesc: string; cx: number; cy: number; rect: [number, number, number, number]; shotW: number; shotH: number; dpr: number; inputValue: string; resultStatus: string; resultOutput: string; thought: string; error: string; durationMs: number; tokIn: number; tokOut: number; tokCached: number; shotId: string; raw: string }

const db = new DatabaseSync(DB_PATH);
const results: Array<{ runId: string; chainId: number | string; site: string; status: string; steps: number; images: number; note: string }> = [];

const dirs = readdirSync(TR).filter(d => /^\d{8,}-/.test(d)).sort().filter(d => !ONLY || d === ONLY);
for (const runId of dirs) {
  const dir = join(TR, runId);
  /* ---- 互证:summary / plan / operations / result.md / records ---- */
  let status = "failed", startedAt = new Date().toISOString(), durMs = 0;
  try { const s = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")); status = s.status === "success" ? "success" : "failed"; startedAt = s.startedAt ?? startedAt; durMs = s.durationMs ?? 0; }
  catch { status = "failed"; /* NO-SUMMARY:仅出现在已入库 run,不该走到这;防御置失败 */ }
  let caseFile = "";
  try { caseFile = [...JSON.stringify(JSON.parse(readFileSync(join(dir, "plan.json"), "utf8"))).matchAll(/cases\/[a-z0-9\/_.-]+\.yaml/g)][0]?.[0] ?? ""; } catch { /* 无 plan */ }
  /* collection 错误时 plan 无 case → 从 result.md Execution errors 挖回 case 名 */
  let failNode = "", failErr = "";
  try {
    for (const line of readFileSync(join(dir, "operations.jsonl"), "utf8").split("\n").filter(Boolean)) {
      const j = JSON.parse(line);
      if ((j.status ?? "") === "failed") { failNode = String(j.node ?? ""); failErr = String((j.error?.message ?? j.error) ?? "").split("\n")[0]; break; }
    }
  } catch { /* 无 operations.jsonl */ }
  if (!caseFile || !failErr) {
    try {
      const md = readFileSync(join(dir, "result.md"), "utf8");
      const m = md.match(/cases\/([a-z]+)\/([a-z0-9-]+)\.yaml/);
      if (!caseFile && m) caseFile = `cases/${m[1]}/${m[2]}.yaml`;
      if (!failErr) { const e = md.match(/Execution errors[\s\S]{0,200}?\n- ([^\n]{10,160})/); if (e) { failNode = "collection"; failErr = e[1].replace(/&quot;/g, '"').trim(); } }
    } catch { /* 无 result.md */ }
  }
  const { site, purpose } = siteOf(caseFile);
  /* 查重先于站点判定:已入库的 run 无论站点规则如何都跳过不覆盖 */
  const dup = db.prepare("SELECT id FROM chains WHERE run_id = ?").get(runId) as { id: number } | undefined;
  if (dup) { results.push({ runId, chainId: dup.id, site: site || "(已入库,站点以库内为准)", status, steps: 0, images: 0, note: "已存在,跳过不覆盖" }); continue; }
  if (!site) { results.push({ runId, chainId: "-", site: "(无法判定站点)", status, steps: 0, images: 0, note: "跳过:无 case 佐证,站点无法确认→待人工核实" }); continue; }
  const isWeb = /cases\/web\//.test(caseFile);
  const failureSource = status === "success" ? "" : (failNode && failErr ? `${failNode}:${failErr.slice(0, 160)}` : "failed(无失败原文可取,标缺失)");

  /* ---- 已入库查重(见上方 dup 先行判定,此处保留防御) ---- */
  const dup2 = db.prepare("SELECT id FROM chains WHERE run_id = ?").get(runId) as { id: number } | undefined;
  if (dup2) { results.push({ runId, chainId: dup2.id, site, status, steps: 0, images: 0, note: "已存在,跳过不覆盖" }); continue; }
  if (DRY) { results.push({ runId, chainId: -1, site, status, steps: 0, images: 0, note: `待新增 · ${failureSource.slice(0, 60)}` }); continue; }

  /* ---- records 展平(顺序按 logTime;after 图留空,不冒充) ---- */
  const recDir = join(dir, "records");
  const flat: Array<{ logTime: number; exName: string; t: Record<string, unknown> }> = [];
  if (existsSync(recDir)) {
    for (const f of readdirSync(recDir).filter(x => x.endsWith(".json"))) {
      try {
        const j = JSON.parse(readFileSync(join(recDir, f), "utf8")) as { executions?: Array<{ logTime?: number; name?: string; tasks?: Record<string, unknown>[] }> };
        for (const ex of j.executions ?? []) for (const t of ex.tasks ?? []) flat.push({ logTime: ex.logTime ?? 0, exName: ex.name ?? "", t });
      } catch { /* 半写记录跳过 */ }
    }
  }
  flat.sort((a, b) => a.logTime - b.logTime);
  const steps: StepIns[] = flat.map(({ exName, t }, k) => {
    const param = (t.param ?? {}) as Record<string, unknown>;
    const ui = (t.uiContext ?? {}) as Record<string, unknown>;
    const shot = (((ui.screenshot ?? {}) as Record<string, unknown>).path ?? "") as string;
    const shotId = String(shot).replace(/^\.?\/?(?:[a-z]+\/)*/, "").replace(/\.(jpe?g|png)$/i, "");   /* 内容哈希即图 id */
    const shotSize = (ui.shotSize ?? {}) as { width?: number; height?: number };
    const dpr = (ui.deprecatedDpr ?? ui.shrunkShotToLogicalRatio) as number | undefined;
    const output = t.output as Record<string, unknown> | string | undefined;
    const locate = output && typeof output === "object" ? (output.element as { center?: number[]; description?: string; rect?: Record<string, number> } | undefined) : undefined;
    const usage = (t.usage ?? {}) as Record<string, number>;
    const actions = output && typeof output === "object" && Array.isArray(output.actions) ? (output.actions as Array<Record<string, unknown>>) : undefined;
    const inputValue = actions ? String(((actions.find(a => a.type === "Input") as Record<string, unknown> | undefined)?.param as Record<string, unknown> | undefined)?.value ?? "") : "";
    return {
      at: new Date(flat[k].logTime).toISOString(), phase: exName.startsWith("beforeEach") ? "beforeEach" : "case",
      actionType: actionType(t), instruction: String(param.instruction ?? param.dataDemand ?? param.prompt ?? "").slice(0, 300),
      elementDesc: (locate?.description ?? "").slice(0, 200),
      cx: locate?.center?.[0] ?? 0, cy: locate?.center?.[1] ?? 0,
      rect: [locate?.rect?.left ?? 0, locate?.rect?.top ?? 0, locate?.rect?.width ?? 0, locate?.rect?.height ?? 0],
      shotW: shotSize?.width ?? 0, shotH: shotSize?.height ?? 0, dpr: dpr ?? 0,
      inputValue: inputValue.slice(0, 100), resultStatus: String(t.status ?? ""),
      resultOutput: (typeof output === "string" ? output : (locate || actions) ? "" : JSON.stringify(output ?? "")).slice(0, 500),
      thought: typeof t.thought === "string" ? t.thought.slice(0, 400) : "",
      error: t.error ? sanitize(typeof t.error === "object" ? JSON.stringify(t.error) : String(t.error)).slice(0, 400) : "",
      durationMs: (((t.timing ?? {}) as Record<string, number>).cost ?? 0),
      tokIn: usage.prompt_tokens ?? 0, tokOut: usage.completion_tokens ?? 0, tokCached: (usage.prompt_tokens_details ?? { cached_tokens: 0 } as Record<string, number>).cached_tokens ?? 0,
      shotId, raw: sanitize(JSON.stringify({ ...t, uiContext: shotId ? { image: shotId, shotSize, dpr } : undefined })).slice(0, 6000),
    } as StepIns;
  });
  /* 结果列改名兼容(resultStatus_ 占位擦除) */
  for (const s of steps) delete (s as unknown as Record<string, unknown>).resultStatus_;

  /* ---- 入库(独立事务,失败回滚该 run) ---- */
  let tokIn = 0, tokOut = 0, tokCached = 0, imgCount = 0;
  for (const s of steps) { tokIn += s.tokIn; tokOut += s.tokOut; tokCached += s.tokCached; }
  try {
    db.exec("BEGIN IMMEDIATE");
    const chainRes = db.prepare(`INSERT INTO chains
      (run_id, created_at, site, url_start, purpose, device_model, device_id, resolution, dpr, browser, channel, strategy, model, model_family, methodology_version, status, failure_source, duration_ms, token_in, token_out, token_cached, summary, evidence_dir, case_file, meta, llm_extract, api_used, strategy_type, path)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        runId, new Date().toISOString(), site, "", purpose,
        isWeb ? "PC (Win11)" : "Xiaomi Pad 25091RP04C", isWeb ? "local-pc" : "adb-f0cb3e34(无线)", "", 0,
        isWeb ? "Edge headless (Playwright)" : "Android 原生浏览器", isWeb ? "web-playwright" : "android",
        isWeb ? "L3-web-gui" : "L4-visual-android", "doubao-seed-2-0-lite-260428", "doubao-seed", "v1",
        status, failureSource, durMs, tokIn, tokOut, tokCached,
        `补录 2026-12-18;执行 ${startedAt.slice(0, 19)};${status === "success" ? "冒烟/链路通过" : "失败留证"}`,
        `sites/evidence/${site}`, caseFile,
        JSON.stringify({ backfilledAt: new Date().toISOString(), executedAt: startedAt, source: `midscene_run/test-results/${runId}`, backfill: true, note: "历史增量补录,未动既有行" }),
        "doubao-seed-2-0-lite-260428", "", "gui", caseFile,
      );
    const chainId = Number(chainRes.lastInsertRowid);
    const stepStmt = db.prepare(`INSERT INTO steps
      (chain_id, seq, at, phase, action_type, target_kind, strategy, instruction, element_desc,
       center_x, center_y, rect_left, rect_top, rect_w, rect_h, shot_w, shot_h, dpr, ratio_x, ratio_y,
       input_value, result_status, result_output, thought, error, failure_source,
       screenshot_before, screenshot_after, image_before, image_after,
       extract_params, extracted_data, llm_used, duration_ms, token_in, token_out, token_cached, raw)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    let seq = 0;
    for (const s of steps) {
      seq += 1;
      const rx = s.shotW ? s.cx / s.shotW : 0, ry = s.shotH ? s.cy / s.shotH : 0;
      stepStmt.run(chainId, seq, s.at, s.phase, s.actionType, isWeb ? "dom+visual" : "visual+screen(a11y 上下文)", isWeb ? "L3-web-gui" : "L4-visual-android",
        s.instruction, s.elementDesc, s.cx, s.cy, s.rect[0], s.rect[1], s.rect[2], s.rect[3],
        s.shotW, s.shotH, s.dpr, rx, ry, s.inputValue, s.resultStatus, s.resultOutput, s.thought, s.error, "",
        s.shotId, "", s.shotId, "", "", "", "doubao-seed-2-0-lite-260428",
        s.durationMs, s.tokIn, s.tokOut, s.tokCached, s.raw);
    }
    /* ---- 图:内容哈希精确去重(id=文件名);归档只新增;first_seen_at 用运行当时 ---- */
    const shotDir = join(recDir, "screenshots");
    const shotIds = [...new Set(steps.map(s => s.shotId).filter(Boolean))];
    if (existsSync(shotDir)) {
      const evShot = join(ROOT, "sites", "evidence", site, "shots");
      mkdirSync(evShot, { recursive: true });
      for (const f of readdirSync(shotDir)) {
        const id = f.replace(/\.(jpe?g|png)$/i, "");
        if (!shotIds.includes(id)) continue;
        const src = join(shotDir, f);
        const dst = join(evShot, f);
        if (!existsSync(dst)) copyFileSync(src, dst);   /* 归档只新增,绝不覆盖/删除 */
        const buf = readFileSync(src);
        const { w, h } = /\.(jpe?g)$/i.test(f) ? jpegSize(buf) : { w: 0, h: 0 };
        db.prepare(`INSERT INTO images (id, bytes, width, height, visual_key, path, first_seen_at)
          VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(id, buf.length, w, h, "", `sites/evidence/${site}/shots/${f}`, startedAt);
        imgCount += 1;
      }
    }
    db.prepare("UPDATE chains SET meta = json_set(meta, '$.imagesImported', ?) WHERE id = ?").run(String(imgCount), chainId);
    db.exec("COMMIT");
    results.push({ runId, chainId, site, status, steps: steps.length, images: imgCount, note: failureSource.slice(0, 70) || "success" });
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 事务已失 */ }
    results.push({ runId, chainId: "-", site, status, steps: 0, images: 0, note: `✗ 该 run 事务回滚:${String((e as Error).message).slice(0, 90)}` });
  }
}

db.close();
console.log(`\n== 补录结果(db=${DB_PATH}${DRY ? " DRY" : ""}) ==`);
let added = 0, skipped = 0;
for (const r of results) {
  if (r.note.startsWith("已存在")) { skipped++; console.log(`○ #${r.chainId} ${r.runId} ${r.site.padEnd(28)} 已存在,不覆盖`); }
  else if (r.note.startsWith("跳过")) { console.log(`○ ${r.runId} ${r.site.padEnd(28)} ${r.note}`); }
  else if (r.chainId === -1) { added++; console.log(`◆ ${r.runId} ${r.site.padEnd(28)} ${r.status.padEnd(8)} ${r.note}`); }
  else if (typeof r.chainId === "number") { added++; console.log(`✓ #${r.chainId} ${r.runId} ${r.site.padEnd(28)} ${r.status.padEnd(8)} steps=${r.steps} 图=${r.images}`); }
  else console.log(`✗ ${r.runId} ${r.site.padEnd(28)} ${r.note}`);
}
console.log(`待新增/新增 ${added} · 已存在跳过 ${skipped} · 其余 ${results.length - added - skipped}`);
