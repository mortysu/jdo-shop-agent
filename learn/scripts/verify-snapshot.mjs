/**
 * 浏览器验收静态快照：对纯静态托管的快照做端到端检查
 * （矩阵 / 人工整理标注 / 站点筛选 / 方法筛选按尝试站点且含 DOM / 无证据格 / 详情+图片 / 目标声明 /
 *  历史跳转 / 无效 seq / 零步骤运行 / 演示数据隔离 / 0 个失败请求）。
 * 用法：先起一个静态服务器指向快照目录，再 node scripts/verify-snapshot.mjs http://127.0.0.1:PORT/learn/
 * 参数：argv[2] 快照首页地址（带尾斜杠）。返回：进程退出码 0 全部通过；否则打印问题清单并非 0 退出。
 */
import { chromium } from "playwright";
import { existsSync } from "node:fs";
const BROWSER = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const base = process.argv[2] ?? "http://127.0.0.1:4399/learn/";
const browser = await chromium.launch({ headless: true, executablePath: BROWSER, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); };
const failedRequests = [];
page.on("requestfailed", (r) => failedRequests.push(`${r.method()} ${r.url()} -> ${r.failure()?.errorText}`));
page.on("response", (r) => { if (r.status() >= 400 && !r.url().endsWith("favicon.ico")) failedRequests.push(`${r.status()} ${r.url()}`); });

// 1. 矩阵加载（活库快照）
await page.goto(`${base}?view=matrix&source=sqlite`, { waitUntil: "networkidle" });
await page.waitForSelector("table.matrix-table");
const rows = await page.locator("tbody tr[data-site]").count();
check(rows === 17, `矩阵应有 17 行，实际 ${rows}`);
check((await page.title()).includes("快照"), "标题应带「快照」");
// 真实数据：人工整理总表显示并标注日期；首选列固定「探索中」（历史最快单列，不当首选）
check((await page.locator(".master-table-card").count()) === 1, "真实数据矩阵应显示一份全站分层总表");
const masterText = await page.locator(".master-table-card").innerText();
check(masterText.includes("人工整理") && masterText.includes("2026-12-18"), "总表应标明人工整理与数据日期 2026-12-18");
const pills = await page.locator("tbody tr[data-site] .method-pill").allInnerTexts();
check(pills.length === 17 && pills.every((text) => text.trim() === "探索中"), `首选方法应全部为探索中，实际：${[...new Set(pills.map((t) => t.trim()))].join(",")}`);

// 2. 筛选在浏览器端复刻：按站点筛选 → 1 行
await page.selectOption('select[data-filter="site"]', "www.rakuten.co.jp");
await page.waitForFunction(() => document.querySelectorAll("tbody tr[data-site]").length === 1);
check((await page.locator("tbody tr[data-site]").first().getAttribute("data-site")) === "www.rakuten.co.jp", "站点筛选应只剩乐天");

// 2b. 方法筛选：选项含 DOM；按实际尝试过 DOM 的站点筛（楽天 / Yodobashi / 星巴克商品目录 3 站），不能为空
await page.goto(`${base}?view=matrix&source=sqlite`, { waitUntil: "networkidle" });
await page.waitForSelector("table.matrix-table");
const methodOpts = await page.locator('select[data-filter="methodType"] option').evaluateAll((els) => els.map((el) => el.value));
check(methodOpts.includes("dom"), `方法筛选选项应包含 dom，实际：${methodOpts.join(",")}`);
await page.selectOption('select[data-filter="methodType"]', "dom");
await page.waitForFunction(() => document.querySelectorAll("tbody tr[data-site]").length === 3);
const domRows = await page.locator("tbody tr[data-site]").evaluateAll((els) => els.map((el) => el.getAttribute("data-site") ?? "").sort());
const expectedDom = ["www.rakuten.co.jp", "www.yodobashi.com", "product.starbucks.co.jp"].sort();
check(domRows.join(",") === expectedDom.join(","), `DOM 筛选应命中 3 站（含只有失败记录的），实际：${domRows.join(",")}`);
check((await page.locator(".empty-state").count()) === 0, "DOM 筛选不应出现「没有符合筛选的站点」");

// 3. 无证据格（乐天详情页）不可点击
await page.goto(`${base}?view=matrix&source=sqlite&fSite=www.rakuten.co.jp`, { waitUntil: "networkidle" });
await page.waitForSelector('tbody tr[data-site="www.rakuten.co.jp"] .page-cell[data-page="detail"]');
const inert = page.locator('tbody tr[data-site="www.rakuten.co.jp"] .page-cell[data-page="detail"]');
check((await inert.evaluate((el) => el.tagName.toLowerCase())) !== "a", "无证据格不应是 <a>");
check((await inert.getAttribute("href")) === null, "无证据格不应有 href");
check((await inert.innerText()).includes("尚未采集"), "无证据格方法应显示尚未采集");

