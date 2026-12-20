/* ================= 批次 40 站单站分层探针(一次只试一个,用户口径 2026-12-18) =================
   用法: node scripts/site-probe.mts <siteKey>
   每站流程(用户优先级 API → DOM 爬虫,GUI 层按需另跑 midscene 用例):
   L0:候选 URL × undici(3 次重试,flaky 铁则)→ 活则顺手试已知搜索端点;
   L1:Chromium goto(h2 失败自动换 h1)→ 标题/价格元素/商品链接计数(DOM 可达性);
   每层一 chain 入云端库(只新增),证据落 sites/evidence/<site>/probe-*.md
   失败源三段式:现象+原因+尝试。 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { insertChain, insertSteps, openDb, type StepRow } from "../src/ops-db/store.mts";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const key = process.argv[2];
if (!key) { console.error("用法: node scripts/site-probe.mts <siteKey>(列表见脚本内 SITES)"); process.exit(1); }

interface SiteCfg { site: string; urls: string[]; search?: string; purpose: string; note?: string }
const SITES: Record<string, SiteCfg> = {
  /* ---- 购物(12-17/12-18 已跑:楽天/yodobashi/星巴克/amazon/nitori 除外) ---- */
  "yahoo-shopping": { site: "shopping.yahoo.co.jp", urls: ["https://shopping.yahoo.co.jp/"], search: "https://shopping.yahoo.co.jp/search?p=wh-1000xm5", purpose: "shopping", note: "12-17 批注:秒开可达;v2 败因=站点临时错误(另批复测)" },
  "biccamera": { site: "www.biccamera.com", urls: ["https://www.biccamera.com/"], purpose: "shopping", note: "12-17 WAF 拉黑(Client IP 141.11.131.85 遮断页留证),换节点复测" },
  "joshin": { site: "joshinweb.jp", urls: ["https://joshinweb.jp/"], purpose: "shopping", note: "12-17 真浏览器级 Akamai 拦,换节点复测" },
  "yamada": { site: "www.yamada-denki.com", urls: ["https://www.yamada-denki.com/"], purpose: "shopping", note: "12-17 TLS 协议不可达(-113);yamada-web.com 是设计公司非电商" },
  "uniqlo": { site: "www.uniqlo.com", urls: ["https://www.uniqlo.com/jp/"], purpose: "shopping", note: "v2:匹配针织衫详情=回归对照,换关键词验证" },
  "gu": { site: "www.gu-global.com", urls: ["https://www.gu-global.com/jp/", "https://www.gu-online.jp/"], purpose: "shopping", note: "v2:改相近品类词验证分类与变体选择" },
  "loft": { site: "www.loft.co.jp", urls: ["https://www.loft.co.jp/"], purpose: "shopping", note: "12-17 站点维护,恢复复测" },
  "hands": { site: "www.tokyu-hands.jp", urls: ["https://www.tokyu-hands.jp/", "https://www.hands.net/"], purpose: "shopping", note: "12-17 页面暂不可用;区分入口失效/服务错误/加载未完成" },
  "ikea": { site: "www.ikea.com", urls: ["https://www.ikea.com/jp/ja/"], purpose: "shopping", note: "v2:马克杯详情对照" },
  "zozo": { site: "zozo.jp", urls: ["https://zozo.jp/"], purpose: "shopping", note: "12-17 真浏览器级 Akamai(Access Denied #18.547a…),换节点复测" },
  "qoo10": { site: "www.qoo10.jp", urls: ["https://www.qoo10.jp/"], purpose: "shopping", note: "12-17 平板连接被关(ERR-100);v2:促销浮层关后重定位" },
  "bellemaison": { site: "www.bellemaison.jp", urls: ["https://www.bellemaison.jp/"], purpose: "shopping", note: "12-17 服务器拒绝访问,核对测试环境批准条件" },
  "nissen": { site: "www.nissen.co.jp", urls: ["https://www.nissen.co.jp/", "https://shop.nissen.co.jp/"], purpose: "shopping", note: "12-17 服务器拒绝访问;人工对照口径单列" },
  "dinos": { site: "www.dinos.co.jp", urls: ["https://www.dinos.co.jp/"], purpose: "shopping", note: "v2:椅子搜索命中坐垫教训=详情核对主品类,多候选问用户" },
  "belluna": { site: "www.belluna.co.jp", urls: ["https://www.belluna.co.jp/", "https://www.belluna.jp/"], purpose: "shopping", note: "v2:弹窗影响输入焦点=弹窗消失后重取焦点回读搜索词" },
  "akachan": { site: "www.akachan.co.jp", urls: ["https://www.akachan.co.jp/", "https://www.akachanhonpo.co.jp/"], purpose: "shopping", note: "v2:购物浮层影响焦点=核对浮层与背景输入层级" },
  /* ---- 预约 ---- */
  "tabelog": { site: "tabelog.com", urls: ["https://tabelog.com/"], purpose: "reservation", note: "v2:人机验证拦截=记录验证页停手,交用户后记辅助流程" },
  "hotpepper-gourmet": { site: "www.hotpepper.jp", urls: ["https://www.hotpepper.jp/"], purpose: "reservation", note: "12-17 可达(2.7s);v2:地区选项选中值+搜索按钮可用状态" },
  "ikyu-restaurant": { site: "restaurant.ikyu.com", urls: ["https://restaurant.ikyu.com/"], purpose: "reservation", note: "v2:误开地区面板=核对店名输入框与地区按钮标签" },
  "tablecheck": { site: "www.tablecheck.com", urls: ["https://www.tablecheck.com/ja"], purpose: "reservation", note: "v2:误开菜系=区分店名与菜系,建议项匹配" },
  "gurunavi": { site: "www.gnavi.co.jp", urls: ["https://www.gnavi.co.jp/"], purpose: "reservation", note: "v2:加载等待耗尽=搜索控件何时可交互" },
  "ozmall": { site: "www.ozmall.co.jp", urls: ["https://www.ozmall.co.jp/"], purpose: "reservation", note: "12-17 403 拒绝访问,核对环境与授权入口" },
  "hitosara": { site: "www.hitosara.com", urls: ["https://www.hitosara.com/"], purpose: "reservation", note: "12-17 403/网络错误,分开统计拒绝与断网" },
  "retty": { site: "retty.me", urls: ["https://retty.me/"], purpose: "reservation", note: "v2:核对候选类型(门店名与分店地址)" },
  "jalan": { site: "www.jalan.net", urls: ["https://www.jalan.net/"], purpose: "reservation", note: "v2:搜索面板是否展开,目标字段可编辑" },
  "rakuten-travel": { site: "travel.rakuten.co.jp", urls: ["https://travel.rakuten.co.jp/"], purpose: "reservation", note: "v2:模型坐标越界=越界拒绝执行,禁裁到屏幕边缘" },
  "ikyu-hotel": { site: "www.ikyu.com", urls: ["https://www.ikyu.com/"], purpose: "reservation", note: "v2:区分搜索入口与展开后的真实输入框" },
  "yahoo-travel": { site: "travel.yahoo.co.jp", urls: ["https://travel.yahoo.co.jp/"], purpose: "reservation", note: "v2:断连后服务端无上报仍结束,恢复后不重复执行" },
  "jtb": { site: "www.jtb.co.jp", urls: ["https://www.jtb.co.jp/"], purpose: "reservation", note: "v2:模型接口超时=保留请求开始/超时/最终状态,用量缺失单标" },
  "rurubu": { site: "www.rurubu.travel", urls: ["https://www.rurubu.travel/"], purpose: "reservation", note: "v2:首个模型请求超时=区分未进站与站内失败" },
  "knt": { site: "www.knt.co.jp", urls: ["https://www.knt.co.jp/"], purpose: "reservation", note: "v2:选错下拉框=核对标签/候选值/选后回显" },
  "nta": { site: "www.nihon-ryoko.co.jp", urls: ["https://www.nihon-ryoko.co.jp/"], purpose: "reservation", note: "v2:未切酒店标签=看当前选中标签和表单内容再输入" },
  "hotpepper-beauty": { site: "beauty.hotpepper.jp", urls: ["https://beauty.hotpepper.jp/"], purpose: "reservation", note: "v2:店名输入框+输入后关键词回显" },
  "rakuten-beauty": { site: "beauty.rakuten.co.jp", urls: ["https://beauty.rakuten.co.jp/", "https://salon-search.beauty.rakuten.co.jp/"], purpose: "reservation", note: "v2:区分地区/车站/店名三种控件" },
  "minimo": { site: "minimo.jp", urls: ["https://minimo.jp/"], purpose: "reservation", note: "v2:误开日期弹窗=区分日期与搜索控件" },
  "epark": { site: "www.epark.jp", urls: ["https://www.epark.jp/"], purpose: "reservation", note: "12-17 403 拒绝,按约定交接或终止" },
};
const cfg = SITES[key];
if (!cfg) { console.error(`未知 siteKey:${key}。可用:${Object.keys(SITES).join(", ")}`); process.exit(1); }

