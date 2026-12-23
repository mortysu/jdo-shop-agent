import { chromium, type Page } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(ROOT, "demo_out", "starbucks");
mkdirSync(OUT, { recursive: true });
const URL_ = "https://store.dsc.starbucks.co.jp/";

async function domeState(page: Page): Promise<{ captcha: boolean; title: string }> {
  const body = await page.content();
  return { captcha: /captcha-delivery|datadome|_dd_s|Please enable JS/i.test(body), title: (await page.title()).slice(0, 60) };
}

async function attempt(label: string, headless: boolean): Promise<void> {
  const browser = await chromium.launch({ headless, channel: "msedge" });
  const ctx = await browser.newContext({ locale: "ja-JP", viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  try {
    const res = await page.goto(URL_, { timeout: 30000, waitUntil: "domcontentloaded" });
    const firstStatus = res?.status() ?? "n/a";
    let st = await domeState(page);
    for (let i = 0; i < 18 && st.captcha; i++) {
      await page.waitForTimeout(1000);
      st = await domeState(page);
    }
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
