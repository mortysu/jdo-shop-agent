import test from "node:test";
import assert from "node:assert/strict";
import {
  SCORING_RULE_VERSION,
  computeScore,
  evaluateEligibility,
  DEFAULT_SCORING_RULES,
  type CandidateMetrics,
  type ScoreParts,
  type ScoringRules,
} from "../src/domain/scoring/formula.mts";

const BASELINE: ScoringRules = DEFAULT_SCORING_RULES;

function assertClose(actual: number, expected: number, tolerance = 1e-9, message = ""): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message} 期望 ${expected}，实际 ${actual}`);
}

function requireScore(result: ReturnType<typeof computeScore>): { total: number; display: string; parts: ScoreParts & { latency: number; tokens: number } } {
  assert.ok(result.total !== null, `期望有总分，实际：${result.notes.join("；")}`);
  assert.ok(result.parts !== null, "期望有分项");
  const { latency, tokens } = result.parts;
  assert.ok(latency !== null && tokens !== null, "期望效率项齐全");
  assert.ok(result.display !== null, "有总分时 display 不应为空");
  return { total: result.total, display: result.display, parts: { ...result.parts, latency, tokens } };
}

test("公式：任务书三个算例的显示分与未舍入总分", () => {
  const a = requireScore(computeScore({ n: 20, s: 18, k: 5, lMs: 6000, tTokens: 3000 }, BASELINE));
  assert.equal(a.total.toFixed(2), "80.39");
  assertClose(a.total, 80.3926, 1e-3, "A 总分");
  assertClose(a.total, a.parts.successRate + a.parts.sampleSize + a.parts.streak + a.parts.latency + a.parts.tokens, 1e-9, "A 分项之和");
  assertClose(a.parts.successRate, 60 * (19 / 22), 1e-9, "A 成功率项");
  assertClose(a.parts.sampleSize, (10 * Math.log(19)) / Math.log(31), 1e-9, "A 样本量项");
  assertClose(a.parts.streak, 10, 1e-9, "A 连胜项");
  assertClose(a.parts.latency, 5, 1e-9, "A 耗时项");
  assertClose(a.parts.tokens, 5, 1e-9, "A 消耗项");

  const b = requireScore(computeScore({ n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000 }, BASELINE));
  assert.equal(b.total.toFixed(2), "76.87");
  assertClose(b.total, 76.8719, 1e-3, "B 总分");
  assertClose(b.total, b.parts.successRate + b.parts.sampleSize + b.parts.streak + b.parts.latency + b.parts.tokens, 1e-9, "B 分项之和");
  assertClose(b.parts.streak, 6, 1e-9, "B 连胜项 3/5");

  const b2 = requireScore(computeScore({ n: 12, s: 11, k: 5, lMs: 3000, tTokens: 1000 }, BASELINE));
  assert.equal(b2.total.toFixed(2), "82.83");
  assertClose(b2.total, 82.8315, 1e-3, "B 再成功两次总分");
  assert.ok(b2.total > b.total, "再成功两次后分数必须上升");
});

test("公式：零样本不打分，零成功时两个效率项为零", () => {
  const empty = computeScore({ n: 0, s: 0, k: 0, lMs: null, tTokens: null }, BASELINE);
  assert.equal(empty.total, null, "n=0 没有总分");
  assert.equal(empty.parts, null, "n=0 没有分项");
  assert.equal(empty.ruleVersion, SCORING_RULE_VERSION);

  const zero = requireScore(computeScore({ n: 5, s: 0, k: 0, lMs: null, tTokens: null }, BASELINE));
  assertClose(zero.parts.latency, 0, 1e-9, "s=0 耗时项应为 0");
  assertClose(zero.parts.tokens, 0, 1e-9, "s=0 消耗项应为 0");
  assertClose(zero.parts.successRate, 60 / 7, 1e-9, "s=0 成功率项");
  assertClose(zero.parts.sampleSize, 0, 1e-9, "s=0 样本量项");
  assertClose(zero.parts.streak, 0, 1e-9, "s=0 连胜项");
});

test("公式：未知消耗不能当零，缺失时效率项为 null 且不给总分", () => {
  const missingL = computeScore({ n: 8, s: 7, k: 2, lMs: null, tTokens: 3000 }, BASELINE);
  assert.equal(missingL.total, null, "L 缺失时不应给出总分");
  assert.ok(missingL.parts);
  assert.equal(missingL.parts.latency, null, "L 缺失时耗时项为 null");
  assertClose(missingL.parts.tokens ?? -1, 5, 1e-9, "T 已知时消耗项照常算");
  assert.ok(missingL.notes.some((note) => note.includes("耗时 P75 未知")));

  const missingT = computeScore({ n: 8, s: 7, k: 2, lMs: 6000, tTokens: null }, BASELINE);
  assert.equal(missingT.total, null, "T 缺失时不应给出总分");
  assert.ok(missingT.parts);
  assert.equal(missingT.parts.tokens, null);

  const missingBoth = computeScore({ n: 8, s: 7, k: 2, lMs: null, tTokens: null }, BASELINE);
  assert.equal(missingBoth.total, null);
});

test("公式：确认零消耗是真实值，按 T=0 算出满分消耗项", () => {
  const zeroCost = requireScore(computeScore({ n: 5, s: 5, k: 5, lMs: 0, tTokens: 0 }, BASELINE));
  assertClose(zeroCost.parts.tokens, 10, 1e-9, "T=0 消耗项满分");
  assertClose(zeroCost.parts.latency, 10, 1e-9, "L=0 耗时项满分");
});

test("公式：非法指标与非法基准值必须报错，不悄悄修正", () => {
  const valid: CandidateMetrics = { n: 10, s: 8, k: 3, lMs: 5000, tTokens: 2000 };
  assert.throws(() => computeScore({ ...valid, n: -1 }, BASELINE), /n/);
  assert.throws(() => computeScore({ ...valid, n: 1.5 }, BASELINE), /n/);
  assert.throws(() => computeScore({ ...valid, n: Number.NaN }, BASELINE), /n/);
  assert.throws(() => computeScore({ ...valid, s: 11 }, BASELINE), /s.*n/);
  assert.throws(() => computeScore({ ...valid, s: -1 }, BASELINE), /s/);
  assert.throws(() => computeScore({ ...valid, k: 9 }, BASELINE), /k/);
  assert.throws(() => computeScore({ ...valid, k: -1 }, BASELINE), /k/);
  assert.throws(() => computeScore({ ...valid, lMs: -1 }, BASELINE), /L/);
  assert.throws(() => computeScore({ ...valid, tTokens: -1 }, BASELINE), /T/);
  assert.throws(() => computeScore({ ...valid, lMs: Number.POSITIVE_INFINITY }, BASELINE), /L/);
  assert.throws(() => computeScore(valid, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: 0, t0Tokens: 3000 } }), /L₀/);
  assert.throws(() => computeScore(valid, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: 6000, t0Tokens: -5 } }), /T₀/);
  assert.throws(() => computeScore(valid, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: Number.NaN, t0Tokens: 3000 } }), /L₀/);
  assert.throws(() => computeScore({ n: 0, s: 1, k: 0, lMs: null, tTokens: null }, BASELINE), /s.*n/);
});

test("公式：基准值变化只影响效率项，分项权重不变", () => {
  const metrics: CandidateMetrics = { n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000 };
  const base = requireScore(computeScore(metrics, BASELINE));
  const double = requireScore(computeScore(metrics, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: 12000, t0Tokens: 6000 } }));
  assertClose(double.parts.latency, 8, 1e-9, "L₀ 翻倍后耗时项");
  assertClose(double.parts.tokens, 60 / 7, 1e-9, "T₀ 翻倍后消耗项");
  assertClose(double.parts.successRate, base.parts.successRate, 1e-12);
  assertClose(double.parts.sampleSize, base.parts.sampleSize, 1e-12);
  assertClose(double.parts.streak, base.parts.streak, 1e-12);
});

test("晋级：与分数分开判断，门槛由规则给定", () => {
  const rules = DEFAULT_SCORING_RULES;
  assert.equal(rules.version, SCORING_RULE_VERSION);
  assert.equal(rules.minTasks, 5);
  assert.equal(rules.minSuccessRate, 0.8);
  assert.equal(rules.baseline.l0Ms, 6000);
  assert.equal(rules.baseline.t0Tokens, 3000);

  const ok = evaluateEligibility({ n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000 }, rules);
  assert.equal(ok.eligible, true);
  assert.deepEqual(ok.reasons, []);

  const few = evaluateEligibility({ n: 4, s: 4, k: 4, lMs: 1000, tTokens: 1000 }, rules);
  assert.equal(few.eligible, false);
  assert.ok(few.reasons.some((reason) => reason.code === "insufficient_tasks"));

  const lowRate = evaluateEligibility({ n: 10, s: 7, k: 3, lMs: 1000, tTokens: 1000 }, rules);
  assert.equal(lowRate.eligible, false);
  assert.ok(lowRate.reasons.some((reason) => reason.code === "low_success_rate"));

  const missing = evaluateEligibility({ n: 10, s: 9, k: 3, lMs: null, tTokens: 1000 }, rules);
  assert.equal(missing.eligible, false);
  assert.ok(missing.reasons.some((reason) => reason.code === "incomplete_metrics"));

  const empty = evaluateEligibility({ n: 0, s: 0, k: 0, lMs: null, tTokens: null }, rules);
  assert.equal(empty.eligible, false);
  assert.ok(empty.reasons.some((reason) => reason.code === "insufficient_tasks"));
  assert.ok(empty.reasons.some((reason) => reason.code === "incomplete_metrics"));

  const blocked = evaluateEligibility({ n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000, unresolvedCritical: true }, rules);
  assert.equal(blocked.eligible, false);
  assert.ok(blocked.reasons.some((reason) => reason.code === "unresolved_critical"));

  const edge = evaluateEligibility({ n: 5, s: 4, k: 4, lMs: 1000, tTokens: 1000 }, rules);
  assert.equal(edge.eligible, true);

  const zeroSuccess = evaluateEligibility({ n: 5, s: 0, k: 0, lMs: 0, tTokens: 0 }, rules);
  assert.equal(zeroSuccess.eligible, false);
  assert.deepEqual(
    zeroSuccess.reasons.map((reason) => reason.code),
    ["low_success_rate"],
  );
});

test("排名：按未舍入总分排序，两位显示值只用于展示", () => {
  const x = requireScore(computeScore({ n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000 }, BASELINE));
  const y = requireScore(computeScore({ n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000 }, BASELINE));
  assert.equal(x.total, y.total, "相同指标必须得到相同未舍入总分");
  assert.equal(x.parts.successRate, y.parts.successRate);
  const tiny = requireScore(computeScore({ n: 10, s: 9, k: 3, lMs: 3000 + 1e-9, tTokens: 1000 }, BASELINE));
  assert.equal(tiny.total !== x.total, true, "未舍入总分应能区分微小差异");
  assert.equal(tiny.total < x.total, true, "耗时更长的候选总分应更小");
});

const HEALTHY: CandidateMetrics = { n: 5, s: 4, k: 0, lMs: 1000, tTokens: 1000 };

function rulesWith(patch: Partial<ScoringRules>): ScoringRules {
  return { ...DEFAULT_SCORING_RULES, ...patch };
}

function assertBothReject(badRules: ScoringRules, pattern: RegExp, label: string): void {
  assert.throws(() => computeScore(HEALTHY, badRules), pattern, `computeScore 应拒绝：${label}`);
  assert.throws(() => evaluateEligibility(HEALTHY, badRules), pattern, `evaluateEligibility 应拒绝：${label}`);
}

test("规则校验：两个入口共用一处校验，同一份无效规则都被拒绝", () => {
  assertBothReject(rulesWith({ sampleSizeCap: 1 }), /对数底/, "sampleSizeCap=1");
  assertBothReject(rulesWith({ sampleSizeCap: 0.5 }), /对数底/, "sampleSizeCap=0.5");
  assertBothReject(rulesWith({ sampleSizeCap: Number.POSITIVE_INFINITY }), /对数底/, "sampleSizeCap=Infinity");
  assertBothReject(rulesWith({ sampleSizeCap: Number.NaN }), /对数底/, "sampleSizeCap=NaN");
  assertBothReject(rulesWith({ streakFullAt: 0 }), /连胜/, "streakFullAt=0");
  assertBothReject(rulesWith({ streakFullAt: -1 }), /连胜/, "streakFullAt=-1");
  assertBothReject(rulesWith({ streakFullAt: 2.5 }), /连胜/, "streakFullAt=2.5");
  assertBothReject(rulesWith({ minTasks: 0 }), /最少/, "minTasks=0");
  assertBothReject(rulesWith({ minTasks: 1.5 }), /最少/, "minTasks=1.5");
  assertBothReject(rulesWith({ minSuccessRate: Number.NaN }), /成功率/, "minSuccessRate=NaN");
  assertBothReject(rulesWith({ minSuccessRate: 1.2 }), /成功率/, "minSuccessRate=1.2");
  assertBothReject(rulesWith({ minSuccessRate: -0.1 }), /成功率/, "minSuccessRate=-0.1");
  assertBothReject(rulesWith({ weightSuccessRate: -1 }), /权重/, "weightSuccessRate=-1");
  assertBothReject(rulesWith({ weightSampleSize: Number.NaN }), /权重/, "weightSampleSize=NaN");
  assertBothReject(rulesWith({ weightStreak: Number.POSITIVE_INFINITY }), /权重/, "weightStreak=Infinity");
  assertBothReject(rulesWith({ weightLatency: -0.001 }), /权重/, "weightLatency<0");
  assertBothReject(rulesWith({ weightTokens: Number.NaN }), /权重/, "weightTokens=NaN");
  assertBothReject(rulesWith({ baseline: { l0Ms: 0, t0Tokens: 3000 } }), /L₀/, "l0Ms=0");
  assertBothReject(rulesWith({ baseline: { l0Ms: 6000, t0Tokens: -1 } }), /T₀/, "t0Tokens<0");
  assertBothReject(rulesWith({ version: "" }), /版本/, "version 为空");
});

test("规则校验：零样本绝不晋级，哪怕门槛被改成 0 也不行", () => {
  const empty = evaluateEligibility({ n: 0, s: 0, k: 0, lMs: 0, tTokens: 0 }, rulesWith({ minTasks: 1 }));
  assert.equal(empty.eligible, false);
  assert.ok(empty.reasons.some((reason) => reason.code === "insufficient_tasks"));
});

test("规则校验：合法自定义权重可用，规则版本原样透传", () => {
  const custom = rulesWith({ version: "2026-12-18.2-custom", weightSuccessRate: 80, weightTokens: 0 });
  const result = computeScore({ n: 20, s: 18, k: 5, lMs: 6000, tTokens: 3000 }, custom);
  assert.equal(result.ruleVersion, "2026-12-18.2-custom", "规则版本必须透传，不能写死");
  const score = requireScore(result);
  assert.equal(score.display, "92.67", "自定义权重后 display 必须是按新权重算出的值");
  assertClose(score.total, score.parts.successRate + score.parts.sampleSize + score.parts.streak + score.parts.latency + score.parts.tokens, 1e-9, "自定义权重分项之和");
  assertClose(score.parts.successRate, 80 * (19 / 22), 1e-9, "成功率项按 80 权重");
  assertClose(score.parts.tokens, 0, 1e-9, "消耗项权重 0 → 该项为 0");
  assert.ok(!result.notes.some((note) => note.includes("未知")), "权重 0 不是缺失，不应打缺失说明");

  const eligible = evaluateEligibility({ n: 20, s: 18, k: 5, lMs: 6000, tTokens: 3000 }, custom);
  assert.equal(eligible.eligible, true);
});

test("规则校验：有效规则的总分必须是有限值或明确的 null", () => {
  const cases: CandidateMetrics[] = [
    { n: 0, s: 0, k: 0, lMs: null, tTokens: null },
    { n: 1, s: 0, k: 0, lMs: null, tTokens: null },
    { n: 5, s: 0, k: 0, lMs: 0, tTokens: 0 },
    { n: 5, s: 4, k: 0, lMs: 1000, tTokens: 1000 },
    { n: 30, s: 30, k: 30, lMs: 0, tTokens: 0 },
    { n: 30, s: 30, k: 30, lMs: 1e12, tTokens: 1e12 },
    { n: 30, s: 1, k: 0, lMs: 1e12, tTokens: 1e12 },
    { n: 8, s: 7, k: 2, lMs: null, tTokens: 3000 },
    { n: 8, s: 7, k: 2, lMs: 6000, tTokens: null },
  ];
  for (const metrics of cases) {
    const result = computeScore(metrics, BASELINE);
    if (result.total === null) {
      assert.equal(result.display, null, "不打分时 display 也必须是 null");
      assert.ok(result.notes.length > 0, "不打分必须给原因");
    } else {
      assert.ok(Number.isFinite(result.total), `总分必须是有限值，实际：${result.total}（${JSON.stringify(metrics)}）`);
      assert.ok(result.total >= 0 && result.total <= 100, `总分应在 0～100，实际：${result.total}`);
      assert.equal(result.display, result.total.toFixed(2), "display 必须是总分的两位小数");
    }
  }
});

test("取样窗口：30 个任务通过，31 个越界拒绝，不改 n 也不截总分", () => {
  const score30 = requireScore(computeScore({ n: 30, s: 30, k: 30, lMs: 100, tTokens: 0 }, BASELINE));
  assert.equal(score30.display, "97.96", "30 任务满分算例");
  assertClose(score30.parts.sampleSize, 10, 1e-9, "s=30 时样本量项恰好满分（ln31/ln31）");

  assert.throws(() => computeScore({ n: 31, s: 31, k: 31, lMs: 100, tTokens: 0 }, BASELINE), /窗口|30/, "n=31 应被拒绝");
  assert.throws(() => computeScore({ n: 60, s: 60, k: 60, lMs: 100, tTokens: 0 }, BASELINE), /窗口|30/, "n=60 应被拒绝");
  assert.throws(() => evaluateEligibility({ n: 31, s: 31, k: 31, lMs: 100, tTokens: 0 }, BASELINE), /窗口|30/, "evaluateEligibility 同样拒绝 n=31");

  const eligible30 = evaluateEligibility({ n: 30, s: 30, k: 30, lMs: 100, tTokens: 0 }, BASELINE);
  assert.equal(eligible30.eligible, true);
});
