import { jpegSize } from "./record-utils.mts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page, type Browser } from "playwright";
import { bumpImageRefs, insertChain, insertSteps, openDb, upsertImage, type StepRow } from "../src/ops-db/store.mts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const only = process.argv[2] ?? "all";
const db = openDb();
const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);



async function shot(page: Page, site: string): Promise<{ id: string; w: number; h: number }> {
  const buf = await page.screenshot({ type: "jpeg", quality: 70 });
  const id = createHash("sha256").update(buf).digest("hex").slice(0, 16);
  const dir = join(ROOT, "sites", "evidence", site, "shots");
  mkdirSync(dir, { recursive: true });
  const path = `sites/evidence/${site}/shots/${id}.jpeg`;
  const { w, h } = jpegSize(buf);
  upsertImage(db, { id, bytes: buf.length, width: w, height: h, path });
  const target = join(ROOT, path);
  if (!existsSync(target)) writeFileSync(target, buf);
  return { id, w, h };
}


async function extractItems(page: Page, itemSel: string, priceRe: RegExp, limit = 5): Promise<Array<{ title: string; price: string; href: string }>> {
  return page.evaluate(({ itemSel, priceSrc, limit }) => {
    const pattern = new RegExp(priceSrc);
    const out: Array<{ title: string; price: string; href: string }> = [];
    for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>(itemSel)).slice(0, 40)) {
      if (!a.href || !a.textContent?.trim()) continue;
      let price = "";
      let n: HTMLElement | null = a;
      for (let i = 0; i < 6 && n && !price; i++) {
        const m = (n.textContent ?? "").match(pattern);
        if (m) price = m[0];
        n = n.parentElement;
      }
      const title = a.textContent.replace(/\s+/g, " ").trim().slice(0, 90);
      if (out.some(x => x.title === title)) continue;
      out.push({ title, price, href: a.href });
      if (out.length >= limit) break;
    }
    return out;
  }, { itemSel, priceSrc: priceRe.source, limit });
}

interface SiteCfg {
  key: string; site: string; startUrl: string;
  mode: "goto" | "form";
  preClick?: string;
  fill?: { sel: string; word: string; enter: boolean };
  itemSel: string; priceRe: RegExp;
  waitSel?: string; waitTimeout?: number;
  retryH1?: boolean;
  note?: string;
}

const cfgs: SiteCfg[] = [
  { key: "rakuten", site: "www.rakuten.co.jp", startUrl: "https://search.rakuten.co.jp/search/mall/wh-1000xm5/", mode: "goto",
    itemSel: "a[class*='title-link']", priceRe: /([¥￥]?\s?\d{1,3}(?:,\d{3})+\s?円?)/, waitSel: "a[class*='title-link']", waitTimeout: 45000, retryH1: true },
  { key: "yodobashi", site: "www.yodobashi.com", startUrl: "https://www.yodobashi.com/", mode: "form",
    fill: { sel: "input#getContent, input#getJsonData, input[name=word]", word: "WH-1000XM5", enter: true },
    itemSel: "a[href*='/product']", priceRe: /([¥￥]\s?\d{1,3}(?:,\d{3})+)/, waitTimeout: 45000, retryH1: true,
    note: "实测:PC Chromium h2=ERR_HTTP2,h1=超时,真实IP直连也超时;undici(h1过TUN)可通——DOM 层按出口受限记录,API 层为该站 PC 主通道" },
  { key: "starbucks-product", site: "product.starbucks.co.jp", startUrl: "https://product.starbucks.co.jp/", mode: "form",
    preClick: "button.auxNav__iconLink.searchBtn",
    fill: { sel: "input#search-keyword, input[name=search-keyword]", word: "VIA", enter: true },
    itemSel: "a[href*='/product'], a[href*='/menu/']", priceRe: /(\d{2,4}円)/, waitTimeout: 30000,
    note: "12-17 观测自由词搜索故障(暂不可用),本轮=恢复复测;搜索框藏 slideArea 折叠面板,先点 searchBtn 展开(本轮实测校准)" },
];

