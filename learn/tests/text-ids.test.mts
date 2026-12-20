import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { createConfig, type LearnConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import { SqliteSource } from "../src/sources/sqlite-source.mts";

const SITE = "www.yodobashi.com";
const RUN_ALPHA = "run-alpha";
const RUN_BETA = "run-beta";
const ZERO_PADDED = "0912";
const PLAIN_12 = "912";
const CONFLICT_ID = "conflict-id";
const OTHER_ID = "other-id";

interface NativeRunInput {
  id: string;
  runId: string;
  result: string;
  recordedAt: string;
  failureSource?: string;
  strategy?: string;
  strategyType?: string;
  durationMs?: number;
  tokenIn?: number | null;
  tokenOut?: number | null;
  tokenCached?: number | null;
}

/** 直接写入 ER 原生 learn_chain_logs 行：不提供 legacy_json，验证映射不依赖旧字段快照。 */
function insertNativeRun(db: DatabaseSync, input: NativeRunInput): void {
  const env = JSON.stringify({
    strategy_type: input.strategyType ?? "dom",
    strategy: input.strategy ?? "原生TEXT策略",
    methodology_version: "m-native",
    resolution: "1280x720",
    dpr: 2,
    device_model: "Native Device",
    browser: "Native Browser",
    channel: "browser",
    url_start: `https://${SITE}/native`,
    evidence_dir: `sites/evidence/${SITE}`,
    case_file: "cases/native.yaml",
  });
  db.prepare(
    `INSERT INTO learn_chain_logs (
       chain_log_id, site_id, run_id, function_code, result, failure_source,
       recorded_at, duration_ms, token_in, token_out, token_cached, source_env, legacy_json
     ) VALUES (?, ?, ?, 'shopping', ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    input.id,
    SITE,
    input.runId,
    input.result,
    input.failureSource ?? "",
    input.recordedAt,
    input.durationMs ?? 0,
    input.tokenIn ?? null,
    input.tokenOut ?? null,
    input.tokenCached ?? null,
    env,
  );
}

/** 构造原生步骤的 raw_text（可解析 JSON，含任务编号、计时与判定说明）。 */
function nativeRawText(taskId: string, instruction: string, output: boolean): string {
  const start = Date.parse("2026-12-18T01:00:00.000Z");
  return JSON.stringify({
    taskId,
    type: "Insight",
    subType: "Assert",
    status: "finished",
    param: { dataDemand: instruction },
    output,
    timing: { start, end: start + 111, cost: 111 },
    uiContext: { shotSize: { width: 1280, height: 720 }, deprecatedDpr: 1 },
  });
}

interface NativeStepInput {
  id: string;
  chainId: string;
  seq: number;
  instruction: string;
  resultStatus: string;
  verdict: string;
  actual: string;
  error?: string;
  failClass?: string;
  durationMs?: number;
}

/** 直接写入 ER 原生 learn_step_logs 行：legacy_json/legacy_seq/legacy_at 均为 NULL。 */
function insertNativeStep(db: DatabaseSync, input: NativeStepInput): void {
  const gui = JSON.stringify({
    instruction: input.instruction,
    element_desc: `控件 ${input.instruction}`,
    target_kind: "element",
    center: [100, 200],
    rect: { left: 10, top: 20, width: 30, height: 40 },
    shot_size: { width: 1280, height: 720 },
    dpr: 1.5,
    ratio_x: 0.5,
    ratio_y: 0.25,
  });
  const rect = JSON.stringify({ left: 11, top: 21, width: 31, height: 41 });
  db.prepare(
    `INSERT INTO learn_step_logs (
       step_log_id, chain_log_id, chain_pos, started_at, duration_ms,
       result_status, verdict, actual, error_msg, fail_class,
       tokens_in, tokens_out, token_cached, gui_info, target_rect,
       instruction_x, instruction_y, raw_text, legacy_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    input.id,
    input.chainId,
    input.seq,
    "2026-12-18T01:00:00.000Z",
    input.durationMs ?? 111,
    input.resultStatus,
    input.verdict,
    input.actual,
    input.error ?? "",
    input.failClass ?? "",
    12,
    4,
    2,
    gui,
    rect,
    123,
    234,
    nativeRawText(`native-task-${input.id}`, input.instruction, input.actual === "true"),
  );
}

/** 复制正式库到临时目录并完整迁移，再写入 TEXT 主键场景的原生运行；不触碰正式库。 */
function textIdFixture(): { dir: string; dbPath: string; config: LearnConfig; cleanup: () => void } {
  const base = createConfig();
  const dir = mkdtempSync(join(tmpdir(), "jdo-learn-text-id-"));
  const dbPath = join(dir, "ops.sqlite");
  copyFileSync(base.dbPath, dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    for (const file of ["001_schema.sql", "002_reference_seed.sql", "003_migrate_legacy.sql"]) {
      db.exec(readFileSync(join(base.learnRoot, "sql", file), "utf8"));
    }
    // 两个非数字日志 ID + 两个非数字步骤 ID，原生记录没有 legacy_json
    insertNativeRun(db, {
      id: RUN_ALPHA, runId: "native-run-alpha", result: "成功",
      recordedAt: "2026-12-18T01:00:00.000Z", durationMs: 4321, tokenIn: 120, tokenOut: 30, tokenCached: 5,
    });
    insertNativeStep(db, {
      id: "step-alpha-1", chainId: RUN_ALPHA, seq: 1, instruction: "原生断言",
      resultStatus: "finished", verdict: "成功", actual: "true",
    });
    insertNativeStep(db, {
      id: "step-alpha-2", chainId: RUN_ALPHA, seq: 2, instruction: "原生失败动作",
      resultStatus: "failed", verdict: "失败", actual: "false", error: "原生错误", failClass: "assertion: native",
    });
    insertNativeRun(db, {
      id: RUN_BETA, runId: "native-run-beta", result: "失败", failureSource: "native failure",
      recordedAt: "2026-12-18T05:00:00.000Z", strategyType: "gui", strategy: "beta-strategy",
      durationMs: 999, tokenIn: 7, tokenOut: 3,
    });
    insertNativeStep(db, {
      id: "step-beta-1", chainId: RUN_BETA, seq: 1, instruction: "beta 指令",
      resultStatus: "failed", verdict: "失败", actual: "false", error: "beta boom",
    });
    // 前导零（0912）与普通数字（912）必须互不合并
    insertNativeRun(db, {
      id: ZERO_PADDED, runId: "run-zero-padded", result: "成功", recordedAt: "2026-12-18T02:00:00.000Z",
    });
    insertNativeStep(db, {
      id: "step-007", chainId: ZERO_PADDED, seq: 1, instruction: "前导零运行指令",
      resultStatus: "finished", verdict: "成功", actual: "true",
    });
    insertNativeRun(db, {
      id: PLAIN_12, runId: "run-plain-12", result: "失败", failureSource: "plain failure",
      recordedAt: "2026-12-18T03:00:00.000Z",
    });
    insertNativeStep(db, {
      id: "step-7", chainId: PLAIN_12, seq: 1, instruction: "普通数字运行指令",
      resultStatus: "failed", verdict: "失败", actual: "false",
    });
    // 一条运行的 run_id 与另一条运行的 chain_log_id 同名：按主键优先解析
    insertNativeRun(db, {
      id: CONFLICT_ID, runId: "run-conflict-a", result: "成功", recordedAt: "2026-12-18T04:00:00.000Z",
    });
    insertNativeRun(db, {
      id: OTHER_ID, runId: CONFLICT_ID, result: "失败", failureSource: "other failure",
      recordedAt: "2026-12-18T04:10:00.000Z",
    });
  } finally {
    db.close();
  }
  const runsRoot = join(dir, "runs");
  const evidenceRoot = join(dir, "evidence");
  mkdirSync(runsRoot, { recursive: true });
  mkdirSync(evidenceRoot, { recursive: true });
  const config: LearnConfig = { ...base, dbPath, runsRoot, evidenceRoot };
  return { dir, dbPath, config, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("TEXT 主键：非数字/前导零/run_id 冲突/无 legacy_json 的原生记录可完整读取并回放", async () => {
  const fx = textIdFixture();
  const source = new SqliteSource(fx.config);
  try {
    assert.equal(source.getSchemaKind(), "learn");
    const runs = source.listRuns();
    const byId = new Map(runs.map((run) => [run.chainId, run]));
    assert.ok([...byId.keys()].every((id) => typeof id === "string"), "运行主键必须保持字符串");
    for (const id of [RUN_ALPHA, RUN_BETA, ZERO_PADDED, PLAIN_12, CONFLICT_ID, OTHER_ID, "3"]) {
      assert.ok(byId.has(id), `列表应包含运行 ${id}`);
    }
    assert.equal(byId.get(RUN_ALPHA)?.runId, "native-run-alpha");
    assert.equal(byId.get(RUN_BETA)?.runId, "native-run-beta");

    // 无 legacy_json 的原生记录：关键事实来自 ER 列 / source_env，不靠旧快照
    const alpha = source.getRun("native-run-alpha");
    assert.deepEqual(alpha, byId.get(RUN_ALPHA), "按 run_id 查询应命中同一运行");
    assert.equal(alpha?.chainId, RUN_ALPHA);
    assert.equal(alpha?.site, SITE);
    assert.equal(alpha?.purpose, "shopping");
    assert.equal(alpha?.createdAt, "2026-12-18T01:00:00.000Z");
    assert.equal(alpha?.status, "success");
    assert.equal(alpha?.failureSource, "");
    assert.equal(alpha?.strategyType, "dom");
    assert.equal(alpha?.strategy, "原生TEXT策略");
    assert.equal(alpha?.methodologyVersion, "m-native");
    assert.equal(alpha?.durationMs, 4321);
    assert.equal(alpha?.tokenIn, 120);
    assert.equal(alpha?.tokenOut, 30);
    assert.equal(alpha?.tokenCached, 5);
    assert.equal(alpha?.resolution, "1280x720");
    assert.equal(alpha?.dpr, 2);
    assert.equal(alpha?.deviceModel, "Native Device");
    assert.equal(alpha?.browser, "Native Browser");
    assert.equal(alpha?.channel, "browser");
    assert.equal(alpha?.urlStart, `https://${SITE}/native`);
    assert.equal(alpha?.caseFile, "cases/native.yaml");

    const steps = source.listSteps(RUN_ALPHA);
    assert.deepEqual(steps.map((step) => step.id), ["step-alpha-1", "step-alpha-2"]);
    assert.ok(steps.every((step) => step.chainId === RUN_ALPHA));
    const first = steps[0]!;
    assert.equal(first.seq, 1);
    assert.equal(first.at, "2026-12-18T01:00:00.000Z");
    assert.equal(first.instruction, "原生断言");
    assert.equal(first.elementDesc, "控件 原生断言");
    assert.equal(first.targetKind, "element");
    assert.equal(first.centerX, 123);
    assert.equal(first.centerY, 234);
    assert.equal(first.rectLeft, 11);
    assert.equal(first.rectTop, 21);
    assert.equal(first.rectW, 31);
    assert.equal(first.rectH, 41);
    assert.equal(first.shotW, 1280);
    assert.equal(first.shotH, 720);
    assert.equal(first.dpr, 1.5);
    assert.equal(first.ratioX, 0.5);
    assert.equal(first.ratioY, 0.25);
    assert.equal(first.resultStatus, "finished");
    assert.equal(first.resultOutput, "true");
    assert.equal(first.durationMs, 111);
    assert.equal(first.tokenIn, 12);
    assert.equal(first.tokenOut, 4);
    assert.equal(first.tokenCached, 2);
    assert.equal(first.raw, nativeRawText("native-task-step-alpha-1", "原生断言", true));
    assert.equal(steps[1]?.seq, 2);
    assert.equal(steps[1]?.resultStatus, "failed");
    assert.equal(steps[1]?.resultOutput, "false");
    assert.equal(steps[1]?.error, "原生错误");
    assert.equal(steps[1]?.failureSource, "assertion: native");

    // 前导零与普通数字分别对应不同运行、不同步骤 ID
    assert.equal(source.getRun(ZERO_PADDED)?.runId, "run-zero-padded");
    assert.equal(source.getRun(PLAIN_12)?.runId, "run-plain-12");
    assert.deepEqual(source.listSteps(ZERO_PADDED).map((step) => step.id), ["step-007"]);
    assert.deepEqual(source.listSteps(PLAIN_12).map((step) => step.id), ["step-7"]);
    assert.equal(source.listSteps(ZERO_PADDED)[0]?.instruction, "前导零运行指令");
    assert.equal(source.listSteps(PLAIN_12)[0]?.instruction, "普通数字运行指令");

    // chain_log_id 与另一行 run_id 同名：精确主键优先，其余键各自命中
    assert.equal(source.getRun(CONFLICT_ID)?.runId, "run-conflict-a");
    assert.equal(source.getRun(OTHER_ID)?.runId, CONFLICT_ID);
    assert.equal(source.getRun("run-conflict-a")?.chainId, CONFLICT_ID);

    // 历史数字链接：旧库数字 ID 迁移后仍以字符串 "3" 可达；前导零不是历史数字链接
    const legacy = source.getRun("3");
    assert.equal(legacy?.chainId, "3");
    assert.equal(legacy?.runId, "20261217151825-0fb3fd5e");
    assert.equal(legacy?.status, "success");
    assert.equal(source.getRun("03"), null);
    assert.equal(source.getRun("不存在的运行"), null);
    assert.deepEqual(source.listSteps("不存在的运行"), []);
  } finally {
    source.close();
  }

  const { config } = fx;
  const app = await startServer({ config, ...createSources(config), port: 0, quiet: true });
  try {
    const getJson = async (path: string): Promise<{ status: number; body: any }> => {
      const response = await fetch(`${app.url}${path}`);
      return { status: response.status, body: response.ok ? await response.json() : null };
    };
    const alphaRes = await getJson(`/api/runs/${RUN_ALPHA}?source=sqlite`);
    assert.equal(alphaRes.status, 200);
    const run = alphaRes.body.run;
    assert.equal(run.chainId, RUN_ALPHA);
    assert.equal(run.runId, "native-run-alpha");
    assert.equal(run.status, "success");
    assert.equal(run.statusLabel, "成功");
    assert.equal(run.durationMs, 4321);
    assert.equal(run.tokenIn, 120);
    assert.equal(run.tokenOut, 30);
    assert.equal(run.steps.length, 2);
    assert.equal(run.steps[0].seq, 1);
    assert.equal(run.steps[0].instruction, "原生断言");
    assert.equal(run.steps[0].replay.rawSource, "db_raw");
    assert.equal(run.steps[0].replay.before, null);
    assert.equal(run.steps[0].replay.after, null);
    assert.equal(run.steps[1].seq, 2);
    assert.equal(run.steps[1].error, "原生错误");
    assert.ok(Array.isArray(run.history));
    assert.ok(run.history.some((item: { chainId: string; runId: string }) => item.chainId === RUN_BETA && item.runId === "native-run-beta"));
    assert.ok(run.history.every((item: { chainId: unknown }) => typeof item.chainId === "string"));

    assert.equal((await getJson(`/api/runs/native-run-alpha?source=sqlite`)).body.run.chainId, RUN_ALPHA);
    assert.equal((await getJson(`/api/runs/${ZERO_PADDED}?source=sqlite`)).body.run.runId, "run-zero-padded");
    assert.equal((await getJson(`/api/runs/${PLAIN_12}?source=sqlite`)).body.run.runId, "run-plain-12");
    assert.equal((await getJson(`/api/runs/${CONFLICT_ID}?source=sqlite`)).body.run.runId, "run-conflict-a");
    assert.equal((await getJson(`/api/runs/${OTHER_ID}?source=sqlite`)).body.run.runId, CONFLICT_ID);

    const historical = await getJson(`/api/runs/3?source=sqlite`);
    assert.equal(historical.status, 200);
    assert.equal(historical.body.run.chainId, "3");
    assert.equal(historical.body.run.runId, "20261217151825-0fb3fd5e");
    assert.equal((await getJson(`/api/runs/03?source=sqlite`)).status, 404);

    const site = (await getJson(`/api/sites/${SITE}?source=sqlite`)).body;
    assert.ok(site.runs.length > 0);
    assert.ok(site.runs.every((item: { chainId: unknown }) => typeof item.chainId === "string"));
    assert.equal(typeof site.selectedChainId, "string");
    assert.ok(site.runs.some((item: { chainId: string }) => item.chainId === RUN_ALPHA));
    assert.ok(site.runs.some((item: { chainId: string }) => item.chainId === ZERO_PADDED));
    assert.ok(site.runs.some((item: { chainId: string }) => item.chainId === PLAIN_12));

    const matrix = (await getJson(`/api/matrix?source=sqlite`)).body;
    assert.ok(matrix.testRuns.some((item: { chainId: string }) => item.chainId === RUN_ALPHA));
    assert.ok(matrix.testRuns.every((item: { chainId: unknown }) => typeof item.chainId === "string"));
    const row = matrix.rows.find((item: { site: string }) => item.site === SITE);
    assert.ok(row);
    assert.ok(row.recentIssueChainId === null || typeof row.recentIssueChainId === "string");
    for (const cell of Object.values(row.pages) as Array<{ observedChainId: unknown }>) {
      assert.ok(cell.observedChainId === null || typeof cell.observedChainId === "string");
    }
  } finally {
    await app.close();
    fx.cleanup();
  }
});

const executablePath = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((path) => existsSync(path));

test(
  "TEXT 主键：详情页、工作区路由与详情缓存按字符串精确匹配，不合并 0912 与 912",
  { skip: executablePath ? false : "本机没有 Chrome 或 Edge" },
  async () => {
    const fx = textIdFixture();
    const config = fx.config;
    const app = await startServer({ config, ...createSources(config), port: 0, quiet: true });
    const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
      page.setDefaultTimeout(15000);
      const violations: string[] = [];
      page.on("pageerror", (error) => violations.push(error.message));
      page.on("request", (req) => {
        if (req.method() !== "GET" || !req.url().startsWith(app.url + "/")) violations.push(`${req.method()} ${req.url()}`);
      });
      const base = app.url;
      const detailUrl = (run: string): string => `${base}/?view=detail&source=sqlite&site=${SITE}&run=${encodeURIComponent(run)}`;

      // 非数字运行编号：详情页必须按字符串打开，而不是「不是正整数」
      await page.goto(detailUrl(RUN_ALPHA), { waitUntil: "networkidle" });
      await page.waitForSelector(".detail-header .run-badge");
      assert.match(await page.locator(".detail-header .run-badge").innerText(), /运行 #run-alpha/);
      assert.match(await page.locator(".detail-header .run-id").innerText(), /native-run-alpha/);
      assert.equal((await page.locator("main").innerText()).includes("不是正整数"), false);

      // 前导零链接只命中 0012，普通数字链接只命中 12
      await page.goto(detailUrl(ZERO_PADDED), { waitUntil: "networkidle" });
      await page.waitForSelector(".detail-header .run-badge");
      assert.match(await page.locator(".detail-header .run-badge").innerText(), /运行 #0912 ·/);
      assert.match(await page.locator(".detail-header .run-id").innerText(), /run-zero-padded/);
      await page.goto(detailUrl(PLAIN_12), { waitUntil: "networkidle" });
      await page.waitForSelector(".detail-header .run-badge");
      assert.match(await page.locator(".detail-header .run-badge").innerText(), /运行 #912 ·/);
      assert.match(await page.locator(".detail-header .run-id").innerText(), /run-plain-12/);

      // 工作区日志：非数字 run 参数必须选中对应运行
      const logsUrl = (run: string): string => `${base}/?view=studio&source=sqlite&site=${SITE}&page=logs&run=${encodeURIComponent(run)}`;
      await page.goto(logsUrl(RUN_ALPHA), { waitUntil: "networkidle" });
      await page.waitForSelector("#sd-timeline h2");
      assert.match(await page.locator("#sd-timeline h2").innerText(), /运行 #run-alpha/);
      assert.ok((await page.locator("#sd-timeline").innerText()).includes("原生断言"));

      // 同一页面生命周期内从 0912 切到 912：详情缓存不得把两个字符串主键合并为同一数字键
      await page.goto(logsUrl(ZERO_PADDED), { waitUntil: "networkidle" });
      await page.waitForSelector("#sd-timeline h2");
      assert.match(await page.locator("#sd-timeline h2").innerText(), /运行 #0912/);
      assert.ok((await page.locator("#sd-timeline").innerText()).includes("前导零运行指令"));
      await page.locator('a[href*="run=912"]').first().click();
      await page.waitForFunction(() => {
        const title = document.querySelector("#sd-timeline h2")?.textContent ?? "";
        return title.includes("运行 #912");
      });
      const switched = await page.locator("#sd-timeline").innerText();
      assert.ok(switched.includes("普通数字运行指令"), `切换后应显示 #912 的步骤：${switched.slice(0, 300)}`);
      assert.equal(switched.includes("前导零运行指令"), false, "不得复用 #0912 的缓存详情");

      // 链路工作区：显式非数字 run 参数不得落入「本站没有这次运行」
      await page.goto(
        `${base}/?view=studio&source=sqlite&site=${SITE}&page=chains&id=search&run=${encodeURIComponent(RUN_ALPHA)}&tab=needs`,
        { waitUntil: "networkidle" },
      );
      await page.waitForSelector("#cr-content");
      await page.waitForFunction(() => !(document.querySelector("#cr-content")?.textContent ?? "").includes("正在读取证据"));
      const chainText = await page.locator(".cr-body").innerText();
      assert.equal(chainText.includes("本站没有这次运行"), false, `应识别 run=run-alpha：${chainText.slice(0, 200)}`);
      assert.equal(await page.locator('[data-query="run"]').inputValue(), RUN_ALPHA);

      assert.deepEqual(violations, []);
    } finally {
      await browser.close();
      await app.close();
      fx.cleanup();
    }
  },
);
