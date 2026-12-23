import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";

interface MatrixResponseLite {
  rows: Array<{ site: string }>;
}

interface SiteResponseLite {
  runs: Array<{ chainId: string; stepsCount: number }>;
}

const learnRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
const cliArgs = process.argv.slice(2);
const replaceFlag = cliArgs.includes("--replace");
const positionalArgs = cliArgs.filter((item) => !item.startsWith("--"));
const outRoot = resolve(positionalArgs[0] ? positionalArgs[0] : join(learnRoot, ".snapshot-out"));
const MANIFEST_NAME = "snapshot-manifest.json";
const sources = ["sqlite", "demo"] as const;

function isSameOrInside(candidate: string, dir: string): boolean {
  const rel = relative(dir, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function assertSafeOutDir(dir: string): void {
  const learnRootResolved = resolve(learnRoot);
  const projectRootResolved = resolve(learnRoot, "..");
  if (isSameOrInside(learnRootResolved, dir) || isSameOrInside(projectRootResolved, dir) || dirname(dir) === dir) {
    throw new Error(`拒绝导出：输出目录不能是项目目录、其上级或磁盘根：${dir}`);
  }
  if (!existsSync(dir)) return;
  if (!statSync(dir).isDirectory()) throw new Error(`拒绝导出：输出路径已存在且不是目录：${dir}`);
  const entries = readdirSync(dir);
  if (entries.length === 0) return;
  if (!replaceFlag) {
    throw new Error(
      `拒绝导出：输出目录非空（${entries.length} 项）：${dir}\n默认不会清空已有目录。确认要覆盖此前导出的快照请加 --replace；其他目录请换空目录或手动处理。`,
    );
  }
  if (!existsSync(join(dir, MANIFEST_NAME))) {
    throw new Error(
      `拒绝导出：输出目录非空且不是此前导出的快照（缺少 ${MANIFEST_NAME}）：${dir}\n为避免误删已有资料，即使传了 --replace 也不清空非快照目录。`,
    );
  }
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, (ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

function relativizeImages(text: string): string {
  return text.replaceAll("/api/images/", "api/images/");
}

async function fetchBytes(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main(): Promise<void> {
  assertSafeOutDir(outRoot);
  const config = createConfig({ port: 0 });
  const bundle = createSources(config);
  const app = await startServer({ config, ...bundle, port: 0, quiet: true });
  const summary: Record<string, number> = {};
  const failures: string[] = [];
  try {
    if (existsSync(outRoot)) rmSync(outRoot, { recursive: true, force: true });
    mkdirSync(outRoot, { recursive: true });

    const imageTokens = new Set<string>();
    for (const source of sources) {
      const sourceDir = join(outRoot, "api", "matrix");
      mkdirSync(sourceDir, { recursive: true });
      const matrixUrl = `${app.url}/api/matrix?source=${source}`;
      const matrixBytes = await fetchBytes(matrixUrl);
      writeFileSync(join(sourceDir, `${source}.json`), relativizeImages(matrixBytes.toString("utf8")));
      summary[`matrix/${source}`] = matrixBytes.length;
      const matrix = JSON.parse(matrixBytes.toString("utf8")) as MatrixResponseLite;

      const sitesDir = join(outRoot, "api", "sites", source);
      const runsDir = join(outRoot, "api", "runs", source);
      mkdirSync(sitesDir, { recursive: true });
      mkdirSync(runsDir, { recursive: true });
      for (const row of matrix.rows) {
        const siteUrl = `${app.url}/api/sites/${encodeURIComponent(row.site)}?source=${source}`;
        const siteBytes = await fetchBytes(siteUrl);
        writeFileSync(join(sitesDir, `${safeName(row.site)}.json`), relativizeImages(siteBytes.toString("utf8")));
        const site = JSON.parse(siteBytes.toString("utf8")) as SiteResponseLite;
        for (const run of site.runs) {
          const runUrl = `${app.url}/api/runs/${run.chainId}?source=${source}`;
          const runBytes = await fetchBytes(runUrl);
          writeFileSync(join(runsDir, `${run.chainId}.json`), relativizeImages(runBytes.toString("utf8")));
          for (const match of runBytes.toString("utf8").matchAll(/\/api\/images\/([A-Za-z0-9_-]+)/g)) imageTokens.add(match[1]!);
        }
      }
    }

    const imagesDir = join(outRoot, "api", "images");
    mkdirSync(imagesDir, { recursive: true });
    let imageBytes = 0;
    for (const token of imageTokens) {
      try {
        const bytes = await fetchBytes(`${app.url}/api/images/${token}`);
        writeFileSync(join(imagesDir, token), bytes);
        imageBytes += bytes.length;
      } catch (error) {
        failures.push(`image ${token.slice(0, 24)}…: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    summary.images = imageTokens.size;
    summary.imageBytes = imageBytes;
  } finally {
    await app.close();
  }

  const shimSource = join(learnRoot, "scripts", "snapshot-shim.js");
  if (!existsSync(shimSource)) throw new Error(`缺少垫片脚本：${shimSource}`);
  writeFileSync(join(outRoot, "snapshot-shim.js"), readFileSync(shimSource));
  cpSync(join(learnRoot, "public", "assets"), join(outRoot, "assets"), { recursive: true });
  cpSync(join(learnRoot, "web", "styles.css"), join(outRoot, "styles.css"));
  const template = readFileSync(join(learnRoot, "web", "index.html"), "utf8");
  writeFileSync(join(outRoot, "index.html.template"), template);
  const snapshotIndex = template
    .replace('href="/styles.css"', 'href="styles.css"')
    .replace('<script type="module" src="/assets/main.js"></script>', '<script src="snapshot-shim.js"></script>\n    <script type="module" src="assets/main.js"></script>')
    .replace("<title>站点学习后台（只读）</title>", "<title>站点学习后台（只读快照）</title>");
  if (snapshotIndex.includes('src="/assets/main.js"') || snapshotIndex.includes('href="/styles.css"')) {
    throw new Error("index.html 模板结构已变化，绝对路径替换失败；请更新 export-snapshot.mts 的替换规则");
  }
  writeFileSync(join(outRoot, "index.html"), snapshotIndex);

  const manifest = {
    exportedAt: new Date().toISOString(),
    source: "learn/ (只读快照)",
    summary,
    failures,
  };
  writeFileSync(join(outRoot, "snapshot-manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`快照已导出到 ${outRoot}`);
  for (const [key, value] of Object.entries(summary)) {
    console.log(`  ${key}: ${key.toLowerCase().includes("bytes") ? `${(value / 1048576).toFixed(2)} MB` : value}`);
  }
  if (failures.length > 0) {
    console.error(`失败 ${failures.length} 项：`);
    for (const item of failures) console.error(`  - ${item}`);
    process.exitCode = 1;
  }
}

await main();
