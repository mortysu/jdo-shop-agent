/* ================= 视觉同图合并(同站+同 visual_key 归并,排除时间维度的近重复) =================
   口径:重复的图没意义——同站同视觉指纹的图,保留被引最多的正本;冗余图:
   - images 行保留,标 dupe_of=正本(库只增不删的记录口径);
   - steps 的 image_before/after 与 screenshot_before/after 重指正本(raw 里留原始 id,可回溯);
   - 冗余文件从 shots/ 删除(视觉同图,正本即证据)。
   用法: node scripts/consolidate-images.mts */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/ops-db/store.mts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const db = openDb();

/* 同站+同 visual_key 分组(path 含 sites/evidence/<site>/shots/) */
interface ImgFull { id: string; path: string; ref_count: number; visual_key: string }
const all = db.prepare("SELECT id, path, ref_count, visual_key FROM images WHERE visual_key != '' AND (dupe_of = '' OR dupe_of IS NULL)").all() as ImgFull[];
const bySiteKey = new Map<string, ImgFull[]>();
for (const img of all) {
  const m = /evidence\/([^/]+)\/shots\//.exec(img.path);
  if (!m) continue;
  const k = `${m[1]}|${img.visual_key}`;
  bySiteKey.set(k, (bySiteKey.get(k) ?? []).concat(img));
}

/* 归并:正本=组内被引最多;其余标 dupe_of、步骤重指、删冗余文件 */
const repoint = db.prepare(`UPDATE steps SET
  image_before = CASE WHEN image_before = ? THEN ? ELSE image_before END,
  image_after = CASE WHEN image_after = ? THEN ? ELSE image_after END,
  screenshot_before = CASE WHEN screenshot_before = ? THEN ? ELSE screenshot_before END,
  screenshot_after = CASE WHEN screenshot_after = ? THEN ? ELSE screenshot_after END`);
const markDupe = db.prepare("UPDATE images SET dupe_of = ?, path = '' WHERE id = ?");
let merged = 0;
for (const [, imgs] of bySiteKey) {
  if (imgs.length < 2) continue;
  const sorted = [...imgs].sort((a, b) => b.ref_count - a.ref_count);
  const [canonical, ...dupes] = sorted;
  for (const d of dupes) {
    repoint.run(d.id, canonical.id, d.id, canonical.id, d.id, canonical.id, d.id, canonical.id);
    markDupe.run(canonical.id, d.id);
    if (existsSync(join(ROOT, d.path))) { rmSync(join(ROOT, d.path)); merged += 1; }
  }
}

/* 重算正本引用计数 */
db.exec(`UPDATE images SET ref_count = (
  SELECT COUNT(*) FROM steps s WHERE s.image_before = images.id OR s.image_after = images.id
)`);
const stat = db.prepare(`SELECT COUNT(*) total,
  SUM(CASE WHEN dupe_of != '' AND dupe_of IS NOT NULL THEN 1 ELSE 0 END) merged,
  SUM(CASE WHEN dupe_of = '' OR dupe_of IS NULL THEN 1 ELSE 0 END) kept FROM images`).get() as { total: number; merged: number; kept: number };
console.log(`✓ 视觉合并完成:删冗余文件 ${merged} 张(行保留标 dupe_of);图 ${stat.total} 张 = 正本 ${stat.kept} + 归并 ${stat.merged}`);
db.close();
