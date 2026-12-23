export const SCORING_RULE_VERSION = "2026-12-18.1";

export const SAMPLE_WINDOW = 30;

export interface ScoringBaseline {
  l0Ms: number;
  t0Tokens: number;
}

export interface ScoringRules {
  version: string;
  weightSuccessRate: number;
  weightSampleSize: number;
  weightStreak: number;
  weightLatency: number;
  weightTokens: number;
  streakFullAt: number;
  sampleSizeCap: number;
  baseline: ScoringBaseline;
  minTasks: number;
  minSuccessRate: number;
}

export const DEFAULT_SCORING_RULES: ScoringRules = Object.freeze({
  version: SCORING_RULE_VERSION,
  weightSuccessRate: 60,
  weightSampleSize: 10,
  weightStreak: 10,
  weightLatency: 10,
  weightTokens: 10,
  streakFullAt: 5,
  sampleSizeCap: 31,
  baseline: Object.freeze({ l0Ms: 6000, t0Tokens: 3000 }) as ScoringBaseline,
  minTasks: 5,
  minSuccessRate: 0.8,
});

export interface CandidateMetrics {
  n: number;
  s: number;
  k: number;
  lMs: number | null;
  tTokens: number | null;
  unresolvedCritical?: boolean;
}

export interface ScoreParts {
  successRate: number;
  sampleSize: number;
  streak: number;
  latency: number | null;
  tokens: number | null;
}

export interface ScoreResult {
  ruleVersion: string;
  parts: ScoreParts | null;
  total: number | null;
  display: string | null;
  notes: string[];
}

export interface EligibilityResult {
  eligible: boolean;
  reasons: Array<{ code: "insufficient_tasks" | "low_success_rate" | "incomplete_metrics" | "unresolved_critical"; message: string }>;
}

function assertRules(rules: ScoringRules): void {
  if (typeof rules.version !== "string" || rules.version.trim() === "") {
    throw new Error(`评分规则版本不能为空，实际：${JSON.stringify(rules.version)}`);
  }
  const weights: Array<[string, number]> = [
    ["成功率项权重", rules.weightSuccessRate],
    ["样本量项权重", rules.weightSampleSize],
    ["连胜项权重", rules.weightStreak],
    ["耗时项权重", rules.weightLatency],
    ["消耗项权重", rules.weightTokens],
  ];
  for (const [label, value] of weights) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`评分权重「${label}」必须为有限非负数，实际：${value}`);
    }
  }
  if (!Number.isFinite(rules.sampleSizeCap) || rules.sampleSizeCap <= 1) {
    throw new Error(`样本量项对数底必须大于 1 且有限，实际：${rules.sampleSizeCap}`);
  }
  if (!Number.isInteger(rules.streakFullAt) || rules.streakFullAt <= 0) {
    throw new Error(`连胜项门槛必须为正整数，实际：${rules.streakFullAt}`);
  }
  if (!Number.isInteger(rules.minTasks) || rules.minTasks <= 0) {
    throw new Error(`晋级最少任务数必须为正整数，实际：${rules.minTasks}`);
  }
  if (!Number.isFinite(rules.minSuccessRate) || rules.minSuccessRate < 0 || rules.minSuccessRate > 1) {
    throw new Error(`晋级最低成功率必须为 0～1 的有限数，实际：${rules.minSuccessRate}`);
  }
  if (!Number.isFinite(rules.baseline.l0Ms) || rules.baseline.l0Ms <= 0) {
    throw new Error(`评分基准 L₀ 必须为正有限数（毫秒），实际：${rules.baseline.l0Ms}`);
  }
  if (!Number.isFinite(rules.baseline.t0Tokens) || rules.baseline.t0Tokens <= 0) {
    throw new Error(`评分基准 T₀ 必须为正有限数（Token），实际：${rules.baseline.t0Tokens}`);
  }
}

function assertSampleWindow(n: number): void {
  if (n > SAMPLE_WINDOW) {
    throw new Error(`有效任务数 n=${n} 超出取样窗口 ${SAMPLE_WINDOW}，请由取样层按最近 30 天内最近 ${SAMPLE_WINDOW} 个任务重新汇总`);
  }
}

