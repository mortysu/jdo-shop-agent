/**
 * 导出 learn 后台的静态快照，供部署到纯静态托管（如 sheelawang.me/learn/）。
 *
 * 做法是「以服务端为准」：在本机临时启动只读服务，用与浏览器完全相同的 HTTP 接口把三类 JSON
 * （矩阵 / 站点详情 / 运行详情）和它们引用的图片逐一抓下来落盘。快照里的数据与接口输出逐字节一致，
 * 不另写一套导出逻辑，避免快照和真实服务出现口径差异。
 *
 * 用法（在 learn/ 目录下）：
 *   node scripts/export-snapshot.mts [输出目录]
 * 不传输出目录时默认写到 learn/.snapshot-out/。
 *
 * 参数：无。读取 createConfig() 的默认配置（活库路径、证据目录、端口 0 随机）。
 * 返回：进程退出码 0 成功；任一文件抓取失败即非 0 退出，并打印失败清单。
 * 异常：服务启动失败、活库不可读时由 createSources / startServer 抛出，本脚本不吞错。
 *
 * 注意：快照是「公开」的——活库里的运行记录、设备型号、失败原因都会随快照对外可见。导出前请确认可公开。
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";

interface MatrixResponseLite {
  rows: Array<{ site: string }>;
}

interface SiteResponseLite {
  runs: Array<{ chainId: number; stepsCount: number }>;
}

const learnRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
const outRoot = process.argv[2] ? process.argv[2] : join(learnRoot, ".snapshot-out");
const sources = ["sqlite", "demo"] as const;

/** 把站点名转成安全的目录/文件名：只保留字母数字、点、横线、下划线，其余字符转义为 %XX。 */
function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, (ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

/**
 * 把 JSON 里的绝对图片路径 /api/images/X 改成相对路径 api/images/X。
 * 图片是通过 <img src> 直接加载的，不走 fetch，垫片拦不到；部署在子路径下绝对路径会 404。
 * 相对路径按当前页面 URL 解析，页面在 /learn/?view=... 下，api/images/X 正好落在 /learn/api/images/X。
 * 注意 base64url 令牌里不会出现 "/"，所以这个替换不会误伤令牌内容。
 */
function relativizeImages(text: string): string {
  return text.replaceAll("/api/images/", "api/images/");
}

/** 抓取一个 URL 并返回 Buffer；非 2xx 直接抛错（快照不允许静默缺文件）。 */
async function fetchBytes(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main(): Promise<void> {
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
      // 矩阵：只抓「无筛选」全量；筛选在浏览器端由垫片按同一规则过滤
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
          // 零步骤运行没有可回放内容，前端会直接显示「该运行没有步骤记录」，不请求接口，无需导出
          if (run.stepsCount === 0) continue;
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

  // 垫片与静态资源：垫片注入到快照版 index.html；前端产物与样式原样复制。
  // index.html 要做两处改动：① /styles.css 与 /assets/main.js 改成相对路径（部署在子路径下绝对路径会 404）；
  // ② 在 main.js 之前插入垫片，让它先于业务代码重写 fetch。原模板保留为 index.html.template 供比对。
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
