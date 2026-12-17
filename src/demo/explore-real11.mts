/** 命名函数逐级诊断:anchors→href属性→regex→name→out 每步计数 */
import { chromium } from "playwright";

/** 逐级计数版(命名函数,与流程同形态) */
function diagNamed(): Record<string, number> {
  const c: Record<string, number> = { anchors: 0, hrefProp: 0, regexPass: 0, dedupe: 0, withName: 0, pushed: 0 };
  const seen = new Set<string>();
  const out: Array<{ object_id: string; name: string; url: string }> = [];
  document.querySelectorAll("a[href*='/strJ']").forEach((node) => {
    c.anchors++;
    const a = node as HTMLAnchorElement;
    const href = a.href.split("?")[0];
    if (href.length > 5) c.hrefProp++;
    if (/\/strJ[0-9]+\/$/.test(href)) c.regexPass++;
    if (/\/strJ[0-9]+\/$/.test(href) && !seen.has(href)) c.dedupe++;
    if (!/\/strJ[0-9]+\/$/.test(href) || seen.has(href)) return;
    seen.add(href);
    const name = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (name) c.withName++;
    if (name) out.push({ object_id: (href.match(/strJ(\d+)/) || ["", ""])[1], name: name.slice(0, 40), url: href });
  });
  c.pushed = out.length;
  return c;
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const page = await ctx.newPage();
  await page.goto("https://www.hotpepper.jp/SA11/Y030/G008/", { timeout: 45000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const r = await page.evaluate(diagNamed);
  console.log("逐级计数:", JSON.stringify(r));
  /* 对照:同逻辑内联箭头 */
  const r2 = await page.evaluate(() => {
    let anchors = 0, pushed = 0;
    document.querySelectorAll("a[href*='/strJ']").forEach((node) => {
      anchors++;
      const a = node as HTMLAnchorElement;
      const href = a.href.split("?")[0];
      if (/\/strJ[0-9]+\/$/.test(href)) pushed++;
    });
    return { anchors, pushed };
  });
  console.log("内联对照:", JSON.stringify(r2));
  await browser.close();
}

main().catch((e) => { console.error("异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
