import { outputDirectory, openProbe } from "./probe-context.mts";
import { join } from "node:path";

const OUT = outputDirectory();

async function main(): Promise<void> {
  const { browser, ctx } = await openProbe();
  const page = await ctx.newPage();

  console.log("===== A. HotPepper 渋谷×焼肉 検索結果 =====");
  await page.goto("https://www.hotpepper.jp/SA11/Y030/G008/", { timeout: 40000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  console.log("title:", await page.title(), "URL:", page.url().slice(0, 80));
  const list = await page.evaluate(() => {
    const h3s = Array.from(document.querySelectorAll("h3"));
    const shopLinks = Array.from(document.querySelectorAll("a[href*='/strJ']")).slice(0, 8).map((a) => ({
      href: a.href.slice(0, 70), t: (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30) }));
    const cards = [".shopCard", "[class*='shopCard']", ".rstdtlRlst", ".listShop", "article"]
      .map((sel) => ({ sel, n: document.querySelectorAll(sel).length }));
    return { h3n: h3s.length, h3sample: h3s.slice(0, 6).map((h) => (h.textContent || "").replace(/\s+/g, " ").trim().slice(0, 34)), shopLinks, cards };
  });
  console.log(JSON.stringify(list, null, 1));
  await page.screenshot({ path: join(OUT, "explore_hp_search.png") });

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
