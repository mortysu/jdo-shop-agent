/* ================= 习得→锚定:成功链的坐标步骤按比例锁入 sites/anchors/ =================
   用法: node scripts/lock-anchors.mts <runId> <site> <page> [--chain N]
   从云端库取该 run 成功链 steps 的 tap/input 坐标(截图空间),ratio = px / shot尺寸,
   以 element_desc 为键锁定(带廉价校验 regex 与首析环境留证);跨机复用 px = ratio × 当前分辨率。
   铁则同 src/anchors/store.mts:miss≥2 判失效回退模型重析。 */
import { fileURLToPath } from "node:url";
import { openDb } from "../src/ops-db/store.mts";
import { lock, saveAnchors, type AnchorPage, type Basis } from "../src/anchors/store.mts";

const argv = process.argv.slice(2).filter(a => !a.startsWith("--"));
const chainFlag = process.argv.find(a => a.startsWith("--chain"));
const [runId, site, page] = argv;
if (!runId || !site || !page) { console.error("用法: node scripts/lock-anchors.mts <runId> <site> <page>"); process.exit(1); }

const db = openDb();
const chain = (db.prepare(`SELECT id, status FROM chains WHERE run_id = ?`).get(runId)) as { id: number; status: string } | undefined;
if (!chain) { console.error(`run 不在库:${runId}`); process.exit(1); }
if (chain.status !== "success") { console.error(`只锁定成功链(当前 ${chain.status});失败链只留记录`); process.exit(1); }

const steps = db.prepare(`SELECT seq, action_type, element_desc, center_x, center_y, shot_w, shot_h, instruction
  FROM steps WHERE chain_id = ? AND element_desc != '' AND center_x > 0 AND shot_w > 0 ORDER BY seq`).all(chain.id) as Array<{
  seq: number; action_type: string; element_desc: string; center_x: number; center_y: number; shot_w: number; shot_h: number; instruction: string;
}>;

/* kind 判定:带坐标的行是 Locate(定位描述),执行类型看它后面第一条动作行 */
const allSteps = db.prepare(`SELECT seq, action_type FROM steps WHERE chain_id = ? ORDER BY seq`).all(chain.id) as Array<{ seq: number; action_type: string }>;
function kindAfter(seq: number): "tap" | "input" | "swipe" {
  const after = allSteps.filter(s => s.seq > seq).map(s => s.action_type).join(",");
  const next = (after.split(",").find(a => a !== "plan" && a !== "") ?? "tap").toLowerCase();
  if (next.includes("input")) return "input";
  if (next.includes("scroll")) return "swipe";
  return "tap";
}

/* 键名:元素描述压缩成稳定 slug(同站同页同元素跨 run 同键) */
function keyOf(desc: string, seq: number): string {
  const d = desc.toLowerCase().replace(/[^a-z0-9ぁ-んァ-ヶ一-龠]+/g, "_").replace(/^_+|_+$/g, "");
  return (d ? d.slice(0, 40) : `step_${seq}`);
}

const anchors: AnchorPage = { site, page, anchors: {} };
const basis: Basis = "screen";
let n = 0;
for (const s of steps) {
  const key = keyOf(s.element_desc || s.instruction, s.seq);
  if (anchors.anchors[key]) continue;   /* 同页同元素只锁一次(首个带坐标步为准) */
  lock(anchors, key, {
    kind: kindAfter(s.seq),
    ratio: { x: s.center_x / s.shot_w, y: s.center_y / s.shot_h },
    basis,
    verify: (() => {
      /* 廉价校验优先日文 token(页面实际语言),英文描述词仅兜底 */
      const toks = (s.element_desc || s.instruction).replace(/[()'"?|]/g, "").split(/[\s,。.]+/).filter(Boolean);
      const cjk = toks.filter(t => /[ぁ-んァ-ヶ一-龠]/.test(t)).slice(0, 3);
      const use = cjk.length ? cjk : toks.filter(t => t.length >= 5).slice(0, 3);
      return { a11yTextRegex: use.join("|") || undefined };
    })(),
    recordedOn: { w: s.shot_w, h: s.shot_h, note: `首析链 run=${runId} chains#${chain.id} step${s.seq}` },
  });
  n++;
}
saveAnchors(anchors);
console.log(`✓ 锁定 ${n} 锚 → sites/anchors/${site}.json(页面 ${page},首析 ${steps[0]?.shot_w}x${steps[0]?.shot_h})`);
for (const [k, v] of Object.entries(anchors.anchors)) console.log(`   ${k}  ratio=(${v.ratio.x.toFixed(4)}, ${v.ratio.y.toFixed(4)})  ${v.kind}`);
db.close();
