import { jpegSize } from "./record-utils.mts";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { bumpImageRefs, insertMethodology, openDb, setVisualKey, upsertImage } from "../src/ops-db/store.mts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");



const db = openDb();
const evidenceRoot = join(ROOT, "sites", "evidence");

let imgCount = 0;
for (const site of readdirSync(evidenceRoot)) {
  const shotDir = join(evidenceRoot, site, "shots");
  if (!existsSync(shotDir)) continue;
  for (const f of readdirSync(shotDir).filter(x => /\.jpe?g$/i.test(x))) {
    const id = f.replace(/\.jpe?g$/i, "");
    const p = join(shotDir, f);
    const buf = readFileSync(p);
    const { w, h } = jpegSize(buf);
    upsertImage(db, { id, bytes: buf.length, width: w, height: h, path: `sites/evidence/${site}/shots/${f}` });
    imgCount += 1;
  }
}

db.exec("UPDATE steps SET image_before = screenshot_before, image_after = screenshot_after WHERE image_before = '' OR image_before IS NULL");
const refRows = db.prepare("SELECT image_before AS a, image_after AS b FROM steps").all() as Array<{ a: string; b: string }>;
bumpImageRefs(db, refRows.flatMap(r => [r.a, r.b]).filter(Boolean));
const linked = db.prepare("SELECT COUNT(*) n FROM steps WHERE image_before != '' AND image_before IS NOT NULL").get() as { n: number };

db.exec("UPDATE chains SET llm_extract = model WHERE llm_extract = '' OR llm_extract IS NULL");

const need = db.prepare("SELECT id, path FROM images WHERE visual_key = '' OR visual_key IS NULL").all() as Array<{ id: string; path: string }>;
let keyed = 0;
if (need.length) {
  try {
    const listFile = join(ROOT, "db", "phash-list.txt");
    writeFileSync(listFile, need.map(r => join(ROOT, r.path)).join("\n"));
    const out = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts", "img-phash.ps1"), "-ListFile", listFile], { encoding: "utf8", timeout: 300000 });
    for (const line of out.split(/\r?\n/)) {
      const [p, k] = line.split("\t");
      if (p && k && k !== "ERR") { setVisualKey(db, p.replace(/\\/g, "/").split("/").pop()!.replace(/\.jpe?g$/i, ""), k); keyed += 1; }
    }
  } catch (e) { console.error("指纹批算跳过:", (e as Error).message); }
}

insertMethodology(db, "v1", "practice:2026-12-17(Opensky 吸收+实测校准)", readFileSync(join(ROOT, "sites", "strategies.md"), "utf8"), "active", "当前生效;升级走 v2+,旧版降 fallback 不删除", 1);

const dupGroups = db.prepare("SELECT visual_key, COUNT(*) n, COUNT(DISTINCT id) imgs FROM images WHERE visual_key != '' GROUP BY visual_key HAVING imgs > 1").all();
console.log(`✓ 回填完成:images ${imgCount} 行,指纹 ${keyed}/${need.length},steps 图关联 ${linked.n} 行`);
console.log(dupGroups.length ? `视觉同图组(仅分辨率差异):${JSON.stringify(dupGroups)}` : "无视觉同图组(无仅分辨率差异的重复图)");
db.close();