const db = openDb();
const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const runId = `${ts}-${key}`;
const steps: StepRow[] = [];
let status = "failed"; let failureSource = ""; let summary = "";
let apiEndpoints: string[] = [];
let aliveUrl = ""; let aliveTitle = ""; let aliveBytes = 0; let aliveMs = 0;

/* ---- L0:undici × 候选 URL × 3 重试(flaky 铁则) ---- */
const t0 = Date.now();
for (const u of cfg.urls) {
  for (let i = 0; i < 3; i++) {
    const ts0 = Date.now();
    try {
      const r = await fetch(u, { headers: { "user-agent": UA, "accept-language": "ja,en;q=0.8" }, signal: AbortSignal.timeout(20000), redirect: "follow" });
      const t = await r.text();
      const title = (t.match(/<title[^>]*>([^<]{1,100})/i)?.[1] ?? "").trim();
      const blocked = /akamai|access denied|datadome|captcha|challenge|blocked|遮断|アクセスを遮断/i.test(t.slice(0, 4000) + title);
      const priceHits = (t.match(/\d{1,3}(?:,\d{3})+円|[¥￥]\s?\d[\d,]+/g) ?? []).length;
      steps.push({ seq: steps.length + 1, at: new Date().toISOString(), phase: "case", actionType: "api-get", targetKind: "http-direct(undici)", strategy: "L0-api", instruction: `GET ${u}${i ? ` (重试${i})` : ""}`, resultStatus: `HTTP ${r.status}`, resultOutput: `${title.slice(0, 60)} · ${(t.length / 1024).toFixed(0)}KB · 价格${priceHits}处`, extractParams: JSON.stringify({ url: u, finalUrl: r.url }), durationMs: Date.now() - ts0 });
      if (r.ok && !blocked && t.length > 20000) { aliveUrl = r.url; aliveTitle = title; aliveBytes = t.length; aliveMs = Date.now() - t0; break; }
      if (blocked) { failureSource = `egress:WAF拦截(${title.slice(0, 30) || "Akamai/DataDome 类拦截页"})`; break; }
      if (i === 2) failureSource = `http:${r.status}(页面${(t.length / 1024).toFixed(0)}KB)`;
    } catch (e) {
      const err = (e as Error).cause?.code ?? (e as Error).message;
      if (i === 2) { failureSource = `egress:${String(err).slice(0, 60)}(undici 3 连败)`; steps.push({ seq: steps.length + 1, at: new Date().toISOString(), phase: "case", actionType: "api-get", targetKind: "http-direct(undici)", strategy: "L0-api", instruction: `GET ${u}`, resultStatus: "ERR×3", error: String(err).slice(0, 120), durationMs: Date.now() - ts0 }); }
      else await new Promise(s => setTimeout(s, 2500));
    }
  }
  if (aliveUrl) break;
}
/* L0 活 → 顺手试已知搜索端点(纯加餐,Yahoo 目前唯一) */
if (aliveUrl && cfg.search) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(cfg.search, { headers: { "user-agent": UA, "accept-language": "ja" }, signal: AbortSignal.timeout(25000) });
      const t = await r.text();
      const title = (t.match(/<title[^>]*>([^<]{1,80})/i)?.[1] ?? "").trim();
      const priceHits = (t.match(/\d{1,3}(?:,\d{3})+円/g) ?? []).length;
      steps.push({ seq: steps.length + 1, at: new Date().toISOString(), phase: "case", actionType: "api-get", targetKind: "http-direct(undici)", strategy: "L0-api", instruction: `GET ${cfg.search}`, resultStatus: `HTTP ${r.status}`, resultOutput: `${title.slice(0, 50)} · 价格${priceHits}处`, extractedData: JSON.stringify({ priceHits }), extractParams: JSON.stringify({ url: cfg.search }), durationMs: 0 });
      if (r.ok && priceHits > 0) { status = "success"; summary = `L0 搜索直达:${title.slice(0, 40)} 价格${priceHits}处`; }
      break;
    } catch { if (i === 2) break; await new Promise(s => setTimeout(s, 2500)); }
  }
}
if (aliveUrl && status !== "success") { status = "success"; summary = `L0 顶页可达:${aliveTitle.slice(0, 44)} · ${(aliveBytes / 1024).toFixed(0)}KB · ${aliveMs}ms`; }
if (!aliveUrl) summary = `L0 不通:${failureSource}`;

