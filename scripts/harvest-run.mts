/* ================= 链路证据收割(midscene run → 云端库 + evidence 档案) =================
   用法: node scripts/harvest-run.mts <runId> <site> [--purpose ..] [--status ..] [--failure-source ..]
        [--llm-extract ..](DOM 爬虫所用 LLM) [--api ..](API 通道记录:站点+api+参数) [--note ..] 等
   铁则:chains 只新增(同 run 已存在直接跳过,不删不覆盖);图入 images 表(id=内容哈希,
   steps.image_before/after 强关联);截图按内容哈希去重,visual_key(aHash)归并仅分辨率差异的图。
   失败案例同样入库(status=failed + failure_source),供后续模型学习/再尝试。 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { addConversion, addTagReference, bumpImageRefs, findAnchorsForTag, findConversion, imageIdsWithoutVisualKey, inferTag, insertChain, insertSteps, openDb, setImageTag, setVisualKey, upsertImage, type ChainRow, type StepRow } from "../src/ops-db/store.mts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

/* ---- 参数 ---- */
const argv = process.argv.slice(2);
const [runId, site] = argv.filter(a => !a.startsWith("--"));
const flag = (name: string): string | undefined => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
};
if (!runId || !site) { console.error("用法: node scripts/harvest-run.mts <runId> <site> [--purpose|--status|--failure-source|--llm-extract|--api|--browser|--device|--case|--note] ..."); process.exit(1); }

const runDir = join(ROOT, "midscene_run", "test-results", runId);
if (!existsSync(runDir)) { console.error(`run 不存在: ${runDir}`); process.exit(1); }
const outDir = join(ROOT, "sites", "evidence", site);
const shotDir = join(outDir, "shots");
mkdirSync(shotDir, { recursive: true });

interface Flat { logTime: number; seq: number; ex: { name?: string }; t: Record<string, unknown> }
const flat: Flat[] = [];
let seq = 0;
const recordsDir = join(runDir, "records");
for (const f of existsSync(recordsDir) ? readdirSync(recordsDir).filter(x => x.endsWith(".json")) : []) {
  const j = JSON.parse(readFileSync(join(recordsDir, f), "utf8")) as { deviceType?: string; executions?: Array<{ logTime?: number; name?: string; tasks?: Record<string, unknown>[] }> };
  for (const ex of j.executions || []) {
    for (const t of ex.tasks || []) { seq += 1; flat.push({ logTime: ex.logTime ?? 0, seq, ex, t }); }
  }
}
flat.sort((a, b) => a.logTime - b.logTime);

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