function assertMetrics(metrics: CandidateMetrics): void {
  const { n, s, k, lMs, tTokens } = metrics;
  if (!Number.isInteger(n) || n < 0) throw new Error(`指标 n（有效任务数）必须为非负整数，实际：${n}`);
  if (!Number.isInteger(s) || s < 0) throw new Error(`指标 s（成功数）必须为非负整数，实际：${s}`);
  if (s > n) throw new Error(`指标 s（成功数）不能大于 n（有效任务数）：s=${s}，n=${n}`);
  if (!Number.isInteger(k) || k < 0) throw new Error(`指标 k（连胜数）必须为非负整数，实际：${k}`);
  if (k > s) throw new Error(`指标 k（连胜数）不能大于 s（成功数）：k=${k}，s=${s}`);
  if (lMs !== null && (!Number.isFinite(lMs) || lMs < 0)) throw new Error(`指标 L（成功耗时 P75）必须为非负有限数或 null，实际：${lMs}`);
  if (tTokens !== null && (!Number.isFinite(tTokens) || tTokens < 0)) throw new Error(`指标 T（每成功消耗）必须为非负有限数或 null，实际：${tTokens}`);
}

export function computeScore(metrics: CandidateMetrics, rules: ScoringRules = DEFAULT_SCORING_RULES): ScoreResult {
  assertRules(rules);
  assertMetrics(metrics);
  assertSampleWindow(metrics.n);
  const { n, s, k, lMs, tTokens } = metrics;
  const notes: string[] = [];
  if (n === 0) {
    return { ruleVersion: rules.version, parts: null, total: null, display: null, notes: ["零样本不打分"] };
  }

  const successRate = rules.weightSuccessRate * ((s + 1) / (n + 2));
  const sampleSize = s === 0 ? 0 : (rules.weightSampleSize * Math.log(1 + s)) / Math.log(rules.sampleSizeCap);
  const streak = rules.weightStreak * Math.min(k / rules.streakFullAt, 1);

  let latency: number | null;
  let tokens: number | null;
  if (s === 0) {
    latency = 0;
    tokens = 0;
    notes.push("零成功：耗时与消耗项按 0 计");
  } else {
    latency = lMs === null ? null : rules.weightLatency / (1 + lMs / rules.baseline.l0Ms);
    tokens = tTokens === null ? null : rules.weightTokens / (1 + tTokens / rules.baseline.t0Tokens);
    if (latency === null) notes.push("成功耗时 P75 未知，耗时项缺失，不打总分");
    if (tokens === null) notes.push("每成功消耗 Token 未知，消耗项缺失，不打总分");
  }

  const parts: ScoreParts = { successRate, sampleSize, streak, latency, tokens };
  if (latency === null || tokens === null) {
    return { ruleVersion: rules.version, parts, total: null, display: null, notes };
  }
  const total = successRate + sampleSize + streak + latency + tokens;
  return { ruleVersion: rules.version, parts, total, display: total.toFixed(2), notes };
}

export function evaluateEligibility(metrics: CandidateMetrics, rules: ScoringRules = DEFAULT_SCORING_RULES): EligibilityResult {
  assertRules(rules);
  assertMetrics(metrics);
  assertSampleWindow(metrics.n);
  const reasons: EligibilityResult["reasons"] = [];
  if (metrics.n === 0) {
    reasons.push({ code: "insufficient_tasks", message: "零样本，没有可判定的任务" });
  } else if (metrics.n < rules.minTasks) {
    reasons.push({ code: "insufficient_tasks", message: `有效任务 ${metrics.n} 个，少于门槛 ${rules.minTasks}` });
  }
  if (metrics.n > 0 && metrics.s / metrics.n < rules.minSuccessRate) {
    reasons.push({ code: "low_success_rate", message: `成功率 ${(metrics.s / metrics.n).toFixed(1)}%，低于门槛 ${rules.minSuccessRate * 100}%` });
  }
  if (metrics.lMs === null || metrics.tTokens === null) {
    reasons.push({ code: "incomplete_metrics", message: "成功耗时或每成功消耗未知，计量不完整" });
  }
  if (metrics.unresolvedCritical === true) {
    reasons.push({ code: "unresolved_critical", message: "存在未解除的严重错误" });
  }
  return { eligible: reasons.length === 0, reasons };
}