/* ---- L1:Chromium(h2 失败自动换 h1)——L0 活或「拦但真浏览器可能过」都跑 ---- */
if (aliveUrl || /WAF|403/i.test(failureSource)) {
  for (const attempt of [0, 1]) {
    try {
      const b = await chromium.launch({ headless: true, channel: "msedge", args: attempt ? ["--disable-http2"] : [] });
      const p = await (await b.newContext({ locale: "ja-JP", viewport: { width: 1280, height: 900 } })).newPage();
      p.on("request", r => { const u = r.url(); if (/api|search|suggest|json/i.test(u) && !/\.(js|css|png|jpg|woff)/.test(u)) apiEndpoints.push(u.slice(0, 110)); });
      const tl = Date.now();
      await p.goto(aliveUrl || cfg.urls[0], { timeout: 45000, waitUntil: "domcontentloaded" });
      await p.waitForTimeout(4000);
      const info = await p.evaluate(() => ({
        title: document.title.slice(0, 80),
        prices: (document.body.innerText.match(/\d{1,3}(?:,\d{3})+円/g) ?? []).length,
        inputs: [...document.querySelectorAll("input[type=search],input[type=text]")]?.filter(i => i.offsetParent)?.length ?? 0,
        productLinks: (document.documentElement.outerHTML.match(/\/(product|item|dp|goods|detail)[/=]/g) ?? []).length,
      })).catch(() => ({ title: "", prices: 0, inputs: 0, productLinks: 0 }));
      steps.push({ seq: steps.length + 1, at: new Date().toISOString(), phase: "case", actionType: "crawl-goto", targetKind: "dom-playwright", strategy: "L1-crawler", instruction: `Chromium goto${attempt ? "(h1)" : ""} ${aliveUrl || cfg.urls[0]}`, resultStatus: "ok", resultOutput: JSON.stringify(info), extractParams: JSON.stringify({ h1: !!attempt }), durationMs: Date.now() - tl, llmUsed: "deterministic-no-llm" });
      if (info.prices > 0 || info.productLinks > 0) { status = "success"; summary += ` · L1 DOM ✓(价${info.prices}/商品链${info.productLinks}/输入框${info.inputs})`; }
      else summary += ` · L1 DOM 空页(价0/链0/输入框${info.inputs})——渲染或结构待校准`;
      await b.close();
      break;
    } catch (e) {
      const msg = (e as Error).message.split("\n")[0].slice(0, 100);
      if (attempt === 0 && /ERR_HTTP2|protocol error/i.test(msg)) continue;
      summary += ` · L1 DOM ✗(${msg.slice(0, 50)})`;
      break;
    }
  }
}

