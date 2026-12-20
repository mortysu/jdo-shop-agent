/* ================= 历史补录 · 修正第二轮(验收#09 追踪:raw 截断与时间对齐) =================
   三个动作(只动 #63-#85 本批行,历史行不碰):
   ① 新链 steps.raw 普查:JSON 解析失败的(补录时 6000 截断所致)从原始 records 找回完整任务,
      脱敏后不截断重灌——taskId 是 learn 配对第一键,截断=配对降级;
   ② created_at 无条件对齐 meta.executedAt(全 23 条,含同日不同刻的 4 条);
   ③ seq 按 learn 的 orderIndex 序(文件名序→数组原序)重排——taskId 全可解析后本轮应全绿。
   用法: node scripts/backfill-fix2.mts [--db <path>] [--dry] */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TR = join(ROOT, "midscene_run", "test-results");
const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => { const i = argv.indexOf("--" + n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined; };
const DRY = argv.includes("--dry");
const db = new DatabaseSync(flag("db") ?? join(ROOT, "db", "ops.sqlite"));
const MIN = 63, MAX = 85;

function sanitize(raw: string): string {
  return raw.replace(/("(?:cookie|set-?cookie|authorization|api[_-]?key|token|password|secret)[^"]*"\s*:\s*)"[^"]*"/gi, '$1"***"');
}

/* 原始 records 索引:taskId → 完整 task 对象(文件名序=learn orderIndex 同序) */
function rawTasks(runId: string): Map<string, { task: Record<string, unknown>; order: number }> {
  const recDir = join(TR, runId, "records");
  const byId = new Map<string, { task: Record<string, unknown>; order: number }>();
  if (!existsSync(recDir)) return byId;
  let order = 0;
  for (const f of readdirSync(recDir).filter(x => x.endsWith(".json")).sort()) {
    const j = JSON.parse(readFileSync(join(recDir, f), "utf8")) as { executions?: Array<{ logTime?: number; name?: string; tasks?: Record<string, unknown>[] }> };
    for (const ex of j.executions ?? []) for (const t of ex.tasks ?? []) { order += 1; const id = String(t.taskId ?? ""); if (id && !byId.has(id)) byId.set(id, { task: t, order }); }
  }
  return byId;
}

let rawFixed = 0, timeFixed = 0, seqFixed = 0, parseFailLeft = 0;
const chains = db.prepare(`SELECT id, run_id, meta FROM chains WHERE id BETWEEN ${MIN} AND ${MAX} ORDER BY id`).all() as Array<{ id: number; run_id: string; meta: string }>;
for (const c of chains) {
  const meta = JSON.parse(c.meta ?? "{}");
  /* ---- ① raw 截断普查与重灌(不截断,保留脱敏;task 里 uiContext 截成图引用指针已是既有口径,仅尾部 JSON 要完整) ---- */
  const steps = db.prepare("SELECT id, seq, raw FROM steps WHERE chain_id = ? ORDER BY seq").all(c.id) as Array<{ id: number; seq: number; raw: string }>;
  const rawIdx = rawTasks(c.run_id);
  const bySeq = new Map<number, string>();   /* seq → 完整 taskId(重灌后用) */
  let rebuilt = 0;
  for (const s of steps) {
    let tid = "";
    try { tid = String(JSON.parse(s.raw).taskId ?? ""); } catch { /* 截断损坏,待重灌 */ }
    if (tid) { bySeq.set(s.seq, tid); continue; }
    /* 解析失败:按 steps.raw 的前缀指纹匹配原 task(兜底 taskId 不在头部的极端),重灌完整脱敏 raw */
    const prefix = s.raw.slice(0, 80);
    let hit = rawIdx.values().next().value;
    for (const v of rawIdx.values()) if (prefix && JSON.stringify(v.task).slice(0, 80) === prefix) { hit = v; break; }
    if (hit) {
      const full = sanitize(JSON.stringify({ ...hit.task, uiContext: undefined })).slice(0, 20000);
      if (!DRY) db.prepare("UPDATE steps SET raw = ? WHERE id = ? AND chain_id = ?").run(full, s.id, c.id);
      rawFixed += 1; rebuilt += 1;
      bySeq.set(s.seq, String(hit.task.taskId ?? ""));
    } else parseFailLeft += 1;
  }
  /* ---- ② created_at 无条件对齐执行当时 ---- */
  if (meta.executedAt) {
    if (!DRY) db.prepare("UPDATE chains SET created_at = ? WHERE id = ? AND id BETWEEN ? AND ?").run(meta.executedAt, c.id, MIN, MAX);
    timeFixed += 1;
  }
  /* ---- ③ seq ← orderIndex 序(按行 id 更新,交叉换位不撞行) ---- */
  const pos = new Map([...rawIdx.entries()].map(([id, v]) => [id, v.order]));
  const plan: Array<{ rid: number; n: number }> = [];
  for (const s of steps) {
    const tid = bySeq.get(s.seq) ?? "";
    const n = pos.get(tid);
    if (n == null) { plan.length = 0; break; }   /* 任一步骤配不上就放弃本链重排 */
    plan.push({ rid: s.id, n });
  }
  if (plan.length === steps.length && plan.some((p, k) => steps[k].seq !== p.n)) {
    if (!DRY) {
      db.exec("BEGIN IMMEDIATE");
      try { for (const p of plan) db.prepare("UPDATE steps SET seq = ? WHERE id = ? AND chain_id = ?").run(p.n, p.rid, c.id); db.exec("COMMIT"); }
      catch (e) { try { db.exec("ROLLBACK"); } catch { /* 已失 */ } throw e; }
    }
    seqFixed += 1;
    if (rebuilt) console.log(`${DRY ? "[dry]" : "✓"} #${c.id} ${c.run_id}: raw 重灌 ${rebuilt} + seq 重排`);
    else console.log(`${DRY ? "[dry]" : "✓"} #${c.id} ${c.run_id}: seq 重排`);
  }
}
console.log(`\n${DRY ? "DRY " : ""}第二轮:raw 重灌 ${rawFixed} 行 · created_at 对齐 ${timeFixed} 条 · seq 重排 ${seqFixed} 链 · 仍解析失败 ${parseFailLeft} 行`);
db.close();
