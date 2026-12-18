/* 同站评分公式：纯数学计算，不查库、不读截图、不依赖 HTTP、回放模块或页面。
   输入是「同一个候选版本、同一站点/场景/起点/目标/环境/输出要求」下已汇总的指标，
   输出分项与未舍入总分。分数与能否晋级分开判断。 */

/** 规则版本号；权重、基准值或公式变化时必须升版，并在界面显示。 */
export const SCORING_RULE_VERSION = "2026-12-18.1";

/** 取样窗口上限：最近 30 天内最近 30 个有效独立任务。公式层只接收窗口内的汇总，越界视为上游漏做取样。 */
export const SAMPLE_WINDOW = 30;

/** 基准值：L₀ 为成功耗时 P75 的基准（毫秒），T₀ 为每成功消耗的基准（Token）。 */
export interface ScoringBaseline {
  l0Ms: number;
  t0Tokens: number;
}

/** 晋级门槛：样本量、成功率、计量完整性与严重错误。 */
export interface ScoringRules {
  /** 规则版本；非空字符串，随结果透传到界面。 */
  version: string;
  /** 成功率项权重，默认 60。 */
  weightSuccessRate: number;
  /** 样本量项权重，默认 10。 */
  weightSampleSize: number;
  /** 连胜项权重，默认 10。 */
  weightStreak: number;
  /** 耗时项权重，默认 10。 */
  weightLatency: number;
  /** 消耗项权重，默认 10。 */
  weightTokens: number;
  /** 连胜项满分的连胜数，默认 5。 */
  streakFullAt: number;
  /** 样本量项的对数底，默认 31。该分项由成功数 s 决定：s=30 时 ln(31)/ln(31) 恰好满分；底必须大于 1 且有限。 */
  sampleSizeCap: number;
  baseline: ScoringBaseline;
  /** 晋级所需最少有效任务数。 */
  minTasks: number;
  /** 晋级所需最低成功率（0–1）。 */
  minSuccessRate: number;
}

/** 初始规则：按任务书给定，不得在业务代码里悄悄改数。 */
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

/** 单个候选的已汇总指标。全部来自同一站点、同一场景、同一起点与目标、环境兼容、输出要求相同的样本。 */
export interface CandidateMetrics {
  /** 有效独立任务数 n；一次运行通过多条页面断言只算一个任务，重试不多算任务。 */
  n: number;
  /** 成功任务数 s。 */
  s: number;
  /** 按结束时间排序后末尾连续成功数 k。 */
  k: number;
  /** 成功任务耗时 P75（毫秒）；null 表示未知（不能当 0）。 */
  lMs: number | null;
  /** 全部有效任务输入+输出 Token 合计 ÷ s（含失败和重试，缓存不重复加）；null 表示未知。 */
  tTokens: number | null;
  /** 是否存在未解除的严重错误；默认 false。 */
  unresolvedCritical?: boolean;
}

/** 五个分项的未舍入值；某项缺失时为 null。 */
export interface ScoreParts {
  successRate: number;
  sampleSize: number;
  streak: number;
  latency: number | null;
  tokens: number | null;
}

/** 公式计算结果。n=0 或计量缺失时 total 为 null，表示「不打分」而不是 0 分。 */
export interface ScoreResult {
  ruleVersion: string;
  parts: ScoreParts | null;
  /** 未舍入总分；用于排序。null 表示不打分。 */
  total: number | null;
  /** 两位小数的显示值；不打分时为 null。 */
  display: string | null;
  /** 不打分或分项缺失的原因，供界面说明。 */
  notes: string[];
}

/** 晋级判断结果；与分数分开，分数高不等于能晋级。 */
export interface EligibilityResult {
  eligible: boolean;
  reasons: Array<{ code: "insufficient_tasks" | "low_success_rate" | "incomplete_metrics" | "unresolved_critical"; message: string }>;
}

/** 校验一份规则是否可用：两个入口（computeScore / evaluateEligibility）共用，避免同一份无效规则在一个入口报错、另一个入口仍判合格。
 * 参数：rules 含版本、五个权重、连胜门槛、对数底、基准与晋级门槛。
 * 单位：基准 L₀ 为毫秒、T₀ 为 Token；其余无量纲。
 * 异常：任一项不满足即抛 Error，不悄悄修正。
 *  - 版本：非空字符串（界面要显示它）
 *  - 权重 ×5：有限非负数（负权重倒扣分，NaN/Infinity 污染总分）
 *  - 对数底：大于 1 且有限（ln(1)=0 除零，<1 让样本量项反向）
 *  - 连胜门槛、最少任务数：正整数（0 是零分母 / 让零样本晋级）
 *  - 最低成功率：0～1 的有限数（NaN 让比较永远为 false、静默放行）
 *  - 基准 ×2：正有限数 */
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

/** 校验汇总指标没有超出取样窗口。
 * 参数：n 为有效独立任务数。窗口上限为 SAMPLE_WINDOW（30）。
 * 异常：n 超窗即抛错——超窗说明上游漏做取样，应由取样层重新选取；
 * 公式层不能只改 n（会扭曲成功率与连胜），也不能把总分截成 100（会掩盖问题）。 */
function assertSampleWindow(n: number): void {
  if (n > SAMPLE_WINDOW) {
    throw new Error(`有效任务数 n=${n} 超出取样窗口 ${SAMPLE_WINDOW}，请由取样层按最近 30 天内最近 ${SAMPLE_WINDOW} 个任务重新汇总`);
  }
}

/** 校验指标合法性：n/s/k 为非负整数且 s≤n、k≤s；L/T 为非负有限数或 null。 */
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

/** 计算单个候选的五个分项与未舍入总分。
 * 参数：metrics 为同一候选的汇总指标；rules 含权重、基准值与规则版本（默认初始规则）。
 * 返回：分项、未舍入总分、两位显示值与说明。
 * n=0 时 parts 与 total 为 null（零样本不打分）；s=0 时两个效率项按规则为 0；L/T 未知时对应项为 null 且 total 为 null。 */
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

  // s=0 时没有成功样本，耗时与消耗按规则取 0 而不是缺失：业务上「一次都没成功过」的效率就是零，
  // 不能和「不知道消耗多少」混为一谈。
  let latency: number | null;
  let tokens: number | null;
  if (s === 0) {
    latency = 0;
    tokens = 0;
    notes.push("零成功：耗时与消耗项按 0 计");
  } else {
    // L 或 T 未知时不能当 0（会把缺失伪装成满分），也不能当无穷大（会把缺失伪装成 0 分）；
    // 直接不给总分，等计量补齐后再算。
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

/** 判断候选是否达到晋级门槛；与分数分开判断。
 * 参数：metrics 含可选 unresolvedCritical；rules 给出门槛（默认初始规则）。
 * 返回：eligible 与全部不满足的原因（可同时多条）。零样本、计量缺失、存在未解除严重错误均不晋级。
 * 异常：规则无效或 n 超出取样窗口时抛错，与 computeScore 共用同一份校验。 */
export function evaluateEligibility(metrics: CandidateMetrics, rules: ScoringRules = DEFAULT_SCORING_RULES): EligibilityResult {
  assertRules(rules);
  assertMetrics(metrics);
  assertSampleWindow(metrics.n);
  const reasons: EligibilityResult["reasons"] = [];
  // 零样本绝不晋级：不依赖 minTasks 的数值，单独判，防止门槛被改成 0 后零样本混过。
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
