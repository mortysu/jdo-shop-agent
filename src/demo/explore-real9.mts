/** HotPepper 店铺链接时序诊断:观测 strJ 链接出现/消失的时间窗 */
import { chromium } from "playwright";

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const page = await ctx.newPage();
  await page.goto("https://www.hotpepper.jp/SA11/Y030/G008/", { timeout: 45000, waitUntil: "domcontentloaded" });
  console.log("t=0 基准:domcontentloaded");
  for (let i = 1; i <= 30; i++) {
    await page.waitForTimeout(500);
    const stat = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll("a[href*='/strJ']"));
      const withText = anchors.filter((a) => (a.textContent || "").trim().length > 3).length;
      /* 样本:第一个带文字的 strJ 链接的 href 原文 */
      const first = anchors.find((a) => (a.textContent || "").trim().length > 3) as HTMLAnchorElement | undefined;
      return {
        strJ: anchors.length, withText,
        h3: document.querySelectorAll("h3").length,
        total: document.querySelectorAll("a").length,
        sampleHref: first ? first.getAttribute("href") : "",
        sampleText: first ? (first.textContent || "").trim().slice(0, 24) : ""
      };
    });
    console.log(`t=${(i * 0.5).toFixed(1)}s`, JSON.stringify(stat));
    if (i % 6 === 0) {
      /* 每 3 秒打印页面大小变化 */
      const size = await page.evaluate(() => document.documentElement.outerHTML.length);
      console.log(`  (HTML 大小:${size})`);
    }
  }
  await browser.close();
}

main().catch((e) => { console.error("异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
