/**
 * 40 站可达性普查(《GUIAgent_日本网站达标评估与复测清单_20261213》)
 * 星巴克(客户点名)置顶;逐站记录 HTTP/最终URL/标题/DataDome 痕迹/截图
 * 判定分四档:可达 / DataDome·403 拦截 / 网络失败(出口) / 站点错误
 * 运行:node src/demo/probe-sites.mts(出口:当前 Heysocks 节点,报告如实标注)
 */
import { chromium, type Page } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT_DIR = join(ROOT, "demo_out", "sweep");
mkdirSync(OUT_DIR, { recursive: true });

/** 站点表:编号/名称/入口 URL(URL 为尽力核实值,最终 URL 列自证重定向) */
const SITES: Array<{ key: string; group: string; name: string; url: string }> = [
  { key: "S00", group: "点名", name: "星巴克日本商城", url: "https://store.dsc.starbucks.co.jp/" },
  { key: "G01", group: "购物", name: "乐天市场", url: "https://search.rakuten.co.jp/" },
  { key: "G02", group: "购物", name: "Amazon日本", url: "https://www.amazon.co.jp/" },
  { key: "G03", group: "购物", name: "Yahoo!购物", url: "https://shopping.yahoo.co.jp/" },
  { key: "G04", group: "购物", name: "Yodobashi", url: "https://www.yodobashi.com/" },
  { key: "G05", group: "购物", name: "Biccamera", url: "https://www.biccamera.com/" },
  { key: "G06", group: "购物", name: "Joshin", url: "https://www.joshin.co.jp/" },
  { key: "G07", group: "购物", name: "Yamada", url: "https://www.yamada-denki.jp/" },
  { key: "G08", group: "购物", name: "UNIQLO", url: "https://www.uniqlo.com/jp/" },
  { key: "G09", group: "购物", name: "GU", url: "https://www.gu-global.com/jp/" },
  { key: "G10", group: "购物", name: "Nitori", url: "https://www.nitori.co.jp/" },
  { key: "G11", group: "购物", name: "Loft", url: "https://www.loft.co.jp/" },
  { key: "G12", group: "购物", name: "Hands", url: "https://hands.net/" },
  { key: "G13", group: "购物", name: "IKEA日本", url: "https://www.ikea.com/jp/" },
  { key: "G14", group: "购物", name: "ZOZOTOWN", url: "https://zozotown.jp/" },
  { key: "G15", group: "购物", name: "Qoo10", url: "https://www.qoo10.jp/" },
  { key: "G16", group: "购物", name: "Bellemaison", url: "https://www.bellemaison.co.jp/" },
  { key: "G17", group: "购物", name: "Nissen", url: "https://www.nissen.co.jp/" },
  { key: "G18", group: "购物", name: "Dinos", url: "https://www.dinos.co.jp/" },
  { key: "G19", group: "购物", name: "Belluna", url: "https://www.belluna.co.jp/" },
  { key: "G20", group: "购物", name: "赤ちゃん本舗", url: "https://www.akachan.co.jp/" },
  { key: "Y01", group: "预约", name: "Tabelog", url: "https://tabelog.com/" },
  { key: "Y02", group: "预约", name: "HotPepper餐厅", url: "https://www.hotpepper.jp/" },
  { key: "Y03", group: "预约", name: "一休餐厅", url: "https://restaurant.ikyu.com/" },
  { key: "Y04", group: "预约", name: "TableCheck", url: "https://www.tablecheck.com/" },
  { key: "Y05", group: "预约", name: "乐天Gurunavi", url: "https://www.gurunavi.com/" },
  { key: "Y06", group: "预约", name: "OZmall", url: "https://www.ozmall.co.jp/" },
  { key: "Y07", group: "预约", name: "Hitosara", url: "https://hitosara.com/" },
  { key: "Y08", group: "预约", name: "Retty", url: "https://retty.me/" },
  { key: "Y09", group: "预约", name: "Jalan", url: "https://www.jalan.net/" },
  { key: "Y10", group: "预约", name: "乐天旅游", url: "https://travel.rakuten.co.jp/" },
  { key: "Y11", group: "预约", name: "一休酒店", url: "https://www.ikyu.com/" },
  { key: "Y12", group: "预约", name: "Yahoo!旅游", url: "https://travel.yahoo.co.jp/" },
  { key: "Y13", group: "预约", name: "JTB", url: "https://www.jtb.co.jp/" },
  { key: "Y14", group: "预约", name: "Rurubu", url: "https://www.rurubu.jp/" },
  { key: "Y15", group: "预约", name: "近畿日本旅游", url: "https://www.knt.co.jp/" },
  { key: "Y16", group: "预约", name: "日本旅行", url: "https://www.nta.co.jp/" },
  { key: "Y17", group: "预约", name: "HotPepper美容", url: "https://beauty.hotpepper.jp/" },
  { key: "Y18", group: "预约", name: "乐天美容", url: "https://beauty.rakuten.co.jp/" },
  { key: "Y19", group: "预约", name: "minimo", url: "https://minimo.jp/" },
  { key: "Y20", group: "预约", name: "EPARK", url: "https://www.epark.jp/" },
];

