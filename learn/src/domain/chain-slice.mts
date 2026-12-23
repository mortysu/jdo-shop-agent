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
} from "./chain-types.mjs";

export function normalizeChainFilterValue(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  return text === "" ? null : text;
}

export function chainFunctionLabel(code: string | null | undefined): string {
  const text = (code ?? "").trim();
  if (text === "") return "未采集";
  return purposeLabel(text);
}

export function chainRunResultLabel(result: string): string {
  const text = (result ?? "").trim();
  return text === "" ? "未采集" : text;
}

export function isChainRunSuccess(result: string): boolean {
  return result === "成功";
}

export function isChainRunFailed(result: string): boolean {
  return result === "失败" || result === "部分成功";
}

export function isZeroStepFailed(result: string, stepLogCount: number): boolean {
  return result.trim() !== "" && result !== "成功" && stepLogCount === 0;
}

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
  functions.sort((a, b) => compareText(a.label, b.label) || compareText(a.value, b.value));
  return { sites, functions };
}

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

export function zeroChainSummary(): ChainSummary {
  return summarizeChainRuns([]);
}
