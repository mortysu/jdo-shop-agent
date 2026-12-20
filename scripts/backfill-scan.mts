/* ================= 历史补录 · 阶段1 只读核对扫描 =================
   只读:不改库不写文件,输出候选 run 的 站点/状态/败因/步骤/截图 互证清单。
   用法: node scripts/backfill-scan.mts [--db <ops.sqlite>] [--detail]
   判定:plan.json 的 case 路径 → 站点;summary → 状态/时长;operations.jsonl → 失败原文;
   records/*.json → 任务/token;records/screenshots → 截图数。 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));   /* 交给 path.join 归一化尾分隔符 */
const TR = join(ROOT, "midscene_run", "test-results");
const db = new DatabaseSync(join(ROOT, "db", "ops.sqlite"), { readOnly: true });
const inDb = new Set((db.prepare("SELECT run_id FROM chains").all() as Array<{ run_id: string }>).map(r => r.run_id));
db.close();

/* case 文件 → 站点映射(以 case 内容口径,路径含站名即可判;不能判的标 verify) */
function siteOf(casePath: string): { site: string; how: string } {
  const m = casePath.match(/cases\/([a-z]+)\/([a-z0-9-]+)\.yaml/);
  if (!m) return { site: "", how: "case 路径不认" };
  const [, proj, name] = m;
  if (/input-primitive/.test(name)) return { site: "", how: "输入控件专项(跨站),站点以 records 实际指令为准→待核实" };
  const s = /yodobashi/.test(name) ? "www.yodobashi.com"
    : /nitori/.test(name) ? "www.nitori-net.jp"
    : /amazon/.test(name) ? "www.amazon.co.jp"
    : /qoo10/.test(name) ? "www.qoo10.jp"
    : /rakuten/.test(name) ? "www.rakuten.co.jp"
    : /hotpepper/.test(name) ? "beauty.hotpepper.jp"
    : /tabelog/.test(name) ? "tabelog.com"
    : /starbucks-store-search/.test(name) ? "product.starbucks.co.jp"
    : /starbucks-onlinestore/.test(name) ? "www.starbucks.co.jp"
    : /starbucks/.test(name) ? "store.dsc.starbucks.co.jp(以 case 内容复核)"
    : "";
  return { site: s, how: s ? `case:${name}` : `project:${proj} name:${name} 需人工核` };
}

const detail = process.argv.includes("--detail");
const dirs = readdirSync(TR).filter(d => /^\d{8,}-/.test(d)).sort();
console.log(`库内 run_id ${inDb.size} 个 · 磁盘 run 目录 ${dirs.length} 个\n`);
const rows: Array<Record<string, string | number>> = [];
for (const d of dirs) {
  const dir = join(TR, d);
  let status = "?", startedAt = "", dur = 0;
  try { const s = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")); status = s.status ?? "?"; startedAt = (s.startedAt ?? "").slice(0, 19); dur = s.durationMs ?? 0; } catch { status = "NO-SUMMARY"; }
  /* plan.json → case 文件 */
  let cases: string[] = []; let planErr = "";
  try {
    const p = JSON.parse(readFileSync(join(dir, "plan.json"), "utf8"));
    const doc = Array.isArray(p) ? p : (p.documents ?? p.files ?? []);
    const flat = JSON.stringify(p);
    cases = [...new Set([...flat.matchAll(/cases\/[a-z0-9\/_.-]+\.yaml/g)].map(m => m[0]))];
    if (!cases.length) planErr = "plan 无 case 引用";
  } catch (e) { planErr = "无 plan.json"; }
  /* operations.jsonl → 首个失败原文 */
  let failNode = "", failErr = "";
  try {
    for (const line of readFileSync(join(dir, "operations.jsonl"), "utf8").split("\n").filter(Boolean)) {
      const j = JSON.parse(line);
      if ((j.status ?? "") === "failed") { failNode = String(j.node ?? ""); failErr = String((j.error?.message ?? j.error) ?? "").split("\n")[0].slice(0, 120); break; }
    }
  } catch { /* 无 operations.jsonl */ }
  /* records → 任务数/token */
  let tasks = 0, tokIn = 0, tokOut = 0, firstInstr = "";
  const recDir = join(dir, "records");
  if (existsSync(recDir)) {
    for (const f of readdirSync(recDir).filter(x => x.endsWith(".json"))) {
      try {
        const j = JSON.parse(readFileSync(join(recDir, f), "utf8")) as { executions?: Array<{ logTime?: number; tasks?: Array<Record<string, unknown>> }> };
        for (const ex of j.executions ?? []) for (const t of ex.tasks ?? []) {
          tasks++;
          const u = (t.usage ?? {}) as Record<string, number>;
          tokIn += u.prompt_tokens ?? 0; tokOut += u.completion_tokens ?? 0;
          const param = (t.param ?? {}) as Record<string, unknown>;
          const instr = String(param.instruction ?? param.dataDemand ?? param.prompt ?? "");
          if (!firstInstr && instr) firstInstr = instr.slice(0, 60);
        }
      } catch { /* 记录半写:跳过该文件 */ }
    }
  }
  const shotDir = join(recDir, "screenshots");
  const shots = existsSync(shotDir) ? readdirSync(shotDir).filter(x => /\.(jpe?g|png)$/i.test(x)).length : 0;
  const site = cases.length ? siteOf(cases[0]) : { site: "", how: planErr || "无 case" };
  rows.push({ d, inDb: inDb.has(d) ? "已入库" : "待新增", status, site: site.site, how: site.how, tasks, shots, tokIn, tokOut, dur, startedAt, failNode, failErr, firstInstr, caseFile: cases[0] ?? "" });
}
for (const r of rows) {
  console.log(`${r.inDb === "已入库" ? "·" : "◆"} ${r.d} ${String(r.status).padEnd(11)} ${String(r.site).padEnd(30)} 任务${String(r.tasks).padStart(2)} 图${String(r.shots).padStart(2)} tok ${String(r.tokIn)}+${String(r.tokOut)} ${String(Math.round(Number(r.dur) / 1000))}s`);
  if (detail && r.inDb === "待新增") {
    console.log(`    case:${r.caseFile} | 判据:${r.how} | 首指令:${r.firstInstr}`);
    if (r.failErr) console.log(`    失败:${r.failNode} → ${r.failErr}`);
  }
}
console.log(`\n待新增候选:${rows.filter(r => r.inDb === "待新增").length} · 已入库:${rows.filter(r => r.inDb === "已入库").length}`);