const stepRows: StepRow[] = flat.map(({ logTime, seq: s, ex, t }) => {
  const param = (t.param || {}) as Record<string, unknown>;
  const ui = (t.uiContext || {}) as Record<string, unknown>;
  const shot = ((ui.screenshot || {}) as Record<string, unknown>).path as string | undefined;
  const shotName = shot ? basename(shot) : "";
  const id = shotName.replace(/\.jpe?g$/i, "");   /* 内容哈希 = 图 id(steps 与 images 强关联) */
  const shotSize = (ui.shotSize || {}) as { width?: number; height?: number };
  const dpr = (ui.deprecatedDpr ?? ui.shrunkShotToLogicalRatio) as number | undefined;
  const output = t.output as Record<string, unknown> | string | undefined;
  const locate = output && typeof output === "object"
    ? ((output.element ?? (Array.isArray(output.actions) && output.actions[0] ? ((output.actions[0] as Record<string, unknown>).param as Record<string, unknown>)?.locate : undefined)) as { center?: number[]; description?: string; rect?: Record<string, number> } | undefined)
    : undefined;
  const usage = (t.usage || {}) as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  const actions = output && typeof output === "object" && Array.isArray(output.actions) ? output.actions : undefined;
  const inputValue = Array.isArray(actions)
    ? String(((actions.find(a => (a as Record<string, unknown>).type === "Input") as Record<string, unknown> | undefined)?.param as Record<string, unknown> | undefined)?.value ?? "")
    : "";
  const rawCompact = JSON.stringify({ ...t, uiContext: id ? { image: id, shotSize, dpr } : undefined });
  return {
    seq: s, at: new Date(logTime).toISOString(),
    phase: (ex.name || "").startsWith("beforeEach") ? "beforeEach" : "case",
    actionType: actionType(t), targetKind: "visual+screen(a11y 上下文)", strategy: flag("strategy") ?? "L4-visual-android",
    instruction: String(param.instruction || param.dataDemand || param.prompt || (ex.name || "")).slice(0, 300),
    elementDesc: (locate?.description || "").slice(0, 200),
    centerX: locate?.center?.[0], centerY: locate?.center?.[1],
    rectLeft: locate?.rect?.left, rectTop: locate?.rect?.top, rectW: locate?.rect?.width, rectH: locate?.rect?.height,
    shotW: shotSize?.width, shotH: shotSize?.height, dpr,
    inputValue: inputValue.slice(0, 100),
    resultStatus: String(t.status || ""),
    resultOutput: (typeof output === "string" ? output : (locate || actions) ? "" : JSON.stringify(output || "")).slice(0, 500),
    thought: typeof t.thought === "string" ? t.thought.slice(0, 400) : "",
    error: t.error ? JSON.stringify(t.error).slice(0, 400) : "",
    screenshotBefore: id, screenshotAfter: "",
    imageBefore: id, imageAfter: "",
    llmUsed: (flag("llm-extract") ?? process.env.MIDSCENE_MODEL_NAME ?? "doubao-seed-2-0-lite-260428"),
    durationMs: ((t.timing || {}) as Record<string, number>).cost ?? 0,
    tokenIn: usage.prompt_tokens ?? 0, tokenOut: usage.completion_tokens ?? 0, tokenCached: usage.prompt_tokens_details?.cached_tokens ?? 0,
    raw: rawCompact.slice(0, 6000),
  };
});
for (let i = 0; i < stepRows.length - 1; i++) {
  stepRows[i].screenshotAfter = stepRows[i + 1].screenshotBefore ?? "";
  stepRows[i].imageAfter = stepRows[i + 1].imageBefore ?? "";
}
/* 截图拷档(内容哈希命名,天然去重) */
for (const { t } of flat) {
  const ui = (t.uiContext || {}) as Record<string, unknown>;
  const shot = ((ui.screenshot || {}) as Record<string, unknown>).path as string | undefined;
  if (shot) copyFileSync(join(recordsDir, shot), join(shotDir, basename(shot)));
}

/* ---- 云端库 ---- */
const tokenIn = stepRows.reduce((a, s) => a + (s.tokenIn ?? 0), 0);
const tokenOut = stepRows.reduce((a, s) => a + (s.tokenOut ?? 0), 0);
const tokenCached = stepRows.reduce((a, s) => a + (s.tokenCached ?? 0), 0);
const shot0 = stepRows.find(s => s.shotW && s.shotH);
const purposeDefault = /hotpepper|reserve/.test(site) ? "reservation" : "shopping";
const chain: ChainRow = {
  runId, site, urlStart: flag("url"),
  purpose: flag("purpose") ?? purposeDefault,
  deviceModel: flag("device") ?? "Xiaomi Pad 25091RP04C",
  deviceId: flag("device-id") ?? "adb-f0cb3e34(无线)",
  resolution: shot0 ? `${shot0.shotW}x${shot0.shotH}(截图空间)` : "",
  dpr: shot0?.dpr,
  browser: flag("browser") ?? "Android 原生浏览器 com.android.browser",
  channel: flag("channel") ?? "android",
  strategy: flag("strategy") ?? "L4-visual-android",
  model: process.env.MIDSCENE_MODEL_NAME ?? "doubao-seed-2-0-lite-260428",
  modelFamily: process.env.MIDSCENE_MODEL_FAMILY ?? "doubao-seed",
  methodologyVersion: flag("methodology") ?? "v1",
  status: flag("status") ?? (stepRows.some(s => s.resultStatus === "failed") ? "failed" : "success"),
  failureSource: flag("failure-source"),
  durationMs: Number(flag("duration-ms") ?? 0),
  tokenIn, tokenOut, tokenCached,
  summary: flag("note") ?? "", evidenceDir: `sites/evidence/${site}`, caseFile: flag("case") ?? "",
  meta: JSON.stringify({ harvestAt: new Date().toISOString(), steps: stepRows.length }),
  llmExtract: flag("llm-extract") ?? process.env.MIDSCENE_MODEL_NAME ?? "doubao-seed-2-0-lite-260428",
  apiUsed: flag("api") ?? "",
  strategyType: flag("strategy-type") ?? "gui",
  path: flag("path") ?? (flag("url") ?? ""),
};
const db = openDb();
const { id: chainId, existed } = insertChain(db, chain);
if (existed) {
  console.log(`↷ chains 只新增:run ${runId} 已在库(#${chainId}),跳过不覆盖`);
  db.close();
  process.exit(0);
}
insertSteps(db, chainId, stepRows);

