/** 终极对照:同一页面上三种提取写法的结果差异 */
import { chromium } from "playwright";

/** 与 server.mts 中 extractHpStores 完全一致 */
function extractHpStores(): Array<{ object_id: string; name: string; url: string }> {
  const seen = new Set<string>();
  const out: Array<{ object_id: string; name: string; url: string }> = [];
  document.querySelectorAll("a[href*='/strJ']").forEach((node) => {
    const a = node as HTMLAnchorElement;
    const href = a.href.split("?")[0];
    if (!/\/strJ[0-9]+\/$/.test(href) || seen.has(href)) return;
    seen.add(href);
    const name = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (name) out.push({ object_id: (href.match(/strJ(\d+)/) || ["", ""])[1], name: name.slice(0, 40), url: href });
  });
  return out.slice(0, 8);
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const page = await ctx.newPage();
  await page.goto("https://www.hotpepper.jp/SA11/Y030/G008/", { timeout: 45000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);

  /* 写法 A:模块级命名函数(流程的写法) */
  const a = await page.evaluate(extractHpStores);
  console.log("A 命名函数:", a.length, a[0] ? JSON.stringify(a[0]) : "(空)");

  /* 写法 B:内联箭头,读 a.href(属性) */
  const b = await page.evaluate(() => {
    const seen = new Set<string>();
    const out: Array<{ url: string }> = [];
    document.querySelectorAll("a[href*='/strJ']").forEach((node) => {
      const aEl = node as HTMLAnchorElement;
      const href = aEl.href.split("?")[0];
      if (/\/strJ[0-9]+\/$/.test(href) && !seen.has(href)) { seen.add(href); out.push({ url: href }); }
    });
    return out.slice(0, 3);
  });
  console.log("B 内联读 href 属性:", b.length, b[0] ? b[0].url : "(空)");

  /* 写法 C:读 getAttribute(相对) */
  const c = await page.evaluate(() =>
    Array.from(document.querySelectorAll("a[href*='/strJ']")).slice(0, 3)
      .map((n) => (n as HTMLAnchorElement).getAttribute("href")));
  console.log("C getAttribute:", JSON.stringify(c));

  await browser.close();
}

main().catch((e) => { console.error("异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