/* ---- 入库 + 证据 ---- */
const durationMs = Date.now() - t0;
const { id: chainId, existed } = insertChain(db, {
  runId, site: cfg.site, urlStart: cfg.urls[0], purpose: cfg.purpose,
  deviceModel: "PC (Win11)", deviceId: "local-pc", resolution: "", dpr: 0,
  browser: `undici + Edge headless(Playwright)`, channel: "api+web-playwright", strategy: "L0+L1-probe",
  model: "none", modelFamily: "none", methodologyVersion: "v3-api-first",
  status, failureSource: status === "success" ? "" : failureSource, durationMs, summary,
  evidenceDir: `sites/evidence/${cfg.site}`, caseFile: "scripts/site-probe.mts",
  meta: JSON.stringify({ layer: "L0+L1", probeAt: new Date().toISOString(), userDirective: "API→DOM→GUI,一次一站(2026-12-18)", note: cfg.note ?? "" }),
  llmExtract: "none", apiUsed: (aliveUrl || cfg.urls[0]) + (cfg.search ? ` + ${cfg.search}` : ""), strategyType: "api", path: aliveUrl || cfg.urls[0],
});
if (!existed) insertSteps(db, chainId, steps);
const evDir = join(ROOT, "sites", "evidence", cfg.site);
mkdirSync(evDir, { recursive: true });
writeFileSync(join(evDir, `${runId}.md`), [
  `# ${cfg.site} · 单站探针 ${runId}`, "",
  `- ${summary}`, `- 状态:${status}${failureSource ? ` · 失败源:${failureSource}` : ""}`,
  `- v2 批注:${cfg.note ?? "—"}`, `- 云端库:chains#${chainId}(strategy_type=api,零 LLM)`,
  `- 发现端点:`, ...apiEndpoints.slice(0, 8).map(u => `  - ${u}`), "",
  ...steps.map(s => `## ${s.instruction}\n\n- ${s.resultStatus} · ${s.resultOutput ?? s.error ?? ""}`),
].join("\n"));
db.close();
console.log(`[${status === "success" ? "✓" : "✗"}] ${cfg.site.padEnd(30)} ${summary.slice(0, 110)} · ${durationMs}ms${existed ? "(已在库)" : ""}`);
