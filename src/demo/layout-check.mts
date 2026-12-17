/** 车机壳自适应诊断:多视口尺寸下找出溢出/被裁元素 */
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DEMO_DIR = join(ROOT, "demo");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".png": "image/png", ".js": "text/javascript", ".css": "text/css" };
const PORT = 8790;

async function main(): Promise<void> {
  const server = createServer((req, res) => {
    const file = (req.url || "/").split("?")[0] === "/" ? "index.html" : (req.url || "/").replace(/^\/+/, "");
    const p = join(DEMO_DIR, file);
    if (existsSync(p)) { res.writeHead(200, { "content-type": MIME[extname(p)] || "application/octet-stream" }); res.end(readFileSync(p)); }
    else res.writeHead(404).end();
  }).listen(PORT);

  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  for (const vp of [{ width: 1920, height: 720 }, { width: 1366, height: 768 }, { width: 1280, height: 800 }, { width: 1024, height: 700 }]) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(800);
    /* 启动 U4 场景后测实况(浏览器窗口 on、目标站载入) */
    await page.evaluate(() => (window as unknown as { ui: { launch: (u: number, t: string, f: string) => void } }).ui.launch(4, "https://jdomart.jp/", "mall.html"));
    await page.waitForTimeout(1200);
    const report = await page.evaluate(() => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const doc = document.documentElement;
      const offenders: string[] = [];
      document.querySelectorAll<HTMLElement>("*").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        if (r.right > vw + 2 || r.bottom > vh + 2 || r.left < -2 || r.top < -2) {
          const id = el.id ? "#" + el.id : "";
          const cls = el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : "";
          offenders.push(`${el.tagName.toLowerCase()}${id}${cls} → r=${Math.round(r.right)}/b=${Math.round(r.bottom)} (vw=${vw}/vh=${vh})`);
        }
      });
      return { vw, vh, scrollW: doc.scrollWidth, scrollH: doc.scrollHeight, offenders: offenders.slice(0, 12) };
    });
    console.log(`\n===== ${vp.width}x${vp.height} ===== scroll=${report.scrollW}x${report.scrollH}`);
    report.offenders.forEach((o) => console.log("  溢出:", o));
    if (report.offenders.length === 0) console.log("  无溢出");
    await ctx.close();
  }
  await browser.close();
  server.close();
}

main().catch((e) => { console.error("诊断异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
