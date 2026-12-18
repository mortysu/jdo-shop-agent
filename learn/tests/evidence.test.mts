import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createConfig } from "../src/config.mts";
import { buildRunDetail, isCycleHop, loadRawRun } from "../src/domain/evidence.mts";
import { buildMatrix, buildSiteDetail } from "../src/domain/status.mts";
import { decodeImageRef, encodeImageRef, resolveImageFile } from "../src/http/image-guard.mts";
import { createSources } from "../src/http/app.mts";
import { DemoSource } from "../src/sources/demo-source.mts";

test("运行 #3：步骤映射、真实顺序与 S6 两次提交", () => {
  const config = createConfig();
  const sources = createSources(config);
  try {
    const run = sources.sqlite.getRun("3");
    assert.ok(run);
    assert.equal(run.runId, "20261217151825-0fb3fd5e");
    assert.equal(sources.sqlite.getRun(run.runId)?.chainId, 3);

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

    assert.equal(seq14.replay.before.kind, "direct");
    assert.equal(seq14.replay.before.imageId, "73b2342e46bb938f3561b59587c4f01ca683bf34a0af0c192f417603ef018a57");
    assert.equal(seq14.replay.after.kind, "direct");
    assert.equal(seq14.replay.after.imageId, "5bda5a669960e1b953b002254b12c2f15061e2d85b016a934291c5ebb88ab749");
    assert.equal(seq14.replay.after.capturedAt, 1797491968519);
    assert.equal(seq14.replay.before.url?.startsWith("/api/images/"), true);

    assert.equal(seq16.replay.before.imageId, "af777222d791bac7b112794f9bf9e5c63f29e5b6bc6229650ac91496fb2aa222");
    assert.equal(seq16.replay.after.imageId, "d0cc57189f3b39750f689d10ca7cf8e45f6a39fcf06500ba8be046daf9c93267");
    assert.equal(seq16.replay.after.capturedAt, 1797491976395);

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
    assert.deepEqual(history.get(2)?.s6Attempts, [7, 10]);
    assert.deepEqual(history.get(1)?.s6Attempts, []);
    assert.deepEqual(history.get(4)?.s6Attempts, []);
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
  assert.equal(homeOnly.preferredMethod, "探索中");
  assert.equal(matrix.rows.find((row) => row.site === "demo-reserve.test")?.preferredMethod, "探索中");
});

test("矩阵：页面格独立推导，首页通过不会让整行变绿", () => {
  const config = createConfig();
  const sources = createSources(config);
  try {
    const matrix = buildMatrix(sources.sqlite, config);
    const yodobashi = matrix.rows.find((row) => row.site === "www.yodobashi.com");
    assert.ok(yodobashi);
    assert.equal(yodobashi.pages.home.status, "verified");
    assert.equal(yodobashi.pages.list.status, "verified");
    assert.equal(yodobashi.pages.detail.status, "verified");
    assert.equal(yodobashi.furthestVerifiedStep, "S10");
    assert.equal(yodobashi.successCount, 2);
    assert.equal(yodobashi.validCount, null);
    assert.equal(yodobashi.tokenPerSuccess, 13183.5);
    assert.ok(yodobashi.p75Ms !== null && yodobashi.p75Ms > 0);
    assert.ok(yodobashi.recentIssue?.includes("运行 #4"));

    const demoMatrix = buildMatrix(sources.demo, config);
    const homeOnly = demoMatrix.rows.find((row) => row.site === "demo-home-only.test");
    assert.ok(homeOnly);
    assert.equal(homeOnly.pages.home.status, "verified");
    assert.equal(homeOnly.pages.list.status, "unexplored");
    assert.equal(homeOnly.pages.detail.status, "unexplored");
    assert.equal(homeOnly.furthestVerifiedStep, "S1");
    assert.equal(demoMatrix.rows.find((row) => row.site === "demo-reserve.test")?.pages.home.status, "unexplored");
  } finally {
    sources.sqlite.close();
  }
});

test("矩阵筛选与站点详情默认运行", () => {
  const config = createConfig();
  const sources = createSources(config);
  try {
    const all = buildMatrix(sources.sqlite, config);
    assert.equal(all.rows.length, 14);
    const filtered = buildMatrix(sources.sqlite, config, { site: "www.yodobashi.com", methodType: "gui" });
    assert.equal(filtered.rows.length, 1);
    assert.equal(filtered.rows[0]?.site, "www.yodobashi.com");
    const reservation = buildMatrix(sources.sqlite, config, { category: "reservation" });
    assert.ok(reservation.rows.length > 0);
    assert.equal(reservation.rows.every((row) => row.categoryGroup === "reservation"), true);
    const demo = buildMatrix(sources.demo, config, { site: "demo-home-only.test" });
    assert.equal(demo.rows.length, 1);
    assert.equal(demo.rows[0]?.site, "demo-home-only.test");

    const detail = buildSiteDetail(sources.sqlite, config, "www.yodobashi.com");
    assert.ok(detail);
    assert.equal(detail.selectedChainId, 3);
    assert.equal(detail.runs.some((run) => run.chainId === 3), true);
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
  assert.equal(isCycleHop(14, 14, new Set([14])), true);
  assert.equal(isCycleHop(14, 15, new Set([14])), false);
  assert.equal(isCycleHop(14, 13, new Set([14, 13])), true);
  assert.equal(isCycleHop(14, 13, new Set([14, 15])), false);
});
