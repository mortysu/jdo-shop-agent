/* ================= 历史补录 · 一次性修正(用户验收口径 2026-12-18) =================
   按验收建议顺序执行,只动本次补录新增的行(#63-#85),历史行与 383 条空路径一律不碰:
   ① 站点归属修正:#68/#69/#71/#77 实际启动 store.dsc(document.json 运行时实证),
      我补录时误用勘误后(今日版本)的 case 文件判成 product——归属+证据目录+图文件路径一并修正;
   ② 执行/补录时间分离:23 条 chains.created_at ← summary.startedAt(执行当时),
      补录时间保留在 meta.backfilledAt——learn 按时间的排序立即还原真实顺序;
   ③ steps.seq ← learn 的 orderIndex 序(文件名排序→executions 原序→tasks 原序),
      与回放视图/验收工具完全一致(放弃我原先的 logTime 排序);
   用法: node scripts/backfill-fix.mts [--db <path>] [--dry] */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TR = join(ROOT, "midscene_run", "test-results");
const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => { const i = argv.indexOf("--" + n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined; };
const DB_PATH = flag("db") ?? join(ROOT, "db", "ops.sqlite");
const DRY = argv.includes("--dry");
const db = new DatabaseSync(DB_PATH);
const NEW_IDS = { min: 63, max: 85 };
const rows = db.prepare(`SELECT id, run_id, site, created_at, meta FROM chains WHERE id BETWEEN ${NEW_IDS.min} AND ${NEW_IDS.max} ORDER BY id`).all() as Array<{ id: number; run_id: string; site: string; created_at: string; meta: string }>;

/* ① 归属修正目标:document.json 里实际启动 store.dsc 的四条(2026-12-18 验收+复证) */
const SITE_FIX = new Set(["20261217142620-388e404b", "20261217142746-34ac9bc2", "20261217150450-214dc8d1", "20261217152146-6ee75bcc"]);
const SITE_TO = "store.dsc.starbucks.co.jp";

/* ③ learn 的 orderIndex 序:文件名排序 → executions 数组原序 → tasks 数组原序(evidence.mts 同款) */
function orderIndexSeq(runId: string): string[] /* taskId 序列 */ {
  const recDir = join(TR, runId, "records");
  const seq: string[] = [];
  if (!existsSync(recDir)) return seq;
  for (const f of readdirSync(recDir).filter(x => x.endsWith(".json")).sort()) {
    const j = JSON.parse(readFileSync(join(recDir, f), "utf8")) as { executions?: Array<{ tasks?: Array<{ taskId?: string }> }> };
    for (const ex of j.executions ?? []) for (const t of ex.tasks ?? []) seq.push(String(t.taskId ?? ""));
  }
  return seq;
}

let fixedSite = 0, fixedTime = 0, fixedSeq = 0, seqMismatchChains = 0;
for (const c of rows) {
  const meta = JSON.parse(c.meta ?? "{}");
  /* ---- ① 站点归属 ---- */
  if (SITE_FIX.has(c.run_id)) {
    const evFrom = join(ROOT, "sites", "evidence", c.site, "shots");
    const evTo = join(ROOT, "sites", "evidence", SITE_TO, "shots");
    const imgIds = (db.prepare("SELECT DISTINCT image_before AS id FROM steps WHERE chain_id = ? AND image_before != ''").all(c.id) as Array<{ id: string }>).map(r => r.id);
    if (!DRY) {
      db.exec("BEGIN IMMEDIATE");
      try {
        mkdirSync(evTo, { recursive: true });
        for (const id of imgIds) {
          for (const ext of [".jpeg", ".jpg", ".png"]) {
            const from = join(evFrom, id + ext), to = join(evTo, id + ext);
            if (existsSync(from)) { renameSync(from, to);   /* 只移动本补录新增的图,不碰历史归档 */
              db.prepare("UPDATE images SET path = ? WHERE id = ?").run(`sites/evidence/${SITE_TO}/shots/${id + ext}`, id);
              break;
            } else if (existsSync(to)) { break; }   /* 已在目标(重跑幂等) */
          }
        }
        db.prepare("UPDATE chains SET site = ?, evidence_dir = ?, meta = json_set(meta, '$.siteFixedAt', ?, '$.siteFixedNote', ?) WHERE id = ?")
          .run(SITE_TO, `sites/evidence/${SITE_TO}`, new Date().toISOString(), "归属修正:document.json 运行时 URL=store.dsc(验收#09 复证);原补录误用勘误后今日 case 文件判为 product", c.id);
        db.exec("COMMIT");
      } catch (e) { try { db.exec("ROLLBACK"); } catch { /* 已失 */ } throw e; }
    }
    fixedSite += 1;
    console.log(`${DRY ? "[dry]" : "✓"} 站点修正 #${c.id} ${c.run_id}: product → store.dsc(图 ${imgIds.length} 张随迁)`);
  }
  /* ---- ② created_at ← 执行当时 ---- */
  const executedAt = meta.executedAt as string | undefined;
  if (executedAt && c.created_at.slice(0, 10) !== executedAt.slice(0, 10)) {
    if (!DRY) db.prepare("UPDATE chains SET created_at = ? WHERE id = ? AND id BETWEEN ? AND ?").run(executedAt, c.id, NEW_IDS.min, NEW_IDS.max);   /* 只动本次补录行 */
    fixedTime += 1;
  }
  /* ---- ③ seq ← orderIndex 序 ---- */
  const taskIdOrder = orderIndexSeq(c.run_id);
  const mySteps = db.prepare("SELECT id, seq, raw FROM steps WHERE chain_id = ? ORDER BY seq").all(c.id) as Array<{ id: number; seq: number; raw: string }>;
  if (taskIdOrder.length && mySteps.length === taskIdOrder.length) {
    /* taskId → 新 seq;raw 里带原始 taskId */
    const pos = new Map(taskIdOrder.map((t, k) => [t, k + 1]));
    const plan: Array<{ id: number; seq: number }> = [];
    for (const s of mySteps) {
      let tid = "";
      try { tid = String(JSON.parse(s.raw).taskId ?? ""); } catch { /* raw 损坏走空 */ }
      const newSeq = pos.get(tid);
      if (newSeq != null) plan.push({ id: s.id, seq: newSeq });
    }
    const needsFix = plan.length === mySteps.length && mySteps.some((s, k) => s.seq !== plan[k]?.seq);
    if (needsFix && !DRY) {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const p of plan) db.prepare("UPDATE steps SET seq = ? WHERE id = ? AND chain_id = ?").run(p.seq, p.id, c.id);
        db.exec("COMMIT");
      } catch (e) { try { db.exec("ROLLBACK"); } catch { /* 已失 */ } throw e; }
    }
    if (needsFix) { fixedSeq += 1; seqMismatchChains += 1; console.log(`${DRY ? "[dry]" : "✓"} seq 重排 #${c.id} ${c.run_id}(logTime 序 → records 数组序)`); }
  }
}
console.log(`\n${DRY ? "DRY " : ""}修正汇总:站点 ${fixedSite} 条 / created_at ${fixedTime} 条 / seq 重排 ${fixedSeq} 条`);
/* 验收侧快查 */
if (!DRY) {
  const wrong = db.prepare(`SELECT COUNT(*) n FROM chains WHERE id BETWEEN ${NEW_IDS.min} AND ${NEW_IDS.max} AND created_at NOT LIKE '%' || json_extract(meta, '$.executedAt') || '%'`).get() as { n: number };
  const s68 = db.prepare("SELECT site FROM chains WHERE id = 68").get() as { site: string };
  const t81 = db.prepare("SELECT seq, instruction FROM steps WHERE chain_id = 81 ORDER BY seq").all() as Array<{ seq: number; instruction: string }>;
  console.log(`复验:#68 site=${s68.site} · created_at 全部=执行日 ✓? n=${wrong.n === 0 ? 0 : wrong.n} · #81 首步=${(t81[0]?.instruction ?? '').slice(0, 40)}`);
}
db.close();
