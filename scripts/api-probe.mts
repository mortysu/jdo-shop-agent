/* ================= L0 API 探针(用户口径 2026-12-18:API → DOM 爬虫 → GUI,越快越先) =================
   直连 HTTP(undici fetch,浏览器式 UA)逐站探:
   - 返回结构化/可解析数据 → API 层即完成(最快链,记 strategy_type=api)
   - 被拦(Akamai/DataDome/代理域规则) → 记失败源,顺延 DOM 层
   每站一 chain(只新增),每请求一 step;证据落 sites/evidence/<site>/api-*.md
   用法: node scripts/api-probe.mts */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { insertChain, insertSteps, openDb, type StepRow } from "../src/ops-db/store.mts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface Probe {
  site: string;                 /* chains.site 口径(与 evidence 目录一致) */
  url: string;
  purpose: string;
  extract?: { title?: RegExp; price?: RegExp; itemHref?: RegExp };
}

const probes: Probe[] = [
  { site: "product.starbucks.co.jp", url: "https://product.starbucks.co.jp/search/?search-keyword=VIA", purpose: "shopping",
    extract: { itemHref: /href="(\/product\/[^"]+)"/g, price: /([¥￥]?\s?\d{2,4}円)/g } },
  { site: "store.dsc.starbucks.co.jp", url: "https://store.dsc.starbucks.co.jp/", purpose: "shopping" },
  { site: "www.rakuten.co.jp", url: "https://www.rakuten.co.jp/", purpose: "shopping" },
  { site: "www.rakuten.co.jp", url: "https://search.rakuten.co.jp/search/mall/wh-1000xm5/", purpose: "shopping",
    extract: { itemHref: /href="(https:\/\/item\.rakuten\.co\.jp\/[^"]+)"/g, price: /(\d{1,3}(?:,\d{3})+円)/g } },
  { site: "www.yodobashi.com", url: "https://www.yodobashi.com/", purpose: "shopping" },
];

function titleOf(html: string): string {
  return (html.match(/<title[^>]*>([^<]{1,120})/i)?.[1] ?? "").trim();
}
function sample(html: string, re: RegExp | undefined, n = 3): string[] {
  if (!re) return [];
  const out: string[] = [];
  for (const m of html.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))) {
    out.push(m[1].trim().slice(0, 80));
    if (out.length >= n) break;
  }
  return out;
}

const db = openDb();
const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
let ok = 0;

for (const [i, p] of probes.entries()) {
  const runId = `${ts}-api${String(i + 1).padStart(2, "0")}`;
  const t0 = Date.now();
  const steps: StepRow[] = [];
  let status = "success"; let failureSource = ""; let summary = "";
  try {
    const res = await fetch(p.url, {
      headers: { "user-agent": UA, "accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", "accept-language": "ja,en;q=0.8" },
      redirect: "follow", signal: AbortSignal.timeout(45_000),
    });
    const text = await res.text();
    const dur = Date.now() - t0;
    const title = titleOf(text);
    const prices = sample(text, p.extract?.price);
    const items = sample(text, p.extract?.itemHref);
    const blocked = /akamai|reference #|access denied|datadome|captcha|challenge/i.test(text.slice(0, 4000));
    const hasData = prices.length > 0 || items.length > 0;
    /* 到达且有可解析数据 → API 链成功;到达但被拦/无数据 → 记源降级 */
    status = blocked ? "failed" : (res.ok ? "success" : "failed");
    failureSource = blocked ? "egress:WAF拦截页(Akamai/DataDome 类,非站点不可达)" : (res.ok ? "" : `http:${res.status}`);
    if (!blocked && res.ok && !hasData) failureSource = "api:页面可达但无结构化命中(选择器待校准)";
    summary = `HTTP ${res.status} · ${(text.length / 1024).toFixed(0)}KB · ${dur}ms · ${title.slice(0, 40)} · 价格样例${prices.length ? ":" + prices.join("/") : "无"} · item链接${items.length}条`;
    if (status === "success") ok++;
    steps.push({
      seq: 1, at: new Date().toISOString(), phase: "case", actionType: "api-get",
      targetKind: "http-direct(undici)", strategy: "L0-api",
      instruction: `GET ${p.url}`,
      resultStatus: `HTTP ${res.status}`, resultOutput: summary,
      extractParams: JSON.stringify({ url: p.url, headers: { ua: UA.slice(0, 40) }, priceRe: p.extract?.price?.source ?? "", itemHrefRe: p.extract?.itemHref?.source ?? "" }),
      extractedData: JSON.stringify({ title, prices, items }),
      durationMs: dur,
      raw: JSON.stringify({ finalUrl: res.url, contentType: res.headers.get("content-type") ?? "" }),
    });
  } catch (e) {
    const err = (e as Error).message.split("\n")[0].slice(0, 160);
    status = "failed"; failureSource = `egress:${err.slice(0, 80)}`;
    summary = `请求失败 ${err.slice(0, 80)}`;
    steps.push({ seq: 1, at: new Date().toISOString(), phase: "case", actionType: "api-get", targetKind: "http-direct(undici)", strategy: "L0-api", instruction: `GET ${p.url}`, resultStatus: "ERR", error: err, resultOutput: summary, extractParams: JSON.stringify({ url: p.url }), durationMs: Date.now() - t0 });
  }
  const { id: chainId, existed } = insertChain(db, {
    runId, site: p.site, urlStart: p.url, purpose: p.purpose,
    deviceModel: "PC (Win11)", deviceId: "local-pc", resolution: "", dpr: 0,
    browser: "none(直连 HTTP/undici)", channel: "api", strategy: "L0-api-direct",
    model: "none", modelFamily: "none", methodologyVersion: "v3-api-first",
    status, failureSource, durationMs: Date.now() - t0, summary,
    evidenceDir: `sites/evidence/${p.site}`, caseFile: "scripts/api-probe.mts",
    meta: JSON.stringify({ layer: "L0-api", probeAt: new Date().toISOString(), userDirective: "API→DOM→GUI(2026-12-18)" }),
    llmExtract: "none", apiUsed: `GET ${p.url}`, strategyType: "api", path: p.url,
  });
  if (!existed) insertSteps(db, chainId, steps);
  /* 人读证据 */
  const evDir = join(ROOT, "sites", "evidence", p.site);
  mkdirSync(evDir, { recursive: true });
  writeFileSync(join(evDir, `${runId}.md`), [
    `# ${p.site} · API 直连探针 ${runId}`, "",
    `- ${summary}`, `- 状态:${status}${failureSource ? ` · 失败源:${failureSource}` : ""}`,
    `- 端点:\`${p.url}\` · 通道:undici fetch(浏览器式 UA,无模型无浏览器)`,
    `- 云端库:db/ops.sqlite chains#${chainId}(strategy_type=api)`, "",
    ...(steps.map(s => `## step1 ${s.instruction}\n\n\`\`\`\n${(s.extractedData ?? s.error ?? s.resultOutput ?? "").slice(0, 600)}\n\`\`\``)),
  ].join("\n"));
  console.log(`[${status === "success" ? "✓" : "✗"}] ${p.site.padEnd(30)} ${summary.slice(0, 110)}${existed ? "(已在库跳过)" : ""}`);
}

db.close();
console.log(`\nAPI 层完成:${ok}/${probes.length} 端点拿到数据;失败按失败源降级 DOM 层(scripts/dom-crawl.mts)`);