// 4. 有证据格（乐天列表页）→ 打开详情，图片加载，时间线选中项 = href 的 seq；目标终点取真实任务声明
const cell = page.locator('tbody tr[data-site="www.rakuten.co.jp"] .page-cell[data-page="list"]');
const href = await cell.getAttribute("href");
const seq = /seq=(\d+)/.exec(href)?.[1];
await cell.click();
await page.waitForSelector(".detail-header");
await page.waitForSelector("#viewer-image");
await page.waitForFunction(() => { const i = document.querySelector("#viewer-image"); return i instanceof HTMLImageElement && i.complete && i.naturalWidth > 0; });
check((await page.locator("#timeline-section .timeline-chip.active").getAttribute("data-seq")) === seq, `时间线选中 seq 应为 ${seq}`);
check((await page.locator(".run-badge").first().innerText()).includes("运行 #60"), "乐天列表页应打开 #60");
const target60 = await page.locator(".detail-header .meta-grid > div").filter({ hasText: "目标终点" }).innerText();
check(target60.includes("Rakuten bluetooth earphone under 6500 yen"), `目标终点应取任务声明，实际：${target60}`);

// 5. 历史跳转：Yodobashi #3 → 历史成功 #28（无 S6）应打开正文而非错误
await page.goto(`${base}?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14`, { waitUntil: "networkidle" });
await page.waitForSelector('[data-marker="instruction"]');
await page.click('.timeline-tab[data-tab="success"]');
await page.waitForSelector('[data-history-run="28"]');
const h28 = await page.locator('[data-history-run="28"]').getAttribute("href");
check(!/[?&]step=/.test(h28), `历史链接不应带 step：${h28}`);
await page.locator('[data-history-run="28"]').click();
await page.waitForSelector(".detail-header");
await page.waitForSelector("#timeline-section .timeline-chip");
const body28 = await page.locator("main").innerText();
check(!body28.includes("指定的记录无法打开"), "#28 不应出现错误提示");
check((await page.locator(".run-badge").first().innerText()).includes("运行 #28"), "#28 徽标应显示运行号");

// 6. 无效 seq 提示（快照下 404 映射）
await page.goto(`${base}?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=999`, { waitUntil: "networkidle" });
await page.waitForSelector(".empty-state");
check((await page.locator(".empty-state").innerText()).includes("指定的记录无法打开"), "seq 999 应提示无效");

// 6b. 零步骤运行 #4：快照已导出零步骤运行，应显示「该运行没有步骤记录」而不是 404 原文
await page.goto(`${base}?view=detail&source=sqlite&site=www.yodobashi.com&run=4`, { waitUntil: "networkidle" });
await page.waitForSelector(".empty-state");
const zeroText = await page.locator("main").innerText();
check(zeroText.includes("该运行没有步骤记录"), `零步骤运行应显示「该运行没有步骤记录」，实际：${zeroText.slice(0, 160)}`);
check(!zeroText.includes("未找到运行") && !zeroText.includes("404"), "零步骤运行不应显示 404 原文");

// 6c. 无任务声明的运行 #28（API 探针）→ 目标终点显示未知
await page.goto(`${base}?view=detail&source=sqlite&site=www.yodobashi.com&run=28`, { waitUntil: "networkidle" });
await page.waitForSelector(".detail-header");
const target28 = await page.locator(".detail-header .meta-grid > div").filter({ hasText: "目标终点" }).innerText();
check(target28.includes("未知"), `无任务声明时目标终点应显示未知，实际：${target28}`);

// 7. 演示数据源：2 行；不得混入真实站点的人工整理总表
await page.goto(`${base}?view=matrix&source=demo`, { waitUntil: "networkidle" });
await page.waitForSelector("table.matrix-table");
check((await page.locator("tbody tr[data-site]").count()) === 2, "演示矩阵应有 2 行");
check((await page.locator(".master-table-card").count()) === 0, "演示矩阵不应渲染真实全站分层总表");
check((await page.locator("table.master-table").count()) === 0, "演示矩阵不应出现总表表格");

// 8. 子路径下的静态资源与图片：不允许任何 4xx/5xx（favicon 除外）
await browser.close();
if (failedRequests.length) problems.push(`请求失败 ${failedRequests.length} 项：\n  ${failedRequests.slice(0, 10).join("\n  ")}`);
if (problems.length) { console.log("FAIL\n" + problems.join("\n")); process.exit(1); }
console.log("PASS: 矩阵 17 行 / 人工整理标注 / 筛选(站点+DOM 3 站) / 无证据格不可点 / 详情+图片 / 目标声明 / 历史跳转 #28 / 无效 seq / 零步骤 #4 / 演示隔离 / 0 个失败请求");
