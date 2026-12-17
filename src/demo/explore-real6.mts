/**
 * 第六轮:Yahoo!ショッピング 真实链路探测(搜索→商品→购物车按钮)
 * 运行:node src/demo/explore-real6.mts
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

  console.log("===== A. Yahoo!ショッピング 検索(マグボトル)=====");
  await page.goto("https://shopping.yahoo.co.jp/search?p=マグボトル", { timeout: 40000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  console.log("title:", await page.title(), "| URL:", page.url().slice(0, 70));
  const search = await page.evaluate(() => {
    const cards = ["[data-auto='area_item']", ".LoopList__item", "[class*='itemGrid'] li", ".ui-list", "._searchResult", "li[class*='Item']"]
      .map((sel) => ({ sel, n: document.querySelectorAll(sel).length }));
    const priceEls = Array.from(document.querySelectorAll("[class*='price'],[data-auto='price']")).slice(0, 3)
      .map((e) => ({ cls: String(e.className).slice(0, 40), t: (e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30) }));
    const links = Array.from(document.querySelectorAll("a[href]")).map((a) => a.href)
      .filter((h) => /shopping\.yahoo\.co\.jp\/[a-z0-9-]+\/item/).slice(0, 4);
    return { cards, priceEls, links, total: document.querySelectorAll("a").length };
  });
  console.log(JSON.stringify(search, null, 1));
  await page.screenshot({ path: join(OUT, "explore_yahoo_search.png") });

  console.log("\n===== B. Yahoo!商品詳細 =====");
  const first = search.links[0] || "";
  if (first) {
    await page.goto(first, { timeout: 40000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    const d = await page.evaluate(() => {
      const cartish = Array.from(document.querySelectorAll("button,input,a,div"))
        .filter((e) => /カートに入れ|カートに追加|購入手続き/.test((e.textContent || "") + ((e as HTMLInputElement).value || "")))
        .slice(0, 6).map((e) => ({ tag: e.tagName, id: e.id || "", cls: String(e.className).slice(0, 60),
          t: ((e.textContent || "") + ((e as HTMLInputElement).value || "")).replace(/\s+/g, " ").trim().slice(0, 22) }));
      const price = Array.from(document.querySelectorAll("[class*='price'],[itemprop='price']")).slice(0, 4)
        .map((e) => ({ cls: String(e.className).slice(0, 40), t: (e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30) }));
      const h1 = (document.querySelector("h1,[itemprop='name']")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60);
      return { title: document.title.slice(0, 50), h1, price, cartish };
    });
    console.log(JSON.stringify(d, null, 1));
    await page.screenshot({ path: join(OUT, "explore_yahoo_item.png") });
  }

  await browser.close();
}

main().catch((e) => { console.error("探测异常:", e); process.exit(1); });
