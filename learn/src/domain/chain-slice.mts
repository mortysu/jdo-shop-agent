import { compareChainIds, purposeLabel } from "./types.mts";
import type {
  AlignmentGroup,
  AlignmentIncomplete,
  AlignmentSiteStat,
  ChainAlignment,
  ChainChoices,
  ChainDataset,
  ChainRunRecord,
  ChainSliceFilter,
  ChainSliceOption,
  ChainSliceOptions,
  ChainSliceView,
  ChainStepRecord,
  ChainStepView,
  ChainSummary,
} from "./chain-types.mts";

/**
 * 链路优先与动态切分的纯状态计算：筛选、选项、汇总与跨站对齐都不读库、不碰界面。
 * 约定：
 * - 只有 attribution_status='bound' 的运行会进入数据源输出；pending 由目录单独保留。
 * - 运行按 chain_log_id 去重；步骤/图片/问题使用各运行预先聚合好的计数相加，不通过多表连接乘算。
 * - 计算站点选项只叠加功能条件，计算功能选项只叠加站点条件；已选中的无匹配值继续保留在选项中。
 */

/** 空/仅空白视为未选；不做数字转换或模糊匹配。 */
export function normalizeChainFilterValue(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  return text === "" ? null : text;
}

/** 功能展示名：只翻译已确认的 function_code 取值，未采集保持“未采集”，不拿 purpose 回退。 */
export function chainFunctionLabel(code: string | null | undefined): string {
  const text = (code ?? "").trim();
  if (text === "") return "未采集";
  return purposeLabel(text);
}

/** 运行结果展示文字；缺失不猜测。 */
export function chainRunResultLabel(result: string): string {
  const text = (result ?? "").trim();
  return text === "" ? "未采集" : text;
}

/** 与 005_queries.sql q4 口径一致：成功只认“成功”，失败统计“失败 / 部分成功”。 */
export function isChainRunSuccess(result: string): boolean {
  return result === "成功";
}

export function isChainRunFailed(result: string): boolean {
  return result === "失败" || result === "部分成功";
}

/** 零步骤失败：非成功且该运行没有任何步骤日志；无结果的记录不强行归为失败。 */
export function isZeroStepFailed(result: string, stepLogCount: number): boolean {
  return result.trim() !== "" && result !== "成功" && stepLogCount === 0;
}

/** 运行是否命中站点 / 功能筛选（未选表示不限）。 */
export function matchesChainFilter(
  run: Pick<ChainRunRecord, "siteId" | "functionCode">,
  filter: ChainSliceFilter,
): boolean {
  if (filter.siteId !== null && run.siteId !== filter.siteId) return false;
  if (filter.functionCode !== null && (run.functionCode ?? "") !== filter.functionCode) return false;
  return true;
}

