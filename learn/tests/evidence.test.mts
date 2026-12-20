import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfig } from "../src/config.mts";
import { buildRunDetail, isCycleHop, loadRawRun } from "../src/domain/evidence.mts";
import { buildMatrix, buildSiteDetail } from "../src/domain/status.mts";
import { decodeImageRef, encodeImageRef, resolveImageFile } from "../src/http/image-guard.mts";
import { createSources } from "../src/http/app.mts";
import { DemoSource } from "../src/sources/demo-source.mts";
import {
  categoryGroup,
  normalizeMethodType,
  type LearningSource,
  type MethodologyRecord,
  type RawRunIndex,
  type RunRecord,
  type SiteConfigFile,
  type SiteInfo,
  type SourceKind,
  type StepOverrideMap,
  type StepRecord,
} from "../src/domain/types.mts";

/** 固定样本里的一次运行定义；数字全部写死，测试只认这些值。 */
interface FixedRunSpec {
  chainId: number;
  runId: string;
  createdAt: string;
  status: "success" | "failed";
  failureSource?: string;
  steps: Array<{ seq: number; actionType: string; instruction: string; passed: boolean | null }>;
  tokenIn: number;
  tokenOut: number;
  durationMs: number;
}

const FIXED_BASE_TIME = Date.parse("2026-12-10T10:00:00+08:00");

/** 把固定运行定义展开成领域记录；步骤 at 按 seq 递增，保证顺序稳定。 */
function fixedRun(site: string, spec: FixedRunSpec): { run: RunRecord; steps: StepRecord[] } {
  const run: RunRecord = {
    chainId: String(spec.chainId),
    runId: spec.runId,
    site,
    purpose: "shopping",
    createdAt: spec.createdAt,
    status: spec.status,
    failureSource: spec.failureSource ?? "",
    strategyType: "gui",
    strategy: "fixed",
    methodologyVersion: "fixed-v1",
    durationMs: spec.durationMs,
    tokenIn: spec.tokenIn,
    tokenOut: spec.tokenOut,
    tokenCached: 0,
    resolution: "1280x720",
    dpr: 1,
    deviceModel: "Fixed Device",
    browser: "Fixed Browser",
    channel: "browser",
    urlStart: `https://${site}/`,
    summary: "",
    evidenceDir: "",
    caseFile: "",
  };
  const steps: StepRecord[] = spec.steps.map((step, index) => {
    const output = step.passed === null ? null : step.passed;
    return {
      id: String(spec.chainId * 100 + step.seq),
      chainId: String(spec.chainId),
      seq: step.seq,
      at: new Date(FIXED_BASE_TIME + index * 1000).toISOString(),
      phase: "case",
      actionType: step.actionType,
      targetKind: "",
      strategy: "fixed",
      instruction: step.instruction,
      elementDesc: "",
      centerX: 0,
      centerY: 0,
      rectLeft: 0,
      rectTop: 0,
      rectW: 0,
      rectH: 0,
      shotW: 1280,
      shotH: 720,
      dpr: 1,
      ratioX: 0,
      ratioY: 0,
      resultStatus: "finished",
      resultOutput: output === null ? "" : String(output),
      error: "",
      failureSource: "",
      screenshotBefore: "",
      screenshotAfter: "",
      imageBefore: "",
      imageAfter: "",
      durationMs: 500,
      tokenIn: 100,
      tokenOut: 20,
      tokenCached: 0,
      raw: JSON.stringify({
        taskId: `task-${spec.chainId}-${step.seq}`,
        type: "Insight",
        subType: step.actionType === "assert" ? "Assert" : "Input",
        status: "finished",
        param: {},
        output,
        timing: { start: FIXED_BASE_TIME + index * 1000, end: FIXED_BASE_TIME + index * 1000 + 500, cost: 500 },
        uiContext: { shotSize: { width: 1280, height: 720 }, deprecatedDpr: 1 },
      }),
    };
  });
  return { run, steps };
}

/** 断言「主页已加载」的步骤。 */
const ASSERT_HOME = { seq: 1, actionType: "assert", instruction: "The homepage has loaded and is visible.", passed: true };
/** 断言「列表页有商品」的步骤；passed 决定本次列表页是否验证通过。 */
function assertList(seq: number, passed: boolean): FixedRunSpec["steps"][number] {
  return { seq, actionType: "assert", instruction: "The product list shows at least one product card.", passed };
}
/** 断言「详情页可见」的步骤。 */
const ASSERT_DETAIL = { seq: 9, actionType: "assert", instruction: "The detail page is visible with name and price.", passed: true };

/** 固定样本源：14 个站点、每站独立运行，数字全部写死；不读旧库、不读截图。 */
class FixedSource implements LearningSource {
  readonly kind: SourceKind = "sqlite";
  readonly isDemo = false;
  private readonly siteList: SiteInfo[];
  private readonly runList: RunRecord[];
  private readonly stepsByChain = new Map<string, StepRecord[]>();

  constructor() {
    const siteA = "fixed-a.test";
    const specs: FixedRunSpec[] = [
      {
        chainId: 1,
        runId: "fixed-run-1",
        createdAt: "2026-12-01T10:00:00+08:00",
        status: "success",
        steps: [ASSERT_HOME, assertList(4, true), ASSERT_DETAIL],
        tokenIn: 1000,
        tokenOut: 200,
        durationMs: 6000,
      },
      {
        chainId: 2,
        runId: "fixed-run-2",
        createdAt: "2026-12-02T10:00:00+08:00",
        status: "success",
        steps: [ASSERT_HOME, assertList(4, true), ASSERT_DETAIL],
        tokenIn: 1000,
        tokenOut: 200,
        durationMs: 6000,
        // 两次成功、Token 1200/次 → tokenPerSuccess=1200，p75 = 6000
      },
      {
        chainId: 3,
        runId: "fixed-run-3",
        createdAt: "2026-12-03T10:00:00+08:00",
        status: "failed",
        failureSource: "assert list page failed",
        steps: [ASSERT_HOME, assertList(4, false)],
        tokenIn: 500,
        tokenOut: 100,
        durationMs: 3000,
      },
      {
        chainId: 4,
        runId: "fixed-run-4",
        createdAt: "2026-12-04T10:00:00+08:00",
        status: "success",
        steps: [ASSERT_HOME, assertList(4, true), ASSERT_DETAIL],
        tokenIn: 1000,
        tokenOut: 200,
        durationMs: 12000,
        // 第三次成功、1200 Token → 成功 3 次，合计 3600 → 1200/次；p75 of [6000,6000,12000] = 9000
      },
    ];
    this.runList = [];
    for (const spec of specs) {
      const { run, steps } = fixedRun(siteA, spec);
      this.runList.push(run);
      this.stepsByChain.set(String(spec.chainId), steps);
    }
    this.siteList = [
      {
        site: siteA,
        name: "固定样本·三页全绿",
        category: "shopping",
        categoryGroup: categoryGroup("shopping"),
        channel: "browser",
        entry: `https://${siteA}/`,
        domains: [siteA],
        configured: true,
        runCount: specs.length,
        statusText: "固定样本",
      },
    ];
    for (let index = 1; index <= 13; index += 1) {
      const site = `fixed-empty-${index}.test`;
      this.siteList.push({
        site,
        name: `固定样本·未探索 ${index}`,
        category: "shopping",
        categoryGroup: categoryGroup("shopping"),
        channel: "browser",
        entry: `https://${site}/`,
        domains: [site],
        configured: true,
        runCount: 0,
        statusText: "固定样本",
      });
    }
  }

