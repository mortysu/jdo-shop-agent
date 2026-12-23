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
  const steps = db.prepare("SELECT id, seq, raw FROM steps WHERE chain_id = ? ORDER BY seq").all(c.id) as Array<{ id: number; seq: number; raw: string }>;
  const rawIdx = rawTasks(c.run_id);
  const bySeq = new Map<number, string>();
  let rebuilt = 0;
  for (const s of steps) {
    let tid = "";
    try { tid = String(JSON.parse(s.raw).taskId ?? ""); } catch {   }
    if (tid) { bySeq.set(s.seq, tid); continue; }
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
  if (meta.executedAt) {
    if (!DRY) db.prepare("UPDATE chains SET created_at = ? WHERE id = ? AND id BETWEEN ? AND ?").run(meta.executedAt, c.id, MIN, MAX);
    timeFixed += 1;
  }
  const pos = new Map([...rawIdx.entries()].map(([id, v]) => [id, v.order]));
  const plan: Array<{ rid: number; n: number }> = [];
  for (const s of steps) {
    const tid = bySeq.get(s.seq) ?? "";
    const n = pos.get(tid);
    if (n == null) { plan.length = 0; break; }
    plan.push({ rid: s.id, n });
  }
  if (plan.length === steps.length && plan.some((p, k) => steps[k].seq !== p.n)) {
    if (!DRY) {
      db.exec("BEGIN IMMEDIATE");
      try { for (const p of plan) db.prepare("UPDATE steps SET seq = ? WHERE id = ? AND chain_id = ?").run(p.n, p.rid, c.id); db.exec("COMMIT"); }
      catch (e) { try { db.exec("ROLLBACK"); } catch {   } throw e; }
    }
    seqFixed += 1;
    if (rebuilt) console.log(`${DRY ? "[dry]" : "✓"} #${c.id} ${c.run_id}: raw 重灌 ${rebuilt} + seq 重排`);
    else console.log(`${DRY ? "[dry]" : "✓"} #${c.id} ${c.run_id}: seq 重排`);
  }
}
console.log(`\n${DRY ? "DRY " : ""}第二轮:raw 重灌 ${rawFixed} 行 · created_at 对齐 ${timeFixed} 条 · seq 重排 ${seqFixed} 链 · 仍解析失败 ${parseFailLeft} 行`);
db.close();
