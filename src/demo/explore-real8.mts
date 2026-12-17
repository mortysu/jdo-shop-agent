/** 复现实验:流程版 extractRakutenCards 逐字段排查 */
import { chromium } from "playwright";

/** 与 server.mts 中 extractRakutenCards 完全一致(外加 raw 输出不过滤) */
function extractRakutenCardsRaw(): Array<Record<string, unknown>> {
  return Array.from(document.querySelectorAll(".searchresultitem")).map((el) => {
    const card = el as HTMLElement;
    return {
      object_id: card.dataset.id || "",
      name: ((card.querySelector("[class*='title-link']") as HTMLElement | null)?.textContent || "").replace(/\s+/g, " ").trim(),
      price: Number(card.dataset.trackPrice || 0),
      url: (card.querySelector("[class*='title-link']") as HTMLAnchorElement | null)?.href || "",
      shop: ((card.querySelector("a[class*='_ellipsis']") as HTMLAnchorElement | null)?.textContent || "").trim(),
      /* 诊断字段 */
      titleLinkFound: !!card.querySelector("[class*='title-link']"),
      titleLinkHref: (card.querySelector("[class*='title-link']") as HTMLAnchorElement | null)?.getAttribute("href") || "(无href属性)",
      ellipsisFound: !!card.querySelector("a[class*='_ellipsis']")
    };
  });
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const rp = await ctx.newPage();
  await rp.goto("https://search.rakuten.co.jp/search/mall/マグボトル/", { timeout: 45000, waitUntil: "domcontentloaded" });
  await rp.waitForSelector(".searchresultitem", { timeout: 25000 });
  await rp.waitForTimeout(3500);
  const raw = await rp.evaluate(extractRakutenCardsRaw);
  console.log("总卡数:", raw.length);
  console.log("第一张卡:", JSON.stringify(raw[0], null, 1));
  const ok = raw.filter((c) => c.name && Number(c.price) > 0 && c.url);
  console.log("通过过滤:", ok.length);
  await browser.close();
}

main().catch((e) => { console.error("异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