  listSiteInfos(): SiteInfo[] {
    return this.siteList.map((site) => ({ ...site }));
  }
  getSiteInfo(site: string): SiteInfo | null {
    return this.siteList.find((item) => item.site === site) ?? null;
  }
  listRuns(): RunRecord[] {
    return this.runList.map((run) => ({ ...run }));
  }
  getRun(runIdOrChainId: string): RunRecord | null {
    const key = runIdOrChainId.trim();
    return this.runList.find((run) => String(run.chainId) === key || run.runId === key) ?? null;
  }
  listSteps(chainId: string): StepRecord[] {
    return (this.stepsByChain.get(chainId) ?? []).map((step) => ({ ...step }));
  }
  listMethodologies(): MethodologyRecord[] {
    return [];
  }
  getRawRun(runId: string): RawRunIndex {
    return {
      runId,
      available: false,
      tasks: [],
      tasksById: new Map(),
      warnings: ["固定样本没有原始记录"],
      error: "固定样本没有原始运行记录",
      targetName: null,
    };
  }
  getStepOverrides(): StepOverrideMap {
    return new Map();
  }
  getSiteConfig(): SiteConfigFile {
    return { version: 1, updated: "", description: "固定样本", rules: {}, sites: [] };
  }
  getWarnings(): string[] {
    return [];
  }
  close(): void {
    // 无资源需要释放。
  }
}

test("运行 #3：步骤映射、真实顺序与 S6 两次提交", () => {
  const config = createConfig();
  const sources = createSources(config);
  try {
    const run = sources.sqlite.getRun("3");
    assert.ok(run);
    assert.equal(run.runId, "20261217151825-0fb3fd5e");
    assert.equal(sources.sqlite.getRun(run.runId)?.chainId, "3");

    const detail = buildRunDetail(sources.sqlite, run, config);
    assert.equal(detail.steps.length, 16);
    assert.equal(detail.steps[0]?.seq, 7);
    assert.equal(detail.steps[detail.steps.length - 1]?.seq, 9);
    const order = detail.steps.map((step) => step.seq);
    assert.ok(order.indexOf(14) < order.indexOf(16));
    assert.equal(detail.steps.every((step) => !step.orderUncertain), true);

    const s6 = detail.stepGroups.find((group) => group.code === "S6");
    assert.ok(s6);
    assert.equal(s6.status, "passed");
    assert.deepEqual(s6.attemptSeqs, [14, 16]);
    assert.deepEqual(s6.steps, [13, 14, 15, 16]);

    const s3 = detail.stepGroups.find((group) => group.code === "S3");
    assert.ok(s3);
    assert.equal(s3.status, "not_executed");
    assert.deepEqual(s3.steps, []);

    const seq3 = detail.steps.find((step) => step.seq === 3);
    assert.ok(seq3);
    assert.equal(seq3.stepCode, "S9");
    assert.notEqual(seq3.stepCode, "S3");

    const seq14 = detail.steps.find((step) => step.seq === 14);
    const seq16 = detail.steps.find((step) => step.seq === 16);
    assert.ok(seq14);
    assert.ok(seq16);
    assert.equal(seq14.mappingSource, "manual");
    assert.equal(seq16.mappingSource, "manual");
    assert.equal(detail.steps.find((step) => step.seq === 6)?.stepCode, "S7");
    assert.equal(detail.steps.find((step) => step.seq === 9)?.stepCode, "S10");
    assert.equal(detail.stepGroups.find((group) => group.code === "S8")?.status, "passed");
    // 目标终点来自该次运行 plan.json 的真实任务声明，不是固定写死的「详情页（S10）」
    assert.equal(detail.targetName, "Yodobashi search to product detail (WH-1000XM5)");
  } finally {
    sources.sqlite.close();
  }
});

test("S6 两次提交：坐标、控件框、前后图与验证关系可区分", () => {
  const config = createConfig();
  const sources = createSources(config);
  try {
    const run = sources.sqlite.getRun("3");
    assert.ok(run);
    const detail = buildRunDetail(sources.sqlite, run, config);
    const seq14 = detail.steps.find((step) => step.seq === 14);
    const seq16 = detail.steps.find((step) => step.seq === 16);
    assert.ok(seq14);
    assert.ok(seq16);

    assert.deepEqual([seq14.replay.points.instruction.x, seq14.replay.points.instruction.y], [2769, 628]);
    assert.deepEqual([seq16.replay.points.instruction.x, seq16.replay.points.instruction.y], [2749, 675]);
    assert.equal(seq14.replay.points.instruction.source, "raw.param.locate.center");
    assert.equal(seq16.replay.points.instruction.source, "raw.param.locate.center");
    assert.deepEqual([seq14.replay.points.plan.x, seq14.replay.points.plan.y], [2769, 628]);
    assert.equal(seq14.replay.points.plan.source, "seq 13 output.element.center");
    assert.deepEqual([seq16.replay.points.plan.x, seq16.replay.points.plan.y], [2749, 675]);
    assert.equal(seq14.replay.points.device.present, false);
    assert.equal(seq16.replay.points.device.present, false);

    assert.deepEqual(seq14.replay.control.rect, { left: 2710, top: 592, width: 117, height: 73, source: "raw.param.locate.rect" });
    assert.deepEqual(seq16.replay.control.rect, { left: 2698, top: 643, width: 103, height: 65, source: "raw.param.locate.rect" });
    assert.deepEqual(seq14.replay.control.screen, { width: 3200, height: 2136 });
    assert.ok(seq14.replay.control.normalized);
    assert.ok(Math.abs(seq14.replay.control.normalized.x - 0.8653125) < 1e-6);
    assert.equal(seq14.replay.control.contentArea, null);
    assert.equal(seq14.replay.control.role, null);

    assert.equal(seq14.replay.before!.kind, "direct");
    assert.equal(seq14.replay.before!.imageId, "73b2342e46bb938f3561b59587c4f01ca683bf34a0af0c192f417603ef018a57");
    assert.equal(seq14.replay.after!.kind, "direct");
    assert.equal(seq14.replay.after!.imageId, "5bda5a669960e1b953b002254b12c2f15061e2d85b016a934291c5ebb88ab749");
    assert.equal(seq14.replay.after!.capturedAt, 1797491968519);
    assert.equal(seq14.replay.before!.url?.startsWith("/api/images/"), true);

    assert.equal(seq16.replay.before!.imageId, "af777222d791bac7b112794f9bf9e5c63f29e5b6bc6229650ac91496fb2aa222");
    assert.equal(seq16.replay.after!.imageId, "d0cc57189f3b39750f689d10ca7cf8e45f6a39fcf06500ba8be046daf9c93267");
    assert.equal(seq16.replay.after!.capturedAt, 1797491976395);

    assert.equal(seq14.replay.dbConflict.hasConflict, true);
    assert.equal(seq16.replay.dbConflict.hasConflict, true);
    assert.ok(seq14.replay.warnings.some((warning) => warning.includes("旧库截图字段与原始记录不一致")));
    assert.ok(seq14.replay.warnings.some((warning) => warning.includes("旧库结构化坐标为 0")));

    assert.equal(seq14.status, "pending");
    assert.equal(seq14.replay.verification.assertionSeq, 6);
    assert.equal(seq14.replay.verification.assertionRelation, "indirect");
    assert.equal(seq14.replay.verification.assertionPassed, true);
    assert.equal(seq16.status, "passed");
    assert.equal(seq16.replay.verification.assertionSeq, 6);
    assert.equal(seq16.replay.verification.assertionRelation, "direct");
    assert.equal(seq16.replay.verification.assertionPassed, true);
  } finally {
    sources.sqlite.close();
  }
});

test("同站历史运行只作参考：运行 #2 的 S6 尝试与运行 #1/#4 的空结果", () => {
  const config = createConfig();
  const sources = createSources(config);
  try {
    const run = sources.sqlite.getRun("3");
    assert.ok(run);
    const detail = buildRunDetail(sources.sqlite, run, config);
    const history = new Map(detail.history.map((item) => [item.chainId, item]));
    assert.deepEqual(history.get("2")?.s6Attempts, [7, 10]);
    assert.deepEqual(history.get("1")?.s6Attempts, []);
    assert.deepEqual(history.get("4")?.s6Attempts, []);
  } finally {
    sources.sqlite.close();
  }
});

