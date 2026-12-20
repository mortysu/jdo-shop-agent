/**
 * 星巴克日本商城 DataDome 攻坚:无头 vs 有头对比,含 JS 挑战等待与二次加载
 * 判定依据:HTTP 状态 + 页面标题 + DataDome 指纹(captcha-delivery / datadome)
 * 运行:node src/demo/probe-starbucks.mts(默认走当前 Heysocks 出口)
 */
import { chromium, type Page } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(ROOT, "demo_out", "starbucks");
mkdirSync(OUT, { recursive: true });
const URL_ = "https://store.dsc.starbucks.co.jp/";

/** DataDome 痕迹检测:挑战页 iframe/脚本域名与正文关键词 */
async function domeState(page: Page): Promise<{ captcha: boolean; title: string }> {
  const body = await page.content();
  return { captcha: /captcha-delivery|datadome|_dd_s|Please enable JS/i.test(body), title: (await page.title()).slice(0, 60) };
}

async function attempt(label: string, headless: boolean): Promise<void> {
  const browser = await chromium.launch({ headless, channel: "msedge" });
  /* Playwright 每个新 context 即干净档案(等价无痕):无 cookie/无 localStorage */
  const ctx = await browser.newContext({ locale: "ja-JP", viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  try {
    const res = await page.goto(URL_, { timeout: 30000, waitUntil: "domcontentloaded" });
    const firstStatus = res?.status() ?? "n/a";
    /* 挑战自解窗口:最多 18 秒,每秒检查一次(真机指纹常在此间自动过) */
    let st = await domeState(page);
    for (let i = 0; i < 18 && st.captcha; i++) {
      await page.waitForTimeout(1000);
      st = await domeState(page);
    }
    /* 仍带挑战痕迹 → 刷新一次(挑战通过后常需二次加载落地 cookie) */
    if (st.captcha) {
      await page.reload({ timeout: 30000, waitUntil: "domcontentloaded" }).catch(() => {});
      await page.waitForTimeout(5000);
      st = await domeState(page);
    }
    await page.screenshot({ path: join(OUT, `${label}.png`) });
    const verdict = st.captcha ? "DataDome 拦截仍在" : "页面落地(挑战未再现)";
    console.log(`[${label}] HTTP ${firstStatus} → 最终:「${st.title}」  判定:${verdict}`);
  } catch (e) {
    console.log(`[${label}] ERR ${(e as Error).message.split("\n")[0].slice(0, 100)}`);
    await page.screenshot({ path: join(OUT, `${label}_err.png`) }).catch(() => {});
  }
  await browser.close();
}

console.log(`===== 星巴克商城 DataDome 攻坚(出口:当前 Heysocks 节点) =====`);
await attempt("headless", true);
console.log("");
await attempt("headed", false);
