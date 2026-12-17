/**
 * 第五轮探测:
 * A. HotPepper 渋谷×焼肉 真实店铺列表页 + 首店详情页(予約入口)
 * B. 乐天 quickview(同搜索域)是否含加车按钮
 * 运行:node src/demo/explore-real5.mts
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(ROOT, "demo_out");
mkdirSync(OUT, { recursive: true });

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const page = await ctx.newPage();

  /* ---------- A. HotPepper 渋谷×焼肉 店铺列表 ---------- */
  console.log("===== A. HotPepper 渋谷×焼肉 検索結果 =====");
  await page.goto("https://www.hotpepper.jp/SA11/Y030/G008/", { timeout: 40000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  console.log("title:", await page.title(), "URL:", page.url().slice(0, 80));
  const list = await page.evaluate(() => {
    /* 店铺卡:常见结构 h3 含店名链接 */
    const h3s = Array.from(document.querySelectorAll("h3"));
    const shopLinks = Array.from(document.querySelectorAll("a[href*='/strJ']")).slice(0, 8).map((a) => ({
      href: a.href.slice(0, 70), t: (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30) }));
    /* 卡容器候选 */
    const cards = [".shopCard", "[class*='shopCard']", ".rstdtlRlst", ".listShop", "article"]
      .map((sel) => ({ sel, n: document.querySelectorAll(sel).length }));
    return { h3n: h3s.length, h3sample: h3s.slice(0, 6).map((h) => (h.textContent || "").replace(/\s+/g, " ").trim().slice(0, 34)), shopLinks, cards };
  });
  console.log(JSON.stringify(list, null, 1));
  await page.screenshot({ path: join(OUT, "explore_hp_search.png") });

  /* 首店详情页:予約入口结构 */
  if (list.shopLinks.length) {
    const shopUrl = list.shopLinks[0].href;
    console.log("\n===== B. HotPepper 店舗詳細 =====", shopUrl.slice(0, 70));
    await page.goto(shopUrl, { timeout: 40000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    const shop = await page.evaluate(() => {
      const yoyaku = Array.from(document.querySelectorAll("a"))
        .filter((a) => /予約|コース|network予約|空席/.test(a.textContent || "") || /yoyaku|\/course|reserve|booking/i.test(a.href))
        .slice(0, 10).map((a) => ({ h: a.href.slice(0, 80), t: (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 26) }));
      const rows = Array.from(document.querySelectorAll("[class*='course'],[class*='yoyaku'],[class*='rsrv'],table"))
        .slice(0, 8).map((e) => ({ tag: e.tagName, cls: String(e.className).slice(0, 50), t: (e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 50) }));
      return { title: document.title.slice(0, 60), yoyaku, rows };
    });
    console.log(JSON.stringify(shop, null, 1));
    await page.screenshot({ path: join(OUT, "explore_hp_shop.png") });
  }

  /* ---------- C. 乐天 quickview ---------- */
  console.log("\n===== C. 楽天 quickview =====");
  await page.goto("https://search.rakuten.co.jp/search/mall/マグボトル/", { timeout: 40000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const qv = await page.evaluate(() => {
    const card = document.querySelector(".searchresultitem");
    const url = card ? card.getAttribute("data-quickview") || "" : "";
    return url.slice(0, 130);
  });
  console.log("quickview URL:", qv);
  if (qv) {
    await page.goto(qv, { timeout: 40000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    const qvd = await page.evaluate(() => {
      const cartish = Array.from(document.querySelectorAll("input,button,a"))
        .filter((e) => /カートに入れ|購入/.test(((e as HTMLInputElement).value || "") + (e.textContent || "")))
        .slice(0, 5).map((e) => ({ tag: e.tagName, v: (((e as HTMLInputElement).value || "") + (e.textContent || "")).trim().slice(0, 20) }));
      return { title: document.title.slice(0, 50), cartish };
    });
    console.log(JSON.stringify(qvd, null, 1));
    await page.screenshot({ path: join(OUT, "explore_rakuten_qv.png") });
  }

  await browser.close();
}

main().catch((e) => { console.error("探测异常:", e); process.exit(1); });
