/**
 * 网络出口基线测试:与 server.mts 相同的浏览器栈(channel=msedge headless)
 * 两种模式:默认 vs --disable-http2,覆盖演示涉及的全部目标域
 * 运行:node src/demo/probe-net.mts
 */
import { chromium } from "playwright";

const urls = [
  "https://www.yodobashi.com/",
  "https://search.rakuten.co.jp/",
  "https://item.rakuten.co.jp/",
  "https://www.hotpepper.jp/",
];

async function testMode(label: string, args: string[]): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge", args });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const page = await ctx.newPage();
  for (const u of urls) {
    const t0 = Date.now();
    try {
      const res = await page.goto(u, { timeout: 25000, waitUntil: "domcontentloaded" });
      const final = page.url().replace("https://", "").slice(0, 46);
      console.log(`${label} ${u.replace("https://", "").slice(0, 26).padEnd(27)} → HTTP ${res?.status()}  ${((Date.now() - t0) / 1000).toFixed(1)}s  ${final}`);
    } catch (e) {
      console.log(`${label} ${u.replace("https://", "").slice(0, 26).padEnd(27)} → ERR ${(e as Error).message.split("\n")[0].slice(0, 80)}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
  }
  /* U4-真 完整复刻:搜索页提取真实 item 链接后进详情 */
  try {
    await page.goto("https://search.rakuten.co.jp/search/mall/マグボトル/", { timeout: 45000, waitUntil: "domcontentloaded" });
    const itemUrl = await page.evaluate(() => {
      const a = document.querySelector("a[class*='title-link'][href]") as HTMLAnchorElement | null;
      return a?.href || "";
    });
    console.log(`${label} 真实 item 链接: ${itemUrl.slice(0, 72)}`);
    if (itemUrl) {
      const t1 = Date.now();
      try {
        const res = await page.goto(itemUrl, { timeout: 45000, waitUntil: "domcontentloaded" });
        console.log(`${label} item 详情页            → HTTP ${res?.status()}  ${((Date.now() - t1) / 1000).toFixed(1)}s`);
      } catch (e) {
        console.log(`${label} item 详情页            → ERR ${(e as Error).message.split("\n")[0].slice(0, 80)}`);
      }
    }
  } catch (e) {
    console.log(`${label} 搜索页提取 → ERR ${(e as Error).message.split("\n")[0].slice(0, 80)}`);
  }
  await browser.close();
}

console.log("===== 模式一:默认(server.mts 现状) =====");
await testMode("[默认]", []);
console.log("\n===== 模式二:--disable-http2 =====");
await testMode("[无h2]", ["--disable-http2"]);
