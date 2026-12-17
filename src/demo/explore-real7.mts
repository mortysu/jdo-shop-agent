/** 对照实验:同样的提取代码,带泛型 vs 不带,分别对 HotPepper/楽天 实测 */
import { chromium } from "playwright";

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });

  /* --- HotPepper:带泛型版本(流程里的写法) --- */
  const hp = await ctx.newPage();
  await hp.goto("https://www.hotpepper.jp/SA11/Y030/G008/", { timeout: 45000, waitUntil: "domcontentloaded" });
  await hp.waitForSelector("h3", { timeout: 25000 });
  await hp.waitForTimeout(3000);
  const withGeneric = await hp.evaluate(() => {
    const seen = new Set<string>();
    const out: Array<{ url: string; name: string }> = [];
    document.querySelectorAll<HTMLAnchorElement>("a[href*='/strJ']").forEach((a) => {
      const href = a.href.split("?")[0];
      if (!/\/strJ[0-9]+\/$/.test(href) || seen.has(href)) return;
      seen.add(href);
      const name = (a.textContent || "").replace(/\s+/g, " ").trim();
      if (name) out.push({ url: href, name: name.slice(0, 30) });
    });
    return { n: out.length, title: document.title.slice(0, 40) };
  });
  console.log("HotPepper 带泛型:", JSON.stringify(withGeneric));

  /* --- 楽天:流程里的独立函数写法 --- */
  const rp = await ctx.newPage();
  await rp.goto("https://search.rakuten.co.jp/search/mall/マグボトル/", { timeout: 45000, waitUntil: "domcontentloaded" });
  await rp.waitForSelector(".searchresultitem", { timeout: 25000 });
  await rp.waitForTimeout(3500);
  function extractCards(): Array<{ name: string; price: number }> {
    return Array.from(document.querySelectorAll(".searchresultitem")).map((el) => {
      const card = el as HTMLElement;
      return {
        name: ((card.querySelector("[class*='title-link']") as HTMLElement | null)?.textContent || "").slice(0, 20),
        price: Number(card.dataset.trackPrice || 0)
      };
    }).filter((c) => c.name && c.price > 0);
  }
  const cards = await rp.evaluate(extractCards);
  console.log("楽天 独立函数:", JSON.stringify({ n: cards.length, first: cards[0] || null }));

  await browser.close();
}

main().catch((e) => { console.error("异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