for (const cfg of cfgs) {
  if (only !== "all" && only !== cfg.key) continue;
  const runId = `${ts}-crawl-${cfg.key}`;
  const steps: StepRow[] = [];
  const apiEndpoints = new Set<string>();
  let status = "success"; let failureSource = ""; let summaryParts: string[] = [];
  let browser: Browser | null = null;
  const t0 = Date.now();

  for (const attempt of [0, 1]) {
    const args = attempt === 1 ? ["--disable-http2"] : [];
    try {
      browser = await chromium.launch({ headless: true, channel: "msedge", args });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
      const page = await ctx.newPage();
      page.on("request", r => { const u = r.url(); if (/api|search|suggest|json/i.test(u) && !/\.js|\.css|\.png|\.jpg|\.woff/.test(u)) apiEndpoints.add(u.slice(0, 120)); });

      const s0 = await shot(page, cfg.site).catch(() => ({ id: "", w: 0, h: 0 }));
      const t1 = Date.now();
      await page.goto(cfg.startUrl, { timeout: 60000, waitUntil: "domcontentloaded" });
      await page.waitForTimeout(3000);
      const s1 = await shot(page, cfg.site);
      steps.push({ seq: 1, at: new Date().toISOString(), phase: "case", actionType: "crawl-goto", targetKind: "dom-playwright", strategy: "L1-crawler",
        instruction: `goto ${cfg.startUrl}${attempt ? " (--disable-http2)" : ""}`, resultStatus: "ok",
        shotW: s1.w, shotH: s1.h, imageBefore: s1.id || s0.id, screenshotBefore: s1.id, durationMs: Date.now() - t1,
        extractParams: JSON.stringify({ startUrl: cfg.startUrl, browser: `Edge headless${attempt ? " h1" : ""}` }) });

      if (cfg.preClick) {
        await page.click(cfg.preClick, { timeout: 10000 });
        await page.waitForTimeout(1200);
      }

      if (cfg.mode === "form" && cfg.fill) {
        const t2 = Date.now();
        await page.fill(cfg.fill.sel, cfg.fill.word);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(5000);
        const finalUrl = page.url();
        const s2 = await shot(page, cfg.site);
        steps.push({ seq: steps.length + 1, at: new Date().toISOString(), phase: "case", actionType: "crawl-submit", targetKind: "dom-playwright", strategy: "L1-crawler",
          instruction: `fill ${cfg.fill.sel} = "${cfg.fill.word}" + Enter`, inputValue: cfg.fill.word, resultStatus: "ok",
          shotW: s2.w, shotH: s2.h, imageBefore: s1.id, imageAfter: s2.id, screenshotBefore: s1.id, screenshotAfter: s2.id, durationMs: Date.now() - t2,
          extractParams: JSON.stringify({ fillSel: cfg.fill.sel, submit: "Enter", finalUrl }) });
      }

      const t3 = Date.now();
      if (cfg.waitSel) await page.waitForSelector(cfg.waitSel, { timeout: 3000 }).catch(() => { });
      else await page.waitForTimeout(cfg.waitTimeout ? Math.min(cfg.waitTimeout, 15000) : 8000);
      const items = await extractItems(page, cfg.itemSel, cfg.priceRe).catch(() => []);
      const withPrice = items.filter(i => i.price);
      const pageText = await page.evaluate(() => document.body.innerText.slice(0, 3000)).catch(() => "");
      const outage = /検索.*利用できない|検索機能.*障害|not available|エラーが発生/.test(pageText);
      const s3 = await shot(page, cfg.site);
      if (outage) { status = "failed"; failureSource = "site-service-outage:搜索服务仍故障(复测观测,标注时间)"; }
      else if (withPrice.length === 0 && items.length === 0) { status = "failed"; failureSource = `extract-no-hit:${cfg.itemSel} 零命中(选择器或渲染待校准)`; }
      else if (withPrice.length === 0) { status = "failed"; failureSource = "extract-price-miss:条目命中但价格未随卡爬到(爬层/选择器待校准)"; }
      const sLast = steps[steps.length - 1];
      steps.push({
        seq: steps.length + 1, at: new Date().toISOString(), phase: "case", actionType: "crawl-extract", targetKind: "dom-playwright", strategy: "L1-crawler",
        instruction: `extract ${cfg.itemSel} × ${cfg.priceRe.source}`, resultStatus: withPrice.length ? `ok(${withPrice.length})` : "miss",
        shotW: s3.w, shotH: s3.h, imageBefore: sLast.imageAfter ?? sLast.imageBefore, imageAfter: s3.id, screenshotAfter: s3.id, durationMs: Date.now() - t3,
        extractParams: JSON.stringify({ itemSel: cfg.itemSel, priceRe: cfg.priceRe.source, finalUrl: page.url() }),
        extractedData: JSON.stringify({ items, apiEndpoints: [...apiEndpoints].slice(0, 10), outage }),
        llmUsed: "deterministic-no-llm",
      });
      summaryParts = [
        `HTTP 到达 · ${attempt ? "h1 模式(--disable-http2)" : "默认 h2"}`,
        `条目 ${items.length} 条(含价 ${withPrice.length})`,
        withPrice[0] ? `首条:${withPrice[0].title.slice(0, 30)} ${withPrice[0].price}` : "无含价条目",
        apiEndpoints.size ? `发现端点 ${apiEndpoints.size} 个` : "",
      ].filter(Boolean);
      await browser.close(); browser = null;
      break;
    } catch (e) {
      if (browser) { await browser.close().catch(() => { }); browser = null; }
      const msg = (e as Error).message.split("\n")[0].slice(0, 140);
      if (attempt === 0 && cfg.retryH1) {
        console.log(`  ↷ ${cfg.key}: 默认模式失败(${msg.slice(0, 70)}),换 --disable-http2 重试`);
        continue;
      }
      status = "failed"; failureSource = `egress:${msg.slice(0, 90)}`;
      steps.push({ seq: steps.length + 1, at: new Date().toISOString(), phase: "case", actionType: "crawl-goto", targetKind: "dom-playwright", strategy: "L1-crawler", instruction: `goto ${cfg.startUrl}`, resultStatus: "ERR", error: msg, durationMs: Date.now() - t0 });
      break;
    }
  }

  const durationMs = Date.now() - t0;
  const { id: chainId, existed } = insertChain(db, {
    runId, site: cfg.site, urlStart: cfg.startUrl, purpose: "shopping",
    deviceModel: "PC (Win11)", deviceId: "local-pc", resolution: steps[0]?.shotW ? `${steps[0].shotW}x${steps[0].shotH}` : "",
    browser: `Edge headless (Playwright)`, channel: "web-playwright", strategy: "L1-crawler-dom",
    model: "none", modelFamily: "none", methodologyVersion: "v3-api-first",
    status, failureSource, durationMs, summary: summaryParts.join(" · ") || `失败:${failureSource}`,
    evidenceDir: `sites/evidence/${cfg.site}`, caseFile: "scripts/dom-crawl.mts",
    meta: JSON.stringify({ layer: "L1-crawler", crawlAt: new Date().toISOString(), userDirective: "API→DOM→GUI(2026-12-18)", note: cfg.note ?? "" }),
    llmExtract: "deterministic-no-llm", apiUsed: [...apiEndpoints].slice(0, 5).join(" | "),
    strategyType: "crawler", path: JSON.stringify({ startUrl: cfg.startUrl, itemSel: cfg.itemSel, fill: cfg.fill?.sel ?? "" }),
  });
  if (!existed) {
    insertSteps(db, chainId, steps);
    bumpImageRefs(db, steps.flatMap(s => [s.imageBefore ?? "", s.imageAfter ?? ""]).filter(Boolean) as string[]);
    const evDir = join(ROOT, "sites", "evidence", cfg.site);
    mkdirSync(evDir, { recursive: true });
    writeFileSync(join(evDir, `${runId}.md`), [
      `# ${cfg.site} · DOM 爬虫 ${runId}`, "",
      `- ${summaryParts.join(" · ") || failureSource}`, `- 状态:${status}${failureSource ? ` · 失败源:${failureSource}` : ""}`,
      `- 链路:\`${cfg.startUrl}\`${cfg.fill ? ` → 填 \`${cfg.fill.sel}\`="${cfg.fill.word}" + Enter` : ""}`,
      `- 选择器:条目 \`${cfg.itemSel}\` · 价格 \`/${cfg.priceRe.source}/\`(向上爬 6 层容器)`,
      `- 云端库:db/ops.sqlite chains#${chainId}(strategy_type=crawler,零 LLM)`,
      `- 发现的 XHR 端点(反哺 L0 API 层):`, ...[...apiEndpoints].slice(0, 10).map(u => `  - ${u}`), "",
      `## 提取结果`, "", "```json", JSON.stringify(JSON.parse(steps.find(s => s.extractedData)?.extractedData ?? "{}"), null, 1).slice(0, 2000), "```",
    ].join("\n"));
  }
  console.log(`[${status === "success" ? "✓" : "✗"}] ${cfg.site.padEnd(28)} ${(summaryParts.join(" · ") || failureSource).slice(0, 120)}${existed ? "(已在库)" : ""} · ${durationMs}ms`);
}

db.close();
console.log("\nL1 DOM 爬虫层完成 → 下一步 L2 GUI(midscene 模型驱动,先 npm run check:model)");
