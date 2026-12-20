import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import { chromium, type Page } from "playwright";
import { createConfig, type LearnConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";

/**
 * 链路优先与动态切分验收夹具（隔离临时库，不写正式库 db/ops.sqlite）。
 * 一条链路 search-buy、两个站点（甲 alpha.example / 乙 beta.example）、
 * 同站两个功能（购物 shopping / 预约 reservation）、两个版本（甲站 v1 / v2），
 * 另加 reserve-table / purpose-check 两条链路防串数。
 */
const CHAIN = "search-buy";
const CHAIN_NAME = "搜索并购买商品";
const OTHER_CHAIN = "reserve-table";
const PURPOSE_CHAIN = "purpose-check";
const ALPHA = "alpha.example";
const BETA = "beta.example";

/** 生成 1×1 合法 PNG；不同颜色得到不同字节，供跨站截图一致性比对。 */
function tinyPng(r: number, g: number, b: number): Buffer {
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
  const raw = Buffer.from([0, r, g, b, 255]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

interface StepSeed {
  id: string;
  chainPos: number;
  actionPos: number;
  retrySeq: number;
  prev?: string;
  actionId: string;
  stepId: string;
  stepCode: string;
  behavior: string;
  targetKey: string | null;
  verdict: "成功" | "失败";
  instruction: string;
  startedAt: string;
  durationMs: number;
  tokenIn: number;
  tokenOut: number;
  actual?: string;
  error?: string;
  failClass?: string;
  images?: number;
  issues?: Array<{ issueId: string; stage: string }>;
}

interface RunSeed {
  id: string;
  chainId: string;
  siteId: string;
  functionCode: string | null;
  result: string;
  failureSource: string;
  startedAt: string;
  durationMs: number;
  tokenIn: number;
  tokenOut: number;
  tokens: number;
  strategyType: string;
  strategy: string;
  legacy?: Record<string, unknown>;
  steps: StepSeed[];
  runIssues?: Array<{ issueId: string; stage: string }>;
}

const env = (strategyType: string, strategy: string): string =>
  JSON.stringify({ strategy_type: strategyType, strategy, device_model: "Fixture Device", channel: "browser", resolution: "1280x720" });

function runSeeds(): RunSeed[] {
  return [
    {
      id: "ca-shop-1",
      chainId: "chain-alpha-v1",
      siteId: ALPHA,
      functionCode: "shopping",
      result: "成功",
      failureSource: "",
      startedAt: "2026-12-18T01:00:00.000Z",
      durationMs: 1000,
      tokenIn: 80,
      tokenOut: 40,
      tokens: 120,
      strategyType: "gui",
      strategy: "gui-search-v1",
      steps: [
        {
          id: "fx-a1-s1", chainPos: 1, actionPos: 1, retrySeq: 1, actionId: "act-open-v1", stepId: "step-open-v1",
          stepCode: "S1", behavior: "启动", targetKey: "home-page", verdict: "成功",
          instruction: "打开首页并确认可见", startedAt: "2026-12-18T01:00:01.000Z", durationMs: 300,
          tokenIn: 20, tokenOut: 10, actual: "首页已显示",
        },
        {
          id: "fx-a1-s3", chainPos: 2, actionPos: 1, retrySeq: 1, actionId: "act-search-v1", stepId: "step-focus-v1",
          stepCode: "S3", behavior: "输入", targetKey: "search-input", verdict: "成功",
          instruction: "定位搜索框并输入关键词", startedAt: "2026-12-18T01:00:02.000Z", durationMs: 200,
          tokenIn: 30, tokenOut: 15, actual: "关键词已输入",
        },
        {
          id: "fx-a1-s6", chainPos: 3, actionPos: 2, retrySeq: 1, actionId: "act-search-v1", stepId: "step-submit-v1",
          stepCode: "S6", behavior: "点击", targetKey: "search-button", verdict: "成功",
          instruction: "点击搜索按钮提交", startedAt: "2026-12-18T01:00:03.000Z", durationMs: 500,
          tokenIn: 30, tokenOut: 15, actual: "进入列表页", images: 2,
          issues: [{ issueId: "issue-slow", stage: "发现" }],
        },
      ],
    },
    {
      id: "ca-shop-2",
      chainId: "chain-alpha-v2",
      siteId: ALPHA,
      functionCode: "shopping",
      result: "失败",
      failureSource: "search: 提交后未进入列表",
      startedAt: "2026-12-18T02:00:00.000Z",
      durationMs: 2000,
      tokenIn: 125,
      tokenOut: 75,
      tokens: 200,
      strategyType: "gui",
      strategy: "gui-search-v2",
      runIssues: [{ issueId: "issue-env", stage: "发现" }],
      steps: [
        {
          id: "fx-a2-s1", chainPos: 1, actionPos: 1, retrySeq: 1, actionId: "act-open-v1", stepId: "step-open-v1",
          stepCode: "S1", behavior: "启动", targetKey: "home-page", verdict: "成功",
          instruction: "打开首页并确认可见", startedAt: "2026-12-18T02:00:01.000Z", durationMs: 300,
          tokenIn: 25, tokenOut: 15, actual: "首页已显示", images: 2,
        },
        {
          id: "fx-a2-s3", chainPos: 2, actionPos: 1, retrySeq: 1, actionId: "act-search-v2", stepId: "step-focus-v1",
          stepCode: "S3", behavior: "输入", targetKey: "search-input", verdict: "成功",
          instruction: "第二次运行定位搜索框", startedAt: "2026-12-18T02:00:02.000Z", durationMs: 300,
          tokenIn: 30, tokenOut: 20, actual: "关键词已输入", images: 1,
        },
        {
          id: "fx-a2-s6-1", chainPos: 3, actionPos: 2, retrySeq: 1, actionId: "act-search-v2", stepId: "step-submit-v2",
          stepCode: "S6", behavior: "点击", targetKey: "search-button", verdict: "失败",
          instruction: "第一次点击搜索按钮", startedAt: "2026-12-18T02:00:03.000Z", durationMs: 500,
          tokenIn: 40, tokenOut: 20, actual: "提交后停留在首页", error: "列表页未出现", failClass: "assertion:list", images: 2,
          issues: [{ issueId: "issue-list", stage: "发现" }, { issueId: "issue-slow", stage: "疑似责任" }],
        },
        {
          id: "fx-a2-s6-2", chainPos: 3, actionPos: 2, retrySeq: 2, prev: "fx-a2-s6-1", actionId: "act-search-v2", stepId: "step-submit-v2",
          stepCode: "S6", behavior: "点击", targetKey: "search-button", verdict: "成功",
          instruction: "第二次重试点击搜索按钮", startedAt: "2026-12-18T02:00:04.000Z", durationMs: 900,
          tokenIn: 30, tokenOut: 20, actual: "第二次点击进入列表", images: 2,
        },
      ],
    },
    {
      id: "ca-res-1",
      chainId: "chain-alpha-v1",
      siteId: ALPHA,
      functionCode: "reservation",
      result: "成功",
      failureSource: "",
      startedAt: "2026-12-18T03:00:00.000Z",
      durationMs: 600,
      tokenIn: 50,
      tokenOut: 30,
      tokens: 80,
      strategyType: "gui",
      strategy: "gui-search-v1",
      steps: [
        {
          id: "fx-r1-s1", chainPos: 1, actionPos: 1, retrySeq: 1, actionId: "act-open-v1", stepId: "step-open-v1",
          stepCode: "S1", behavior: "启动", targetKey: "home-page", verdict: "成功",
          instruction: "预约场景打开首页", startedAt: "2026-12-18T03:00:01.000Z", durationMs: 250,
          tokenIn: 25, tokenOut: 15, actual: "首页已显示",
        },
        {
          id: "fx-r1-s2", chainPos: 2, actionPos: 1, retrySeq: 1, actionId: "act-reserve-v1", stepId: "step-reserve-v1",
          stepCode: "S2", behavior: "点击", targetKey: "reserve-button", verdict: "成功",
          instruction: "点击预订按钮", startedAt: "2026-12-18T03:00:02.000Z", durationMs: 350,
          tokenIn: 25, tokenOut: 15, actual: "进入预约面板", images: 2,
        },
      ],
    },
    {
      id: "cb-shop-1",
      chainId: "chain-beta-v1",
      siteId: BETA,
      functionCode: "shopping",
      result: "失败",
      failureSource: "S3: 输入失败",
      startedAt: "2026-12-18T04:00:00.000Z",
      durationMs: 800,
      tokenIn: 55,
      tokenOut: 35,
      tokens: 90,
      strategyType: "dom",
      strategy: "dom-search",
      steps: [
        {
          id: "fx-b1-s1", chainPos: 1, actionPos: 1, retrySeq: 1, actionId: "act-open-v1", stepId: "step-open-v1",
          stepCode: "S1", behavior: "启动", targetKey: "home-page", verdict: "成功",
          instruction: "乙站打开首页", startedAt: "2026-12-18T04:00:01.000Z", durationMs: 200,
          tokenIn: 20, tokenOut: 10, actual: "首页已显示", images: 1,
        },
        {
          id: "fx-b1-s3", chainPos: 2, actionPos: 1, retrySeq: 1, actionId: "act-search-v1", stepId: "step-focus-v1",
          stepCode: "S3", behavior: "点击", targetKey: "search-input", verdict: "失败",
          instruction: "乙站点按搜索框失败", startedAt: "2026-12-18T04:00:02.000Z", durationMs: 200,
          tokenIn: 15, tokenOut: 10, actual: "控件不可点击", error: "element not clickable",
          issues: [{ issueId: "issue-focus", stage: "发现" }],
        },
        {
          id: "fx-b1-s6", chainPos: 3, actionPos: 2, retrySeq: 1, actionId: "act-search-v1", stepId: "step-submit-v1",
          stepCode: "S6", behavior: "点击", targetKey: "search-button", verdict: "失败",
          instruction: "乙站点击搜索按钮失败", startedAt: "2026-12-18T04:00:03.000Z", durationMs: 300,
          tokenIn: 15, tokenOut: 10, actual: "未进入列表",
        },
        {
          id: "fx-b1-s7", chainPos: 4, actionPos: 3, retrySeq: 1, actionId: "act-search-v1", stepId: "step-submit-v1",
          stepCode: "S7", behavior: "断言", targetKey: null, verdict: "成功",
          instruction: "乙站回读标题", startedAt: "2026-12-18T04:00:04.000Z", durationMs: 100,
          tokenIn: 5, tokenOut: 5, actual: "标题一致",
        },
      ],
    },
  ];
}

/** 复制正式库到临时目录并执行 001/002/003，建立 learn_* 结构与增量同步触发器。 */
function migratedCopy(): { dir: string; dbPath: string } {
  const base = createConfig();
  const dir = mkdtempSync(join(tmpdir(), "jdo-chain-slice-"));
  const dbPath = join(dir, "ops.sqlite");
  copyFileSync(base.dbPath, dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    for (const file of ["001_schema.sql", "002_reference_seed.sql", "003_migrate_legacy.sql"]) {
      db.exec(readFileSync(join(base.learnRoot, "sql", file), "utf8"));
    }
  } finally {
    db.close();
  }
  return { dir, dbPath };
}

function seedFixture(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys = ON");
  const site = db.prepare("INSERT OR IGNORE INTO learn_sites(site_id, name, domain, category, locale, status) VALUES (?,?,?,?,?,?)");
  site.run(ALPHA, "甲站", ALPHA, "shopping", "zh-CN", "学习中");
  site.run(BETA, "乙站", BETA, "shopping", "zh-CN", "学习中");

  const issue = db.prepare("INSERT OR IGNORE INTO learn_issues(issue_id, title, tags, status) VALUES (?, ?, '[]', '待确认')");
  for (const [id, title] of [
    ["issue-slow", "搜索响应慢"],
    ["issue-list", "列表页未出现"],
    ["issue-env", "环境异常提示"],
    ["issue-focus", "搜索框定位失败"],
  ]) {
    issue.run(id, title);
  }

  // 资产版本：S6 有 v1/v2 两版；动作 search 有 v1/v2 两版；链路同编码含模板 + 两站实例 + 甲站两版本。
  const step = db.prepare(
    `INSERT INTO learn_steps(step_id, step_code, version, name, exec_scene, result_scene, expected, behavior, target_key, need_data, out_data, methods, params, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '{}', ?)`,
  );
  step.run("step-open-v1", "S1", 1, "打开并确认首页", "home", "home", "首页可见", "启动", "home-page", '{"url":"入口地址"}', '{"page":"首页"}', "首选");
  step.run("step-focus-v1", "S3", 1, "定位搜索框", "home", "home", "搜索框可输入", "输入", "search-input", '{"keyword":"搜索词"}', '{"input":"搜索词"}', "首选");
  step.run("step-submit-v1", "S6", 1, "提交搜索", "home", "list", "进入列表页", "点击", "search-button", '{"query":"搜索词"}', '{"page":"列表页"}', "首选");
  step.run("step-submit-v2", "S6", 2, "提交搜索（v2 回读）", "home", "list", "进入列表页并回读标题", "点击", "search-button", '{"query":"搜索词"}', '{"page":"列表页","title":"回读标题"}', "首选");
  step.run("step-reserve-v1", "S2", 1, "选择日期人数", "detail", "detail", "显示预订面板", "点击", "reserve-button", '{"date":"日期","party":"人数"}', '{"panel":"预订面板"}', "首选");

  // 动作来源：open 为通用模板（site_id=NULL），search 两版分别来自甲/乙站（多站汇总），reserve 仅甲站实例。
  const action = db.prepare(
    `INSERT INTO learn_actions(action_id, action_code, version, site_id, goal, tech_type, tech_params, pre_cond, fix_ways, post_do, steps, input_data, out_data, methods, status)
     VALUES (?, ?, ?, ?, ?, 'GUI', '{}', ?, ?, ?, ?, ?, ?, '[]', '首选')`,
  );
  action.run(
    "act-open-v1", "open", 1, null, "打开首页",
    JSON.stringify({ scene: "主页", data: ["搜索词"], guard: ["主页就绪"] }),
    JSON.stringify(["重新启动应用", "等待首页稳定"]),
    JSON.stringify({ handoff: "首页就绪后进入搜索动作" }),
    JSON.stringify([{ order: 1, step_code: "S1", step_id: "step-open-v1" }]),
    JSON.stringify({ url: "入口地址" }), JSON.stringify({ page: "首页已就绪" }),
  );
  const searchStepsV1 = JSON.stringify([
    { order: 1, step_code: "S3", step_id: "step-focus-v1" },
    { order: 2, step_code: "S6", step_id: "step-submit-v1" },
  ]);
  const searchStepsV2 = JSON.stringify([
    { order: 1, step_code: "S3", step_id: "step-focus-v1" },
    { order: 2, step_code: "S6", step_id: "step-submit-v2" },
  ]);
  const searchPre = JSON.stringify({ scene: "首页", data: ["搜索词"], guard: ["搜索框可见"] });
  action.run(
    "act-search-v1", "search", 1, ALPHA, "搜索商品", searchPre, JSON.stringify(["关闭弹窗后重试"]),
    JSON.stringify({ handoff: "进入列表页" }), searchStepsV1,
    JSON.stringify({ query: "搜索词" }), JSON.stringify({ page: "列表页" }),
  );
  action.run(
    "act-search-v2", "search", 2, BETA, "搜索商品", searchPre, JSON.stringify(["关闭弹窗后重试", "重试提交"]),
    JSON.stringify({ handoff: "进入列表页（v2）" }), searchStepsV2,
    JSON.stringify({ query: "搜索词" }), JSON.stringify({ page: "列表页", title: "回读标题" }),
  );
  action.run(
    "act-reserve-v1", "reserve", 1, ALPHA, "预订餐位",
    JSON.stringify({ scene: "详情页", data: ["日期", "人数"] }), JSON.stringify(["补齐日期人数"]),
    JSON.stringify({ handoff: "进入预订面板" }),
    JSON.stringify([{ order: 1, step_code: "S2", step_id: "step-reserve-v1" }]),
    JSON.stringify({ date: "日期", party: "人数" }), JSON.stringify({ panel: "预订面板" }),
  );

  const chain = db.prepare(
    `INSERT INTO learn_chains(chain_id, chain_code, version, site_id, name, route, expected, entry_cond, actions, macro_pkg, status, tags, methods)
     VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, '{}', '首选', '[]', '[]')`,
  );
  const actionsV1 = JSON.stringify([
    { order: 1, action_id: "act-open-v1", step_codes: ["S1"] },
    { order: 2, action_id: "act-search-v1", step_codes: ["S3", "S6"] },
  ]);
  const actionsV2 = JSON.stringify([
    { order: 1, action_id: "act-open-v1", step_codes: ["S1"] },
    { order: 2, action_id: "act-search-v2", step_codes: ["S3", "S6"] },
  ]);
  chain.run("tpl-search-buy-v1", CHAIN, 1, null, CHAIN_NAME, "主页 → 列表页", "进入列表页", actionsV1);
  chain.run("chain-alpha-v1", CHAIN, 1, ALPHA, "搜索并购买商品（甲站 v1）", "主页 → 列表页", "进入列表页", actionsV1);
  chain.run("chain-alpha-v2", CHAIN, 2, ALPHA, "搜索并购买商品（甲站 v2）", "主页 → 列表页", "进入列表页并回读标题", actionsV2);
  chain.run("chain-beta-v1", CHAIN, 1, BETA, "搜索并购买商品（乙站 v1）", "主页 → 列表页", "进入列表页", actionsV1);
  chain.run("chain-reserve-v1", OTHER_CHAIN, 1, ALPHA, "预订餐位", "主页 → 预订面板", "显示预订面板", JSON.stringify([
    { order: 1, action_id: "act-open-v1", step_codes: ["S1"] },
    { order: 2, action_id: "act-reserve-v1", step_codes: ["S2"] },
  ]));
  chain.run("chain-purpose-v1", PURPOSE_CHAIN, 1, ALPHA, "用途回退检查", "主页", "首页可见", JSON.stringify([
    { order: 1, action_id: "act-open-v1", step_codes: ["S1"] },
  ]));

  const log = db.prepare(
    `INSERT INTO learn_chain_logs(
       chain_log_id, chain_id, site_id, mode, started_at, ended_at, duration_ms, tokens, result,
       source_env, run_id, function_code, failure_source, execution_time_source, recorded_at,
       token_in, token_out, token_cached, attribution_status, attribution_reason, legacy_json
     ) VALUES (?, ?, ?, '试跑', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'step_raw_timing', ?, ?, ?, NULL, ?, ?, ?)`,
  );
  const addStep = db.prepare(
    `INSERT INTO learn_step_logs(
       step_log_id, chain_log_id, chain_pos, action_id, action_pos, step_id, prev_log_id, retry_seq,
       prev_attempt_id, verdict, actual, fail_class, tokens_in, tokens_out, gui_info, started_at,
       duration_ms, error_msg, result_status, step_code, behavior, target_key, attempt_phase, legacy_seq, legacy_json
     ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '执行', NULL, NULL)`,
  );
  const addImage = db.prepare(
    `INSERT INTO learn_images(image_id, step_log_id, shot_phase, rel_path, storage, width, height, size_bytes, shot_at, record_kind, source_key, path_status)
     VALUES (?, ?, ?, ?, '本地', 1, 1, 128, ?, 'step_evidence', ?, 'recorded')`,
  );
  const addHit = db.prepare(
    "INSERT INTO learn_issue_hits(hit_id, chain_log_id, step_log_id, issue_id, hit_stage, note) VALUES (?, ?, ?, ?, ?, ?)",
  );

  let hitIndex = 0;
  for (const seed of runSeeds()) {
    const endedAt = new Date(Date.parse(seed.startedAt) + seed.durationMs).toISOString();
    log.run(
      seed.id, seed.chainId, seed.siteId, seed.startedAt, endedAt, seed.durationMs, seed.tokens, seed.result,
      env(seed.strategyType, seed.strategy), `fixture-run-${seed.id}`, seed.functionCode, seed.failureSource,
      seed.startedAt, seed.tokenIn, seed.tokenOut, "bound", null, null,
    );
    for (const step of seed.steps) {
      addStep.run(
        step.id, seed.id, step.chainPos, step.actionId, step.actionPos, step.stepId, step.retrySeq,
        step.prev ?? null, step.verdict, step.actual ?? "", step.failClass ?? null, step.tokenIn, step.tokenOut,
        JSON.stringify({ instruction: step.instruction }), step.startedAt, step.durationMs, step.error ?? "",
        step.verdict === "成功" ? "success" : "failed", step.stepCode, step.behavior, step.targetKey,
      );
      for (let i = 0; i < (step.images ?? 0); i += 1) {
        const phase = i % 2 === 0 ? "before" : "after";
        const imageId = `${step.id}-img-${i + 1}`;
        addImage.run(
          imageId, step.id, phase, `${seed.siteId}/shots/${imageId}.png`, step.startedAt, `fixture:${imageId}`,
        );
      }
      for (const hit of step.issues ?? []) {
        hitIndex += 1;
        addHit.run(`fx-hit-${hitIndex}`, seed.id, step.id, hit.issueId, hit.stage, "fixture 命中");
      }
    }
    for (const hit of seed.runIssues ?? []) {
      hitIndex += 1;
      addHit.run(`fx-hit-${hitIndex}`, seed.id, null, hit.issueId, hit.stage, "运行级命中");
    }
  }

  // 其他链路 reserve-table：1 条正常 + 1 条零步骤失败（bound，独立零步骤入口，防串入主链路）
  log.run(
    "res-run-1", "chain-reserve-v1", ALPHA, "2026-12-18T06:00:00.000Z", "2026-12-18T06:00:00.300Z", 300, 30,
    "成功", env("gui", "gui-reserve"), "fixture-run-res-1", "reservation", "", "2026-12-18T06:00:00.000Z", 20, 10,
    "bound", null, null,
  );
  addStep.run(
    "fx-rs-s1", "res-run-1", 1, "act-open-v1", 1, "step-open-v1", 1, null, "成功", "首页已显示", null, 20, 10,
    JSON.stringify({ instruction: "预订流程打开首页" }), "2026-12-18T06:00:01.000Z", 300, "",
    "success", "S1", "启动", "home-page",
  );
  log.run(
    "res-zero-1", "chain-reserve-v1", ALPHA, "2026-12-18T06:10:00.000Z", "2026-12-18T06:10:00.050Z", 50, 0,
    "失败", env("gui", "gui-reserve"), "fixture-run-res-zero", "reservation", "launch: 首页未加载",
    "2026-12-18T06:10:00.000Z", 0, 0, "bound", null, null,
  );
  addHit.run("fx-hit-res-zero", "res-zero-1", null, "issue-env", "发现", "运行级命中");

  // purpose-check：function_code 为空但 legacy_json.purpose=shopping，不得回退成已确认功能
  log.run(
    "purpose-run-1", "chain-purpose-v1", ALPHA, "2026-12-18T07:00:00.000Z", "2026-12-18T07:00:00.100Z", 100, 10,
    "成功", env("gui", "gui-purpose"), "fixture-run-purpose", null, "", "2026-12-18T07:00:00.000Z", 6, 4,
    "bound", null, JSON.stringify({ purpose: "shopping" }),
  );
  addStep.run(
    "fx-p1-s1", "purpose-run-1", 1, "act-open-v1", 1, "step-open-v1", 1, null, "成功", "首页已显示", null, 6, 4,
    JSON.stringify({ instruction: "用途回退检查打开首页" }), "2026-12-18T07:00:01.000Z", 100, "",
    "success", "S1", "启动", "home-page",
  );

  // 待归属零步骤失败：pending 且 chain_id 为空，不计入任何链路统计
  log.run(
    "pending-zero-1", null, ALPHA, "2026-12-18T05:00:00.000Z", "2026-12-18T05:00:00.000Z", 0, 0,
    "失败", env("gui", "gui-unbound"), "fixture-run-pending", "shopping", "launch: 启动超时",
    "2026-12-18T05:00:00.000Z", 0, 0, "pending", "missing_asset_version", JSON.stringify({ purpose: "shopping" }),
  );
}

interface Fixture {
  dir: string;
  config: LearnConfig;
  cleanup: () => void;
}

function fixture(options: { seed?: boolean } = {}): Fixture {
  const { seed = true } = options;
  const base = createConfig();
  const { dir, dbPath } = migratedCopy();
  if (seed) {
    const db = new DatabaseSync(dbPath);
    try {
      seedFixture(db);
    } finally {
      db.close();
    }
  }
  const runsRoot = join(dir, "runs");
  const evidenceRoot = join(dir, "evidence");
  mkdirSync(runsRoot, { recursive: true });
  mkdirSync(evidenceRoot, { recursive: true });
  const config: LearnConfig = {
    ...base,
    dbPath,
    runsRoot,
    evidenceRoot,
    overridesPath: join(dir, "no-overrides.json"),
    host: "127.0.0.1",
    port: 0,
  };
  return { dir, config, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const executablePath = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((path) => existsSync(path));

interface Summary {
  runCount: number;
  successRuns: number;
  failedRuns: number;
  zeroStepFailedRuns: number;
  stepLogCount: number;
  stepSuccessCount: number;
  imageCount: number;
  issueHitCount: number;
  runLevelHitCount: number;
  tokenTotal: number;
  durationMsTotal: number;
  siteCount: number;
  functionCount: number;
}

interface SliceResponse {
  available: boolean;
  reason?: string;
  filters: { siteId: string | null; functionCode: string | null };
  options: {
    sites: Array<{ value: string; label: string; runCount: number }>;
    functions: Array<{ value: string; label: string; runCount: number }>;
  };
  summary: Summary;
  runs: Array<{
    chainLogId: string; runId: string; chainId: string; chainCode: string; version: number; chainName: string;
    siteId: string; siteName: string; functionCode: string | null; functionLabel: string; attributionStatus: string;
    method: string; result: string; resultLabel: string; tokens: number | null; durationMs: number | null;
    stepLogCount: number; stepSuccessCount: number; imageCount: number; issueHitCount: number;
    runLevelHitCount: number; zeroStepFailed: boolean;
  }>;
  steps: Array<{
    stepLogId: string; chainLogId: string; seq: number; stepLogSeq?: number; stepCode: string | null;
    behavior: string | null; targetKey: string | null; siteId: string; functionCode: string | null;
    verdictLabel: string; instruction: string;
  }>;
  actions: Array<{
    actionCode: string; actionId: string; version: number; versions: number; goal: string;
    preCond: unknown; fixWays: unknown; postDo: unknown;
    steps: Array<{ stepCode: string; stepId: string; version: number; versions: number; name: string; behavior: string | null; targetKey: string | null }>;
  }>;
  alignment: {
    aligned: Array<{ stepCode: string; behavior: string; targetKey: string; sites: Array<{ siteId: string; attempts: number; successCount: number; failCount: number }> }>;
    singleSite: Array<{ stepCode: string; behavior: string; targetKey: string; sites: Array<{ siteId: string; attempts: number }> }>;
    incomplete: Array<{ stepLogId: string; siteId: string; stepCode: string | null; behavior: string | null; targetKey: string | null; missing: string[] }>;
  };
  zeroStepFailed: Array<{ chainLogId: string; stepLogCount: number; zeroStepFailed: boolean }>;
  pending: { count: number; runs: Array<{ chainLogId: string; stepLogCount: number; result: string; issueHitCount: number }> };
  chain: { chainCode: string; name: string; versions: Array<{ chainId: string; version: number; siteId: string | null; name: string; status: string }> };
}

async function api<T>(url: string): Promise<{ status: number; body: T }> {
  const res = await fetch(url);
  return { status: res.status, body: (await res.json()) as T };
}

test("链路目录与动态切分：同编码合并、计数去重不乘算、选项只叠加另一筛选、purpose 不作功能、待归属与零步骤独立", async () => {
  const fx = fixture();
  const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
  try {
    // 目录：同编码模板、实例与版本合并入口
    const catalog = await api<{
      available: boolean; reason: string;
      chains: Array<{ chainCode: string; name: string; versions: number; siteCount: number; boundRunCount: number; functionCount: number }>;
      pending: { count: number; runs: Array<{ chainLogId: string; siteId: string; functionCode: string | null; result: string; stepLogCount: number; issueHitCount: number }> };
    }>(`${app.url}/api/chains?source=sqlite`);
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body.available, true);
    const entry = catalog.body.chains.find((c) => c.chainCode === CHAIN);
    assert.ok(entry, "目录应包含 search-buy 链路入口");
    assert.equal(entry.name, CHAIN_NAME);
    assert.equal(entry.versions, 4, "模板 + 甲站两版本 + 乙站一版本合并为 1 个入口");
    assert.equal(entry.siteCount, 2);
    assert.equal(entry.boundRunCount, 4);
    assert.equal(entry.functionCount, 2);
    assert.ok(catalog.body.chains.some((c) => c.chainCode === OTHER_CHAIN), "其他链路独立入口");
    // 待归属独立：包含 pending-zero-1（零步骤失败），不计入任何链路
    const pendingZero = catalog.body.pending.runs.find((r) => r.chainLogId === "pending-zero-1");
    assert.ok(pendingZero, "待归属运行必须保留独立入口");
    assert.equal(pendingZero.stepLogCount, 0);
    assert.equal(pendingZero.result, "失败");
    assert.ok(catalog.body.pending.count >= 1);

    // 默认（全部站点、全部功能）：4 次运行；步骤/图片/问题先各自汇总不因多图多问题乘算
    const all = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite`);
    assert.equal(all.status, 200);
    assert.equal(all.body.available, true);
    assert.equal(all.body.chain.chainCode, CHAIN);
    assert.equal(all.body.chain.versions.length, 4);
    assert.deepEqual(
      all.body.chain.versions.map((v) => `${v.version}:${v.siteId ?? "template"}:${v.chainId}`).sort(),
      ["1:alpha.example:chain-alpha-v1", "1:beta.example:chain-beta-v1", "1:template:tpl-search-buy-v1", "2:alpha.example:chain-alpha-v2"],
    );
    assert.deepEqual(all.body.filters, { siteId: null, functionCode: null });
    assert.deepEqual(
      { ...all.body.summary },
      {
        runCount: 4, successRuns: 2, failedRuns: 2, zeroStepFailedRuns: 0,
        stepLogCount: 13, stepSuccessCount: 10, imageCount: 12, issueHitCount: 5, runLevelHitCount: 1,
        tokenTotal: 490, durationMsTotal: 4400, siteCount: 2, functionCount: 2,
      },
    );
    // 每条运行显式带 chain_code / 实例版本 / 站点 / function_code / 归属状态
    for (const run of all.body.runs) {
      assert.equal(run.chainCode, CHAIN);
      assert.equal(run.attributionStatus, "bound");
      assert.ok(run.chainId && run.version >= 1);
      assert.ok([ALPHA, BETA].includes(run.siteId));
      assert.ok(run.functionCode === "shopping" || run.functionCode === "reservation");
    }
    assert.deepEqual(all.body.runs.map((r) => r.chainLogId).sort(), ["ca-res-1", "ca-shop-1", "ca-shop-2", "cb-shop-1"]);
    const run2 = all.body.runs.find((r) => r.chainLogId === "ca-shop-2")!;
    assert.equal(run2.functionLabel, "购物");
    assert.equal(run2.stepLogCount, 4);
    assert.equal(run2.imageCount, 7);
    assert.equal(run2.issueHitCount, 3);
    assert.equal(run2.runLevelHitCount, 1);
    assert.equal(run2.method, "GUI");
    // 动作与步骤资产按版本合并：search 动作两版合并，S6 取最新 v2 名称
    assert.deepEqual(all.body.actions.map((a) => a.actionCode), ["open", "search"]);
    const search = all.body.actions.find((a) => a.actionCode === "search")!;
    assert.equal(search.versions, 2);
    assert.deepEqual(search.steps.map((s) => s.stepCode), ["S3", "S6"]);
    const s6 = search.steps.find((s) => s.stepCode === "S6")!;
    assert.equal(s6.name, "提交搜索（v2 回读）");
    assert.equal(s6.versions, 2);
    // 默认选项
    const siteMap = Object.fromEntries(all.body.options.sites.map((o) => [o.value, o]));
    const funcMap = Object.fromEntries(all.body.options.functions.map((o) => [o.value, o]));
    assert.deepEqual(Object.keys(siteMap).sort(), [ALPHA, BETA]);
    assert.equal(siteMap[ALPHA].runCount, 3);
    assert.equal(siteMap[BETA].runCount, 1);
    assert.equal(siteMap[ALPHA].label, "甲站");
    assert.equal(funcMap.shopping.runCount, 3);
    assert.equal(funcMap.shopping.label, "购物");
    assert.equal(funcMap.reservation.runCount, 1);
    assert.equal(funcMap.reservation.label, "预约");

    // 最小验收计数：仅链路 4、甲站 3、购物 3、甲站购物 2、清空 4、乙站预约 0
    const slices: Array<[string, number]> = [
      ["", 4],
      ["site=alpha.example", 3],
      ["function=shopping", 3],
      ["site=alpha.example&function=shopping", 2],
      ["", 4],
      ["site=beta.example&function=reservation", 0],
    ];
    for (const [query, expected] of slices) {
      const page = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite${query ? `&${query}` : ""}`);
      assert.equal(page.status, 200);
      assert.equal(page.body.summary.runCount, expected, `${query || "全部"} 应命中 ${expected} 次运行`);
    }

    // 各筛选下的汇总口径（单独汇总、不乘算）
    const alpha = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite&site=alpha.example`);
    assert.deepEqual({ ...alpha.body.summary }, {
      runCount: 3, successRuns: 2, failedRuns: 1, zeroStepFailedRuns: 0,
      stepLogCount: 9, stepSuccessCount: 8, imageCount: 11, issueHitCount: 4, runLevelHitCount: 1,
      tokenTotal: 400, durationMsTotal: 3600, siteCount: 1, functionCount: 2,
    });
    const shopping = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite&function=shopping`);
    assert.equal(shopping.body.summary.runCount, 3);
    assert.equal(shopping.body.summary.stepLogCount, 11);
    assert.equal(shopping.body.summary.imageCount, 10);
    assert.equal(shopping.body.summary.issueHitCount, 5);
    assert.equal(shopping.body.summary.tokenTotal, 410);
    const alphaShopping = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite&site=alpha.example&function=shopping`);
    assert.equal(alphaShopping.body.summary.runCount, 2);
    assert.equal(alphaShopping.body.summary.stepLogCount, 7);
    assert.equal(alphaShopping.body.summary.imageCount, 9);
    assert.equal(alphaShopping.body.summary.issueHitCount, 4);
    assert.equal(alphaShopping.body.summary.tokenTotal, 320);
    assert.deepEqual(alphaShopping.body.runs.map((r) => r.chainLogId), ["ca-shop-2", "ca-shop-1"]);

    // 选项集：站点选项只叠加功能筛选，功能选项只叠加站点筛选
    const byFunction = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite&function=reservation`);
    assert.deepEqual(byFunction.body.options.sites.map((o) => [o.value, o.runCount]), [[ALPHA, 1]]);
    assert.deepEqual(byFunction.body.options.functions.map((o) => [o.value, o.runCount]), [["shopping", 3], ["reservation", 1]]);
    assert.equal(byFunction.body.summary.runCount, 1);
    const bySite = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite&site=beta.example`);
    assert.deepEqual(bySite.body.options.sites.map((o) => [o.value, o.runCount]), [[ALPHA, 3], [BETA, 1]]);
    assert.deepEqual(bySite.body.options.functions.map((o) => [o.value, o.runCount]), [["shopping", 1]]);

    // 无匹配：保留筛选值、0 条、选中值仍在选项中可改选
    const none = await api<SliceResponse>(`${app.url}/api/chains/${CHAIN}?source=sqlite&site=beta.example&function=reservation`);
    assert.equal(none.body.summary.runCount, 0);
    assert.equal(none.body.runs.length, 0);
    assert.equal(none.body.steps.length, 0);
    assert.deepEqual(none.body.alignment, { aligned: [], singleSite: [], incomplete: [] });
    assert.deepEqual(none.body.filters, { siteId: BETA, functionCode: "reservation" });
    assert.equal(none.body.options.sites.find((o) => o.value === BETA)?.runCount, 0);
    assert.equal(none.body.options.functions.find((o) => o.value === "reservation")?.runCount, 0);
    assert.equal(none.body.summary.stepLogCount, 0);
    assert.equal(none.body.summary.imageCount, 0);
    assert.equal(none.body.summary.issueHitCount, 0);

    // 跨站对齐：只按 step_code + behavior + target_key；单站 / 缺字段分开展示
    assert.deepEqual(
      all.body.alignment.aligned.map((g) => `${g.stepCode}/${g.behavior}/${g.targetKey}`).sort(),
      ["S1/启动/home-page", "S6/点击/search-button"],
    );
    const alignedS6 = all.body.alignment.aligned.find((g) => g.stepCode === "S6")!;
    assert.deepEqual(
      alignedS6.sites.map((s) => ({ siteId: s.siteId, attempts: s.attempts, successCount: s.successCount, failCount: s.failCount })),
      [
        { siteId: ALPHA, attempts: 3, successCount: 2, failCount: 1 },
        { siteId: BETA, attempts: 1, successCount: 0, failCount: 1 },
      ],
    );
    assert.deepEqual(
      all.body.alignment.singleSite.map((g) => `${g.stepCode}/${g.behavior}/${g.targetKey}/${g.sites.map((s) => s.siteId).join("+")}`).sort(),
      ["S2/点击/reserve-button/alpha.example", "S3/点击/search-input/beta.example", "S3/输入/search-input/alpha.example"],
    );
    assert.deepEqual(
      all.body.alignment.incomplete.map((r) => ({ stepLogId: r.stepLogId, siteId: r.siteId, missing: r.missing })),
      [{ stepLogId: "fx-b1-s7", siteId: BETA, missing: ["操作目标"] }],
    );

    // 零步骤失败（bound）与待归属（pending）独立入口，不串入主链路
    const other = await api<SliceResponse>(`${app.url}/api/chains/${OTHER_CHAIN}?source=sqlite`);
    assert.equal(other.status, 200);
    assert.equal(other.body.summary.runCount, 2);
    assert.equal(other.body.summary.successRuns, 1);
    assert.equal(other.body.summary.failedRuns, 1);
    assert.equal(other.body.summary.zeroStepFailedRuns, 1);
    assert.equal(other.body.summary.stepLogCount, 1);
    assert.equal(other.body.summary.imageCount, 0);
    assert.equal(other.body.summary.issueHitCount, 1);
    assert.deepEqual(other.body.zeroStepFailed.map((r) => r.chainLogId), ["res-zero-1"]);
    assert.equal(other.body.zeroStepFailed[0]?.stepLogCount, 0);
    assert.equal(other.body.zeroStepFailed[0]?.zeroStepFailed, true);
    assert.equal(other.body.runs.some((r) => r.chainLogId === "pending-zero-1"), false, "pending 不得进入链路明细");
    assert.equal(other.body.pending.runs.some((r) => r.chainLogId === "pending-zero-1"), true, "pending 保留独立待归属入口");
    assert.equal(all.body.summary.runCount, 4, "加入待归属零步骤失败后主链路计数不变");

    // purpose 回退值不能作为已确认功能归属
    const purpose = await api<SliceResponse>(`${app.url}/api/chains/${PURPOSE_CHAIN}?source=sqlite`);
    assert.equal(purpose.status, 200);
    assert.equal(purpose.body.runs.length, 1);
    assert.equal(purpose.body.runs[0]?.functionCode, null);
    assert.equal(purpose.body.runs[0]?.functionLabel, "未采集");
    assert.deepEqual(purpose.body.options.functions, []);
    const purposeShopping = await api<SliceResponse>(`${app.url}/api/chains/${PURPOSE_CHAIN}?source=sqlite&function=shopping`);
    assert.equal(purposeShopping.body.summary.runCount, 0, "purpose=shopping 不得算入已确认的购物功能");

    // 未知链路 404，不回落第一条
    const missingChain = await api<{ error?: { code?: string } }>(`${app.url}/api/chains/no-such-chain?source=sqlite`);
    assert.equal(missingChain.status, 404);
  } finally {
    await app.close();
    fx.cleanup();
  }
});

test("链路落库不可用或无资产：返回尚无已归属数据，演示数据不混入实测", async () => {
  // 正式库当前 user_version=0（旧表权威），只读不切换
  const legacy = createConfig({ port: 0 });
  const legacyApp = await startServer({ config: legacy, ...createSources(legacy), port: 0, quiet: true });
  try {
    const catalog = await api<{ available: boolean; reason: string; chains: unknown[]; pending: { count: number; runs: unknown[] } }>(
      `${legacyApp.url}/api/chains?source=sqlite`,
    );
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body.available, false);
    assert.match(catalog.body.reason, /尚无已归属数据/);
    assert.match(catalog.body.reason, /原始运行/);
    assert.deepEqual(catalog.body.chains, []);
    assert.deepEqual(catalog.body.pending.runs, []);
    const slice = await api<{ available: boolean; reason: string; runs: unknown[] }>(`${legacyApp.url}/api/chains/${CHAIN}?source=sqlite`);
    assert.equal(slice.status, 200);
    assert.equal(slice.body.available, false);
    assert.match(slice.body.reason, /尚无已归属数据/);
    assert.deepEqual(slice.body.runs, []);
    const demo = await api<{ available: boolean; reason: string; chains: unknown[]; runs: unknown[] }>(`${legacyApp.url}/api/chains?source=demo`);
    assert.equal(demo.status, 200);
    assert.equal(demo.body.available, false);
    assert.match(demo.body.reason, /演示数据/);
    assert.deepEqual(demo.body.chains, []);
  } finally {
    await legacyApp.close();
  }

  // 迁移副本没有链路资产：available=true 但目录为空、旧运行全部 pending 保留独立入口
  const empty = fixture({ seed: false });
  const emptyApp = await startServer({ config: empty.config, ...createSources(empty.config), port: 0, quiet: true });
  try {
    const catalog = await api<{ available: boolean; chains: unknown[]; pending: { count: number; runs: Array<{ chainLogId: string; stepLogCount: number }> } }>(
      `${emptyApp.url}/api/chains?source=sqlite`,
    );
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body.available, true);
    assert.deepEqual(catalog.body.chains, []);
    assert.ok(catalog.body.pending.count > 0, "迁移后的旧运行全部进入待归属入口");
    assert.ok(catalog.body.pending.runs.some((r) => r.chainLogId === "3"), "旧运行 #3 以 pending 出现在待归属列表");
  } finally {
    await emptyApp.close();
    empty.cleanup();
  }
});

/** 等待链路页异步读取完成后摘要里的运行数更新。 */
async function waitRuns(p: Page, count: number): Promise<void> {
  await p.waitForFunction(
    (n) => document.querySelector("#chain-summary")?.getAttribute("data-runs") === String(n),
    count,
  );
}

test("链路页界面：筛选与节点入 URL、刷新回退、跨站对齐、多次尝试精确定位、切换清理旧详情、返回保持", { skip: executablePath ? false : "本机没有 Chrome 或 Edge" }, async () => {
  const fx = fixture();
  const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    p.setDefaultTimeout(15000);
    const violations: string[] = [];
    p.on("pageerror", (error) => violations.push(error.message));
    p.on("request", (req) => {
      if (req.method() !== "GET" || !req.url().startsWith(app.url + "/")) violations.push(`${req.method()} ${req.url()}`);
    });
    const base = `${app.url}/?view=studio&source=sqlite&site=www.yodobashi.com&page=logs&logTab=chains`;

    // 1) 先选链路：目录合并同编码模板/实例/版本，未选链路时不预选站点
    await p.goto(base, { waitUntil: "networkidle" });
    await p.locator("#chain-catalog").waitFor();
    const catalogText = await p.innerText("#chain-catalog");
    assert.match(catalogText, /search-buy/);
    assert.match(catalogText, new RegExp(CHAIN_NAME));
    assert.match(catalogText, /4/);
    assert.match(catalogText, new RegExp(OTHER_CHAIN));
    await p.locator('a[data-chain-entry="search-buy"]').click();
    await waitRuns(p, 4);
    assert.equal(new URL(p.url()).searchParams.get("chain"), "search-buy");
    assert.equal(new URL(p.url()).searchParams.get("site"), "www.yodobashi.com", "工作区站点参数与链路筛选项互不覆盖");
    assert.equal(await p.locator('[data-chain-filter="site"]').inputValue(), "", "不预选站点");
    assert.equal(await p.locator('[data-chain-filter="function"]').inputValue(), "", "不预选功能");
    assert.match(await p.innerText("#chain-summary"), /运行 4 次/);
    assert.match(await p.innerText("#chain-summary"), /步骤 13/);
    assert.match(await p.innerText("#chain-summary"), /图片 12/);
    assert.match(await p.innerText("#chain-summary"), /问题命中 5/);
    assert.match(await p.innerText("#chain-summary"), /Token 490/);
    assert.equal(await p.locator("#chain-runs tbody tr[data-run]").count(), 4);
    const runsText = await p.innerText("#chain-runs");
    assert.match(runsText, /甲站/);
    assert.match(runsText, /乙站/);
    assert.match(runsText, /购物/);
    assert.match(runsText, /预约/);
    assert.match(runsText, /GUI/);
    assert.match(runsText, /DOM/);
    assert.equal(await p.locator("#chain-runs a.chain-log-link").count(), 4, "每条运行都有证据入口");
    const versionsText = await p.innerText("#chain-versions");
    assert.match(versionsText, /通用模板/);
    assert.match(versionsText, /甲站/);
    assert.match(versionsText, /乙站/);
    // 左侧链路 → 动作 → 步骤
    assert.equal(await p.locator("#chain-tree details").count(), 2);
    assert.equal(await p.locator('#chain-tree [data-node="action:search"]').count(), 1);
    assert.ok((await p.innerText('#chain-tree [data-node="step:S6"]')).includes("提交搜索（v2 回读）"));
    assert.equal(await p.locator('#chain-tree [data-node="step:S2"]').count(), 0, "其他链路动作/步骤不得混入");

    // 2) 两个切分器：默认全部，单选/组合/分别清空/清空全部；无匹配保留筛选值并展示 0 条
    await p.selectOption('[data-chain-filter="site"]', ALPHA);
    await waitRuns(p, 3);
    assert.equal(new URL(p.url()).searchParams.get("chainSite"), ALPHA);
    assert.match(await p.innerText("#chain-summary"), /运行 3 次/);
    assert.equal(await p.locator('[data-chain-filter="site"] option').count(), 3, "站点选项只叠加功能筛选：未选功能时仍列出全部站点 + 全部站点项");
    await p.click('[data-chain-clear="site"]');
    await waitRuns(p, 4);
    await p.selectOption('[data-chain-filter="function"]', "shopping");
    await waitRuns(p, 3);
    assert.equal(new URL(p.url()).searchParams.get("chainFunc"), "shopping");
    assert.equal(await p.locator('[data-chain-filter="function"] option').count(), 3, "功能选项只叠加站点筛选");
    await p.selectOption('[data-chain-filter="site"]', ALPHA);
    await waitRuns(p, 2);
    assert.equal(new URL(p.url()).searchParams.get("chainSite"), ALPHA);
    assert.equal(await p.locator("#chain-runs tbody tr[data-run]").count(), 2);
    await p.click('[data-chain-clear="all"]');
    await waitRuns(p, 4);
    assert.equal(new URL(p.url()).searchParams.get("chainSite"), null);
    assert.equal(new URL(p.url()).searchParams.get("chainFunc"), null);
    await p.selectOption('[data-chain-filter="site"]', BETA);
    await waitRuns(p, 1);
    await p.selectOption('[data-chain-filter="function"]', "reservation");
    await waitRuns(p, 0);
    assert.equal(await p.locator('[data-chain-filter="site"]').inputValue(), BETA, "无匹配保留站点筛选值");
    assert.equal(await p.locator('[data-chain-filter="function"]').inputValue(), "reservation", "无匹配保留功能筛选值");
    const zeroText = await p.innerText("#chain-body");
    assert.match(zeroText, /运行 0 次/);
    assert.match(zeroText, /0 条/);
    assert.equal(await p.locator("#chain-runs tbody tr[data-run]").count(), 0);
    await p.click('[data-chain-clear="all"]');
    await waitRuns(p, 4);

    // 3) 选中节点写入 URL；刷新、回退保持；同一步多次尝试独立记录
    await p.locator('#chain-tree [data-node="step:S6"]').click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("node") === "step:S6");
    await p.locator('#chain-records tr[data-step-log="fx-a2-s6-1"]').waitFor();
    assert.equal(await p.locator("#chain-records tr[data-step-log]").count(), 4);
    assert.equal(await p.locator('#chain-records tr[data-step-log="fx-a2-s6-1"]').count(), 1);
    assert.equal(await p.locator('#chain-records tr[data-step-log="fx-a2-s6-2"]').count(), 1, "同一步两次尝试分开列出");
    const recText = await p.innerText("#chain-records");
    assert.match(recText, /fx-a2-s6-1/);
    assert.match(recText, /fx-a2-s6-2/);
    assert.match(recText, /甲站/);
    assert.match(recText, /乙站/);
    assert.match(recText, /购物/);
    assert.match(recText, /截图|图/);
    assert.match(recText, /问题/);
    // 逐次日志链接携带 run + stepLog 精确定位
    const logHref = await p.locator('#chain-records tr[data-step-log="fx-a2-s6-2"] a.chain-log-link').getAttribute("href");
    assert.ok(logHref);
    const logParams = new URLSearchParams(logHref.split("?")[1]);
    assert.equal(logParams.get("page"), "logs");
    assert.equal(logParams.get("run"), "ca-shop-2");
    assert.equal(logParams.get("stepLog"), "fx-a2-s6-2");
    assert.equal(logParams.get("seq"), "3");

    // 刷新保持节点与记录
    await p.reload({ waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator('#chain-records tr[data-step-log="fx-a2-s6-2"]').waitFor();
    assert.equal(new URL(p.url()).searchParams.get("node"), "step:S6");
    assert.equal(await p.locator('#chain-tree [data-node="step:S6"][aria-current]').count(), 1);

    // 跨站对齐只按步骤编号+行为+目标；保留站点差异，不合并推荐分
    const alignText = await p.innerText("#chain-align");
    assert.match(alignText, /不合并推荐分/);
    assert.match(alignText, /不借用坐标/);
    const alignedGroup = p.locator('#chain-align .chain-align-aligned .chain-align-group[data-step-code="S6"]');
    assert.equal(await alignedGroup.locator('[data-site="alpha.example"]').count(), 1);
    assert.equal(await alignedGroup.locator('[data-site="beta.example"]').count(), 1);
    assert.match(await alignedGroup.locator('[data-site="alpha.example"]').innerText(), /3/);
    assert.match(await alignedGroup.locator('[data-site="beta.example"]').innerText(), /1/);
    assert.equal(await alignedGroup.locator("tbody tr").count(), 2, "每个站点独立一行，不合成跨站总分");
    // 未对齐/缺字段在链路总览分开展示
    await p.locator('#chain-tree [data-node="chain"]').click();
    await p.waitForFunction(() => !new URL(location.href).searchParams.get("node"));
    await p.locator("#chain-align .chain-unaligned").waitFor();
    const unalignedText = await p.innerText("#chain-align .chain-unaligned");
    assert.match(unalignedText, /输入/);
    assert.match(unalignedText, /点击/);
    assert.match(unalignedText, /search-input/);
    const incompleteText = await p.innerText("#chain-align .chain-incomplete");
    assert.match(incompleteText, /fx-b1-s7/);
    assert.match(incompleteText, /S7/);
    assert.match(incompleteText, /未采集/);
    assert.equal(await p.locator('#chain-align .chain-align-aligned [data-step-code="S3"]').count(), 0, "行为不同的 S3 不得跨站合并");
    // 动作节点保留动作前置、步骤交接、动作出口
    await p.locator('#chain-tree [data-node="action:search"]').click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("node") === "action:search");
    await p.locator("#chain-action").waitFor();
    const actionText = await p.innerText("#chain-action");
    assert.match(actionText, /动作前置/);
    assert.match(actionText, /搜索框可见/);
    assert.match(actionText, /步骤交接/);
    assert.match(actionText, /S3/);
    assert.match(actionText, /S6/);
    assert.match(actionText, /动作出口/);
    assert.equal(await p.locator("#chain-records tr[data-step-log]").count(), 8, "search 动作下 S3/S6 全部尝试：4 条运行合计 8 次");
    // 回退恢复上一个节点
    await p.goBack();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("node") === null);
    await p.locator("#chain-align .chain-unaligned").waitFor();

    // 4) 精确定位 run + stepLog / 旧 seq 唯一匹配；歧义/跨运行不回落到第一条
    const detailUrl = (query: string): string => `${base}&chain=search-buy&node=step:S6&${query}`;
    await p.goto(detailUrl("run=ca-shop-2&stepLog=fx-a2-s6-2&seq=3"), { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').waitFor();
    assert.match(await p.innerText("#chain-detail"), /第二次重试点击搜索按钮/);
    assert.doesNotMatch(await p.innerText("#chain-detail"), /第一次点击搜索按钮/);
    assert.equal(await p.locator('#chain-detail a.chain-detail-log').count(), 1);
    const detailLogHref = await p.locator("#chain-detail a.chain-detail-log").getAttribute("href");
    assert.ok(detailLogHref?.includes("run=ca-shop-2") && detailLogHref.includes("stepLog=fx-a2-s6-2"));
    // 刷新保持精确定位
    await p.reload({ waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').waitFor();
    // 同 seq 两条尝试：旧 seq 链接歧义提示，不回落
    await p.goto(detailUrl("run=ca-shop-2&seq=3"), { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator('#chain-detail [role="alert"]').waitFor();
    const ambiguous = await p.innerText('#chain-detail [role="alert"]');
    assert.match(ambiguous, /seq 3/);
    assert.match(ambiguous, /fx-a2-s6-1/);
    assert.match(ambiguous, /fx-a2-s6-2/);
    assert.match(ambiguous, /未回落/);
    assert.equal(await p.locator("#chain-detail .sd-photo").count(), 0);
    assert.equal(await p.locator("#chain-detail h3[data-step-log]").count(), 0);
    // 旧 seq 在运行内唯一时兼容命中
    await p.goto(detailUrl("run=ca-shop-1&seq=3"), { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator('#chain-detail h3[data-step-log="fx-a1-s6"]').waitFor();
    assert.match(await p.innerText("#chain-detail"), /点击搜索按钮提交/);
    // 跨运行 stepLog 拒绝
    await p.goto(detailUrl("run=ca-shop-2&stepLog=fx-a1-s6"), { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator('#chain-detail [role="alert"]').waitFor();
    assert.match(await p.innerText('#chain-detail [role="alert"]'), /不属于本次运行/);
    // stepLog 与 seq 不一致拒绝
    await p.goto(detailUrl("run=ca-shop-2&stepLog=fx-a2-s6-2&seq=1"), { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator('#chain-detail [role="alert"]').waitFor();
    assert.match(await p.innerText('#chain-detail [role="alert"]'), /不一致/);

    // 5) 切换筛选后旧运行不在结果中：清掉旧详情与 run/stepLog/seq
    await p.goto(detailUrl("chainSite=alpha.example&run=ca-shop-2&stepLog=fx-a2-s6-2&seq=3"), { waitUntil: "networkidle" });
    await waitRuns(p, 3);
    await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').waitFor();
    await p.selectOption('[data-chain-filter="site"]', BETA);
    await waitRuns(p, 1);
    const afterSwitch = new URL(p.url()).searchParams;
    assert.equal(afterSwitch.get("chainSite"), BETA);
    assert.equal(afterSwitch.get("run"), null, "旧运行不在结果中时清掉 run");
    assert.equal(afterSwitch.get("stepLog"), null, "旧运行不在结果中时清掉 stepLog");
    assert.equal(afterSwitch.get("seq"), null, "旧运行不在结果中时清掉 seq");
    assert.equal(afterSwitch.get("node"), "step:S6", "选中节点保持");
    assert.equal(await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').count(), 0);
    // 切到仍包含旧运行的筛选时保留详情
    await p.goto(detailUrl("chainSite=alpha.example&run=ca-shop-2&stepLog=fx-a2-s6-2&seq=3"), { waitUntil: "networkidle" });
    await waitRuns(p, 3);
    await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').waitFor();
    await p.selectOption('[data-chain-filter="function"]', "shopping");
    await waitRuns(p, 2);
    assert.equal(new URL(p.url()).searchParams.get("run"), "ca-shop-2", "旧运行仍在结果中时保留详情");
    assert.equal(new URL(p.url()).searchParams.get("stepLog"), "fx-a2-s6-2");
    await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').waitFor();

    // 6) 从逐次日志/复盘返回：链路、筛选、节点、详情仍保持
    await p.goto(`${base}&chain=search-buy&chainFunc=shopping&node=step:S6&run=ca-shop-2&stepLog=fx-a2-s6-2&seq=3`, { waitUntil: "networkidle" });
    await waitRuns(p, 3);
    await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').waitFor();
    const keepUrl = p.url();
    await p.locator("#chain-detail a.chain-detail-log").click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("page") === "logs");
    await p.locator("#sd-timeline h2").waitFor();
    const logsParams = new URL(p.url()).searchParams;
    assert.equal(logsParams.get("run"), "ca-shop-2");
    assert.equal(logsParams.get("stepLog"), "fx-a2-s6-2");
    assert.match(await p.innerText("#sd-timeline"), /第二次重试点击搜索按钮/);
    // 单次复盘入口（日志页 → 复盘），再逐级返回
    await p.locator("#sd-timeline .cr-open").click();
    await p.locator(".cr-detail").waitFor();
    assert.equal(new URL(p.url()).searchParams.get("stepLog"), "fx-a2-s6-2");
    await p.goBack();
    await p.locator("#sd-timeline h2").waitFor();
    await p.goBack();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("logTab") === "chains");
    await waitRuns(p, 3);
    assert.equal(new URL(p.url()).searchParams.get("chain"), "search-buy");
    assert.equal(new URL(p.url()).searchParams.get("chainFunc"), "shopping");
    assert.equal(new URL(p.url()).searchParams.get("node"), "step:S6");
    await p.locator('#chain-detail h3[data-step-log="fx-a2-s6-2"]').waitFor();
    assert.equal(new URL(p.url()).searchParams.get("stepLog"), "fx-a2-s6-2");
    assert.ok(keepUrl.includes("chain=search-buy"));

    // 7) 待归属 / 零步骤失败独立入口；主链路计数不受影响
    await p.goto(`${base}&chain=search-buy`, { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    const pendingText = await p.innerText("#chain-pending");
    assert.match(pendingText, /待归属/);
    assert.match(pendingText, /不计入链路统计/);
    assert.match(pendingText, /pending-zero-1/);
    assert.match(pendingText, /启动超时/);
    assert.equal(await p.locator('#chain-runs tr[data-run="pending-zero-1"]').count(), 0, "待归属不得混入链路测试记录");
    assert.match(await p.innerText("#chain-zero-step"), /零步骤失败/);
    assert.match(await p.innerText("#chain-zero-step"), /0/);
    // 其他链路：bound 零步骤失败独立入口，不计入主链路
    await p.goto(`${base}&chain=reserve-table`, { waitUntil: "networkidle" });
    await waitRuns(p, 2);
    assert.match(await p.innerText("#chain-summary"), /零步骤失败 1/);
    assert.match(await p.innerText("#chain-zero-step"), /res-zero-1/);
    assert.match(await p.innerText("#chain-pending"), /pending-zero-1/);

    // 8) 无匹配直接整链打开的深度链接：保留筛选值并 0 条
    await p.goto(`${base}&chain=search-buy&chainSite=beta.example&chainFunc=reservation`, { waitUntil: "networkidle" });
    await waitRuns(p, 0);
    assert.equal(await p.locator('[data-chain-filter="site"]').inputValue(), BETA);
    assert.equal(await p.locator('[data-chain-filter="function"]').inputValue(), "reservation");
    assert.match(await p.innerText("#chain-body"), /0 条/);
    // 未知链路不回落第一条
    await p.goto(`${base}&chain=no-such-chain`, { waitUntil: "networkidle" });
    await p.locator('[role="alert"]').first().waitFor();
    assert.match(await p.innerText("main"), /未找到链路/);
    assert.equal(await p.locator("#chain-tree").count(), 0);

    assert.deepEqual(violations, []);
  } finally {
    await browser.close();
    await app.close();
    fx.cleanup();
  }
});

test("链路页无归属数据时显示尚无已归属数据并保留原始运行/待归属入口，演示数据不混入", { skip: executablePath ? false : "本机没有 Chrome 或 Edge" }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  const legacy = createConfig({ port: 0 });
  const legacyApp = await startServer({ config: legacy, ...createSources(legacy), port: 0, quiet: true });
  const empty = fixture({ seed: false });
  const emptyApp = await startServer({ config: empty.config, ...createSources(empty.config), port: 0, quiet: true });
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    p.setDefaultTimeout(15000);
    const violations: string[] = [];
    p.on("pageerror", (error) => violations.push(error.message));

    // 旧库（未迁移）：明确显示尚无已归属数据，仍列出原始运行并可进入日志
    await p.goto(`${legacyApp.url}/?view=studio&source=sqlite&site=www.yodobashi.com&page=logs&logTab=chains`, { waitUntil: "networkidle" });
    await p.locator("#chain-catalog").waitFor();
    const legacyText = await p.innerText("#chain-catalog");
    assert.match(legacyText, /尚无已归属数据/);
    assert.match(legacyText, /原始运行/);
    assert.ok(await p.locator('#chain-catalog a.chain-raw-link').count() > 0, "原始运行列表保留日志入口");
    // 链中带 chain 参数也给出同样的尚无已归属数据说明，不伪造链路或主键
    await p.goto(`${legacyApp.url}/?view=studio&source=sqlite&site=www.yodobashi.com&page=chains&chain=search-buy`, { waitUntil: "networkidle" });
    await p.locator('#chain-catalog, [data-chain-unavailable="true"]').first().waitFor();
    assert.match(await p.innerText("main"), /尚无已归属数据/);
    assert.equal(await p.locator("#chain-tree").count(), 0);

    // 迁移副本没有资产：available=true 但无已归属链路，待归属列表保留旧运行
    await p.goto(`${emptyApp.url}/?view=studio&source=sqlite&site=www.yodobashi.com&page=logs&logTab=chains`, { waitUntil: "networkidle" });
    await p.locator("#chain-catalog").waitFor();
    const emptyText = await p.innerText("#chain-catalog");
    assert.match(emptyText, /尚无已归属数据/);
    assert.match(emptyText, /待归属运行/);
    assert.ok(await p.locator('#chain-catalog tr[data-pending-run="3"]').count() >= 1, "迁移旧运行进入待归属入口");
    assert.ok(await p.locator("#chain-catalog a.chain-raw-link").count() > 0);

    // 演示数据不混入链路实测
    await p.goto(`${legacyApp.url}/?view=studio&source=demo&page=logs&logTab=chains`, { waitUntil: "networkidle" });
    await p.locator("#chain-catalog").waitFor();
    const demoText = await p.innerText("#chain-catalog");
    assert.match(demoText, /演示数据/);
    assert.match(demoText, /尚无已归属数据/);
    assert.doesNotMatch(demoText, /search-buy|搜索并购买商品/);
    assert.equal(await p.locator('a[data-chain-entry]').count(), 0);

    assert.deepEqual(violations, []);
  } finally {
    await browser.close();
    await legacyApp.close();
    await emptyApp.close();
    empty.cleanup();
  }
});

test("链路动作来源：模板、站点实例、多站汇总由数据层显式返回，不按工作区站点猜", async () => {
  const fx = fixture();
  const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
  type ActionSourceBody = {
    actions?: Array<{ actionCode: string; sourceSiteIds?: string[]; sourceHasTemplate?: boolean }>;
  };
  try {
    const main = await api<ActionSourceBody>(`${app.url}/api/chains/${CHAIN}?source=sqlite`);
    assert.equal(main.status, 200);
    const open = main.body.actions?.find((action) => action.actionCode === "open");
    const search = main.body.actions?.find((action) => action.actionCode === "search");
    assert.ok(open && search, "夹具应包含 open / search 动作");
    assert.equal(open.sourceHasTemplate, true, "open 只有通用模板版本");
    assert.deepEqual(open.sourceSiteIds, []);
    assert.equal(search.sourceHasTemplate, false, "search 两版分别来自甲/乙站实例");
    assert.deepEqual([...(search.sourceSiteIds ?? [])].sort(), [ALPHA, BETA].sort());

    const other = await api<ActionSourceBody>(`${app.url}/api/chains/${OTHER_CHAIN}?source=sqlite`);
    const reserve = other.body.actions?.find((action) => action.actionCode === "reserve");
    assert.ok(reserve, "reserve-table 应包含 reserve 动作");
    assert.equal(reserve.sourceHasTemplate, false);
    assert.deepEqual(reserve.sourceSiteIds, [ALPHA], "reserve 仅来自甲站实例");
  } finally {
    await app.close();
    fx.cleanup();
  }
});

test("链路页跨站上下文：原始运行全库翻页展开、真实站点日志与回放一致、动作来源不冒用工作区站点、回退保持", { skip: executablePath ? false : "本机没有 Chrome 或 Edge" }, async () => {
  const fx = fixture();
  // 给乙站 cb-shop-1 的 S6 增加第二次尝试，并写入可读取的前后截图，验证点击乙站第二次尝试后的整条证据链。
  const betaStepId = "fx-b1-s6-2";
  const betaBefore = tinyPng(220, 30, 30);
  const betaAfter = tinyPng(30, 160, 80);
  const betaShots = join(fx.config.evidenceRoot, BETA, "shots");
  mkdirSync(betaShots, { recursive: true });
  writeFileSync(join(betaShots, `${betaStepId}-1.png`), betaBefore);
  writeFileSync(join(betaShots, `${betaStepId}-2.png`), betaAfter);
  {
    const db = new DatabaseSync(fx.config.dbPath);
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.prepare(
        `INSERT INTO learn_step_logs(
           step_log_id, chain_log_id, chain_pos, action_id, action_pos, step_id, prev_log_id, retry_seq,
           prev_attempt_id, verdict, actual, fail_class, tokens_in, tokens_out, gui_info, started_at,
           duration_ms, error_msg, result_status, step_code, behavior, target_key, attempt_phase, legacy_seq, legacy_json
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '执行', NULL, NULL)`,
      ).run(
        betaStepId, "cb-shop-1", 3, "act-search-v1", 2, "step-submit-v1", 2, "fx-b1-s6",
        "成功", "重试后进入列表", null, 12, 8, JSON.stringify({ instruction: "乙站第二次点击搜索按钮（重试）" }),
        "2026-12-18T04:00:03.600Z", 420, "", "success", "S6", "点击", "search-button",
      );
      const image = db.prepare(
        `INSERT INTO learn_images(image_id, step_log_id, shot_phase, rel_path, storage, width, height, size_bytes, shot_at, record_kind, source_key, path_status)
         VALUES (?, ?, ?, ?, '本地', 1, 1, ?, ?, 'step_evidence', ?, 'recorded')`,
      );
      image.run(`${betaStepId}-img-1`, betaStepId, "before", `${BETA}/shots/${betaStepId}-1.png`, betaBefore.length, "2026-12-18T04:00:03.700Z", `fixture:${betaStepId}-img-1`);
      image.run(`${betaStepId}-img-2`, betaStepId, "after", `${BETA}/shots/${betaStepId}-2.png`, betaAfter.length, "2026-12-18T04:00:03.900Z", `fixture:${betaStepId}-img-2`);
    } finally {
      db.close();
    }
  }
  const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    p.setDefaultTimeout(15000);
    const violations: string[] = [];
    p.on("pageerror", (error) => violations.push(error.message));
    p.on("request", (req) => {
      if (req.method() !== "GET" || !req.url().startsWith(app.url + "/")) violations.push(`${req.method()} ${req.url()}`);
    });
    const matrix = await api<{ testRuns: Array<{ chainId: string; site: string }> }>(`${app.url}/api/matrix?source=sqlite`);
    const allRuns = matrix.body.testRuns;
    const totalRuns = allRuns.length;
    const yodoRuns = allRuns.filter((run) => run.site === "www.yodobashi.com").length;
    assert.ok(totalRuns > 60, `夹具应保留旧库原始运行用于翻页/展开验证，实际 ${totalRuns}`);

    // 1) 原始运行默认全库、与工作区站点解耦；站点列/筛选/翻页/展开均可用
    await p.goto(`${app.url}/?view=studio&source=sqlite&page=logs&logTab=chains`, { waitUntil: "networkidle" });
    await p.locator("#chain-catalog").waitFor();
    const noSiteText = await p.innerText("#chain-catalog");
    assert.match(noSiteText, new RegExp(`共 ${totalRuns} 次`), "无 site 时原始运行数量应取全库接口总数");
    assert.equal(await p.locator("#chain-catalog tr[data-raw-run]").count(), 20, "默认分页不截断为旧版 60 条固定单站列表");
    assert.equal(await p.locator('#chain-catalog select[data-raw-filter="site"]').inputValue(), "", "原始运行站点筛选默认全部");
    assert.equal(new URL(p.url()).searchParams.get("site"), null, "无 site 不被擅自改成默认站点参数");

    await p.goto(`${app.url}/?view=studio&source=sqlite&page=logs&logTab=chains&site=www.yodobashi.com`, { waitUntil: "networkidle" });
    // 非选中链路页面没有 #chain-summary，等待目录摘要文本显示全库总量即可。
    await p.waitForFunction(
      (n) => (document.querySelector("#chain-catalog")?.textContent ?? "").includes(`共 ${n} 次`),
      totalRuns,
    );
    assert.equal(await p.locator("#chain-catalog tr[data-raw-run]").count(), 20, "工作区站点为 Yodobashi 时仍展示全库第一页而非单站 19 条");
    assert.match(await p.innerText("#chain-catalog"), new RegExp(`共 ${totalRuns} 次`));
    assert.match(await p.locator('#chain-catalog select[data-raw-filter="site"] option[value="www.yodobashi.com"]').innerText(), new RegExp(String(yodoRuns)));

    // 换到甲站工作区，验证原始运行站点筛选不改写工作区 site，且日志入口带真实站点
    await p.goto(`${app.url}/?view=studio&source=sqlite&page=logs&logTab=chains&site=${ALPHA}`, { waitUntil: "networkidle" });
    await p.locator('#chain-catalog select[data-raw-filter="site"]').waitFor();
    await p.selectOption('#chain-catalog select[data-raw-filter="site"]', "www.yodobashi.com");
    await p.waitForFunction(() => new URL(location.href).searchParams.get("rawSite") === "www.yodobashi.com");
    await p.waitForFunction(
      (n) => document.querySelectorAll("#chain-catalog tr[data-raw-run]").length === Math.min(n, 20),
      yodoRuns,
    );
    const filteredParams = new URL(p.url()).searchParams;
    assert.equal(filteredParams.get("site"), ALPHA, "工作区站点上下文保持甲站");
    assert.equal(filteredParams.get("rawSite"), "www.yodobashi.com");
    assert.match(await p.innerText("#chain-catalog"), /当前站点筛选/);
    assert.equal(await p.locator('#chain-catalog tr[data-raw-run]:not([data-site="www.yodobashi.com"])').count(), 0);
    const rawLink = await p.locator('#chain-catalog tr[data-raw-run="3"] a.chain-raw-link').getAttribute("href");
    const rawParams = new URLSearchParams(rawLink!.split("?")[1]);
    assert.equal(rawParams.get("site"), "www.yodobashi.com", "原始运行日志入口带该运行真实站点");
    assert.equal(rawParams.get("run"), "3");

    await p.selectOption('#chain-catalog select[data-raw-filter="site"]', "");
    await p.waitForFunction(() => new URL(location.href).searchParams.get("rawSite") === null);
    await p.waitForFunction(() => document.querySelectorAll("#chain-catalog tr[data-raw-run]").length === 20);
    await p.locator('#chain-catalog [data-raw-expand="all"]').click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("rawAll") === "1");
    await p.waitForFunction((n) => document.querySelectorAll("#chain-catalog tr[data-raw-run]").length === n, totalRuns);
    const allRowSites = await p.locator("#chain-catalog tr[data-raw-run]").evaluateAll((rows) =>
      Array.from(new Set(rows.map((row) => row.getAttribute("data-site")))).filter(Boolean),
    );
    assert.ok(allRowSites.length > 1, "展开后应包含多个站点的全部原始运行");
    await p.reload({ waitUntil: "networkidle" });
    await p.waitForFunction((n) => document.querySelectorAll("#chain-catalog tr[data-raw-run]").length === n, totalRuns);
    await p.locator('#chain-catalog [data-raw-collapse="1"]').click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("rawAll") === null);
    await p.waitForFunction(() => document.querySelectorAll("#chain-catalog tr[data-raw-run]").length === 20);
    await p.locator('#chain-catalog a[data-raw-page="2"]').first().click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("rawPage") === "2");
    await p.waitForFunction(() => document.querySelectorAll("#chain-catalog tr[data-raw-run]").length === 20);
    assert.match(await p.innerText("#chain-catalog"), new RegExp(`第 2 / ${Math.ceil(totalRuns / 20)} 页`));

    // 2) 遗留错站日志链接（乐天工作区 + Yodobashi 运行 #3）：按真实站点修正上下文，保留精确定位
    const wrongSiteLog = `${app.url}/?view=studio&source=sqlite&page=logs&site=www.rakuten.co.jp&run=3&stepLog=35&seq=14`;
    await p.goto(wrongSiteLog, { waitUntil: "networkidle" });
    await p.waitForFunction(() => new URL(location.href).searchParams.get("site") === "www.yodobashi.com");
    const fixedParams = new URL(p.url()).searchParams;
    assert.equal(fixedParams.get("page"), "logs");
    assert.equal(fixedParams.get("site"), "www.yodobashi.com", "已确认运行 #3 真实所属站点并修正上下文");
    assert.equal(fixedParams.get("run"), "3");
    assert.equal(fixedParams.get("stepLog"), "35", "修正站点不清掉 stepLog");
    assert.equal(fixedParams.get("seq"), "14", "修正站点不清掉 seq");
    await p.locator("#sd-timeline h2").waitFor();
    const legacyHeading = await p.innerText("#sd-timeline h2");
    assert.match(legacyHeading, /运行 #3/);
    assert.match(legacyHeading, /Yodobashi/);
    assert.doesNotMatch(legacyHeading, /乐天/);
    assert.equal(await p.locator(".sd-logtable tbody tr").count(), yodoRuns, "日志列表切换为真实站点 Yodobashi 的运行");
    const singleLink = p.locator("#sd-timeline .cr-open").first();
    assert.equal(await singleLink.count(), 1);
    const singleHref = await singleLink.getAttribute("href");
    const singleParams = new URLSearchParams(singleHref!.split("?")[1]);
    assert.equal(singleParams.get("site"), "www.yodobashi.com");
    assert.equal(singleParams.get("run"), "3");
    assert.equal(singleParams.get("stepLog"), "35");
    assert.equal(singleParams.get("seq"), "14");
    await singleLink.click();
    await p.locator(".cr-detail").waitFor();
    assert.equal(new URL(p.url()).searchParams.get("site"), "www.yodobashi.com");
    assert.match(await p.innerText(".cr-path"), /Yodobashi/);
    assert.doesNotMatch(await p.innerText(".cr-path"), /乐天/);
    await p.goBack();
    await p.locator("#sd-timeline h2").waitFor();
    // 图库入口同样跟随真实站点与运行
    const picLink = p.locator("#sd-timeline a", { hasText: "查看图片库" }).first();
    const picHref = await picLink.getAttribute("href");
    const picParams = new URLSearchParams(picHref!.split("?")[1]);
    assert.equal(picParams.get("site"), "www.yodobashi.com");
    assert.equal(picParams.get("run"), "3");
    await picLink.click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("page") === "pictures");
    await p.locator("#sd-images .sd-gallery-phase").waitFor();
    assert.equal(new URL(p.url()).searchParams.get("site"), "www.yodobashi.com");
    assert.equal(await p.locator('select[data-query="run"]').inputValue(), "3");
    assert.match(await p.innerText("#sd-images"), /Yodobashi/);
    await p.goBack();
    await p.locator("#sd-timeline h2").waitFor();
    // 完整回放：站点、运行、步骤主键、seq 一致，详情页归属检查通过
    const legacyReplay = p.locator("#sd-timeline a", { hasText: "完整回放" }).first();
    const legacyReplayHref = await legacyReplay.getAttribute("href");
    const legacyReplayParams = new URLSearchParams(legacyReplayHref!.split("?")[1]);
    assert.equal(legacyReplayParams.get("site"), "www.yodobashi.com");
    assert.equal(legacyReplayParams.get("run"), "3");
    assert.equal(legacyReplayParams.get("stepLog"), "35");
    assert.equal(legacyReplayParams.get("seq"), "14");
    await legacyReplay.click();
    await p.locator(".detail-header").waitFor();
    assert.equal(new URL(p.url()).searchParams.get("site"), "www.yodobashi.com");
    assert.match(await p.innerText(".detail-header"), /运行 #3/);
    assert.equal(await p.locator(".empty-state", { hasText: "指定的运行无法回放" }).count(), 0);
    await p.locator('.timeline-chip.active[data-step-log="35"]').waitFor();
    assert.match(await p.locator(".timeline-chip.active").innerText(), /seq 14/);

    // 3) 无 site 的旧日志链接也按真实运行修正
    await p.goto(`${app.url}/?view=studio&source=sqlite&page=logs&run=3&stepLog=35&seq=14`, { waitUntil: "networkidle" });
    await p.waitForFunction(() => new URL(location.href).searchParams.get("site") === "www.yodobashi.com");
    await p.locator("#sd-timeline h2").waitFor();
    assert.match(await p.innerText("#sd-timeline h2"), /运行 #3 · Yodobashi/);
    assert.equal(new URL(p.url()).searchParams.get("stepLog"), "35");

    // 4) 未知运行不回落首条；详情页保留归属检查
    await p.goto(`${app.url}/?view=studio&source=sqlite&site=www.rakuten.co.jp&page=logs&run=no-such-run&stepLog=35&seq=14`, { waitUntil: "networkidle" });
    await p.locator("#sd-timeline [role=alert]").waitFor();
    assert.match(await p.innerText("#sd-timeline [role=alert]"), /未找到运行 #no-such-run/);
    assert.equal(await p.locator("#sd-timeline h2").count(), 0, "非法运行不得回落到首条");
    assert.equal(await p.locator("#sd-timeline .sd-photo").count(), 0);
    assert.equal(new URL(p.url()).searchParams.get("site"), "www.rakuten.co.jp", "未知运行不修正站点");
    await p.goto(`${app.url}/?view=detail&source=sqlite&site=www.rakuten.co.jp&run=3`, { waitUntil: "networkidle" });
    await p.locator('.empty-state[role="alert"]').waitFor();
    assert.match(await p.innerText('.empty-state[role="alert"]'), /运行 #3 不属于站点 www\.rakuten\.co\.jp/);

    // 5) 从甲站工作区选跨站链路 → 乙站两次尝试 → 点第二次尝试 → 完整回放 → 回退保持链路/筛选/节点
    await p.goto(`${app.url}/?view=studio&source=sqlite&site=${ALPHA}&page=chains&chain=${CHAIN}`, { waitUntil: "networkidle" });
    assert.equal(new URL(p.url()).searchParams.get("page"),"logs","旧版链路统计地址进入日志");
    assert.equal(new URL(p.url()).searchParams.get("logTab"),"chains");
    await waitRuns(p, 4);
    const runLinks = await p.locator("#chain-runs a.chain-log-link").evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
    assert.ok(runLinks.every((href) => {
      const params = new URLSearchParams(href.split("?")[1]);
      return params.get("site") === ALPHA || params.get("site") === BETA;
    }), "测试记录日志入口须带各自运行真实站点");
    await p.selectOption('[data-chain-filter="site"]', BETA);
    await waitRuns(p, 1);
    await p.locator('#chain-tree [data-node="step:S6"]').click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("node") === "step:S6");
    await p.locator(`#chain-records tr[data-step-log="${betaStepId}"]`).waitFor();
    assert.equal(await p.locator('#chain-records tr[data-step-log="fx-b1-s6"][data-run="cb-shop-1"]').count(), 1, "乙站同一步骤两次尝试分别列出");
    const recHref = await p.locator(`#chain-records tr[data-step-log="${betaStepId}"] a.chain-log-link`).getAttribute("href");
    const recParams = new URLSearchParams(recHref!.split("?")[1]);
    assert.equal(recParams.get("site"), BETA, "从链路步骤打开日志带乙站真实站点，而非甲站工作区");
    assert.equal(recParams.get("run"), "cb-shop-1");
    assert.equal(recParams.get("stepLog"), betaStepId);
    assert.equal(recParams.get("seq"), "3");
    await p.locator(`#chain-records tr[data-step-log="${betaStepId}"] a.chain-log-link`).click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("page") === "logs");
    await p.locator("#sd-timeline h2").waitFor();
    const betaLogParams = new URL(p.url()).searchParams;
    assert.equal(betaLogParams.get("site"), BETA);
    assert.equal(betaLogParams.get("run"), "cb-shop-1");
    assert.equal(betaLogParams.get("stepLog"), betaStepId);
    assert.equal(betaLogParams.get("seq"), "3");
    assert.equal(betaLogParams.get("page"), "logs");
    const betaLogText = await p.innerText("#sd-timeline");
    assert.match(betaLogText, /运行 #cb-shop-1/);
    assert.match(betaLogText, /乙站第二次点击搜索按钮（重试）/);
    assert.match(betaLogText, /beta\.example/);
    assert.doesNotMatch(betaLogText, /alpha\.example/);
    const betaImg = p.locator("#sd-timeline .sd-photo img").first();
    await betaImg.waitFor();
    const betaImgSrc = await betaImg.getAttribute("src");
    assert.ok(betaImgSrc?.includes("/api/images/"));
    const imgRes = await fetch(new URL(betaImgSrc!, app.url));
    assert.equal(imgRes.status, 200);
    assert.ok(Buffer.from(await imgRes.arrayBuffer()).equals(betaBefore), "日志应显示乙站第二次尝试自己的操作前截图");
    const betaReplay = p.locator("#sd-timeline a", { hasText: "完整回放" }).first();
    const betaReplayHref = await betaReplay.getAttribute("href");
    const betaReplayParams = new URLSearchParams(betaReplayHref!.split("?")[1]);
    assert.equal(betaReplayParams.get("site"), BETA);
    assert.equal(betaReplayParams.get("run"), "cb-shop-1");
    assert.equal(betaReplayParams.get("stepLog"), betaStepId);
    assert.equal(betaReplayParams.get("seq"), "3");
    await betaReplay.click();
    await p.locator(".detail-header").waitFor();
    const betaDetailParams = new URL(p.url()).searchParams;
    assert.equal(betaDetailParams.get("view"), "detail");
    assert.equal(betaDetailParams.get("site"), BETA);
    assert.equal(betaDetailParams.get("run"), "cb-shop-1");
    assert.match(await p.innerText(".detail-header"), /运行 #cb-shop-1/);
    assert.match(await p.innerText(".detail-header"), /beta\.example/);
    assert.equal(await p.locator(".empty-state", { hasText: "指定的运行无法回放" }).count(), 0);
    await p.locator(`.timeline-chip.active[data-step-log="${betaStepId}"]`).waitFor();
    assert.match(await p.locator(".timeline-chip.active").innerText(), /seq 3/);
    const detailImage = p.locator("#viewer-image");
    await detailImage.waitFor();
    assert.equal(await detailImage.getAttribute("src"), betaImgSrc, "完整回放显示同一次尝试的同一张截图");
    assert.equal(await detailImage.evaluate((el) => (el as HTMLImageElement).naturalWidth), 1);
    // 浏览器回退：详情 → 乙站日志 → 甲站工作区中的链路页，保留链路、筛选与节点
    await p.goBack();
    await p.locator("#sd-timeline h2").waitFor();
    assert.equal(new URL(p.url()).searchParams.get("site"), BETA);
    await p.goBack();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("logTab") === "chains");
    await waitRuns(p, 1);
    const backParams = new URL(p.url()).searchParams;
    assert.equal(backParams.get("site"), ALPHA, "返回后工作区站点仍是甲站");
    assert.equal(backParams.get("chain"), CHAIN);
    assert.equal(backParams.get("chainSite"), BETA);
    assert.equal(backParams.get("node"), "step:S6");
    assert.equal(await p.locator('[data-chain-filter="site"]').inputValue(), BETA);
    assert.equal(await p.locator('#chain-tree [data-node="step:S6"][aria-current]').count(), 1);
    await p.locator(`#chain-records tr[data-step-log="${betaStepId}"]`).waitFor();

    // 6) 动作来源：模板/站点实例/多站汇总，不把其他站资产标成当前工作区实测
    await p.goto(`${app.url}/?view=studio&source=sqlite&site=${BETA}&page=chains&chain=${CHAIN}&node=action:search`, { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator("#chain-action").waitFor();
    assert.equal(await p.locator("#chain-action").getAttribute("data-action-source"), "multi");
    assert.match(await p.innerText("#chain-action"), /动作来源：多站汇总（甲站、乙站）/);
    assert.doesNotMatch(await p.innerText("#chain-action"), /仅乙站实测/);
    await p.goto(`${app.url}/?view=studio&source=sqlite&site=${BETA}&page=chains&chain=${CHAIN}&node=action:open`, { waitUntil: "networkidle" });
    await waitRuns(p, 4);
    await p.locator("#chain-action").waitFor();
    assert.equal(await p.locator("#chain-action").getAttribute("data-action-source"), "template");
    const openActionText = await p.innerText("#chain-action");
    assert.match(openActionText, /动作来源：通用模板/);
    assert.doesNotMatch(openActionText, /beta\.example|乙站实例/);
    await p.goto(`${app.url}/?view=studio&source=sqlite&site=${BETA}&page=chains&chain=${OTHER_CHAIN}&node=action:reserve`, { waitUntil: "networkidle" });
    await waitRuns(p, 2);
    await p.locator("#chain-action").waitFor();
    assert.equal(await p.locator("#chain-action").getAttribute("data-action-source"), "site");
    const reserveActionText = await p.innerText("#chain-action");
    assert.match(reserveActionText, /动作来源：甲站实例/);
    assert.doesNotMatch(reserveActionText, /乙站实例|beta\.example 实测/);

    // 7) 待归属 / 零步骤失败入口带真实站点，日志页可查看无步骤记录而不回落
    const reservePage = `${app.url}/?view=studio&source=sqlite&site=${BETA}&page=chains&chain=${OTHER_CHAIN}`;
    await p.goto(reservePage, { waitUntil: "networkidle" });
    await waitRuns(p, 2);
    const zeroHref = await p.locator("#chain-zero-step a.chain-log-link").first().getAttribute("href");
    const zeroParams = new URLSearchParams(zeroHref!.split("?")[1]);
    assert.equal(zeroParams.get("site"), ALPHA);
    assert.equal(zeroParams.get("run"), "res-zero-1");
    const pendingHref = await p.locator("#chain-pending tr", { hasText: "pending-zero-1" }).locator("a.chain-raw-link").getAttribute("href");
    const pendingParams = new URLSearchParams(pendingHref!.split("?")[1]);
    assert.equal(pendingParams.get("site"), ALPHA);
    assert.equal(pendingParams.get("run"), "pending-zero-1");
    await p.locator("#chain-zero-step a.chain-log-link").first().click();
    await p.waitForFunction(() => new URL(location.href).searchParams.get("page") === "logs");
    await p.locator("#sd-timeline [role=alert]").waitFor();
    const zeroLog = await p.innerText("#sd-timeline [role=alert]");
    assert.match(zeroLog, /本次运行没有步骤记录/);
    assert.equal(new URL(p.url()).searchParams.get("site"), ALPHA);
    assert.equal(new URL(p.url()).searchParams.get("run"), "res-zero-1");
    assert.deepEqual(violations, []);
  } finally {
    await browser.close();
    await app.close();
    fx.cleanup();
  }
});