/* ---- 图入库(尺寸从 JPEG 头解析)+ 视觉指纹(aHash,PS 批量) ---- */
function jpegSize(buf: Buffer): { w: number; h: number } {
  let i = 2;   /* 跳过 FFD8 */
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return { w: 0, h: 0 };
    i += 2 + len;
  }
  return { w: 0, h: 0 };
}
const ids = [...new Set(stepRows.map(s => s.imageBefore).concat(stepRows.map(s => s.imageAfter)).filter(Boolean))] as string[];
for (const id of ids) {
  const p = join(shotDir, `${id}.jpeg`);
  if (!existsSync(p)) continue;
  const buf = readFileSync(p);
  const { w, h } = jpegSize(buf);
  upsertImage(db, { id, bytes: buf.length, width: w, height: h, path: `sites/evidence/${site}/shots/${id}.jpeg` });
}
/* 指纹批算(先算新图指纹,再归并;PS 失败则留空,内容哈希仍精确去重) */
const need = imageIdsWithoutVisualKey(db, 512).filter(r => existsSync(join(ROOT, r.path.replace(/\//g, "\\"))));
if (need.length) {
  try {
    const listFile = join(ROOT, "db", "phash-list.txt");
    writeFileSync(listFile, need.map(r => join(ROOT, r.path)).join("\n"));
    const out = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts", "img-phash.ps1"), "-ListFile", listFile], { encoding: "utf8", timeout: 120000 });
    for (const line of out.split(/\r?\n/)) {
      const [p, k] = line.split("\t");
      if (p && k && k !== "ERR") setVisualKey(db, basename(p).replace(/\.jpe?g$/i, ""), k);
    }
  } catch { /* 指纹非关键路径,失败不阻塞 */ }
}
/* 筛选式入库(对比分析,一致不入库只记换算经验;新结构才存):换算经验 → 指纹 → 标签三级对比。
   标签由引用步骤的上下文推断(结果导向:步骤目的定义图的角色);每站每标签只留一张正本 */
const repointStmt = db.prepare(`UPDATE steps SET
  image_before = CASE WHEN image_before = ? THEN ? ELSE image_before END,
  image_after = CASE WHEN image_after = ? THEN ? ELSE image_after END,
  screenshot_before = CASE WHEN screenshot_before = ? THEN ? ELSE screenshot_before END,
  screenshot_after = CASE WHEN screenshot_after = ? THEN ? ELSE screenshot_after END`);
const markDupeStmt = db.prepare("UPDATE images SET dupe_of = ?, path = '' WHERE id = ?");
const idTag = new Map<string, string>();
for (const s of stepRows) {
  for (const id of [s.imageBefore, s.imageAfter]) {
    if (id && !idTag.has(id)) idTag.set(id, inferTag([s.instruction ?? "", s.actionType ?? ""]));
  }
}
let converted = 0; let storedNew = 0;
const runTagCanonical = new Map<string, string>();   /* 本次访问每标签已存的正本(同访问同标签→归并到它) */
for (const id of ids) {
  const row = db.prepare("SELECT visual_key FROM images WHERE id = ?").get(id) as { visual_key: string } | undefined;
  const tag = idTag.get(id) ?? "intermediate";
  let canonicalId: string | null = null; let note = "";
  const conv = row?.visual_key ? findConversion(db, site, row.visual_key) : null;
  if (conv) { canonicalId = conv.canonical_id; note = "换算经验命中"; }
  if (!canonicalId && row?.visual_key) {
    const byKey = db.prepare(`SELECT id FROM images WHERE visual_key = ? AND id != ?
      AND (dupe_of = '' OR dupe_of IS NULL) AND path LIKE ? ORDER BY ref_count DESC LIMIT 1`)
      .get(row.visual_key, id, `%evidence/${site}/shots/%`) as { id: string } | undefined;
    if (byKey) { canonicalId = byKey.id; note = "视觉同图(指纹一致)"; }
  }
  if (!canonicalId && runTagCanonical.has(tag)) { canonicalId = runTagCanonical.get(tag)!; note = "同访问同标签(本 visit 已存一张)"; }
  if (canonicalId) {
    repointStmt.run(id, canonicalId, id, canonicalId, id, canonicalId, id, canonicalId);
    markDupeStmt.run(canonicalId, id);
    if (row?.visual_key) addConversion(db, { site, visualKey: row.visual_key, tag, fromHash: id, canonicalId, note });
    const f = join(shotDir, `${id}.jpeg`);
    if (existsSync(f)) rmSync(f);
    converted += 1;
  } else {
    /* 新访问/新标签:入库为本 visit 该标签正本;若历史已有同标签正本 → 对比记录优先参考点 */
    db.prepare("UPDATE images SET chain_id = ? WHERE id = ?").run(chainId, id);
    setImageTag(db, id, tag);
    const prev = db.prepare(`SELECT id FROM images WHERE tag = ? AND id != ? AND (dupe_of = '' OR dupe_of IS NULL)
      AND path LIKE ? ORDER BY ref_count DESC LIMIT 1`)
      .get(tag, id, `%evidence/${site}/shots/%`) as { id: string } | undefined;
    if (prev) {
      const anchors = findAnchorsForTag(db, site, tag);
      addTagReference(db, { site, tag, newCanonicalId: id, refCanonicalId: prev.id, anchors: JSON.stringify(anchors) });
    }
    runTagCanonical.set(tag, id);
    storedNew += 1;
  }
}
/* 引用计数按重指后的实际步骤引用算 */
const finalIds = (db.prepare("SELECT image_before AS a, image_after AS b FROM steps WHERE chain_id = ?").all(chainId) as Array<{ a: string; b: string }>).flatMap(r => [r.a, r.b]).filter(Boolean);
bumpImageRefs(db, finalIds);
if (converted || storedNew) console.log(`  图筛选:${storedNew} 张新结构入库,${converted} 张转换算经验(未存文件)`);
db.close();

/* ---- 人读档案 ---- */
writeFileSync(join(outDir, `${runId}.json`), JSON.stringify({ runId, site, chain, steps: stepRows }, null, 2));
writeFileSync(join(outDir, `${runId}.md`), [
  `# ${site} · run ${runId}`, "",
  `收割 ${new Date().toISOString()} · 状态 ${chain.status}${chain.failureSource ? " · 失败源:" + chain.failureSource : ""} · 步骤 ${stepRows.length} 条 · token in/out/cached: ${tokenIn}/${tokenOut}/${tokenCached}`, "",
  `云端库:db/ops.sqlite(chains#${chainId},run_id=${runId}) · 浏览器 ${chain.browser} · 策略 ${chain.strategy} · LLM ${chain.llmExtract}`, "",
  "| # | 时间 | 类型 | 指令/步骤 | 状态 | 耗时 | 坐标/动作 | 图(前→后) |",
  "|---|---|---|---|---|---|---|---|",
  ...stepRows.map(s => {
    const geo = [s.centerX ? `(${s.centerX},${s.centerY}) ${s.elementDesc}` : "",
      s.inputValue ? `输入:"${s.inputValue}"` : ""].filter(Boolean).join(" · ");
    const extra = [s.thought ? `思考:${s.thought.slice(0, 100)}` : "", s.error ? `错误:${s.error.slice(0, 120)}` : ""].filter(Boolean).join(" | ");
    return `| ${s.seq} | ${s.at?.slice(11, 19)} | ${s.actionType} | ${(s.instruction || "").replace(/\|/g, "/").slice(0, 80)} | ${s.resultStatus} | ${s.durationMs}ms | ${(geo + (extra ? " || " + extra : "")).replace(/\|/g, "/").slice(0, 280) || "—"} | ${s.imageBefore ? s.imageBefore.slice(0, 8) : "—"}→${s.imageAfter ? s.imageAfter.slice(0, 8) : "—"} |`;
  }),
  "",
  `视口:${chain.resolution || "?"} · dpr ${chain.dpr ?? "?"}(坐标为**截图设备像素空间**,steps.ratio_x/y 已预计算;steps.image_before/after 与 images.id 强关联)`,
].join("\n"));
console.log(`✓ 已入云端库并归档 ${site} / ${runId}:chains#${chainId},steps ${stepRows.length} 行,图 ${ids.length} 张(images 表)`);