/** 用隔离样本验证页面证据和首选方法各自展示。无入参，无返回值。 */
test("矩阵：主页验证通过但缺少有效任务统计时仍为探索中", () => {
  const matrix = buildMatrix(new DemoSource(), createConfig());
  const homeOnly = matrix.rows.find((row) => row.site === "demo-home-only.test");
  assert.ok(homeOnly);
  assert.equal(homeOnly.pages.home.status, "verified");
  assert.equal(homeOnly.methodType, "gui");
  assert.equal(homeOnly.successCount, 1);
  assert.equal(homeOnly.validCount, null);
  assert.equal(homeOnly.preferredMethod, "探索中", "评分口径未接入前首选固定探索中");
  assert.equal(homeOnly.historicalFastestMethod, "GUI", "唯一成功方案 GUI 只能作为历史最快单列");
  const reserve = matrix.rows.find((row) => row.site === "demo-reserve.test");
  assert.equal(reserve?.preferredMethod, "探索中", "无运行记录不硬推方案");
  assert.equal(reserve?.historicalFastestMethod, "暂无", "无成功样本时历史最快为暂无");
});

/** 固定样本：确切数值只在写死的数据上断言，活库会变所以不在这里写数字。 */
test("固定样本：页面格独立推导、首页通过不让整行变绿、统计口径可复算", () => {
  const matrix = buildMatrix(new FixedSource(), createConfig());
  assert.equal(matrix.rows.length, 14, "固定样本必须恰好 14 个站点");
  const row = matrix.rows.find((item) => item.site === "fixed-a.test");
  assert.ok(row);
  assert.equal(row.pages.home.status, "verified");
  assert.equal(row.pages.list.status, "verified");
  assert.equal(row.pages.detail.status, "verified");
  assert.equal(row.furthestVerifiedStep, "S10");
  assert.equal(row.successCount, 3);
  assert.equal(row.validCount, null);
  assert.equal(row.tokenPerSuccess, 1200, "Token 口径 = 成功运行 Token 合计 ÷ 成功数");
  assert.equal(row.p75Ms, 9000, "P75 对 [6000,6000,12000] 线性插值应为 9000");
  assert.equal(row.recentIssueChainId, "3");
  assert.ok(row.recentIssue?.includes("运行 #3"));
  // 首选固定「探索中」（评分与有效任务口径未接入）；历史最快单列耗时 P75 最短方案（固定样本只有 GUI 成功）
  assert.equal(row.preferredMethod, "探索中");
  assert.ok(row.preferredMethodBasis.includes("有效独立任务"));
  assert.equal(row.historicalFastestMethod, "GUI");
  assert.ok(row.historicalFastestBasis.includes("P75"));
  assert.equal(row.attemptedMethods.join(","), "gui");
  assert.equal(row.methodStats.length, 1);
  assert.equal(row.methodStats[0]?.methodType, "gui");
  assert.equal(row.methodStats[0]?.p75Ms, 9000);
  assert.equal(row.methodStats[0]?.tokenPerSuccess, 1200);
  // 未探索站点：三格全空、最远未验证
  const empty = matrix.rows.find((item) => item.site === "fixed-empty-1.test");
  assert.ok(empty);
  assert.equal(empty.pages.home.status, "unexplored");
  assert.equal(empty.furthestVerifiedStep, null);
  assert.equal(empty.successCount, 0);

  // demo：只有首页通过，列表/详情仍未探索，最远只能到 S1
  const demoMatrix = buildMatrix(new DemoSource(), createConfig());
  const homeOnly = demoMatrix.rows.find((item) => item.site === "demo-home-only.test");
  assert.ok(homeOnly);
  assert.equal(homeOnly.pages.home.status, "verified");
  assert.equal(homeOnly.pages.list.status, "unexplored");
  assert.equal(homeOnly.pages.detail.status, "unexplored");
  assert.equal(homeOnly.furthestVerifiedStep, "S1");
  assert.equal(demoMatrix.rows.find((item) => item.site === "demo-reserve.test")?.pages.home.status, "unexplored");
});

