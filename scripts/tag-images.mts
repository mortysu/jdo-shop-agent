/* ================= 存量图库标签化迁移(每站每标签一张正本,其余记换算经验) =================
   规则(用户口径):一个网站就一个主页、一种列表、一种详情——结构不变,内容变只记换算经验;
   每站每标签只留一张正本(被引最多者),其余:dupe_of=标签正本、步骤重指、转换算经验表。
   用法: node scripts/tag-images.mts */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addConversion, inferTag, openDb, setImageTag } from "../src/ops-db/store.mts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const db = openDb();

interface Img { id: string; path: string; ref_count: number; visual_key: string; site: string; tag: string }

/* 1) 给每张正本打标签:由引用它的步骤上下文(指令+动作类型)推断,取最强信号 */
for (const img of db.prepare("SELECT id, path FROM images WHERE (dupe_of='' OR dupe_of IS NULL) AND path != ''").all() as Array<{ id: string; path: string }>) {
  const m = /evidence\/([^/]+)\/shots\//.exec(img.path);
  if (!m) continue;
  const steps = db.prepare("SELECT instruction, action_type FROM steps WHERE image_before = ? OR image_after = ?").all(img.id, img.id) as Array<{ instruction: string; action_type: string }>;
  const tag = inferTag(steps.flatMap(s => [s.instruction ?? "", s.action_type ?? ""]));
  setImageTag(db, img.id, tag);
}

/* 2) 每站每标签只留一张正本(被引最多),其余归并 + 转换算经验 */
const repoint = db.prepare(`UPDATE steps SET
  image_before = CASE WHEN image_before = ? THEN ? ELSE image_before END,
  image_after = CASE WHEN image_after = ? THEN ? ELSE image_after END,
  screenshot_before = CASE WHEN screenshot_before = ? THEN ? ELSE screenshot_before END,
  screenshot_after = CASE WHEN screenshot_after = ? THEN ? ELSE screenshot_after END`);
const markDupe = db.prepare("UPDATE images SET dupe_of = ?, path = '' WHERE id = ?");

const imgs = (db.prepare(`SELECT i.id, i.path, i.ref_count, i.visual_key, i.tag,
  REPLACE(SUBSTR(i.path, INSTR(i.path, 'evidence/') + 9), '/shots/' || i.id || '.jpeg', '') AS site
  FROM images i WHERE (i.dupe_of='' OR i.dupe_of IS NULL) AND i.path != ''`).all()) as Img[];
const bySiteTag = new Map<string, Img[]>();
for (const img of imgs) bySiteTag.set(`${img.site}|${img.tag}`, (bySiteTag.get(`${img.site}|${img.tag}`) ?? []).concat(img));

let merged = 0;
for (const [k, group] of bySiteTag) {
  if (group.length < 2) continue;
  const [canonical, ...dupes] = [...group].sort((a, b) => b.ref_count - a.ref_count);
  for (const d of dupes) {
    repoint.run(d.id, canonical.id, d.id, canonical.id, d.id, canonical.id, d.id, canonical.id);
    markDupe.run(canonical.id, d.id);
    if (d.visual_key) addConversion(db, { site: d.site, visualKey: d.visual_key, tag: d.tag, fromHash: d.id, canonicalId: canonical.id, note: `同标签(${d.tag})新内容,结构一致` });
    const f = join(ROOT, d.path);
    if (existsSync(f)) { rmSync(f); merged += 1; }
  }
}

/* 3) 已归并的 87 张(字节级去重残留)也补进换算经验表 */
for (const d of db.prepare("SELECT id, visual_key, dupe_of, tag FROM images WHERE dupe_of != '' AND visual_key != ''").all() as Array<{ id: string; visual_key: string; dupe_of: string; tag: string }>) {
  const canonical = db.prepare("SELECT path FROM images WHERE id = ?").get(d.dupe_of) as { path: string } | undefined;
  const mm = canonical ? /evidence\/([^/]+)\/shots\//.exec(canonical.path) : null;
  if (mm) addConversion(db, { site: mm[1], visualKey: d.visual_key, tag: d.tag, fromHash: d.id, canonicalId: d.dupe_of, note: "视觉同图归并(字节不同)" });
}

/* 4) 重算正本引用计数 + 报告 */
db.exec(`UPDATE images SET ref_count = (
  SELECT COUNT(*) FROM steps s WHERE s.image_before = images.id OR s.image_after = images.id
)`);
const report = db.prepare(`SELECT REPLACE(SUBSTR(path, INSTR(path,'evidence/')+9), '/shots/'||id||'.jpeg','') site, tag, COUNT(*) n
  FROM images WHERE (dupe_of='' OR dupe_of IS NULL) AND path != '' GROUP BY site, tag ORDER BY site, tag`).all();
console.log(`✓ 标签化迁移:归并 ${merged} 张;每站每标签一张正本:`);
for (const r of report) console.log(`  ${r.site} · ${r.tag}`);
console.log(`换算经验条目:`, (db.prepare("SELECT COUNT(*) n FROM image_conversions").get() as { n: number }).n);
db.close();
