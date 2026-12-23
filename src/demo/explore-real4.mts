import { outputDirectory, openProbe } from "./probe-context.mts";
import { join } from "node:path";

const OUT = outputDirectory();

async function main(): Promise<void> {
  const { browser: hb, ctx } = await openProbe(false);
  const page = await ctx.newPage();

  console.log("===== A. 楽天商品詳細(有头)=====");
  await page.goto("https://item.rakuten.co.jp/atlas-online/atpbs/", { timeout: 40000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  await page.evaluate(() => window.scrollTo(0, 900));
  await page.waitForTimeout(4000);
  const d = await page.evaluate(() => {
    const cartish = Array.from(document.querySelectorAll("input,button,a"))
      .filter((e) => /カートに入れ|カートに追加|ご購入/.test(((e as HTMLInputElement).value || "") + (e.textContent || "")))
      .slice(0, 6).map((e) => ({ tag: e.tagName, id: e.id || "", name: (e as HTMLInputElement).name || "",
        cls: String(e.className).slice(0, 70), v: (((e as HTMLInputElement).value || "") + (e.textContent || "")).replace(/\s+/g, " ").trim().slice(0, 24) }));
    const forms = Array.from(document.querySelectorAll("form")).map((f) => ({
      action: f.action.slice(0, 80), name: f.name,
      submits: Array.from(f.querySelectorAll("input[type=submit],input[type=image],button"))
        .map((b) => (((b as HTMLInputElement).value || "") + (b.textContent || "")).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 3)
    })).filter((f) => /basket|cart|buy|order/i.test(f.action) || f.submits.some((s) => /カート|購入/.test(s)));
    const priceEls = Array.from(document.querySelectorAll("[class*='price'],[id*='price'],[itemprop='price']"))
      .slice(0, 6).map((e) => ({ tag: e.tagName, cls: String(e.className).slice(0, 50), t: (e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40) }));
    const nameEl = (document.querySelector("[itemprop='name'], .item_name, #itemTitle")?.textContent || "").trim().slice(0, 60);
    const iframes = Array.from(document.querySelectorAll("iframe")).map((f) => f.src.slice(0, 80)).slice(0, 5);
    return { cartish, forms, priceEls, nameEl, iframes, h1: (document.querySelector("h1")?.textContent || "").trim().slice(0, 60) };
  });
  console.log(JSON.stringify(d, null, 1));
  await page.screenshot({ path: join(OUT, "explore_rakuten_headed.png"), fullPage: false });

  console.log("\n===== B. HotPepper 顶部区域链接 =====");
  await page.goto("https://www.hotpepper.jp/", { timeout: 40000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const links = await page.evaluate(() => {
    const as = Array.from(document.querySelectorAll("a[href]"));
    const tokyo = as.find((a) => /gourmet\/tokyo|\/tokyo\//.test(a.href));
    const gourmet = as.map((a) => a.href).filter((h) => /hotpepper\.jp\/(gourmet|jshop|SA)\b|G[0-9]{2}/.test(h)).slice(0, 12);
    const kw = as.filter((a) => /焼肉|渋谷/.test(a.textContent || "")).map((a) => ({ h: a.href.slice(0, 90), t: (a.textContent || "").trim().slice(0, 16) })).slice(0, 8);
    return { tokyo: tokyo ? tokyo.href : "", gourmet, kw, total: as.length };
  });
  console.log(JSON.stringify(links, null, 1));
  if (links.tokyo) {
    await page.goto(links.tokyo, { timeout: 40000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    const area = await page.evaluate(() => ({
      title: document.title.slice(0, 50),
      inputs: Array.from(document.querySelectorAll("input[type=text],input[type=search]")).map((i) => ({
        ph: (i as HTMLInputElement).placeholder, name: (i as HTMLInputElement).name, vis: !!(i as HTMLElement).offsetParent })).slice(0, 6),
      h3: Array.from(document.querySelectorAll("h3")).slice(0, 5).map((h) => (h.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40))
    }));
    console.log("東京页:", JSON.stringify(area, null, 1));
    await page.screenshot({ path: join(OUT, "explore_hotpepper_tokyo.png") });
  }

  await hb.close();
}

main().catch((e) => { console.error("探测异常:", e); process.exit(1); });
