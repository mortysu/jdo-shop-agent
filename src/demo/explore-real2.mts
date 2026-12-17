/**
 * 真实站点 DOM 探测·第二轮:细化乐天卡片/详情页结构 + Hot Pepper 等待渲染后抓搜索表单
 * 运行:node src/demo/explore-real2.mts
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

  /* ---------- A. 乐天搜索结果卡内部结构 ---------- */
  console.log("===== A. 楽天検索結果卡片结构 =====");
  await page.goto("https://search.rakuten.co.jp/search/mall/マグボトル/", { timeout: 30000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3500);
  const cardInfo = await page.evaluate(() => {
    const card = document.querySelector(".searchresultitem");
    if (!card) return null;
    /* 卡内所有链接 */
    const anchors = Array.from(card.querySelectorAll("a[href]")).map((a) => ({
      href: a.href.slice(0, 110),
      cls: String(a.className).slice(0, 50),
      t: (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40)
    })).slice(0, 10);
    /* 卡内含数字円 的节点 */
    const priceNodes = Array.from(card.querySelectorAll("*"))
      .filter((e) => e.children.length === 0 && /[0-9,]+円/.test(e.textContent || ""))
      .map((e) => ({ tag: e.tagName, cls: String(e.className).slice(0, 60), t: (e.textContent || "").trim() }))
      .slice(0, 5);
    return { htmlHead: card.outerHTML.slice(0, 1500), anchors, priceNodes };
  });
  console.log(JSON.stringify(cardInfo, null, 1));

  /* ---------- B. 乐天真实商品详情页(取卡内首个 item.rakuten 链接) ---------- */
  console.log("\n===== B. 楽天商品詳細(真实链接)=====");
  const prodUrl = await page.evaluate(() => {
    const card = document.querySelector(".searchresultitem");
    const a = card && Array.from(card.querySelectorAll("a[href]"))
      .find((x) => /item\.rakuten\.co\.jp|rakuten\.co\.jp\/market\//.test(x.href));
    return a ? a.href : "";
  });
  console.log("真实商品URL:", prodUrl.slice(0, 110));
  if (prodUrl) {
    await page.goto(prodUrl, { timeout: 30000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    const detail = await page.evaluate(() => {
      const forms = Array.from(document.querySelectorAll("form")).map((f) => ({
        action: f.action.slice(0, 90), name: f.name || "",
        submits: Array.from(f.querySelectorAll("input[type=submit],button[type=submit],button"))
          .map((b) => ({ tag: b.tagName, v: (b as HTMLInputElement).value || (b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30), id: b.id || "", cls: String(b.className).slice(0, 40) }))
      })).filter((f) => f.action.includes("cart") || f.submits.length).slice(0, 6);
      const h1 = document.querySelector("h1, [itemprop='name'], .item_name, #page #itemTitle span");
      const price = Array.from(document.querySelectorAll("*"))
        .filter((e) => e.children.length === 0 && /[0-9,]+円/.test(e.textContent || "") && (e.textContent || "").trim().length < 25)
        .slice(0, 5).map((e) => ({ cls: String(e.className).slice(0, 50), t: (e.textContent || "").trim() }));
      return { title: document.title.slice(0, 60), h1: h1 ? (h1.textContent || "").trim().slice(0, 60) : null, forms, price };
    });
    console.log(JSON.stringify(detail, null, 1));
    await page.screenshot({ path: join(OUT, "explore_rakuten_item2.png") });
  }

  /* ---------- C. Hot Pepper 顶部搜索表单(networkidle + 长等待) ---------- */
  console.log("\n===== C. HotPepper 首页搜索入口 =====");
  await page.goto("https://www.hotpepper.jp/", { timeout: 40000, waitUntil: "networkidle" }).catch(() => console.log("(networkidle 超时,继续)"));
  await page.waitForTimeout(5000);
  const hp = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll("input, textarea")).map((i) => ({
      tag: i.tagName, type: i.type || "", name: i.name || "", id: i.id || "",
      ph: (i as HTMLInputElement).placeholder || "", cls: String(i.className).slice(0, 50)
    })).filter((i) => i.type !== "hidden").slice(0, 10);
    const forms = Array.from(document.querySelectorAll("form")).map((f) => ({
      action: f.action.slice(0, 100), method: f.method, id: f.id || "", n: f.querySelectorAll("input").length
    })).slice(0, 8);
    const buttons = Array.from(document.querySelectorAll("button, [role=button]")).map((b) =>
      (b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 20)).filter(Boolean).slice(0, 10);
    return { inputs, forms, buttons, title: document.title };
  });
  console.log(JSON.stringify(hp, null, 1));
  await page.screenshot({ path: join(OUT, "explore_hotpepper_top.png") });

  await browser.close();
}

main().catch((e) => { console.error("探测异常:", e); process.exit(1); });
