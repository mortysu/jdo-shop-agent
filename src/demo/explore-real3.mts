/**
 * 真实站点 DOM 探测·第三轮:
 * A. 乐天商品详情页:长等待后全量表单/购物车按钮/itemprop 结构
 * B. Hot Pepper:有头(真实窗口)驱动顶部搜索表单,验证无头是否被反爬识别
 * 运行:node src/demo/explore-real3.mts
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(ROOT, "demo_out");
mkdirSync(OUT, { recursive: true });

async function main(): Promise<void> {
  /* ---------- A. 乐天详情页长等待深挖 ---------- */
  const bg = await chromium.launch({ headless: true, channel: "msedge" });
  const bctx = await bg.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const bp = await bctx.newPage();
  console.log("===== A. 楽天商品詳細(8s 长等待)=====");
  await bp.goto("https://item.rakuten.co.jp/atlas-online/atpbs/", { timeout: 40000, waitUntil: "domcontentloaded" });
  await bp.waitForTimeout(8000);
  const d = await bp.evaluate(() => {
    const forms = Array.from(document.querySelectorAll("form")).map((f) => ({
      action: f.action.slice(0, 90), name: f.name, id: f.id,
      inputs: f.querySelectorAll("input").length,
      submits: Array.from(f.querySelectorAll("input[type=submit],input[type=image],button"))
        .map((b) => (b as HTMLInputElement).value || (b.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 4)
    }));
    const cartish = Array.from(document.querySelectorAll("input,button,a,div,span"))
      .filter((e) => /カートに入れ|カートに追加|ご購入手続き|購入する/.test((e.textContent || "") + ((e as HTMLInputElement).value || "")))
      .slice(0, 8).map((e) => ({ tag: e.tagName, id: e.id || "", cls: String(e.className).slice(0, 60),
        t: (((e as HTMLInputElement).value || "") + (e.textContent || "")).replace(/\s+/g, " ").trim().slice(0, 40) }));
    const itemprops = Array.from(document.querySelectorAll("[itemprop]")).slice(0, 8).map((e) => ({
      prop: e.getAttribute("itemprop"), t: (e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 50) }));
    return { forms, cartish, itemprops, title: document.title.slice(0, 50), h1: (document.querySelector("h1")?.textContent || "").trim().slice(0, 60) };
  });
  console.log(JSON.stringify(d, null, 1));
  await bp.screenshot({ path: join(OUT, "explore_rakuten_item3.png") });
  await bg.close();

  /* ---------- B. Hot Pepper 有头模式 ---------- */
  console.log("\n===== B. HotPepper 有头(真实窗口)=====");
  const hb = await chromium.launch({ headless: false, channel: "msedge" });
  const hctx = await hb.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  const hp = await hctx.newPage();
  try {
    await hp.goto("https://www.hotpepper.jp/", { timeout: 40000, waitUntil: "domcontentloaded" });
    await hp.waitForTimeout(6000);
    console.log("title:", await hp.title());
    /* 找顶部检索输入(可能藏于 react 组件):含 placeholder 的文本输入 */
    const inputs = await hp.evaluate(() =>
      Array.from(document.querySelectorAll("input[type=text],input[type=search],input:not([type])"))
        .map((i) => ({ ph: (i as HTMLInputElement).placeholder, id: i.id, name: (i as HTMLInputElement).name,
          cls: String(i.className).slice(0, 60), vis: !!(i as HTMLElement).offsetParent }))
        .slice(0, 12));
    console.log("文本输入:", JSON.stringify(inputs, null, 1));
    /* 试真输入:填「渋谷 焼肉」后回车/点検索 */
    const box = hp.locator("input[type=text],input[type=search],input:not([type])").first();
    if (await box.count()) {
      await box.click();
      await box.fill("渋谷 焼肉");
      await hp.keyboard.press("Enter");
      await hp.waitForTimeout(6000);
      console.log("搜索后 title:", await hp.title());
      console.log("URL:", hp.url().slice(0, 100));
      const stores = await hp.evaluate(() =>
        Array.from(document.querySelectorAll("h3")).slice(0, 6).map((h) =>
          (h.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40)));
      console.log("h3 样本:", JSON.stringify(stores, null, 1));
    }
    await hp.screenshot({ path: join(OUT, "explore_hotpepper_headed.png") });
  } catch (e) { console.log("有头探测异常:", (e as Error).message.split("\n")[0]); }
  await hb.close();
}

main().catch((e) => { console.error("探测异常:", e); process.exit(1); });