/** 固定样本：历史有通过但最近一次断言未通过 → 待复验，不退化成已验证也不清空历史。 */
test("固定样本：列表页最近一次断言失败但有历史通过 → 待复验", () => {
  const site = "fixed-recheck.test";
  const success = fixedRun(site, {
    chainId: 10,
    runId: "fixed-recheck-ok",
    createdAt: "2026-12-01T10:00:00+08:00",
    status: "success",
    // 故意不放详情断言：只验证列表页自己的状态推导
    steps: [ASSERT_HOME, assertList(4, true)],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const failed = fixedRun(site, {
    chainId: 11,
    runId: "fixed-recheck-fail",
    createdAt: "2026-12-05T10:00:00+08:00",
    status: "failed",
    failureSource: "list assertion failed",
    steps: [ASSERT_HOME, assertList(4, false)],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const base = new FixedSource();
  const extraSite: SiteInfo = { ...base.listSiteInfos()[0]!, site, name: "固定样本·待复验", domains: [site], entry: `https://${site}/`, runCount: 2 };
  /** 在固定样本上追加一个站点和两条运行；其余方法原样委托。 */
  const merged: LearningSource = {
    kind: base.kind,
    isDemo: base.isDemo,
    listSiteInfos: () => [...base.listSiteInfos(), extraSite],
    getSiteInfo: (key) => (key === site ? extraSite : base.getSiteInfo(key)),
    listRuns: () => [...base.listRuns(), success.run, failed.run],
    getRun: (key) => (key === "10" ? success.run : key === "11" ? failed.run : base.getRun(key)),
    listSteps: (chainId) => (chainId === "10" ? success.steps : chainId === "11" ? failed.steps : base.listSteps(chainId)),
    listMethodologies: () => base.listMethodologies(),
    getRawRun: (runId) => base.getRawRun(runId),
    getStepOverrides: () => base.getStepOverrides(),
    getSiteConfig: () => base.getSiteConfig(),
    getWarnings: () => base.getWarnings(),
    close: () => base.close(),
  };
  const matrix = buildMatrix(merged, createConfig());
  const row = matrix.rows.find((item) => item.site === site);
  assert.ok(row);
  assert.equal(row.pages.list.status, "needs_recheck");
  assert.equal(row.pages.list.successCount, 1);
  assert.equal(row.pages.list.failureCount, 1);
  assert.equal(row.pages.list.observedChainId, "11", "单元格应指向最近一次观察该页的运行");
  assert.ok(row.pages.list.note.includes("历史有通过记录"));
  assert.equal(row.furthestVerifiedStep, "S1", "列表待复验时最远已验证只能停在首页");
});

/** 固定样本：默认选中运行 = 有步骤 > 成功 > 最新；筛选在固定数据上结果确定。 */
test("固定样本：筛选与默认运行选择规则", () => {
  const source = new FixedSource();
  const config = createConfig();
  const filtered = buildMatrix(source, config, { site: "fixed-a.test", methodType: "gui" });
  assert.equal(filtered.rows.length, 1);
  assert.equal(filtered.rows[0]?.site, "fixed-a.test");
  const byName = buildMatrix(source, config, { site: "未探索 3" });
  assert.equal(byName.rows.length, 1);
  assert.equal(byName.rows[0]?.site, "fixed-empty-3.test");
  const reservation = buildMatrix(source, config, { category: "reservation" });
  assert.equal(reservation.rows.length, 0, "固定样本全是购物站点");
  const unexplored = buildMatrix(source, config, { pageStatus: "unexplored" });
  assert.equal(unexplored.rows.length, 13);

  const detail = buildSiteDetail(source, config, "fixed-a.test");
  assert.ok(detail);
  assert.equal(detail.runs.length, 4);
  assert.deepEqual(
    detail.runs.map((run) => run.chainId),
    ["4", "3", "2", "1"],
    "运行列表按创建时间倒序",
  );
  assert.equal(detail.selectedChainId, "4", "都有步骤、都成功时选最新成功运行 #4，而不是最早成功的 #1");

  const demo = buildMatrix(new DemoSource(), config, { site: "demo-home-only.test" });
  assert.equal(demo.rows.length, 1);
  assert.equal(demo.rows[0]?.site, "demo-home-only.test");
});

/** 活库只读一致性检查：不写死站点数、状态或统计值，只验证推导之间互相对得上。 */
test("活库只读：矩阵各行推导自洽、详情默认运行符合选择规则", () => {
  const config = createConfig();
  const sources = createSources(config);
  try {
    const matrix = buildMatrix(sources.sqlite, config);
    assert.ok(matrix.rows.length > 0, "活库矩阵不应为空");
    for (const row of matrix.rows) {
      const pages = row.pages;
      // 最远已验证步骤与三格状态一致
      const expectedFurthest =
        pages.detail.status === "verified" ? "S10" : pages.list.status === "verified" ? "S7" : pages.home.status === "verified" ? "S1" : null;
      assert.equal(row.furthestVerifiedStep, expectedFurthest, `${row.site}: 最远已验证步骤与页面格状态不一致`);
      // 页面格里的计数与证据指向同一来源
      for (const page of ["home", "list", "detail"] as const) {
        const cell = pages[page];
        if (cell.observedChainId !== null) {
          assert.ok(cell.latestEvidence.includes(`运行 #${cell.observedChainId}`), `${row.site}/${page}: 证据文本应指向观察到的运行`);
        }
        if (cell.status === "verified") assert.ok(cell.successCount > 0, `${row.site}/${page}: 已验证必须有通过记录`);
      }
      // Token 口径可复算：每成功 Token × 成功数 = 成功运行 Token 合计
      if (row.tokenPerSuccess !== null && row.successCount > 0) {
        const total = sources.sqlite
          .listRuns()
          .filter((run) => run.site === row.site && run.status === "success")
          .reduce((sum, run) => sum + run.tokenIn + run.tokenOut, 0);
        assert.ok(Math.abs(row.tokenPerSuccess * row.successCount - total) < 1e-6, `${row.site}: Token 口径不可复算`);
      }
      // 最近问题必须指向一条真实失败运行
      if (row.recentIssueChainId !== null) {
        const failed = sources.sqlite.getRun(String(row.recentIssueChainId));
        assert.ok(failed, `${row.site}: 最近问题指向的运行不存在`);
        assert.equal(failed.status, "failed", `${row.site}: 最近问题指向的运行不是失败运行`);
        assert.ok(row.recentIssue?.includes(`运行 #${row.recentIssueChainId}`));
      }
      assert.equal(row.validCount, null, "旧库缺去重依据，有效任务数必须保持未采集");
      // 尝试方法集合 = 本站所有运行出现过的已知方法类型（按 API→DOM→GUI 顺序），含只有失败记录的运行
      const siteRuns = sources.sqlite.listRuns().filter((run) => run.site === row.site);
      const expectedAttempted = ["api", "dom", "gui"].filter((type) => siteRuns.some((run) => normalizeMethodType(run.strategyType) === type));
      assert.deepEqual(row.attemptedMethods, expectedAttempted, `${row.site}: 尝试方法集合应与运行记录一致`);
      // 首选固定「探索中」（评分口径未接入）；历史最快单列成功耗时 P75 最短的方案，仅作参考
      assert.equal(row.preferredMethod, "探索中", `${row.site}: 评分口径未接入前首选必须是探索中`);
      const timedStats = row.methodStats.filter((stat) => stat.p75Ms !== null);
      if (timedStats.length > 0) {
        assert.equal(row.historicalFastestMethod, timedStats[0]?.label, `${row.site}: 历史最快应为耗时最短的方案`);
        assert.ok(row.historicalFastestBasis.includes("P75"), `${row.site}: 历史最快应说明耗时依据`);
      } else {
        assert.equal(row.historicalFastestMethod, "暂无", `${row.site}: 无成功耗时样本时历史最快应为暂无`);
      }
    }

    // 规则检查：任何站点，若最近一次该页断言失败且历史有通过 → 必须是待复验，不能是已验证
    for (const row of matrix.rows) {
      for (const page of ["home", "list", "detail"] as const) {
        const cell = row.pages[page];
        if (cell.successCount > 0 && cell.failureCount > 0 && cell.latestEvidence.includes("断言未通过")) {
          assert.equal(cell.status, "needs_recheck", `${row.site}/${page}: 历史有通过但最近一次未通过，必须是待复验`);
        }
        if (cell.status === "needs_recheck") {
          assert.ok(cell.successCount > 0 && cell.failureCount > 0, `${row.site}/${page}: 待复验必须同时有通过和失败记录`);
        }
      }
    }

    // 筛选：按站点筛后只剩该站；按分类筛后每行都属于该分类
    const probe = matrix.rows.find((row) => row.lastRunAt !== null) ?? matrix.rows[0];
    assert.ok(probe);
    const filtered = buildMatrix(sources.sqlite, config, { site: probe.site });
    assert.equal(filtered.rows.length, 1);
    assert.equal(filtered.rows[0]?.site, probe.site);
    const reservation = buildMatrix(sources.sqlite, config, { category: "reservation" });
    assert.equal(reservation.rows.every((row) => row.categoryGroup === "reservation"), true);

    // 详情默认运行：必须在列表里；活库会被采集任务持续写入，可能随时出现「更新但无步骤」的失败运行
    // （如 YAML 解析失败），所以这里按「是否存在可回放候选」分两种口径，不要求活库里不存在空运行。
    const detail = buildSiteDetail(sources.sqlite, config, probe.site);
    assert.ok(detail);
    assert.ok(detail.selectedChainId !== null, `${probe.site}: 有运行的站点必须有默认运行`);
    const selected = detail.runs.find((run) => run.chainId === detail.selectedChainId);
    assert.ok(selected, "默认运行必须在运行列表里");
    const playable = detail.runs.filter((run) => run.stepsCount > 0);
    if (playable.length > 0) {
      assert.ok(selected.stepsCount > 0, "有可回放候选时，默认运行必须有步骤可回放");
      assert.ok(playable.some((run) => run.chainId === selected.chainId), "有可回放候选时，选中的运行必须是其中之一");
    } else {
      assert.ok(detail.notes.some((note) => note.includes("没有步骤记录")), "全站零步骤时，详情必须说明所选运行没有步骤记录");
    }
    assert.ok(detail.runs.length > 0);
    assert.equal(detail.site.site, probe.site);
  } finally {
    sources.sqlite.close();
  }
});

test("图片令牌：只允许白名单目录，拒绝路径穿越与符号链接逃逸", () => {
  const config = createConfig();
  const rawRef = {
    kind: "raw" as const,
    runId: "20261217151825-0fb3fd5e",
    file: "73b2342e46bb938f3561b59587c4f01ca683bf34a0af0c192f417603ef018a57.jpeg",
  };
  const token = encodeImageRef(rawRef);
  const decoded = decodeImageRef(token);
  assert.deepEqual(decoded, rawRef);
  const resolved = resolveImageFile(config, token);
  assert.ok(resolved);
  assert.equal(resolved.mime, "image/jpeg");
  assert.equal(existsSync(resolved.path), true);

  const traversalToken = encodeImageRef({ kind: "raw", runId: "..", file: "x.jpeg" });
  assert.equal(decodeImageRef(traversalToken), null);
  const badFileToken = encodeImageRef({ kind: "raw", runId: "20261217151825-0fb3fd5e", file: "../../server.mts" });
  assert.equal(decodeImageRef(badFileToken), null);
  const badSiteToken = encodeImageRef({ kind: "evidence", site: "..", file: "x.jpeg" });
  assert.equal(decodeImageRef(badSiteToken), null);
  assert.equal(resolveImageFile(config, "not-a-valid-token"), null);
  assert.equal(resolveImageFile(config, traversalToken), null);
});

test("原始记录缺失与循环保护：有明确状态，不无限查找", () => {
  const config = createConfig();
  const missing = loadRawRun(config, "does-not-exist");
  assert.equal(missing.available, false);
  assert.ok(missing.error?.includes("原始记录目录不存在"));
  assert.equal(missing.targetName, null, "原始记录缺失时目标声明也为空");
  assert.equal(isCycleHop(14, 14, new Set([14])), true);
  assert.equal(isCycleHop(14, 15, new Set([14])), false);
  assert.equal(isCycleHop(14, 13, new Set([14, 13])), true);
  assert.equal(isCycleHop(14, 13, new Set([14, 15])), false);
});

/** 固定样本：矩阵单元格必须把「同一条证据」的运行号、业务步骤、序号一起给出，供链接直接定位。
 * 场景 A：S1 有两条断言（seq 21 过、seq 22 过），单元格应指向最近那条 22，而不是组内第一条 21。
 * 场景 B：只有 S8 动作到达列表页、没有 S7 断言 → 单元格是「仅观察」，步骤必须是 S8，不伪造 S7。 */
test("固定样本：单元格结构化定位（observedSeq / observedStep）与证据同源", () => {
  const site = "fixed-locate.test";
  const run = fixedRun(site, {
    chainId: 30,
    runId: "fixed-locate-30",
    createdAt: "2026-12-06T10:00:00+08:00",
    status: "success",
    steps: [
      { seq: 21, actionType: "assert", instruction: "The homepage has loaded and is visible.", passed: true },
      { seq: 22, actionType: "assert", instruction: "The homepage has loaded and is visible.", passed: true },
      // 只有 S8「选择目标商品」的计划动作、没有 S7 列表断言；按 steps.mts 规则 plan+商品 → S8（注意 tap+商品是 S9）
      { seq: 40, actionType: "plan", instruction: "Choose the first product as the target from the product list.", passed: null },
    ],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const base = new FixedSource();
  const extraSite: SiteInfo = { ...base.listSiteInfos()[0]!, site, name: "固定样本·定位", domains: [site], entry: `https://${site}/`, runCount: 1 };
  const source: LearningSource = {
    kind: base.kind,
    isDemo: base.isDemo,
    listSiteInfos: () => [...base.listSiteInfos(), extraSite],
    getSiteInfo: (key) => (key === site ? extraSite : base.getSiteInfo(key)),
    listRuns: () => [...base.listRuns(), run.run],
    getRun: (key) => (key === "30" ? run.run : base.getRun(key)),
    listSteps: (chainId) => (chainId === "30" ? run.steps : base.listSteps(chainId)),
    listMethodologies: () => base.listMethodologies(),
    getRawRun: (runId) => base.getRawRun(runId),
    getStepOverrides: () => base.getStepOverrides(),
    getSiteConfig: () => base.getSiteConfig(),
    getWarnings: () => base.getWarnings(),
    close: () => base.close(),
  };
  const matrix = buildMatrix(source, createConfig());
  const row = matrix.rows.find((item) => item.site === site);
  assert.ok(row, "固定样本站点应进入矩阵");

  // 场景 A：主页格指向 seq 22（最近一条通过），不是组内第一条 21
  assert.equal(row.pages.home.observedChainId, "30");
  assert.equal(row.pages.home.observedSeq, 22, "单元格序号应是最近一条通过的证据，而非组内第一条");
  assert.equal(row.pages.home.observedStep, "S1");

  // 场景 B：列表格仅观察，步骤是实际到达列表页的 S8，不伪造 S7
  assert.equal(row.pages.list.status, "observed");
  assert.equal(row.pages.list.observedChainId, "30");
  assert.equal(row.pages.list.observedStep, "S8", "仅观察时步骤应是实际观察记录所在的业务步骤，不得伪造 S7 断言");
  assert.equal(row.pages.list.observedSeq, 40, "仅观察也要给出可定位的观察记录序号");
  assert.ok(row.pages.list.latestEvidence.includes("仅观察"));

  // 场景 C（乐天 #60 的真实形态）：同一运行里 S7 有两条断言 seq 2 与 seq 37，单元格必须指向最近那条 37。
  // 这个精确值放在固定样本里断言；活库只核对「选中的证据属于当次运行」，不写死活库的 seq。
  const siteC = "fixed-locate-list.test";
  const runC = fixedRun(siteC, {
    chainId: 60,
    runId: "fixed-locate-60",
    createdAt: "2026-12-06T11:00:00+08:00",
    status: "success",
    steps: [assertList(2, true), { seq: 8, actionType: "plan", instruction: "Choose the first product as the target from the product list.", passed: null }, assertList(37, true)],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const sourceC: LearningSource = {
    ...source,
    listSiteInfos: () => [...source.listSiteInfos(), { ...extraSite, site: siteC, name: "固定样本·列表两条断言", domains: [siteC], entry: `https://${siteC}/`, runCount: 1 }],
    getSiteInfo: (key) => (key === siteC ? { ...extraSite, site: siteC } : source.getSiteInfo(key)),
    listRuns: () => [...source.listRuns(), runC.run],
    getRun: (key) => (key === "60" ? runC.run : source.getRun(key)),
    listSteps: (chainId) => (chainId === "60" ? runC.steps : source.listSteps(chainId)),
  };
  const rowC = buildMatrix(sourceC, createConfig()).rows.find((item) => item.site === siteC);
  assert.ok(rowC, "场景 C 站点应进入矩阵");
  assert.equal(rowC.pages.list.observedChainId, "60");
  assert.equal(rowC.pages.list.observedStep, "S7");
  assert.equal(rowC.pages.list.observedSeq, 37, "两条 S7 断言（seq 2 / 37）应指向最近一条 37，而不是第一条 2");
  assert.equal(rowC.pages.list.status, "verified");
  // 场景 C 里那条 S8 计划动作不是列表格的证据来源（有断言时以断言为准），不应把定位改成 S8
  assert.notEqual(rowC.pages.list.observedStep, "S8");

  // 未探索：三个字段都为空
  assert.equal(row.pages.detail.observedChainId, null);
  assert.equal(row.pages.detail.observedStep, null);
  assert.equal(row.pages.detail.observedSeq, null);
});

/** 固定样本：页面格的方法标签必须跟随该格证据所属运行的技术，不能用站点最近一次运行的技术覆盖整行。
 * 样本复现活库形态「先有 GUI 页面断言，后有 API 运行」（乐天 / Hot Pepper Beauty / Tabelog / 星巴克主站都是这样）：
 *  - #70 GUI：主页 S1 通过、列表 S7 通过、详情 S10 通过 → 三格证据都来自 #70，三格方法都是 GUI。
 *  - #71 API：没有页面证据（只做接口取数） → 不能改写三格的方法。
 *  - #72 API（最近一次）：同上，站点级 methodType 变成 API，但页面格仍显示 GUI。 */
test("固定样本：页面格方法归属跟随证据运行，不被站点最近一次运行覆盖", () => {
  const site = "fixed-method.test";
  const guiRun = fixedRun(site, {
    chainId: 70,
    runId: "fixed-method-70",
    createdAt: "2026-12-09T10:00:00+08:00",
    status: "success",
    steps: [ASSERT_HOME, assertList(4, true), ASSERT_DETAIL],
    tokenIn: 1000,
    tokenOut: 200,
    durationMs: 6000,
  });
  const apiRunA = fixedRun(site, {
    chainId: 71,
    runId: "fixed-method-71",
    createdAt: "2026-12-09T11:00:00+08:00",
    status: "success",
    steps: [{ seq: 3, actionType: "sleep", instruction: "Sleep", passed: null }],
    tokenIn: 0,
    tokenOut: 0,
    durationMs: 800,
  });
  const apiRunB = fixedRun(site, {
    chainId: 72,
    runId: "fixed-method-72",
    createdAt: "2026-12-09T12:00:00+08:00",
    status: "failed",
    failureSource: "api: request timeout",
    steps: [{ seq: 2, actionType: "sleep", instruction: "Sleep", passed: null }],
    tokenIn: 0,
    tokenOut: 0,
    durationMs: 1500,
  });
  for (const item of [apiRunA, apiRunB]) item.run.strategyType = "api";
  const base = new FixedSource();
  const extraSite: SiteInfo = { ...base.listSiteInfos()[0]!, site, name: "固定样本·方法归属", domains: [site], entry: `https://${site}/`, runCount: 3 };
  const extraRuns = [guiRun, apiRunA, apiRunB];
  const source: LearningSource = {
    kind: base.kind,
    isDemo: base.isDemo,
    listSiteInfos: () => [...base.listSiteInfos(), extraSite],
    getSiteInfo: (key) => (key === site ? extraSite : base.getSiteInfo(key)),
    listRuns: () => [...base.listRuns(), ...extraRuns.map((item) => item.run)],
    getRun: (key) => extraRuns.find((item) => String(item.run.chainId) === key)?.run ?? base.getRun(key),
    listSteps: (chainId) => extraRuns.find((item) => String(item.run.chainId) === chainId)?.steps ?? base.listSteps(chainId),
    listMethodologies: () => base.listMethodologies(),
    getRawRun: (runId) => base.getRawRun(runId),
    getStepOverrides: () => base.getStepOverrides(),
    getSiteConfig: () => base.getSiteConfig(),
    getWarnings: () => base.getWarnings(),
    close: () => base.close(),
  };
  const row = buildMatrix(source, createConfig()).rows.find((item) => item.site === site);
  assert.ok(row, "固定样本站点应进入矩阵");
  // 站点级：最近一次运行是 API → 站点概况显示 API（这一层保持原口径，用于站点筛选）
  assert.equal(row.methodType, "api");
  assert.equal(row.methodLabel, "API");
  // 页面格：证据都来自 #70（GUI），三格方法都必须是 GUI，不能被 #71/#72 的 API 覆盖
  for (const page of ["home", "list", "detail"] as const) {
    assert.equal(row.pages[page].observedChainId, "70", `${page}: 证据应来自 #70`);
    assert.equal(row.pages[page].methodType, "gui", `${page}: 页面格方法应是证据运行 #70 的 GUI，而不是站点最近一次运行`);
    assert.equal(row.pages[page].methodLabel, "GUI");
  }
  // 仅观察分支：列表页只有 S8 动作到达（#73 GUI），之后来一条 API 运行 #74 → 列表格仍是 GUI
  const siteObs = "fixed-method-obs.test";
  const obsRun = fixedRun(siteObs, {
    chainId: 73,
    runId: "fixed-method-73",
    createdAt: "2026-12-09T10:00:00+08:00",
    status: "success",
    steps: [
      ASSERT_HOME,
      { seq: 40, actionType: "plan", instruction: "Choose the first product as the target from the product list.", passed: null },
    ],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const obsApiRun = fixedRun(siteObs, {
    chainId: 74,
    runId: "fixed-method-74",
    createdAt: "2026-12-09T11:00:00+08:00",
    status: "success",
    steps: [{ seq: 1, actionType: "sleep", instruction: "Sleep", passed: null }],
    tokenIn: 0,
    tokenOut: 0,
    durationMs: 700,
  });
  obsApiRun.run.strategyType = "api";
  const obsSite: SiteInfo = { ...extraSite, site: siteObs, name: "固定样本·方法归属（仅观察）", domains: [siteObs], entry: `https://${siteObs}/`, runCount: 2 };
  const sourceObs: LearningSource = {
    ...source,
    listSiteInfos: () => [...source.listSiteInfos(), obsSite],
    getSiteInfo: (key) => (key === siteObs ? obsSite : source.getSiteInfo(key)),
    listRuns: () => [...source.listRuns(), obsRun.run, obsApiRun.run],
    getRun: (key) => (key === "73" ? obsRun.run : key === "74" ? obsApiRun.run : source.getRun(key)),
    listSteps: (chainId) => (chainId === "73" ? obsRun.steps : chainId === "74" ? obsApiRun.steps : source.listSteps(chainId)),
  };
  const rowObs = buildMatrix(sourceObs, createConfig()).rows.find((item) => item.site === siteObs);
  assert.ok(rowObs, "仅观察样本站点应进入矩阵");
  assert.equal(rowObs.methodType, "api", "站点级方法跟随最近一次运行（API）");
  assert.equal(rowObs.pages.list.status, "observed");
  assert.equal(rowObs.pages.list.observedChainId, "73");
  assert.equal(rowObs.pages.list.observedStep, "S8");
  assert.equal(rowObs.pages.list.methodType, "gui", "仅观察格的方法也必须跟随证据运行 #73（GUI）");
  assert.equal(rowObs.pages.list.methodLabel, "GUI");
});

/** 固定样本：没有页面证据的格子不继承站点最近一次运行的技术，也不继承配置里的通道。
 *  - 有运行但该页无证据（API 运行 #71 没有页面断言）→ 「尚未采集」。
 *  - 站点配置为 API 通道但从未运行 → 三格都是「尚未采集」，站点级标签才写「API（配置，未运行）」。 */
test("固定样本：无页面证据的格子方法显示「尚未采集」，不继承站点方法或配置通道", () => {
  const site = "fixed-noevidence.test";
  const apiRun = fixedRun(site, {
    chainId: 75,
    runId: "fixed-noevidence-75",
    createdAt: "2026-12-09T10:00:00+08:00",
    status: "success",
    steps: [{ seq: 1, actionType: "sleep", instruction: "Sleep", passed: null }],
    tokenIn: 0,
    tokenOut: 0,
    durationMs: 500,
  });
  apiRun.run.strategyType = "api";
  const base = new FixedSource();
  const siteWithRun: SiteInfo = { ...base.listSiteInfos()[0]!, site, name: "固定样本·无页面证据", domains: [site], entry: `https://${site}/`, runCount: 1 };
  const configuredApiSite: SiteInfo = {
    ...base.listSiteInfos()[0]!,
    site: "fixed-configured-api.test",
    name: "固定样本·配置API未运行",
    channel: "api",
    domains: ["fixed-configured-api.test"],
    entry: "https://fixed-configured-api.test/",
    runCount: 0,
  };
  const source: LearningSource = {
    kind: base.kind,
    isDemo: base.isDemo,
    listSiteInfos: () => [...base.listSiteInfos(), siteWithRun, configuredApiSite],
    getSiteInfo: (key) => (key === site ? siteWithRun : key === configuredApiSite.site ? configuredApiSite : base.getSiteInfo(key)),
    listRuns: () => [...base.listRuns(), apiRun.run],
    getRun: (key) => (key === "75" ? apiRun.run : base.getRun(key)),
    listSteps: (chainId) => (chainId === "75" ? apiRun.steps : base.listSteps(chainId)),
    listMethodologies: () => base.listMethodologies(),
    getRawRun: (runId) => base.getRawRun(runId),
    getStepOverrides: () => base.getStepOverrides(),
    getSiteConfig: () => base.getSiteConfig(),
    getWarnings: () => base.getWarnings(),
    close: () => base.close(),
  };
  const matrix = buildMatrix(source, createConfig());
  const row = matrix.rows.find((item) => item.site === site);
  assert.ok(row);
  for (const page of ["home", "list", "detail"] as const) {
    assert.equal(row.pages[page].status, "unexplored");
    assert.equal(row.pages[page].observedChainId, null);
    assert.equal(row.pages[page].methodType, "unknown", `${page}: 无页面证据不能继承站点方法 API`);
    assert.equal(row.pages[page].methodLabel, "尚未采集");
  }
  const configured = matrix.rows.find((item) => item.site === "fixed-configured-api.test");
  assert.ok(configured);
  assert.equal(configured.methodLabel, "API（配置，未运行）", "站点级标签说明的是站点配置，保留");
  for (const page of ["home", "list", "detail"] as const) {
    assert.equal(configured.pages[page].methodType, "unknown", `${page}: 配置为 API 不代表该页面用 API 验证过`);
    assert.equal(configured.pages[page].methodLabel, "尚未采集");
  }
});

/** 固定样本：默认运行选择的两种边界。
 * 样本 A：站点有「更新的零步骤失败运行」+「更早的有步骤成功运行」→ 必须选有步骤的那条（不被更新的空运行抢走）。
 * 样本 B：站点全部运行都是零步骤 → 仍要给出默认运行（最新那条），并在 notes 里说明没有步骤记录，不能报错也不能 null。 */
test("固定样本：默认运行选择——更新的空运行不抢位；全站零步骤仍给默认并说明", () => {
  const base = new FixedSource();
  const siteA = "fixed-default-mixed.test";
  const siteB = "fixed-default-empty.test";
  const makeSite = (site: string): SiteInfo => ({ ...base.listSiteInfos()[0]!, site, name: site, domains: [site], entry: `https://${site}/`, runCount: 2 });
  const newerEmpty = fixedRun(siteA, {
    chainId: 51,
    runId: "fixed-default-51",
    createdAt: "2026-12-08T10:00:00+08:00",
    status: "failed",
    failureSource: "collection: Failed to parse workflow document",
    steps: [],
    tokenIn: 0,
    tokenOut: 0,
    durationMs: 0,
  });
  const olderPlayable = fixedRun(siteA, {
    chainId: 50,
    runId: "fixed-default-50",
    createdAt: "2026-12-07T10:00:00+08:00",
    status: "success",
    steps: [ASSERT_HOME],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 3000,
  });
  const emptyB1 = fixedRun(siteB, { chainId: 61, runId: "fixed-default-61", createdAt: "2026-12-05T10:00:00+08:00", status: "failed", failureSource: "collection: no document", steps: [], tokenIn: 0, tokenOut: 0, durationMs: 0 });
  const emptyB2 = fixedRun(siteB, { chainId: 62, runId: "fixed-default-62", createdAt: "2026-12-06T10:00:00+08:00", status: "failed", failureSource: "collection: no document", steps: [], tokenIn: 0, tokenOut: 0, durationMs: 0 });
  const extraRuns = [newerEmpty, olderPlayable, emptyB1, emptyB2];
  const stepsByChain = new Map<string, StepRecord[]>(extraRuns.map((item) => [item.run.chainId, item.steps]));
  const source: LearningSource = {
    kind: base.kind,
    isDemo: base.isDemo,
    listSiteInfos: () => [...base.listSiteInfos(), makeSite(siteA), makeSite(siteB)],
    getSiteInfo: (key) => (key === siteA || key === siteB ? makeSite(key) : base.getSiteInfo(key)),
    listRuns: () => [...base.listRuns(), ...extraRuns.map((item) => item.run)],
    getRun: (key) => extraRuns.find((item) => String(item.run.chainId) === key)?.run ?? base.getRun(key),
    listSteps: (chainId) => stepsByChain.get(chainId) ?? base.listSteps(chainId),
    listMethodologies: () => base.listMethodologies(),
    getRawRun: (runId) => base.getRawRun(runId),
    getStepOverrides: () => base.getStepOverrides(),
    getSiteConfig: () => base.getSiteConfig(),
    getWarnings: () => base.getWarnings(),
    close: () => base.close(),
  };
  const config = createConfig();

  // 样本 A：更新的 #51 没步骤，必须选更早但有步骤的 #50
  const detailA = buildSiteDetail(source, config, siteA);
  assert.ok(detailA);
  assert.equal(detailA.selectedChainId, "50", "更新的零步骤运行不能抢走默认位，应选有步骤的 #50");
  assert.equal(detailA.runs.find((run) => run.chainId === "51")?.stepsCount, 0);
  assert.equal(detailA.runs.find((run) => run.chainId === "50")?.stepsCount, 1);
  assert.equal(detailA.notes.some((note) => note.includes("没有步骤记录")), false, "选中的运行有步骤时不应出现空运行提示");

  // 样本 B：全部零步骤，默认仍是最新那条 #62，notes 必须说明
  const detailB = buildSiteDetail(source, config, siteB);
  assert.ok(detailB);
  assert.equal(detailB.selectedChainId, "62", "全站零步骤时默认运行仍应是最新那条 #62，而不是 null");
  assert.equal(detailB.runs.every((run) => run.stepsCount === 0), true);
  assert.equal(detailB.notes.some((note) => note.includes("没有步骤记录")), true, "全站零步骤时必须说明所选运行没有步骤记录");
});

/** 固定样本：方案筛选按「实际尝试过该方法」的站点判定，不看站点最近一次运行的技术。
 * 站点 #90 DOM 失败（只有失败记录）、#91 GUI 成功 → 最近一次是 GUI，但尝试集合含 DOM；
 * 方法选项来自尝试集合（DOM 在列）；按 DOM 筛仍保留该站；按 API 筛不含该站。
 * 方法卡区分尝试站数与成功站数：DOM 尝试 1 站 / 成功 0 站。 */
test("固定样本：方法筛选按实际尝试过的方法，选项不缺 DOM，保留只有失败记录的站点", () => {
  const base = new FixedSource();
  const config = createConfig();
  const site = "fixed-attempt.test";
  const domFail = fixedRun(site, {
    chainId: 90,
    runId: "fixed-attempt-90",
    createdAt: "2026-12-09T09:00:00+08:00",
    status: "failed",
    failureSource: "dom timeout",
    steps: [{ seq: 1, actionType: "plan", instruction: "Read the top page DOM", passed: null }],
    tokenIn: 0,
    tokenOut: 0,
    durationMs: 2000,
  });
  domFail.run.strategyType = "dom";
  const guiOk = fixedRun(site, {
    chainId: 91,
    runId: "fixed-attempt-91",
    createdAt: "2026-12-09T10:00:00+08:00",
    status: "success",
    steps: [ASSERT_HOME],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const siteRow: SiteInfo = { ...base.listSiteInfos()[0]!, site, name: "固定样本·方法尝试", domains: [site], entry: `https://${site}/`, runCount: 2 };
  const extraRuns = [domFail, guiOk];
  const source: LearningSource = {
    kind: base.kind,
    isDemo: base.isDemo,
    listSiteInfos: () => [...base.listSiteInfos(), siteRow],
    getSiteInfo: (key) => (key === site ? siteRow : base.getSiteInfo(key)),
    listRuns: () => [...base.listRuns(), ...extraRuns.map((item) => item.run)],
    getRun: (key) => extraRuns.find((item) => String(item.run.chainId) === key)?.run ?? base.getRun(key),
    listSteps: (chainId) => extraRuns.find((item) => String(item.run.chainId) === chainId)?.steps ?? base.listSteps(chainId),
    listMethodologies: () => base.listMethodologies(),
    getRawRun: (runId) => base.getRawRun(runId),
    getStepOverrides: () => base.getStepOverrides(),
    getSiteConfig: () => base.getSiteConfig(),
    getWarnings: () => base.getWarnings(),
    close: () => base.close(),
  };
  const matrix = buildMatrix(source, config);
  const row = matrix.rows.find((item) => item.site === site);
  assert.ok(row);
  assert.equal(row.methodType, "gui", "站点级方法仍是最近一次运行的技术");
  assert.deepEqual(row.attemptedMethods, ["dom", "gui"], "尝试集合按 API→DOM→GUI 排序，含只有失败记录的 DOM");
  assert.deepEqual(
    matrix.options.methods.map((item) => item.value),
    ["dom", "gui", "unknown"],
    "方法选项来自尝试集合：DOM 必须在列；没有运行记录的站点归入「尚未采集」",
  );

  // 方法卡：DOM 有 1 次失败运行 → 尝试 1 站、成功 0 站；筛选能命中该站
  const domCard = matrix.methods.find((item) => item.methodType === "dom");
  assert.ok(domCard, "有失败的 DOM 运行也应出 DOM 方案卡");
  assert.equal(domCard.totalRuns, 1);
  assert.equal(domCard.successRuns, 0);
  assert.equal(domCard.attemptedSiteCount, 1);
  assert.equal(domCard.siteCount, 0);
  const domFiltered = buildMatrix(source, config, { methodType: "dom" });
  assert.equal(domFiltered.rows.some((item) => item.site === site), true, "按 DOM 筛选应保留只有失败 DOM 记录的站点");
  assert.equal(domFiltered.rows.every((item) => item.attemptedMethods.includes("dom")), true);
  // 按 GUI 筛选也命中（该站 GUI 成功）；按 API 筛选不应包含从未尝试 API 的该站
  assert.equal(buildMatrix(source, config, { methodType: "gui" }).rows.some((item) => item.site === site), true);
  assert.equal(buildMatrix(source, config, { methodType: "api" }).rows.some((item) => item.site === site), false);
  // 「尚未采集」筛选只命中尝试集合为空的站点（无运行记录）
  const unknownFiltered = buildMatrix(source, config, { methodType: "unknown" });
  assert.equal(unknownFiltered.rows.every((item) => item.attemptedMethods.length === 0), true);
  assert.equal(unknownFiltered.rows.some((item) => item.site === site), false);
});

/** 固定样本：默认运行 = 可回放（有步骤）> 成功 > 执行时间倒序 > 同刻编号倒序。 */
test("固定样本：默认运行按执行时间优先、同刻再比编号，不按编号大小", () => {
  const base = new FixedSource();
  const config = createConfig();
  const site = "fixed-default-time.test";
  const early = fixedRun(site, {
    chainId: 95,
    runId: "fixed-time-95",
    createdAt: "2026-12-08T10:00:00+08:00",
    status: "success",
    steps: [ASSERT_HOME],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const late = fixedRun(site, {
    chainId: 94,
    runId: "fixed-time-94",
    createdAt: "2026-12-09T10:00:00+08:00",
    status: "success",
    steps: [ASSERT_HOME],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const siteRow: SiteInfo = { ...base.listSiteInfos()[0]!, site, name: "固定样本·默认运行时间", domains: [site], entry: `https://${site}/`, runCount: 2 };
  const stepMap = new Map<string, StepRecord[]>([
    ["95", early.steps],
    ["94", late.steps],
  ]);
  const source: LearningSource = {
    kind: base.kind,
    isDemo: base.isDemo,
    listSiteInfos: () => [...base.listSiteInfos(), siteRow],
    getSiteInfo: (key) => (key === site ? siteRow : base.getSiteInfo(key)),
    listRuns: () => [...base.listRuns(), early.run, late.run],
    getRun: (key) => (key === "95" ? early.run : key === "94" ? late.run : base.getRun(key)),
    listSteps: (chainId) => stepMap.get(chainId) ?? base.listSteps(chainId),
    listMethodologies: () => base.listMethodologies(),
    getRawRun: (runId) => base.getRawRun(runId),
    getStepOverrides: () => base.getStepOverrides(),
    getSiteConfig: () => base.getSiteConfig(),
    getWarnings: () => base.getWarnings(),
    close: () => base.close(),
  };
  // 同为成功且有步骤：#94 编号更小但执行更晚 → 默认应选 #94（编号大小不再决定）
  const detail = buildSiteDetail(source, config, site);
  assert.ok(detail);
  assert.equal(detail.selectedChainId, "94", "执行时间更晚的 #94 应胜出，即使编号比 #95 小");

  // 同刻再比编号；更晚的失败运行（有步骤）不抢成功运行
  const siteTie = "fixed-default-tie.test";
  const tieLow = fixedRun(siteTie, {
    chainId: 96,
    runId: "fixed-time-96",
    createdAt: "2026-12-09T10:00:00+08:00",
    status: "success",
    steps: [ASSERT_HOME],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const failedLater = fixedRun(siteTie, {
    chainId: 97,
    runId: "fixed-time-97",
    createdAt: "2026-12-10T10:00:00+08:00",
    status: "failed",
    failureSource: "list assertion failed",
    steps: [ASSERT_HOME, assertList(4, false)],
    tokenIn: 100,
    tokenOut: 10,
    durationMs: 5000,
  });
  const tieSite: SiteInfo = { ...siteRow, site: siteTie, name: "固定样本·同刻比编号", domains: [siteTie], entry: `https://${siteTie}/` };
  const tieSteps = new Map<string, StepRecord[]>([
    ["96", tieLow.steps],
    ["97", failedLater.steps],
  ]);
  const sourceTie: LearningSource = {
    ...source,
    listSiteInfos: () => [...source.listSiteInfos(), tieSite],
    getSiteInfo: (key) => (key === siteTie ? tieSite : source.getSiteInfo(key)),
    listRuns: () => [...source.listRuns(), tieLow.run, failedLater.run],
    getRun: (key) => (key === "96" ? tieLow.run : key === "97" ? failedLater.run : source.getRun(key)),
    listSteps: (chainId) => tieSteps.get(chainId) ?? source.listSteps(chainId),
  };
  const detailTie = buildSiteDetail(sourceTie, config, siteTie);
  assert.ok(detailTie);
  assert.equal(detailTie.selectedChainId, "96", "同为成功且有步骤时按执行时间倒序；同刻比编号取较大 #96；失败运行不抢成功");
});

/** 固定目标终点：读取 plan.json 的真实任务声明（cases[].name），缺失为 null（界面显示「未知」）。 */
test("目标终点：取 plan.json 真实任务声明，缺失为 null", () => {
  const config = createConfig();
  const root = mkdtempSync(join(tmpdir(), "learn-target-"));
  try {
    const runId = "20260101000000-target01";
    const dir = join(root, runId);
    mkdirSync(join(dir, "records"), { recursive: true });
    writeFileSync(join(dir, "records", "t.json"), JSON.stringify({ executions: [] }), "utf8");
    writeFileSync(
      join(dir, "plan.json"),
      JSON.stringify({
        projects: [
          {
            documents: [
              { cases: [{ name: "首页冒烟" }, { name: "搜索到详情" }, { name: "首页冒烟" }] },
              { cases: [{ name: "追加目标" }] },
            ],
          },
        ],
      }),
      "utf8",
    );
    const withPlan = loadRawRun({ ...config, runsRoot: root }, runId);
    assert.equal(withPlan.targetName, "首页冒烟 / 搜索到详情 / 追加目标", "多文档用例名去重并按出现顺序合并");
    // 没有 plan.json 的运行（脚本探针）→ null
    const noPlan = loadRawRun({ ...config, runsRoot: root }, "20260101000000-noplan");
    assert.equal(noPlan.targetName, null);
    // 有 plan.json 但 records 目录缺失（零步骤运行 / 原始记录只留计划）→ 仍按声明展示目标，不因无记录丢目标
    const planOnlyId = "20260101000000-planonly";
    mkdirSync(join(root, planOnlyId), { recursive: true });
    writeFileSync(
      join(root, planOnlyId, "plan.json"),
      JSON.stringify({ projects: [{ documents: [{ cases: [{ name: "只有计划的运行" }] }] }] }),
      "utf8",
    );
    const planOnly = loadRawRun({ ...config, runsRoot: root }, planOnlyId);
    assert.equal(planOnly.targetName, "只有计划的运行");
    assert.equal(planOnly.available, false);
    // 有 plan.json、records 目录存在但无 JSON 文件 → 目标声明仍可用
    const emptyRecordsId = "20260101000000-emptyrec";
    mkdirSync(join(root, emptyRecordsId, "records"), { recursive: true });
    writeFileSync(
      join(root, emptyRecordsId, "plan.json"),
      JSON.stringify({ projects: [{ documents: [{ cases: [{ name: "空记录目录目标" }] }] }] }),
      "utf8",
    );
    const emptyRecords = loadRawRun({ ...config, runsRoot: root }, emptyRecordsId);
    assert.equal(emptyRecords.targetName, "空记录目录目标");
    // 非法运行编号不读文件（穿越保护）→ null
    const illegal = loadRawRun({ ...config, runsRoot: root }, "../plan");
    assert.equal(illegal.targetName, null);
    assert.ok(illegal.error?.includes("运行编号非法"));
    // 没有原始记录的固定样本 → targetName 为 null，界面按「未知」展示
    const fixed = new FixedSource();
    const built = buildRunDetail(fixed, fixed.listRuns()[0]!, config);
    assert.equal(built.targetName, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("步骤没有截图是正常情况：不生成缺失占位也不告警，有引用的仍按原规则处理", () => {
  const config = createConfig();
  const fixed = new FixedSource();
  const run = fixed.listRuns()[0]!;
  const detail = buildRunDetail(fixed, run, config);
  for (const step of detail.steps) {
    assert.equal(step.replay.before, null, `seq ${step.seq} 无任何前图引用时应为 null`);
    assert.equal(step.replay.after, null, `seq ${step.seq} 无任何后图引用时应为 null`);
    assert.equal(
      step.replay.warnings.some((warning) => /前图问题|后图问题/.test(warning)),
      false,
      `seq ${step.seq} 无截图不应产生前后图警告：${step.replay.warnings.join("；")}`,
    );
  }
});
