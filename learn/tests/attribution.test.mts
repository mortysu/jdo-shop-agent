import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import type { ReviewState } from "../web/api.ts";

/** 使用临时归属库启动本机服务，业务库只读。传入验证回调，结束时清理本次临时文件。 */
async function fixture(check: (url: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learn-review-"));
  const config = createConfig({ host: "127.0.0.1", port: 0, reviewPath: join(dir, "test.sqlite") });
  const app = await startServer({ config, ...createSources(config), quiet: true });
  try { await check(app.url); }
  finally { await app.close(); rmSync(dir, { recursive: true, force: true }); }
}

/** 为指定服务、运行和数据源构造归属接口地址，返回完整本机 URL。 */
function endpoint(base: string, run: string, source = "sqlite"): string {
  return base + "/api/attribution?" + new URLSearchParams({ source, run });
}

/** 使用浏览器同源约束提交复核内容，返回未经转换的 HTTP 响应。 */
function submit(base: string, run: string, body: unknown, source = "sqlite", origin = base): Promise<Response> {
  return fetch(endpoint(base, run, source), {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

test("历史运行归属：逐次校验、隔离数据源、冲突保护、链路统计、撤回留痕", () => fixture(async base => {
  const response = await fetch(endpoint(base, "3"));
  assert.equal(response.status, 200);
  const state = await response.json() as ReviewState;
  const review = { ...state.review, reason: "依据两次 S6 操作及其回放确认", version: 2 };
  assert.equal(review.site, "www.yodobashi.com");
  assert.equal(review.revision, 0);
  const attempts = review.steps.filter(s => s.stepCode === "S6");
  assert.ok(attempts.length >= 2);
  assert.equal(new Set(attempts.map(row => row.id)).size, attempts.length);
  assert.equal((await submit(base, "3", review, "demo")).status, 403);
  assert.equal((await submit(base, "3", review, "sqlite", "https://example.invalid")).status, 403);
  assert.equal((await submit(base, "3", { ...review, site: "other.example" })).status, 409);
  for (const change of [{ version: 0 }, { reason: " " }, { steps: review.steps.slice(1) },
    { steps: review.steps.map((s,i) => i ? s : review.steps[1]) },
    { steps: review.steps.map(s => ({ ...s, methodTech: "auto" })) }]) {
    assert.equal((await submit(base, "3", { ...review, ...change })).status, 400);
  }
  const saved = await submit(base, "3", review);
  assert.equal(saved.status, 200);
  const confirmed = await saved.json() as ReviewState;
  assert.equal(confirmed.bound, true);
  assert.equal((await submit(base, "3", review)).status, 409);
  const path = base + "/api/chains/" + encodeURIComponent(confirmed.chainCode);
  const slice = await (await fetch(path)).json();
  assert.equal(slice.summary.runCount, 1);
  assert.equal(slice.runs[0].version, 2);
  assert.equal(slice.summary.stepLogCount, review.steps.length);
  assert.deepEqual(new Set(slice.steps.map((s:{stepLogId:string}) => s.stepLogId)),new Set(review.steps.map(s => s.id)));
  assert.ok(slice.actions.length > 0);
  const revoke = await submit(base, "3", { ...confirmed.review, operation: "revoke", reason: "重新核实步骤" });
  assert.equal(revoke.status, 200);
  const reopened = await (await fetch(endpoint(base, "3"))).json() as ReviewState;
  assert.equal(reopened.bound, false);
  assert.equal(reopened.review.revision, 2);
  assert.equal(reopened.history.length, 2);
  const catalog = await (await fetch(base + "/api/chains")).json();
  assert.equal(catalog.chains.some((c:{chainCode:string}) => c.chainCode === confirmed.chainCode), false);
}));

test("零步骤失败允许归属运行，不补造动作或成功记录", () => fixture(async base => {
  const matrix = await (await fetch(base + "/api/matrix")).json();
  const run = matrix.testRuns.find((r:{stepsCount:number;status:string}) => !r.stepsCount && r.status === "failed");
  assert.ok(run);
  const state = await (await fetch(endpoint(base,run.chainId))).json() as ReviewState;
  const response = await submit(base,run.chainId,{...state.review, reason:"仅核对任务目标，未执行步骤"});
  assert.equal(response.status,200);
  const saved = await response.json() as ReviewState;
  const slice = await (await fetch(base + "/api/chains/" + saved.chainCode)).json();
  assert.equal(slice.summary.zeroStepFailedRuns,1);
  assert.equal(slice.summary.successRuns,0);
  assert.equal(slice.steps.length,0);
}));

const executablePath = ["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);

test("核对页面：从跨站原始记录进入，修正、保存、刷新、查看统计、撤回", { skip: !executablePath }, () => fixture(async base => {
  const browser = await chromium.launch({ executablePath, headless:true });
  try {
    const page = await browser.newPage({ viewport: { width:1366,height:860 } });
    const errors: string[] = [];
    page.on("pageerror",error=>errors.push(error.message));
    // 本站时间线直接核对后应回到同一运行、筛选条件和原序号，不能落入全站列表。
    await page.goto(base+"/?view=studio&page=logs&source=sqlite&site=www.yodobashi.com&run=3&seq=14&q=3&status=success");
    await page.locator('[data-log-assignment="3"] a').click();
    await page.getByText("← 返回本站时间线").click();
    await page.locator('#sd-timeline .chosen [data-seq="14"]').waitFor();
    const previous=new URL(page.url()).searchParams;
    assert.equal(previous.get("run"),"3");
    assert.equal(previous.get("status"),"success");
    assert.equal(previous.get("q"),"3");
    assert.equal(previous.has("logTab"),false);
    await page.goto(base+"/?view=studio&page=chains&source=sqlite&site=www.rakuten.co.jp&rawSite=www.yodobashi.com");
    await page.locator("[data-raw-status]").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("page"),"logs");
    assert.equal(new URL(page.url()).searchParams.get("logTab"),"chains");
    assert.equal(await page.locator('.log-switch [aria-current]').innerText(),"全站归属与统计");
    await page.locator('[data-review-run="3"]').click();
    await page.locator(".rv-list article").first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("page"),"logs");
    assert.equal(await page.locator(".sd-bar nav [aria-current]").innerText(),"运行日志");
    assert.equal(new URL(page.url()).searchParams.get("site"),"www.yodobashi.com");
    const first = page.locator("[data-attempt]").first();
    await first.locator('[name="methodTech"]').selectOption("GUI");
    await first.locator('[name="targetKey"]').fill("home_entry");
    await page.locator('[name="reason"]').fill("按原始日志确认入口");
    await page.getByRole("button",{name:"确认归属"}).click();
    await page.getByText("查看该版本统计 →").click();
    await page.locator('#chain-summary[data-runs="1"]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get("logTab"),"chains");
    await page.locator("details.chain-raw summary").click();
    await page.locator("[data-raw-status]").selectOption("bound");
    await page.locator('[data-review-run="3"]').click();
    await page.reload();
    assert.equal(await first.locator('[name="targetKey"]').inputValue(),"home_entry");
    assert.equal(await first.locator('[name="methodTech"]').inputValue(),"GUI");
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.locator('[name="reason"]').fill("需要重新核对目标");
    page.once("dialog",dialog=>void dialog.accept());
    await page.locator("#rv-revoke").click();
    await page.getByText("已撤回归属 · #3").waitFor();
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}));