interface Row { key: string; group: string; name: string; url: string; status: string; finalUrl: string; title: string; verdict: string; shot: string }

/** 单站探测:goto → 稳定 → 状态/标题/DataDome 检测 → 截图留证 */
async function probeSite(page: Page, s: { key: string; group: string; name: string; url: string }): Promise<Row> {
  const row: Row = { ...s, status: "n/a", finalUrl: "", title: "", verdict: "", shot: `sweep/${s.key}.png` };
  try {
    const res = await page.goto(s.url, { timeout: 25000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    row.status = String(res?.status() ?? "n/a");
    row.finalUrl = page.url().replace("https://", "").replace("http://", "").slice(0, 56);
    try { row.title = (await page.title()).slice(0, 40); } catch { row.title = ""; }
    const body = await page.content();
    const dome = /captcha-delivery|datadome|_dd_s|Please enable JS/i.test(body);
    if (row.status === "403" || dome) row.verdict = "DataDome/403 拦截(留证,不重试不绕过)";
    else if (/^5\d\d$/.test(row.status)) row.verdict = `站点错误(HTTP ${row.status},另批复测)`;
    else row.verdict = `可达(HTTP ${row.status})`;
  } catch (e) {
    row.verdict = `网络失败(${(e as Error).message.split("\n")[0].replace("page.goto: ", "").slice(0, 44)})`;
    try { row.finalUrl = page.url().replace("https://", "").slice(0, 56); } catch { /* 忽略 */ }
  }
  await page.screenshot({ path: join(OUT_DIR, `${s.key}.png`) }).catch(() => {});
  console.log(`  ${s.key} ${s.name.padEnd(8)} ${row.status.padEnd(4)} ${row.verdict.slice(0, 50)}`);
  return row;
}

console.log(`===== 40 站可达性普查(${SITES.length} 站,含星巴克点名置顶) =====`);
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const rows: Row[] = [];
for (const s of SITES) {
  /* 每站独立 context = 干净档案(无痕等效),互不串 cookie */
  const ctx = await browser.newContext({ locale: "ja-JP", viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  rows.push(await probeSite(page, s));
  await ctx.close();
}
await browser.close();

/* Markdown 证据报告 */
const stamp = new Date().toISOString().slice(0, 19).replace("T", " ");
const md = [
  `# 40 站可达性普查 · ${stamp}`,
  ``,
  `环境:PC(Playwright + Edge 无头,每站干净档案=无痕等效)· 出口:当前 Heysocks 节点(未切换)`,
  `口径:入口可达性级探测,非业务流程验证;URL 为尽力核实值,「最终URL」列自证重定向;`,
  `拦截站按铁律留证终止,不重试不绕过;网络失败多为出口路径问题,换节点/换出口后复测。`,
  ``,
  `| 编号 | 分组 | 站点 | HTTP | 最终URL | 标题 | 判定 | 截图 |`,
  `|---|---|---|---|---|---|---|---|`,
  ...rows.map((r) => `| ${r.key} | ${r.group} | ${r.name} | ${r.status} | ${r.finalUrl} | ${r.title} | ${r.verdict} | ${r.shot} |`),
  ``,
  `汇总:可达 ${rows.filter((r) => r.verdict.startsWith("可达")).length} · 拦截 ${rows.filter((r) => r.verdict.includes("拦截")).length} · 网络失败 ${rows.filter((r) => r.verdict.startsWith("网络失败")).length} · 站点错误 ${rows.filter((r) => r.verdict.startsWith("站点错误")).length} / 共 ${rows.length}`,
].join("\n");
writeFileSync(join(ROOT, "demo_out", "site_sweep_20261217.md"), md, "utf-8");
console.log(`\n报告: demo_out/site_sweep_20261217.md · 截图: demo_out/sweep/`);
