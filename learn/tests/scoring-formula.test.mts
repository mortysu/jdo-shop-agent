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

/** 任务书验收算例的基准值：L₀ = 6000 毫秒，T₀ = 3000 Token（即初始规则）。 */
const BASELINE: ScoringRules = DEFAULT_SCORING_RULES;

/** 用容差比较未舍入值，避免只核对两位显示值。 */
function assertClose(actual: number, expected: number, tolerance = 1e-9, message = ""): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message} 期望 ${expected}，实际 ${actual}`);
}

/** 把「有总分」的结果收窄为非空分项 + 非空总分；用于必须打分的算例。 */
function requireScore(result: ReturnType<typeof computeScore>): { total: number; parts: ScoreParts & { latency: number; tokens: number } } {
  assert.ok(result.total !== null, `期望有总分，实际：${result.notes.join("；")}`);
  assert.ok(result.parts !== null, "期望有分项");
  const { latency, tokens } = result.parts;
  assert.ok(latency !== null && tokens !== null, "期望效率项齐全");
  return { total: result.total, parts: { ...result.parts, latency, tokens } };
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

  // s=0：成功率项 60×1/(n+2)，样本量项 0，连胜项 0，两个效率项按规则为 0
  const zero = requireScore(computeScore({ n: 5, s: 0, k: 0, lMs: null, tTokens: null }, BASELINE));
  assertClose(zero.parts.latency, 0, 1e-9, "s=0 耗时项应为 0");
  assertClose(zero.parts.tokens, 0, 1e-9, "s=0 消耗项应为 0");
  assertClose(zero.parts.successRate, 60 / 7, 1e-9, "s=0 成功率项");
  assertClose(zero.parts.sampleSize, 0, 1e-9, "s=0 样本量项");
  assertClose(zero.parts.streak, 0, 1e-9, "s=0 连胜项");
});

test("公式：未知消耗不能当零，缺失时效率项为 null 且不给总分", () => {
  // n>0、s>0 但 L 未知：耗时项缺失，总分不能给出（不能把缺失当 0 或当无穷大）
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
  // T 确认为 0（例如纯缓存命中、无模型调用）：10/(1+0/T₀) = 10；L=0 同理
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
  // 基准值：必须为正有限数
  assert.throws(() => computeScore(valid, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: 0, t0Tokens: 3000 } }), /L₀/);
  assert.throws(() => computeScore(valid, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: 6000, t0Tokens: -5 } }), /T₀/);
  assert.throws(() => computeScore(valid, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: Number.NaN, t0Tokens: 3000 } }), /L₀/);
  // n=0 时非法值也要报错（先校验再判空）
  assert.throws(() => computeScore({ n: 0, s: 1, k: 0, lMs: null, tTokens: null }, BASELINE), /s.*n/);
});

test("公式：基准值变化只影响效率项，分项权重不变", () => {
  const metrics: CandidateMetrics = { n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000 };
  const base = requireScore(computeScore(metrics, BASELINE));
  const double = requireScore(computeScore(metrics, { ...DEFAULT_SCORING_RULES, baseline: { l0Ms: 12000, t0Tokens: 6000 } }));
  // L=3000、L₀=12000 → 10/(1+0.25) = 8；T=1000、T₀=6000 → 10/(1+1/6) = 60/7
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

  // 合格：n≥5、成功率≥80%、计量完整
  const ok = evaluateEligibility({ n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000 }, rules);
  assert.equal(ok.eligible, true);
  assert.deepEqual(ok.reasons, []);

  // 样本不足
  const few = evaluateEligibility({ n: 4, s: 4, k: 4, lMs: 1000, tTokens: 1000 }, rules);
  assert.equal(few.eligible, false);
  assert.ok(few.reasons.some((reason) => reason.code === "insufficient_tasks"));

  // 成功率不足
  const lowRate = evaluateEligibility({ n: 10, s: 7, k: 3, lMs: 1000, tTokens: 1000 }, rules);
  assert.equal(lowRate.eligible, false);
  assert.ok(lowRate.reasons.some((reason) => reason.code === "low_success_rate"));

  // 计量缺失（未知消耗不能当零，不能自动晋级）
  const missing = evaluateEligibility({ n: 10, s: 9, k: 3, lMs: null, tTokens: 1000 }, rules);
  assert.equal(missing.eligible, false);
  assert.ok(missing.reasons.some((reason) => reason.code === "incomplete_metrics"));

  // 零样本：同时不满足样本与计量
  const empty = evaluateEligibility({ n: 0, s: 0, k: 0, lMs: null, tTokens: null }, rules);
  assert.equal(empty.eligible, false);
  assert.ok(empty.reasons.some((reason) => reason.code === "insufficient_tasks"));
  assert.ok(empty.reasons.some((reason) => reason.code === "incomplete_metrics"));

  // 未解除严重错误：即使指标合格也不晋级
  const blocked = evaluateEligibility({ n: 10, s: 9, k: 3, lMs: 3000, tTokens: 1000, unresolvedCritical: true }, rules);
  assert.equal(blocked.eligible, false);
  assert.ok(blocked.reasons.some((reason) => reason.code === "unresolved_critical"));

  // 边界：恰好 n=5、成功率恰好 80% 算达标
  const edge = evaluateEligibility({ n: 5, s: 4, k: 4, lMs: 1000, tTokens: 1000 }, rules);
  assert.equal(edge.eligible, true);

  // s=0 时成功率为 0：不触发「成功率低于门槛」以外的推断，但同样不达标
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
  // 两个总分只差 1e-12 的候选显示值相同，但排序必须能区分（未舍入值比较）
  const tiny = requireScore(computeScore({ n: 10, s: 9, k: 3, lMs: 3000 + 1e-9, tTokens: 1000 }, BASELINE));
  assert.equal(tiny.total !== x.total, true, "未舍入总分应能区分微小差异");
  assert.equal(tiny.total < x.total, true, "耗时更长的候选总分应更小");
});