export function filterChainRuns(runs: readonly ChainRunRecord[], filter: ChainSliceFilter): ChainRunRecord[] {
  return runs.filter((run) => matchesChainFilter(run, filter));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 计算两个切分器的选项集：
 * - 站点选项只用功能条件筛一遍；功能选项只用站点条件筛一遍；
 * - 选项来自当前链路的已归属运行（function_code 为空不算已确认功能）；
 * - 当前选中的值即使无匹配也保留为 0 条选项，避免界面静默改选。
 */
export function computeChainOptions(runs: readonly ChainRunRecord[], filter: ChainSliceFilter): ChainSliceOptions {
  const siteByFunction = new Map<string, { label: string; runCount: number }>();
  const funcBySite = new Map<string, { runCount: number }>();
  for (const run of runs) {
    if (filter.functionCode === null || (run.functionCode ?? "") === filter.functionCode) {
      const current = siteByFunction.get(run.siteId);
      if (current) current.runCount += 1;
      else siteByFunction.set(run.siteId, { label: run.siteName || run.siteId, runCount: 1 });
    }
    if (
      (filter.siteId === null || run.siteId === filter.siteId) &&
      run.functionCode !== null &&
      run.functionCode.trim() !== ""
    ) {
      const current = funcBySite.get(run.functionCode);
      if (current) current.runCount += 1;
      else funcBySite.set(run.functionCode, { runCount: 1 });
    }
  }
  const sites: ChainSliceOption[] = Array.from(siteByFunction, ([value, info]) => ({
    value,
    label: info.label,
    runCount: info.runCount,
  }));
  if (filter.siteId !== null && !siteByFunction.has(filter.siteId)) {
    const known = runs.find((run) => run.siteId === filter.siteId);
    sites.push({ value: filter.siteId, label: known?.siteName || filter.siteId, runCount: 0 });
  }
  sites.sort((a, b) => compareText(a.value, b.value));

  const functions: ChainSliceOption[] = Array.from(funcBySite, ([value, info]) => ({
    value,
    label: chainFunctionLabel(value),
    runCount: info.runCount,
  }));
  if (filter.functionCode !== null && !funcBySite.has(filter.functionCode)) {
    functions.push({ value: filter.functionCode, label: chainFunctionLabel(filter.functionCode), runCount: 0 });
  }
  // 功能选项按展示名（字典中文）排序，其次按编码，方便在界面上按中文功能名查找。
  functions.sort((a, b) => compareText(a.label, b.label) || compareText(a.value, b.value));
  return { sites, functions };
}

/** 汇总：按 chain_log_id 去重；步骤/图片/问题取各运行已预聚合的计数，避免多对多乘算。 */
export function summarizeChainRuns(runs: readonly ChainRunRecord[]): ChainSummary {
  const unique = new Map<string, ChainRunRecord>();
  for (const run of runs) if (!unique.has(run.chainLogId)) unique.set(run.chainLogId, run);
  const sites = new Set<string>();
  const functions = new Set<string>();
  const summary: ChainSummary = {
    runCount: 0,
    successRuns: 0,
    failedRuns: 0,
    zeroStepFailedRuns: 0,
    stepLogCount: 0,
    stepSuccessCount: 0,
    imageCount: 0,
    issueHitCount: 0,
    runLevelHitCount: 0,
    tokenTotal: 0,
    durationMsTotal: 0,
    siteCount: 0,
    functionCount: 0,
  };
  for (const run of unique.values()) {
    summary.runCount += 1;
    if (isChainRunSuccess(run.result)) summary.successRuns += 1;
    if (isChainRunFailed(run.result)) summary.failedRuns += 1;
    if (run.zeroStepFailed) summary.zeroStepFailedRuns += 1;
    summary.stepLogCount += run.stepLogCount;
    summary.stepSuccessCount += run.stepSuccessCount;
    summary.imageCount += run.imageCount;
    summary.issueHitCount += run.issueHitCount;
    summary.runLevelHitCount += run.runLevelHitCount;
    summary.tokenTotal += run.tokens ?? 0;
    summary.durationMsTotal += run.durationMs ?? 0;
    sites.add(run.siteId);
    const fn = (run.functionCode ?? "").trim();
    if (fn !== "") functions.add(fn);
  }
  summary.siteCount = sites.size;
  summary.functionCount = functions.size;
  return summary;
}

function emptyAlignment(): ChainAlignment {
  return { aligned: [], singleSite: [], incomplete: [] };
}

/**
 * 跨站步骤对齐：只按 (step_code, behavior, target_key) 三者完全相同分组；
 * 组内按站点各自汇总，保留站点差异；只在一个站点出现的组单列，缺任一字段的记录单列，
 * 不合并推荐分，也不携带或借用坐标。
 */
export function alignChainSteps(steps: readonly ChainStepView[]): ChainAlignment {
  const groups = new Map<string, { stepCode: string; behavior: string; targetKey: string; sites: Map<string, { siteName: string; attempts: number; success: number; fail: number; other: number; durationSum: number; durationCount: number; tokens: number }> }>();
  const incomplete: AlignmentIncomplete[] = [];
  for (const step of steps) {
    const stepCode = (step.stepCode ?? "").trim();
    const behavior = (step.behavior ?? "").trim();
    const targetKey = (step.targetKey ?? "").trim();
    const missing: string[] = [];
    if (stepCode === "") missing.push("步骤编号");
    if (behavior === "") missing.push("行为");
    if (targetKey === "") missing.push("操作目标");
    if (missing.length > 0) {
      incomplete.push({
        stepLogId: step.stepLogId,
        chainLogId: step.chainLogId,
        siteId: step.siteId,
        siteName: step.siteName,
        stepCode: step.stepCode,
        behavior: step.behavior,
        targetKey: step.targetKey,
        seq: step.seq,
        verdictLabel: step.verdictLabel,
        missing,
      });
      continue;
    }
    const key = JSON.stringify([stepCode, behavior, targetKey]);
    let group = groups.get(key);
    if (!group) {
      group = { stepCode, behavior, targetKey, sites: new Map() };
      groups.set(key, group);
    }
    let stat = group.sites.get(step.siteId);
    if (!stat) {
      stat = { siteName: step.siteName || step.siteId, attempts: 0, success: 0, fail: 0, other: 0, durationSum: 0, durationCount: 0, tokens: 0 };
      group.sites.set(step.siteId, stat);
    }
    stat.attempts += 1;
    if (step.status === "passed") stat.success += 1;
    else if (step.status === "failed") stat.fail += 1;
    else stat.other += 1;
    if (step.durationMs !== null && Number.isFinite(step.durationMs)) {
      stat.durationSum += step.durationMs;
      stat.durationCount += 1;
    }
    stat.tokens += step.tokens;
  }

  const aligned: AlignmentGroup[] = [];
  const singleSite: AlignmentGroup[] = [];
  const ordered = Array.from(groups.entries())
    .map(([key, group]) => {
      const sites: AlignmentSiteStat[] = Array.from(group.sites, ([siteId, stat]) => ({
        siteId,
        siteName: stat.siteName,
        attempts: stat.attempts,
        successCount: stat.success,
        failCount: stat.fail,
        otherCount: stat.other,
        avgDurationMs: stat.durationCount > 0 ? stat.durationSum / stat.durationCount : null,
        tokenTotal: stat.tokens,
      })).sort((a, b) => compareText(a.siteId, b.siteId));
      const view: AlignmentGroup = { key, stepCode: group.stepCode, behavior: group.behavior, targetKey: group.targetKey, sites };
      return view;
    })
    .sort((a, b) => compareText(a.stepCode, b.stepCode) || compareText(a.behavior, b.behavior) || compareText(a.targetKey, b.targetKey));
  for (const group of ordered) {
    if (group.sites.length >= 2) aligned.push(group);
    else singleSite.push(group);
  }
  incomplete.sort((a, b) => compareText(a.siteId, b.siteId) || compareChainIds(a.stepLogId, b.stepLogId));
  return { aligned, singleSite, incomplete };
}

/** 把步骤记录附加所属运行上下文（站点、功能、结果、方法、时间），供界面与对齐使用。 */
export function attachRunContext(
  steps: readonly ChainStepRecord[],
  runs: readonly ChainRunRecord[],
): ChainStepView[] {
  const byId = new Map(runs.map((run) => [run.chainLogId, run]));
  const views: ChainStepView[] = [];
  for (const step of steps) {
    const run = byId.get(step.chainLogId);
    if (!run) continue;
    views.push({
      ...step,
      siteId: run.siteId,
      siteName: run.siteName,
      functionCode: run.functionCode,
      functionLabel: run.functionLabel,
      runResult: run.result,
      runResultLabel: run.resultLabel,
      runMethod: run.method,
      runStartedAt: run.startedAt,
      runRecordedAt: run.recordedAt,
    });
  }
  return views;
}

function stepTime(step: ChainStepView): number {
  const raw = step.startedAt ?? step.runStartedAt ?? step.runRecordedAt;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

/** 对整条链路数据执行切片：返回当前筛选下的选项、汇总、运行、步骤、对齐与零步骤失败清单。 */
export function buildChainSlice(dataset: ChainDataset, rawFilter: ChainSliceFilter): ChainSliceView {
  const filter: ChainSliceFilter = {
    siteId: normalizeChainFilterValue(rawFilter.siteId),
    functionCode: normalizeChainFilterValue(rawFilter.functionCode),
  };
  const runs = filterChainRuns(dataset.runs, filter);
  const visible = new Set(runs.map((run) => run.chainLogId));
  const steps = attachRunContext(
    dataset.steps.filter((step) => visible.has(step.chainLogId)),
    runs,
  ).sort((a, b) => stepTime(b) - stepTime(a) || compareChainIds(b.chainLogId, a.chainLogId) || compareChainIds(a.stepLogId, b.stepLogId));
  return {
    filters: filter,
    options: computeChainOptions(dataset.runs, filter),
    choices: listChainChoices(dataset.runs),
    summary: summarizeChainRuns(runs),
    runs,
    steps,
    alignment: steps.length > 0 ? alignChainSteps(steps) : emptyAlignment(),
    zeroStepFailed: runs.filter((run) => run.zeroStepFailed),
  };
}

/** 链路级站点/功能值域（全部已归属运行），供界面在另一筛选改变后仍可改选计数为 0 的项。 */
export function listChainChoices(runs: readonly ChainRunRecord[]): ChainChoices {
  const sites = new Map<string, { label: string; runCount: number }>();
  const functions = new Map<string, { runCount: number }>();
  for (const run of runs) {
    const site = sites.get(run.siteId);
    if (site) site.runCount += 1;
    else sites.set(run.siteId, { label: run.siteName || run.siteId, runCount: 1 });
    const fn = (run.functionCode ?? "").trim();
    if (fn === "") continue;
    const item = functions.get(fn);
    if (item) item.runCount += 1;
    else functions.set(fn, { runCount: 1 });
  }
  return {
    sites: Array.from(sites, ([value, info]) => ({ value, label: info.label, runCount: info.runCount }))
      .sort((a, b) => compareText(a.value, b.value)),
    functions: Array.from(functions, ([value, info]) => ({ value, label: chainFunctionLabel(value), runCount: info.runCount }))
      .sort((a, b) => compareText(a.label, b.label) || compareText(a.value, b.value)),
  };
}

/** 空汇总，用于数据源不可用时保持响应形状一致。 */
export function zeroChainSummary(): ChainSummary {
  return summarizeChainRuns([]);
}
