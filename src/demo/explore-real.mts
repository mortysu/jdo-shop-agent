/**
 * 真实站点 DOM 探测:为 U4(乐天市场)与 U2(Hot Pepper)真实链路摸清选择器
 * 输出:各页面候选选择器命中数 + 首个命中片段,截图落 demo_out/explore_*.png
 * 运行:node src/demo/explore-real.mts
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(ROOT, "demo_out");
mkdirSync(OUT, { recursive: true });

async function dump(page: { title(): Promise<string>; evaluate: (fn: string) => Promise<unknown> }, name: string, candidates: string[]): Promise<void> {
  console.log(`\n===== ${name} =====`);
  console.log("title:", await page.title());
  for (const sel of candidates) {
    const r = await page.evaluate(`(() => {
      const els = document.querySelectorAll(${JSON.stringify(sel)});
      const n = els.length;
      if (!n) return { n };
      const el = els[0];
      return { n, tag: el.tagName, cls: el.className && String(el.className).slice(0, 80),
        text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120) };
    })()`);
    console.log(`  [${sel}]`, JSON.stringify(r));
  }
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" });
  const page = await ctx.newPage();

  /* ---------- A. 乐天市场搜索结果(真实关键词 マグボトル) ---------- */
  console.log("\n########## A. 乐天市场搜索结果 ##########");
  await page.goto("https://search.rakuten.co.jp/search/mall/マグボトル/", { timeout: 30000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await dump(page, "楽天検索結果", [
    ".rnkRanking_num", "[data-locator='item-list']", ".searchresultitem", ".duet-card",
    "[data-locator='item']", ".kit-result", ".ui-search-result", "a[data-clk]", ".item"
  ]);
  await page.screenshot({ path: join(OUT, "explore_rakuten_search.png") });
  /* 结果页全量链接抽样:找商品详情 URL 模式 */
  const links = await page.evaluate(`(() => {
    const as = Array.from(document.querySelectorAll('a[href]'));
    const prod = as.map(a => a.href).filter(h => /\\/market\\/|\\/item\\/|item\\.rakuten/.test(h)).slice(0, 5);
    return { total: as.length, sample: prod };
  })()`);
  console.log("商品链接样本:", JSON.stringify(links, null, 1));

  /* 价格结构抽样 */
  const prices = await page.evaluate(`(() => {
    const els = Array.from(document.querySelectorAll('body *')).filter(e =>
      /円/.test(e.textContent || '') && e.children.length === 0 && (e.textContent || '').trim().length < 30);
    return els.slice(0, 8).map(e => ({ tag: e.tagName, cls: String(e.className).slice(0, 50), t: (e.textContent || '').trim() }));
  })()`);
  console.log("价格节点样本:", JSON.stringify(prices, null, 1));

  /* ---------- B. 点进商品详情 ---------- */
  console.log("\n########## B. 乐天商品详情 ##########");
  const firstLink = (Array.isArray(links.sample) && links.sample[0]) ? String(links.sample[0]) : "";
  if (firstLink) {
    await page.goto(firstLink, { timeout: 30000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    await dump(page, "楽天商品詳細", [
      "[data-locator='item-name']", "h1", ".item-name", "[itemprop='name']",
      "[data-locator='item-price']", "[itemprop='price']", ".price",
      "[data-locator='add-to-cart']", "input[value='カートに入れる']", "button[type='submit']"
    ]);
    await page.screenshot({ path: join(OUT, "explore_rakuten_item.png") });
  }

  /* ---------- C. Hot Pepper 店铺搜索(渋谷 焼肉) ---------- */
  console.log("\n########## C. Hot Pepper 搜索 ##########");
  await page.goto("https://www.hotpepper.jp/", { timeout: 30000, waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);
  /* 顶部检索表单结构 */
  const form = await page.evaluate(`(() => {
    const forms = Array.from(document.querySelectorAll('form')).map(f => ({
      action: f.action.slice(0, 90), method: f.method,
      inputs: Array.from(f.querySelectorAll('input,select')).map(i => i.name + ':' + (i.type || i.tagName)).slice(0, 8)
    })).filter(f => f.inputs.length);
    return forms.slice(0, 6);
  })()`);
  console.log("表单结构:", JSON.stringify(form, null, 1));
  /* 直接试已知搜索 URL 形态 */
  for (const url of [
    "https://www.hotpepper.jp/gsvc/index?keyword=焼肉&free_word_condition_area=渋谷",
    "https://www.hotpepper.jp/SA0/?keywd=焼肉&skwd=焼谷"
  ]) {
    try {
      await page.goto(url, { timeout: 20000, waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2500);
      console.log("尝试URL:", url, "→ title:", await page.title());
      const n = await page.evaluate(`document.querySelectorAll('.shopCard, [class*='shop'], .rstdtl, .listShop, article').length`);
      console.log("店铺卡候选数(article/shop类):", n);
      if (await page.title().then((t) => t.includes("検索") || t.includes("グルメ"))) {
        await dump(page, "HotPepper検索結果", ["article", ".shopCard", "[class*='shopCard']", ".listShop", ".rstdtl", "h3 a"]);
        await page.screenshot({ path: join(OUT, "explore_hotpepper_search.png") });
        break;
      }
    } catch (e) { console.log("URL 失败:", url, (e as Error).message.split("\n")[0]); }
  }

  await browser.close();
  console.log("\n探测完成,截图在 demo_out/explore_*.png");
}

main().catch((e) => { console.error("探测异常:", e); process.exit(1); });
