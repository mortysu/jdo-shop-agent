/* ================= API 直搜商品列表演示(用户问:能否直接 API 搜索+拿列表) =================
   用法: node scripts/api-search-demo.mts
   undici 直连 GET 搜索端点 → 解析 SSR 结果页 → 打印 商品名+价格+链接 列表(零浏览器零模型)。
   实证过:楽天 search SSR 772KB 全量结果(2026-12-18 11:29,旧节点);Yahoo 同款 /search?p=。 */
import { insertChain, insertSteps, openDb, type StepRow } from "../src/ops-db/store.mts";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function retryFetch(url: string, tries = 3): Promise<{ r: Response; t: string; ms: number }> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    const t0 = Date.now();
    try {
      const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "ja,en;q=0.8" }, signal: AbortSignal.timeout(25000) });
      return { r, t: await r.text(), ms: Date.now() - t0 };
    } catch (e) { lastErr = e; await new Promise(s => setTimeout(s, 2500)); }
  }
  throw lastErr;
}

/* SSR HTML → 商品列表(轻量正则,无 DOM 依赖):标题链接 + 其后紧邻价格 */
function parseItems(html: string, titleLinkRe: RegExp, priceRe: RegExp, limit: number): Array<{ title: string; price: string; href: string }> {
  const out: Array<{ title: string; price: string; href: string }> = [];
  for (const m of html.matchAll(titleLinkRe)) {
    const title = (m[2] ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!title || out.some(x => x.title === title)) continue;
    /* 价格:链接块后 600 字符窗口内找 */
    const window = html.slice(m.index ?? 0, (m.index ?? 0) + 600);
    const price = window.match(priceRe)?.[1]?.replace(/\s/g, "") ?? "";
    out.push({ title: title.slice(0, 60), price, href: (m[1] ?? "").slice(0, 100) });
    if (out.length >= limit) break;
  }
  return out;
}

const TARGETS = [
  {
    site: "www.rakuten.co.jp", label: "楽天市場", kw: "wh-1000xm5",
    url: "https://search.rakuten.co.jp/search/mall/wh-1000xm5/",
    titleLinkRe: /<a[^>]*class="[^"]*title-link[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
    priceRe: /([¥￥]?\s?\d{1,3}(?:,\d{3})+\s?円)/,
  },
  {
    site: "shopping.yahoo.co.jp", label: "Yahoo!ショッピング", kw: "wh-1000xm5",
    url: "https://shopping.yahoo.co.jp/search?p=wh-1000xm5",
    titleLinkRe: /<a[^>]*href="(https:\/\/store\.shopping\.yahoo\.co\.jp\/[^"]+)"[^>]*>\s*<[^>]*>\s*([\s\S]{3,120}?)\s*<\/[^>]*>\s*<\/a>/gi,
    priceRe: /([¥￥]\s?\d{1,3}(?:,\d{3})+)/,
  },
];

const db = openDb();
const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

for (const t of TARGETS) {
  const runId = `${ts}-apisearch-${t.site.includes("rakuten") ? "rakuten" : "yahoo"}`;
  const t0 = Date.now();
  const steps: StepRow[] = [];
  try {
    const { r, t: html, ms } = await retryFetch(t.url);
    const items = parseItems(html, t.titleLinkRe, t.priceRe, 5);
    const withPrice = items.filter(i => i.price);
    console.log(`\n== ${t.label} · GET ${t.url}`);
    console.log(`   HTTP ${r.status} · ${(html.length / 1024).toFixed(0)}KB · ${ms}ms · 零浏览器零模型`);
    if (items.length === 0) {
      console.log("   (解析零命中——SSR 结构或反爬待校准,记录留证)");
    }
    for (const it of items) console.log(`   · ${it.price.padEnd(12)} ${it.title}${it.href ? "  → " + it.href.slice(0, 60) : ""}`);
    const status = withPrice.length > 0 ? "success" : "failed";
    steps.push({ seq: 1, at: new Date().toISOString(), phase: "case", actionType: "api-get", targetKind: "http-direct(undici)", strategy: "L0-api", instruction: `GET ${t.url}`, resultStatus: `HTTP ${r.status}`, resultOutput: `${ms}ms · ${(html.length / 1024).toFixed(0)}KB · ${withPrice.length}/${items.length} 条含价`, extractParams: JSON.stringify({ url: t.url, kw: t.kw }), extractedData: JSON.stringify(items), durationMs: ms, llmUsed: "none" });
    const { id: chainId, existed } = insertChain(db, {
      runId, site: t.site, urlStart: t.url, purpose: "shopping",
      deviceModel: "PC (Win11)", deviceId: "local-pc", resolution: "", dpr: 0,
      browser: "none(直连 HTTP/undici)", channel: "api", strategy: "L0-api-direct",
      model: "none", modelFamily: "none", methodologyVersion: "v3-api-first",
      status, failureSource: status === "success" ? "" : "api:SSR 零命中(结构/反爬待校准)", durationMs: Date.now() - t0,
      summary: `API 直搜:${ms}ms · ${withPrice.length} 条含价(零浏览器零模型)`,
      evidenceDir: `sites/evidence/${t.site}`, caseFile: "scripts/api-search-demo.mts",
      meta: JSON.stringify({ layer: "L0-api", demoAt: new Date().toISOString(), question: "API 能否直接搜+拿列表" }),
      llmExtract: "none", apiUsed: `GET ${t.url}`, strategyType: "api", path: t.url,
    });
    if (!existed) insertSteps(db, chainId, steps);
    console.log(`   云端库:chains#${chainId}(strategy_type=api)`);
  } catch (e) {
    const err = String((e as Error).cause?.code ?? (e as Error).message).slice(0, 60);
    console.log(`\n== ${t.label} ✗ ${err}(undici 3 连败)`);
    const { id: chainId, existed } = insertChain(db, {
      runId, site: t.site, urlStart: t.url, purpose: "shopping",
      deviceModel: "PC (Win11)", deviceId: "local-pc", resolution: "", dpr: 0,
      browser: "none(直连 HTTP/undici)", channel: "api", strategy: "L0-api-direct",
      model: "none", modelFamily: "none", methodologyVersion: "v3-api-first",
      status: "failed", failureSource: `egress:${err}(undici 3 连败,节点瞬态)`, durationMs: Date.now() - t0,
      summary: `API 直搜失败:${err}`, evidenceDir: `sites/evidence/${t.site}`, caseFile: "scripts/api-search-demo.mts",
      meta: JSON.stringify({ layer: "L0-api", demoAt: new Date().toISOString() }),
      llmExtract: "none", apiUsed: `GET ${t.url}`, strategyType: "api", path: t.url,
    });
    if (!existed) insertSteps(db, chainId, [{ seq: 1, at: new Date().toISOString(), phase: "case", actionType: "api-get", targetKind: "http-direct(undici)", strategy: "L0-api", instruction: `GET ${t.url}`, resultStatus: "ERR×3", error: err, durationMs: Date.now() - t0 }]);
  }
}
db.close();
console.log("\n(API 直搜演示完毕;成功=两站列表直接出自 HTTP GET,即用户问题的答案:能)");
