import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import { chromium, type Page } from "playwright";
import { createConfig, type LearnConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import { checkDraft, makeDraft, resolveMethod, storageKey, template, validate } from "../web/studio/dictionary.ts";

test("方法归属于具体对象，动作和步骤分别配置，多种 GUI 实现可共存", () => {
  const entries = template(false);
  const ids = new Set<string>();
  for (const item of entries) {
    validate(item);
    assert.ok(item.tags.length >= 2);
    for (const m of item.methods) {
      assert.ok(!ids.has(m.id));
      assert.ok(["GUI", "DOM", "API"].includes(m.tech));
      ids.add(m.id);
    }
  }
  const find = entries.find(e => e.id === "find")!;
  const search = entries.find(e => e.id === "search")!;
  assert.equal(find.methods.filter(m => m.tech === "GUI").length, 3);
  assert.throws(() => validate({ ...find, primary: search.methods[0].id }), /默认方法/);
  assert.throws(() => validate({ ...find, methods: [...find.methods, find.methods[0]] }), /重复/);
  assert.throws(() => validate({ ...find, tags: [] }), /至少一个标签/);
  assert.notEqual(storageKey("demo", "a"), storageKey("sqlite", "a"));
  assert.notEqual(storageKey("sqlite", "a"), storageKey("sqlite", "b"));
  assert.equal(template(true).find(e => e.id === "search")!.name, "搜索服务");
});

test("草稿按上游产出检查前置条件，动作整体指定时保留但不使用内部步骤覆盖", () => {
  const entries = template(false);
  const draft = makeDraft(entries);
  const find = entries.find(e => e.id === "find")!;
  const search = entries.find(e => e.id === "search")!;
  assert.deepEqual(checkDraft(entries, draft), []);
  draft.choices["search/find"] = find.methods[2].id;
  assert.equal(resolveMethod(find, draft, "search")?.name, "模板匹配");
  assert.equal(resolveMethod(find)?.name, "选择器定位");
  const at = draft.steps.search.indexOf("find");
  draft.steps.search.splice(at, 2, "click", "find");
  assert.match(checkDraft(entries, draft).join(), /点击搜索按钮 缺少 按钮矩形/);
  draft.choices.search = search.methods[1].id;
  assert.deepEqual(checkDraft(entries, draft), []);
  draft.choices.search = "不存在";
  assert.match(checkDraft(entries, draft).join(), /方法已失效/);
  assert.equal(search.steps[at], "find");
});

const executablePath = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(path => existsSync(path));

/** 为每项操作开独立浏览器上下文和只读服务。关闭时丢弃本地字典，检查没有写请求和脚本异常。 */
function ui(name: string, run: (p: Page, base: string) => Promise<void>): void {
  test(name, { skip: executablePath ? false : "本机没有 Chrome 或 Edge" }, async () => {
    const config = createConfig({ port: 0 });
    const app = await startServer({ config, ...createSources(config), port: 0, quiet: true });
    try {
      const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
      try {
        const p = await browser.newPage({ viewport: { width: 1440, height: 930 } });
        p.setDefaultTimeout(15000);
        const violations: string[] = [];
        p.on("pageerror", error => violations.push(error.message));
        p.on("request", req => {
          if (req.method() !== "GET" || !req.url().startsWith(app.url + "/")) violations.push(req.method() + " " + req.url());
        });
        await run(p, app.url + "/");
        assert.deepEqual(violations, []);
      } finally { await browser.close(); }
    } finally { await app.close(); }
  });
}

ui("首页编辑动作与步骤的多标签和参数，重载持久化，交集筛选与切站隔离", async (p, base) => {
  await p.goto(base);
  // 只搜索站点而不额外点击行时，顶部字典也必须对应当前预览。
  await p.fill('[aria-label="搜索站点"]', "Yodobashi");
  assert.match(await p.locator(".sd-dict").getAttribute("href") ?? "", /www.yodobashi.com/);
  await p.fill('[aria-label="搜索站点"]', "乐天");
  await p.locator(".sd-dict").click();
  await p.locator('.sd-items a[href*="id=search"]').click();
  await p.locator("[data-edit=search]").click();
  await p.fill("[name=tag]", "快捷入口，实测候选，快捷入口");
  await p.click("[data-add-method]");
  const row = p.locator("fieldset").last();
  await row.locator("select").selectOption("API");
  await row.locator("[name=methodName]").fill("本站关键词查询");
  await row.locator("[type=radio]").check();
  await row.locator("summary").click();
  assert.match(await row.locator("textarea").inputValue(), /url/);
  await row.locator("textarea").fill("{");
  await p.click("dialog [type=submit]");
  assert.match(await p.innerText("dialog [role=alert]"), /参数格式错误/);
  await row.locator("textarea").fill('{"input":{"q":"关键词"}}');
  await p.click("dialog [type=submit]");
  await p.reload();
  assert.match(await p.innerText("#sd-tab"), /本站关键词查询/);
  assert.match(await p.innerText("#sd-tab pre"), /关键词/);
  assert.equal(await p.locator('.sd-body .sd-tags span').getByText("快捷入口").count(), 1);
  await p.click("aside .sd-tabs a[href*='kind=step']");
  await p.click(".sd-items a[href*='id=find']");
  assert.doesNotMatch(await p.innerText(".sd-body"), /本站关键词查询|快捷入口/);
  await p.click("[data-edit=find]");
  await p.fill("[name=tag]", "定位试验,小屏");
  await p.check('input[value="find-2"]');
  await p.click("dialog [type=submit]");
  await p.click("[data-filter-tag=按钮]");
  await p.click("[data-filter-tag=小屏]");
  assert.equal(await p.locator(".sd-items a").count(), 1);
  assert.match(await p.innerText(".sd-body"), /定位试验/);
  assert.equal(await p.innerText("#sd-tab b"), "模板匹配");
  await p.selectOption("[data-query=site]", "www.yodobashi.com");
  assert.equal(await p.innerText("main h1"), "定位搜索按钮");
  assert.equal(await p.innerText("#sd-tab b"), "选择器定位");
  assert.doesNotMatch(await p.innerText(".sd-body"), /定位试验/);
  await p.selectOption("[data-query=site]", "www.rakuten.co.jp");
  assert.equal(await p.innerText("#sd-tab b"), "模板匹配");
});

ui("步骤来源、草稿排序、局部选择与动作整体选择保持一致", async (p, base) => {
  await p.goto(base + "?view=studio&page=steps&id=click&tab=needs");
  assert.match(await p.innerText("#sd-tab"), /定位搜索按钮/);
  assert.match(await p.innerText("#sd-tab"), /无遮挡/);
  await p.click("nav a[href*='page=chains']");
  await p.locator(".cr-handoff").waitFor();
  assert.equal(await p.locator(".cr-tree details").count(),4);
  assert.equal(await p.locator("#chain-catalog").count(),0);
  assert.equal(await p.locator(".cr-tree [aria-current]").getAttribute("data-node"),"search");
  await p.click(".sd-body a.primary");
  await p.locator("#sd-override").waitFor();
  assert.match(await p.innerText("main h1"),/定位搜索按钮/);
  assert.equal(await p.locator(".df-tree [data-action]").count(),4);
  assert.equal(await p.locator(".df-tree [aria-current]").count(),1);
  const size=p.viewportSize()!;
  await p.setViewportSize({width:390,height:844});
  // 横屏转竖屏时没有点击事件，目录也应自动定位到当前步骤。
  await p.waitForFunction(()=>{
    const tree=document.querySelector(".df-tree")!.getBoundingClientRect();
    const active=document.querySelector(".df-tree [aria-current]")!.getBoundingClientRect();
    return active.top>=tree.top&&active.bottom<=tree.bottom;
  });
  await p.click('[data-choose="focus"]');
  await p.click('.df-pager [aria-label="下一步"]');
  await p.click('.df-pager [aria-label="下一步"]');
  await p.click('.df-pager [aria-label="下一步"]');
  assert.ok(await p.locator(".df-tree [aria-current]").evaluate(button=>{
    const tree=button.closest(".df-tree")!.getBoundingClientRect();
    const selected=button.getBoundingClientRect();
    return selected.top>=tree.top&&selected.bottom<=tree.bottom;
  }),"窄屏切换步骤后选中行应在目录内可见");
  await p.setViewportSize(size);
  assert.match(await p.innerText(".df-flow"),/按钮矩形/);
  assert.equal(await p.locator("main pre:visible").count(),0);
  await p.click('.df-flow [data-jump="click"]');
  assert.match(await p.innerText(".df-remedy"),/按钮无遮挡/);
  await p.click('.df-flow [data-jump="find"]');
  await p.selectOption("#sd-override", "find-2");
  await p.click('[aria-label="上移点击搜索按钮"]');
  assert.match(await p.innerText("#sd-check"), /缺少 按钮矩形/);
  await p.click('[aria-label="下移点击搜索按钮"]');
  assert.match(await p.innerText("#sd-check"), /匹配/);
  await p.click("[data-action=search]");
  await p.selectOption("#sd-override", "search-1");
  await p.click("#sd-save");
  await p.reload();
  assert.equal(await p.inputValue("#sd-override"), "search-1");
  await p.selectOption("#sd-override", "");
  await p.click("[data-choose=find]");
  assert.equal(await p.inputValue("#sd-override"), "find-2");
  await p.click("#sd-save");
  await p.click("nav a[href*='page=steps']");
  await p.click(".sd-items a[href*='id=find']");
  await p.click("[data-edit=find]");
  await p.click('[data-mid="find-2"] [data-remove]');
  await p.click("dialog [type=submit]");
  assert.match(await p.innerText("dialog [role=alert]", { timeout: 2500 }), /草稿/);
});

ui("S3 到 S5 可分别选方法，S6 定位与点击分开统计，实测不冒充推荐", async (p, base) => {
  await p.goto(base + "?view=studio&page=steps&id=find&tab=stats&site=www.yodobashi.com");
  await p.locator("#sd-tab a[href*='run=3&']").first().waitFor();
  const find = await p.innerText("#sd-tab");
  // #3 省略部分未展示的条目，因此用原始序号，不用数组下标。
  assert.match(find, /#3 · seq 13\b/);
  assert.doesNotMatch(find, /#3 · seq 14\b/);
  assert.match(find, /耗时 P75/);
  for (const [id, code] of [["focus","S3"],["type","S4"],["readback","S5"],["click","S6"]]) {
    await p.click(`.sd-items a[href*="id=${id}"]`);
    assert.equal(await p.innerText(".sd-body h1 + small"), code);
  }
  await p.click('a[href*="tab=stats"]');
  await p.locator("#sd-tab a[href*='run=3&']").first().waitFor();
  const click = await p.innerText("#sd-tab");
  assert.match(click, /#3 · seq 14\b/);
  assert.doesNotMatch(click, /#3 · seq 13\b/);
});

ui("问题 #23 定位到最终断言，笔记仅本机保存，运行编号支持明确提交", async (p, base) => {
  await p.goto(base + "?view=studio&page=issues&site=www.nitori-net.jp&run=23");
  assert.match(await p.innerText(".sd-body h1"), /S5 回读为空，原因待核实/);
  assert.match(await p.innerText("#sd-failure h3"), /#23 · seq 18/);
  await p.fill("textarea", "复验输入焦点和回读");
  await p.click("#sd-note");
  await p.reload();
  assert.equal(await p.inputValue("textarea"), "复验输入焦点和回读");
  await p.click("nav a[href*='page=logs']");
  await p.fill('[aria-label="运行编号"]', "#23");
  await p.getByRole("button", { name:"查询", exact:true }).click();
  await p.locator("#sd-timeline h2").waitFor();
  assert.match(await p.innerText("#sd-timeline h2"), /#23\b/);
  assert.equal(await p.locator(".sd-logtable tbody tr").count(), 1);
});

ui("链路树保留动作、步骤、运行和每次操作的独立证据，正确处理无记录和跨站切换", async (p, base) => {
  await p.goto(base + "?view=studio&page=chains&id=search&site=www.yodobashi.com&run=3");
  await p.locator(".cr-tree").waitFor();
  assert.equal(await p.locator(".cr-tree details").count(), 4);
  await p.locator(".cr-handoff").waitFor();
  assert.equal(await p.locator(".cr-dependencies tbody tr").count(),7);
  assert.match(await p.innerText(".cr-dependencies"),/seq 14/);
  assert.match(await p.innerText(".cr-body"), /动作前置条件/);
  assert.match(await p.innerText(".cr-body"), /步骤衔接/);
  assert.match(await p.innerText(".cr-body"), /动作出口/);
  await p.click(".cr-title");
  await p.click(".sd-flow .active");
  assert.equal(new URL(p.url()).searchParams.get("run"), "3");
  await p.click('.cr-tree [data-node="click"]');
  await p.locator('.cr-tests [data-log="3-14"]').waitFor();
  assert.equal(await p.locator('.cr-tests [data-log="3-13"]').count(), 0);
  assert.match(await p.innerText(".cr-body"), /P50/);
  assert.match(await p.innerText(".cr-distribution"), /已判定/);
  assert.match(await p.innerText(".cr-body"), /推荐方案/);
  await p.locator(".cr-columns summary").click();
  const retryColumn=p.locator(".cr-columns label").filter({hasText:"重试率"});
  await retryColumn.click();
  assert.equal(await p.locator(".cr-metrics th").filter({hasText:"重试率"}).isVisible(),false);
  await p.locator(".cr-columns summary").click();
  await p.selectOption('[data-query="run"]',"41");
  await p.locator('.cr-tests [data-log="41-9"]').waitFor();
  assert.equal(await p.locator('.cr-tests [data-log="3-14"]').count(),0);
  await p.selectOption('[data-query="run"]',"3");
  await p.click('.cr-tests [data-log="3-14"]');
  await p.locator('.cr-detail [data-seq="14"][aria-current]').waitFor();
  assert.match(await p.innerText(".cr-detail"), /2769, 628/);
  assert.match(await p.innerText(".cr-detail"), /15:19:21\.534/);
  assert.match(await p.innerText(".cr-detail"), /位置已记录/);
  assert.match(await p.innerText(".cr-attempts [aria-current]"), /待验证/);
  assert.match(await p.innerText(".cr-attempts [data-seq='16']"), /通过/);
  assert.doesNotMatch(await p.innerText(".cr-detail"), /补足后通过/);
  await p.click('.cr-detail [data-seq="16"]');
  await p.locator('.cr-detail [data-seq="16"][aria-current]').waitFor();
  assert.match(await p.innerText(".cr-detail"), /2749, 675/);
  await p.getByRole("link", {name:"原始日志", exact:true}).click();
  assert.match(await p.innerText(".cr-detail"), /seq 16/);
  await p.reload();
  await p.locator('.cr-detail [data-seq="16"][aria-current]').waitFor();
  await p.click(".cr-back");
  assert.equal(new URL(p.url()).searchParams.get("run"), "3");
  await p.selectOption('[data-query="run"]', "4");
  await p.locator(".cr-empty-run").waitFor();
  assert.doesNotMatch(await p.innerText(".cr-empty-run"), /#3\b/);
  await p.selectOption('[data-query=site]', "www.rakuten.co.jp");
  assert.notEqual(new URL(p.url()).searchParams.get("run"), "4");
  assert.equal(await p.locator('.cr-tree [data-node="search"][aria-current]').count(), 1);
});

ui("日志直接进入同次链路证据，错误序号不能回落到别的尝试", async (p,base) => {
  await p.goto(base+"?view=studio&page=logs&site=www.yodobashi.com&run=3&seq=14");
  await p.locator("#sd-timeline .cr-open").waitFor();
  assert.equal(await p.locator(".log-switch [aria-current]").innerText(),"本站时间线");
  await p.locator('.log-switch a[href*="logTab=chains"]').click();
  await p.locator("#chain-catalog .chain-raw").waitFor();
  assert.equal(await p.locator(".sd-bar nav [aria-current]").innerText(),"运行日志");
  assert.equal(await p.locator("#sd-timeline").count(),0);
  await p.goBack();
  await p.locator("#sd-timeline .cr-open").click();
  await p.locator('.cr-detail [data-seq="14"][aria-current]').waitFor();
  const url=new URL(p.url());
  url.searchParams.set("seq","9999");
  await p.goto(url.href);
  await p.locator(".cr-missing").waitFor();
  assert.equal(await p.locator(".cr-detail img").count(),0);
});

ui("乐天列表证据从首页到图库、日志和原回放保持同一次尝试", async (p, base) => {
  await p.goto(base);
  await p.click('[data-shot="list"] a');
  await p.locator("#sd-images .sd-photo img").waitFor();
  const selected = new URL(p.url()).searchParams;
  assert.equal(selected.get("run"), "60");
  assert.equal(selected.get("seq"), "37");
  await p.getByText("对应日志", { exact: false }).click();
  await p.locator("#sd-timeline .sd-photo img").waitFor();
  assert.match(await p.innerText("#sd-timeline"), /#60 · seq 37/);
  await p.getByText("完整回放", { exact: false }).click();
  await p.locator("#viewer-image").waitFor();
  const replay = new URL(p.url()).searchParams;
  assert.equal(replay.get("view"), "detail");
  assert.equal(replay.get("seq"), "37");
});


/** 生成一张 1×1 的合法 PNG（RGBA），供图片接口字节校验与浏览器自然尺寸校验使用。 */
function tinyPng(): Buffer {
  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = (data: Buffer): number => {
    let c = -1;
    for (const byte of data) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const raw = Buffer.from([0, 246, 90, 0, 255]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const FIXTURE_RUN_ID = "shot-fixture-9001";
const FIXTURE_CHAIN_ID = 9001;
const FIXTURE_SITE = "www.yodobashi.com";

/** 隔离夹具任务：覆盖未拍、损坏引用、单侧有图、前/后图引用循环与间接来源（相邻帧）。 */
interface FixtureTask {
  taskId: string;
  seq: number;
  start: number;
  type: "assert" | "tap";
  instruction: string;
  shot?: string;
  recorderAfter?: string;
}

/** 在临时目录复制旧库并写入截图夹具：临时 PNG、原始 records、步骤覆盖与旧表运行/步骤行。 */
function makeShotFixture(): { config: LearnConfig; dir: string; png: Buffer; cleanup: () => void } {
  const baseConfig = createConfig();
  const dir = mkdtempSync(join(tmpdir(), "jdo-shot-fixture-"));
  const dbPath = join(dir, "ops.sqlite");
  copyFileSync(baseConfig.dbPath, dbPath);
  const runsRoot = join(dir, "runs");
  const evidenceRoot = join(dir, "evidence");
  const overridesPath = join(dir, "overrides.json");
  const shotsDir = join(runsRoot, FIXTURE_RUN_ID, "records", "screenshots");
  mkdirSync(shotsDir, { recursive: true });
  const png = tinyPng();
  // 仅有这三张真实可读图片；rec/ gone 只在引用中出现但文件不存在，用于验证损坏引用与循环
  writeFileSync(join(shotsDir, "shot-12.png"), png);
  writeFileSync(join(shotsDir, "shot-13b.png"), png);
  writeFileSync(join(shotsDir, "shot-15.png"), png);
  const t0 = Date.parse("2026-12-19T10:00:00.000Z");
  const tasks: FixtureTask[] = [
    { taskId: "fx-10", seq: 10, start: t0, type: "assert", instruction: "打开主页" },
    { taskId: "fx-11", seq: 11, start: t0 + 1000, type: "tap", instruction: "提交搜索", shot: "gone.png" },
    { taskId: "fx-12", seq: 12, start: t0 + 2000, type: "tap", instruction: "等待列表", shot: "shot-12.png" },
    { taskId: "fx-13", seq: 13, start: t0 + 3000, type: "tap", instruction: "选择目标", recorderAfter: "rec-13.png" },
    { taskId: "fx-13b", seq: 13, start: t0 + 4000, type: "tap", instruction: "确认详情", shot: "shot-13b.png" },
    { taskId: "fx-14", seq: 14, start: t0 + 5000, type: "tap", instruction: "回填关键词" },
    { taskId: "fx-15", seq: 15, start: t0 + 6000, type: "tap", instruction: "读取价格", shot: "shot-15.png" },
    { taskId: "fx-16", seq: 16, start: t0 + 7000, type: "assert", instruction: "核对标题" },
    { taskId: "fx-17a", seq: 17, start: t0 + 8000, type: "tap", instruction: "提交订单", recorderAfter: "rec-17.png" },
    { taskId: "fx-17b", seq: 17, start: t0 + 9000, type: "tap", instruction: "查看回执" },
  ];
  const rawTasks = tasks.map((task) => ({
    taskId: task.taskId,
    type: "Insight",
    subType: task.type === "assert" ? "Assert" : "Input",
    status: "finished",
    param: task.type === "assert"
      ? { dataDemand: "fixture" }
      : { locate: { center: [100, 100], rect: { left: 80, top: 80, width: 40, height: 40 }, description: task.instruction } },
    output: task.type === "assert" ? true : { ok: true },
    timing: { start: task.start, end: task.start + 50, cost: 50 },
    uiContext: {
      shotSize: { width: 1280, height: 720 },
      deprecatedDpr: 1,
      ...(task.shot ? { shot: task.shot, screenshot: { path: task.shot, capturedAt: task.start } } : {}),
    },
    ...(task.recorderAfter
      ? { recorder: [{ timing: "after-calling", screenshot: { path: task.recorderAfter, capturedAt: task.start + 60 } }] }
      : {}),
  }));
  writeFileSync(
    join(runsRoot, FIXTURE_RUN_ID, "records", "exec-1.json"),
    JSON.stringify({ executions: [{ name: "shot-fixture", logTime: t0, tasks: rawTasks }] }),
    "utf8",
  );
  const seqs = [...new Set(tasks.map((task) => task.seq))];
  writeFileSync(
    overridesPath,
    JSON.stringify({
      runs: {
        [FIXTURE_RUN_ID]: {
          entries: seqs.map((seq) => ({ seq, step: "S9", source: "manual", note: "截图夹具步骤映射" })),
        },
      },
    }),
    "utf8",
  );
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(
      `INSERT INTO chains (id, run_id, created_at, site, purpose, status, strategy_type, strategy, duration_ms, token_in, token_out, token_cached)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(FIXTURE_CHAIN_ID, FIXTURE_RUN_ID, "2026-12-19T10:00:00.000Z", FIXTURE_SITE, "shopping", "success", "gui", "fixed", 800, 10, 5, 0);
    const insertStep = db.prepare(
      `INSERT INTO steps (chain_id, seq, at, phase, action_type, target_kind, strategy, instruction, element_desc,
         center_x, center_y, shot_w, shot_h, dpr, result_status, image_before, image_after, duration_ms, token_in, token_out, token_cached, raw)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const task of tasks) {
      insertStep.run(
        FIXTURE_CHAIN_ID, task.seq, new Date(task.start).toISOString(), "case", task.type, "", "fixed",
        task.instruction, "", 100, 100, 1280, 720, 1, "finished", "", "", 50, 1, 1, 0,
        JSON.stringify({ taskId: task.taskId }),
      );
    }
  } finally {
    db.close();
  }
  const config = createConfig({ dbPath, runsRoot, evidenceRoot, overridesPath, host: "127.0.0.1", port: 0 });
  return { config, dir, png, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

interface ApiShot { kind: string; kindLabel: string; url: string | null; source: string; note: string; }
interface ApiStep { taskId: string | null; seq: number; replay: { before: ApiShot | null; after: ApiShot | null; warnings: string[] } }

test("截图状态接口：未拍为 null、损坏引用缺图、引用循环、单侧图与间接来源，图片接口返回原始字节", async () => {
  const fx = makeShotFixture();
  const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
  try {
    const res = await fetch(`${app.url}/api/runs/${FIXTURE_CHAIN_ID}`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { run: { steps: ApiStep[] } };
    const byTask = new Map(json.run.steps.map((step) => [step.taskId ?? "", step]));
    const shotOf = (task: string, side: "before" | "after"): ApiShot | null => {
      const step = byTask.get(task);
      assert.ok(step, `缺少夹具步骤 ${task}`);
      return step.replay[side];
    };
    const warningsOf = (task: string): string[] => byTask.get(task)!.replay.warnings;

    // 未拍：两侧均为 null，不产生警告
    assert.equal(shotOf("fx-10", "before"), null);
    assert.equal(shotOf("fx-10", "after"), null);
    assert.equal(shotOf("fx-16", "before"), null);
    assert.equal(shotOf("fx-16", "after"), null);
    assert.equal(warningsOf("fx-10").some((w) => /前图问题|后图问题/.test(w)), false);
    assert.equal(warningsOf("fx-16").some((w) => /前图问题|后图问题/.test(w)), false);

    // 损坏引用：raw 声明文件但文件不可读，属于 missing；后图缺失时按相邻帧规则借用下一步前图并标间接
    const missing = shotOf("fx-11", "before");
    assert.equal(missing?.kind, "missing");
    assert.match(missing?.note ?? "", /原始前图文件缺失：gone\.png/);
    const missingAfter = shotOf("fx-11", "after");
    assert.equal(missingAfter?.kind, "indirect_next");
    assert.equal(missingAfter?.source, "seq 12 uiContext.shot");
    assert.ok(warningsOf("fx-11").some((w) => w.includes("前图问题")));

    // 单侧直拍：仅前图有图，后图为 null
    const directBefore = shotOf("fx-12", "before");
    assert.equal(directBefore?.kind, "direct");
    assert.equal(directBefore?.kindLabel, "原始记录");
    assert.match(directBefore?.url ?? "", /^\/api\/images\//);
    assert.equal(shotOf("fx-12", "after"), null);

    // 引用循环（后图）：同序号步骤形成回指，属于 cycle 并告警，不当作未拍
    const cycleAfter = shotOf("fx-13", "after");
    assert.equal(cycleAfter?.kind, "cycle");
    assert.match(cycleAfter?.note ?? "", /后图引用循环/);
    assert.equal(shotOf("fx-13", "before"), null);
    assert.ok(warningsOf("fx-13").some((w) => w.includes("后图问题")));

    // 引用循环（前图）：上一步同序号，回指当前步骤
    const cycleBefore = shotOf("fx-17b", "before");
    assert.equal(cycleBefore?.kind, "cycle");
    assert.match(cycleBefore?.note ?? "", /前图引用循环/);
    assert.equal(shotOf("fx-17b", "after"), null);
    assert.ok(warningsOf("fx-17b").some((w) => w.includes("前图问题")));

    // 损坏的 recorder 后图引用：有引用但文件不可读，属于 missing
    const recorderMissing = shotOf("fx-17a", "after");
    assert.equal(recorderMissing?.kind, "missing");
    assert.match(recorderMissing?.note ?? "", /recorder 后图文件缺失：rec-17\.png/);
    assert.equal(shotOf("fx-17a", "before"), null);
    assert.ok(warningsOf("fx-17a").some((w) => w.includes("后图问题")));

    // 间接来源：本步没有后图，只借用下一步前图，必须标明来源与间接标签
    const indirect = shotOf("fx-14", "after");
    assert.equal(indirect?.kind, "indirect_next");
    assert.equal(indirect?.kindLabel, "间接证据（下一步前图）");
    assert.equal(indirect?.source, "seq 15 uiContext.shot");
    assert.match(indirect?.note ?? "", /间接证据/);
    assert.equal(shotOf("fx-14", "before"), null);
    const singleSideDirect = shotOf("fx-15", "before");
    assert.equal(singleSideDirect?.kind, "direct");
    assert.equal(shotOf("fx-15", "after"), null);
    const directBeforeExists = shotOf("fx-13b", "before");
    assert.equal(directBeforeExists?.kind, "direct");
    assert.equal(shotOf("fx-13b", "after"), null);

    // 现有图片接口按令牌取回临时生成的合法 PNG，字节与内容类型完全一致
    for (const [task, side] of [["fx-12", "before"], ["fx-13b", "before"], ["fx-14", "after"], ["fx-15", "before"]] as const) {
      const shot = shotOf(task, side);
      assert.ok(shot?.url, `${task} ${side} 应有图片 URL`);
      const imageRes = await fetch(`${app.url}${shot.url}`);
      assert.equal(imageRes.status, 200);
      assert.equal(imageRes.headers.get("content-type"), "image/png");
      const bytes = Buffer.from(await imageRes.arrayBuffer());
      assert.equal(bytes.equals(fx.png), true, `${task} ${side} 返回字节应与临时图片一致`);
    }
  } finally {
    await app.close();
    fx.cleanup();
  }
});

test("截图状态界面：日志、图库、单次复盘区分未拍、损坏引用、循环与间接来源，图层只在有图时绘制", { skip: executablePath ? false : "本机没有 Chrome 或 Edge" }, async () => {
  const fx = makeShotFixture();
  const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
  const browser = await chromium.launch({ executablePath: executablePath!, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    page.setDefaultTimeout(15000);
    const violations: string[] = [];
    page.on("pageerror", (error) => violations.push(error.message));
    page.on("request", (req) => {
      if (req.method() !== "GET" || !req.url().startsWith(app.url + "/")) violations.push(`${req.method()} ${req.url()}`);
    });
    const base = app.url + "/?view=studio&source=sqlite&site=" + FIXTURE_SITE + "&run=" + FIXTURE_CHAIN_ID;
    // 夹具里 seq 13 有两条尝试：按主键 step_log_id 精确选中 fx-13，旧 seq 歧义不再回落到第一条。
    const runPayload = (await (await fetch(`${app.url}/api/runs/${FIXTURE_CHAIN_ID}?source=sqlite`)).json()) as {
      run: { steps: Array<{ id: string; taskId: string | null }> };
    };
    const fx13 = runPayload.run.steps.find((step) => step.taskId === "fx-13")?.id;
    assert.ok(fx13, "夹具应能按 taskId 找到 fx-13 的 step_log_id");

    // 日志：损坏引用必须展示原因、运行号、原序号、操作前阶段，且不能说“没有截图”
    await page.goto(base + "&page=logs&seq=11");
    await page.locator('#sd-timeline .missing-shot[data-shot-state="missing"]').waitFor();
    const logMissing = await page.innerText("#sd-timeline");
    for (const text of ["缺失原图", "原始前图文件缺失：gone.png", "运行 #9001", "seq 11", "操作前"]) {
      assert.ok(logMissing.includes(text), `日志损坏引用缺少「${text}」：${logMissing}`);
    }
    assert.doesNotMatch(logMissing, /没有截图|未截图属于正常情况/);
    assert.equal(await page.locator("#sd-timeline .sd-photo img").count(), 0, "无可用图像时不绘制图层");
    assert.equal(await page.locator("#sd-timeline .overlay").count(), 0);

    // 日志：正常未拍仍显示中性说明，不出现异常文案
    await page.goto(base + "&page=logs&seq=10");
    await page.locator('#sd-timeline [data-shot-state="none"]').waitFor();
    const logNull = await page.innerText("#sd-timeline");
    assert.match(logNull, /本步骤没有截图/);
    assert.doesNotMatch(logNull, /缺失原图|引用循环|前图问题|后图问题/);
    assert.equal(await page.locator("#sd-timeline .sd-photo img").count(), 0);

    // 图库操作前：只列出有引用/有图的记录；未拍步骤不占位，损坏引用和循环不被过滤
    await page.goto(base + "&page=pictures&phase=before");
    await page.locator("#sd-images .sd-film a").first().waitFor();
    assert.equal(await page.locator("#sd-images .sd-film a").count(), 5, "图库应列出 3 张直拍、1 条损坏引用、1 条循环，未拍不占位");
    assert.equal(await page.locator('#sd-images .sd-film a[data-shot-state="direct"]').count(), 3);
    assert.equal(await page.locator('#sd-images .sd-film a[data-shot-state="missing"]').count(), 1);
    assert.equal(await page.locator('#sd-images .sd-film a[data-shot-state="cycle"]').count(), 1);
    assert.equal(await page.locator('#sd-images .sd-film a[data-shot-state="none"]').count(), 0);
    const galleryMissing = await page.innerText('#sd-images .sd-film a[data-shot-state="missing"]');
    for (const text of ["缺失原图", "原始前图文件缺失：gone.png", "运行 #9001", "seq 11", "操作前"]) {
      assert.ok(galleryMissing.includes(text), `图库损坏引用缺少「${text}」：${galleryMissing}`);
    }
    assert.doesNotMatch(galleryMissing, /没有截图/);
    const galleryCycle = await page.innerText('#sd-images .sd-film a[data-shot-state="cycle"]');
    for (const text of ["引用循环", "前图引用循环", "运行 #9001", "seq 17", "操作前"]) {
      assert.ok(galleryCycle.includes(text), `图库循环缺少「${text}」：${galleryCycle}`);
    }
    assert.doesNotMatch(galleryCycle, /没有截图/);
    // 生成的小图在浏览器中可正常解码
    await page.waitForFunction(() => {
      const img = document.querySelector("#sd-images .sd-film img");
      return img instanceof HTMLImageElement && img.complete && img.naturalWidth === 1;
    });

    // 图库操作后 + 循环：选中的循环记录在右栏显示原因、运行号、原序号、操作后，无图层
    await page.goto(base + `&page=pictures&phase=after&stepLog=${encodeURIComponent(fx13)}&seq=13`);
    await page.locator('#sd-images .sd-duo > section:nth-of-type(2) .missing-shot[data-shot-state="cycle"]').waitFor();
    const galleryAfterCycle = await page.innerText("#sd-images .sd-duo > section:nth-of-type(2)");
    for (const text of ["引用循环", "后图引用循环", "运行 #9001", "seq 13", "操作后"]) {
      assert.ok(galleryAfterCycle.includes(text), `图库循环详情缺少「${text}」：${galleryAfterCycle}`);
    }
    assert.doesNotMatch(galleryAfterCycle, /没有截图|未截图属于正常情况/);
    assert.equal(await page.locator("#sd-images .sd-duo > section:nth-of-type(2) .overlay").count(), 0, "无可用图像时不绘制叠层");

    // 图库操作后 + 间接来源：使用下一步前图时必须标明间接标签与来源，不冒充本步直拍
    await page.goto(base + "&page=pictures&phase=after&seq=14");
    await page.locator('#sd-images .sd-duo > section:nth-of-type(2) .sd-photo img').waitFor();
    assert.equal(await page.locator("#sd-images .sd-film a").count(), 4, "操作后图库应为 1 条循环 + 1 条损坏引用 + 2 条间接来源");
    assert.equal(await page.locator('#sd-images .sd-film a[data-shot-state="indirect_next"]').count(), 2);
    const galleryIndirect = await page.innerText("#sd-images .sd-duo > section:nth-of-type(2)");
    for (const text of ["间接证据（下一步前图）", "seq 15 uiContext.shot", "操作后"]) {
      assert.ok(galleryIndirect.includes(text), `图库间接来源缺少「${text}」：${galleryIndirect}`);
    }
    assert.doesNotMatch(galleryIndirect, /原始记录/);
    const indirectCard = await page.innerText('#sd-images .sd-film a[href*="seq=14"]');
    assert.ok(indirectCard.includes("间接证据（下一步前图）") && indirectCard.includes("seq 15 uiContext.shot"), `图库卡片应标明间接来源：${indirectCard}`);

    // 单次复盘（attempt）：损坏引用显示异常详情
    await page.goto(base + "&page=chains&id=open&tab=attempt&seq=11");
    await page.locator('.cr-pair .missing-shot[data-shot-state="missing"]').waitFor();
    const reviewMissing = await page.innerText(".cr-pair");
    for (const text of ["缺失原图", "原始前图文件缺失：gone.png", "运行 #9001", "seq 11", "操作前"]) {
      assert.ok(reviewMissing.includes(text), `单次复盘损坏引用缺少「${text}」：${reviewMissing}`);
    }
    assert.doesNotMatch(reviewMissing, /没有截图|未截图属于正常情况/);
    assert.equal(await page.locator(".cr-pair .sd-photo img").count(), 0, "无可用图像时不绘制图层");

    // 单次复盘：引用循环（操作后）显示原因/运行号/原序号/阶段
    await page.goto(base + `&page=chains&id=open&tab=attempt&stepLog=${encodeURIComponent(fx13)}&seq=13&phase=after`);
    await page.locator('.cr-pair .missing-shot[data-shot-state="cycle"]').waitFor();
    const reviewCycle = await page.innerText(".cr-pair");
    for (const text of ["引用循环", "后图引用循环", "运行 #9001", "seq 13", "操作后"]) {
      assert.ok(reviewCycle.includes(text), `单次复盘循环缺少「${text}」：${reviewCycle}`);
    }
    assert.doesNotMatch(reviewCycle, /没有截图|未截图属于正常情况/);
    assert.equal(await page.locator(".cr-pair .sd-photo img").count(), 0);

    // 单次复盘：只有单侧有图（操作前有图，操作后未拍）
    await page.goto(base + "&page=chains&id=open&tab=attempt&seq=12");
    await page.locator(".cr-pair .sd-photo img").waitFor();
    assert.equal(await page.locator(".cr-pair .sd-photo img").count(), 1);
    const reviewBefore = await page.innerText(".cr-pair");
    assert.match(reviewBefore, /原始记录/);
    assert.match(reviewBefore, /raw\.uiContext\.shot/);
    assert.match(reviewBefore, /操作前/);
    await page.locator('.cr-pair a[href*="phase=after"]').click();
    await page.locator('.cr-pair [data-shot-state="none"]').waitFor();
    assert.equal(await page.locator(".cr-pair .sd-photo img").count(), 0);
    const reviewAfter = await page.innerText(".cr-pair");
    assert.match(reviewAfter, /本步骤没有截图/);
    assert.match(reviewAfter, /操作后/);
    assert.doesNotMatch(reviewAfter, /缺失原图|引用循环/);

    // 单次复盘：操作后为间接来源时显示间接标签与来源，不显示“原始记录”
    await page.goto(base + "&page=chains&id=open&tab=attempt&seq=14&phase=after");
    await page.locator(".cr-pair .sd-photo img").waitFor();
    const reviewIndirect = await page.innerText(".cr-pair");
    for (const text of ["间接证据（下一步前图）", "seq 15 uiContext.shot", "操作后"]) {
      assert.ok(reviewIndirect.includes(text), `单次复盘间接来源缺少「${text}」：${reviewIndirect}`);
    }
    assert.doesNotMatch(reviewIndirect, /原始记录/);
    await page.waitForFunction(() => {
      const img = document.querySelector(".cr-pair .sd-photo img");
      return img instanceof HTMLImageElement && img.complete && img.naturalWidth === 1;
    });

    assert.deepEqual(violations, []);
  } finally {
    await browser.close();
    await app.close();
    fx.cleanup();
  }
});
