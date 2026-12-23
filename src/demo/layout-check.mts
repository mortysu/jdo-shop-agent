import { chromium, type Page } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DEMO_DIR = join(ROOT, "demo");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".png": "image/png", ".js": "text/javascript", ".css": "text/css" };
const PORT = 8790;

async function findOffenders(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const offenders: string[] = [];
    document.querySelectorAll<HTMLElement>("*").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      let n: Element | null = el;
      while (n) {
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return;
        n = n.parentElement;
      }
      if (r.right > vw + 2 || r.bottom > vh + 2 || r.left < -2 || r.top < -2) {
        const id = el.id ? "#" + el.id : "";
        const cls = el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : "";
        offenders.push(`${el.tagName.toLowerCase()}${id}${cls} → r=${Math.round(r.right)}/b=${Math.round(r.bottom)} (vw=${vw}/vh=${vh})`);
      }
    });
    return offenders.slice(0, 12);
  });
}

async function shellSummary(page: Page): Promise<string> {
  const rect = await page.evaluate(() => {
    const el = document.querySelector(".view");
    const r = el ? el.getBoundingClientRect() : { width: 0, height: 0 };
    return { w: Math.round(r.width), h: Math.round(r.height), scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight };
  });
  return `view=${rect.w}x${rect.h} scroll=${rect.scrollW}x${rect.scrollH}`;
}

async function main(): Promise<void> {
  const server = createServer((req, res) => {
    const file = (req.url || "/").split("?")[0] === "/" ? "index.html" : (req.url || "/").replace(/^\/+/, "");
    const p = join(DEMO_DIR, file);
    if (existsSync(p)) { res.writeHead(200, { "content-type": MIME[extname(p)] || "application/octet-stream" }); res.end(readFileSync(p)); }
    else res.writeHead(404).end();
  }).listen(PORT);

  const VPS = [
    { width: 1920, height: 1080 }, { width: 1920, height: 720 }, { width: 1600, height: 900 },
    { width: 1366, height: 768 }, { width: 1280, height: 720 }, { width: 1280, height: 480 },
    { width: 1024, height: 600 }, { width: 800, height: 480 },
  ];
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  let allClean = true;

  for (const vp of VPS) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(600);
    const idleOff = await findOffenders(page);
    await page.evaluate(() => (window as unknown as { ui: { launch: (u: number, t: string, f: string) => void } }).ui.launch(4, "https://jdomart.jp/", "mall.html"));
    await page.waitForTimeout(1200);
    const runOff = await findOffenders(page);
    const mallFrame = page.frames().find((x) => x.url().includes("mall.html"));
    let frameOff: string[] = [];
    if (mallFrame) {
      try {
        frameOff = await mallFrame.evaluate(() => {
          const vw = window.innerWidth, vh = window.innerHeight;
          const off: string[] = [];
          document.querySelectorAll<HTMLElement>("*").forEach((el) => {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return;
            let n: Element | null = el;
            while (n) {
              const cs = getComputedStyle(n);
              if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return;
              n = n.parentElement;
            }
            if (r.right > vw + 2 || r.bottom > vh + 2 || r.left < -2 || r.top < -2) {
              off.push(`${el.tagName.toLowerCase()}.${(typeof el.className === "string" ? el.className.split(" ")[0] : "")} → b=${Math.round(r.bottom)} (vh=${vh})`);
            }
          });
          return off.slice(0, 8);
        });
      } catch { frameOff = ["(iframe 检查失败)"]; }
    } else {
      frameOff = ["(mall.html iframe 未找到)"];
    }

    const clean = idleOff.length === 0 && runOff.length === 0 && frameOff.length === 0;
    if (!clean) allClean = false;
    console.log(`\n===== ${vp.width}x${vp.height} ===== ${await shellSummary(page)} ${clean ? "√ 全部完整" : "✗ 有溢出"}`);
    idleOff.forEach((o) => console.log("  待机溢出:", o));
    runOff.forEach((o) => console.log("  运行溢出:", o));
    frameOff.forEach((o) => console.log("  iframe内:", o));
    await ctx.close();
  }
  await browser.close();
  server.close();
  console.log(`\n结论:${allClean ? "8 档车机屏(1920×1080~800×480)全部完整显示,自适应达标" : "存在溢出档位,需修正"}`);
  if (!allClean) process.exit(1);
}

main().catch((e) => { console.error("诊断异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
