import type { LearnConfig } from "../config.mts";
import { getStepDefinition, STEP_DEFINITIONS } from "./steps.mts";
import {
  compareChainIds,
  METHOD_LABELS,
  formatDateTime,
  formatTime,
  normalizeMethodType,
  purposeLabel,
  runStatusLabel,
  type HistoryRun,
  type LearningSource,
  type RunDetail,
  type RunRecord,
  type StepOverride,
  type StepView,
} from "./types.mts";
import { resolveRunEntries } from "./evidence/raw.mts";
import { assignStepCodes, buildStepGroups, findStepAttempts } from "./evidence/steps.mts";
import { buildStepReplay } from "./evidence/replay.mts";
export { loadRawRun } from "./evidence/raw.mts";
export { isCycleHop } from "./evidence/screenshots.mts";

export function buildRunDetail(source: LearningSource, run: RunRecord, config: LearnConfig): RunDetail {
  const { entries, rawIndex } = resolveRunEntries(source, run);
  const overrides = source.getStepOverrides().get(run.runId) ?? new Map<number, StepOverride>();
  const codes = assignStepCodes(entries, overrides);

  const steps: StepView[] = entries.map((entry, index) => {
    const codeInfo = codes.get(entry.step.id) ?? { code: null, source: "pending" as const, note: "未映射" };
    const replay = buildStepReplay(config, run, entries, index, codeInfo);
    const orderTime = entry.orderTime;
    const previous = index > 0 ? entries[index - 1] : null;
    const orderUncertain = orderTime === null || Boolean(previous && previous.orderTime === orderTime && previous.orderTie === entry.orderTie);
    return {
      id: entry.step.id,
      seq: entry.step.seq,
      chainPos: entry.step.chainPos ?? entry.step.seq,
      actionPos: entry.step.actionPos ?? null,
      retrySeq: entry.step.retrySeq ?? null,
      stableId: entry.task?.taskId ?? `${run.runId}:step:${entry.step.id}`,
      taskId: entry.task?.taskId ?? null,
      stepCode: codeInfo.code,
      stepName: codeInfo.code ? getStepDefinition(codeInfo.code).name : null,
      mappingSource: codeInfo.source,
      mappingNote: codeInfo.note,
      actionType: entry.step.actionType,
      actionLabel: replay.actionLabel,
      instruction: entry.step.instruction,
      status: replay.status,
      statusLabel: replay.statusLabel,
      orderTime,
      orderLabel: orderTime === null ? "时间未知" : formatTime(orderTime),
      orderUncertain,
      phase: entry.step.phase,
      execName: entry.task?.execName ?? "",
      costMs: entry.task?.costMs ?? (entry.step.durationMs > 0 ? entry.step.durationMs : null),
      tokenTotal: entry.step.tokenIn + entry.step.tokenOut,
      error: entry.step.error,
      replay,
    };
  });

  const stepGroups = buildStepGroups(steps);
  const siteInfo = source.getSiteInfo(run.site);
  const historyRuns = source
    .listRuns()
    .filter((candidate) => candidate.site === run.site && candidate.runId !== run.runId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || compareChainIds(b.chainId, a.chainId));
  const history: HistoryRun[] = historyRuns.map((candidate) => {
    const attempts = findStepAttempts(source, candidate, "S6");
    return {
      chainId: candidate.chainId,
      runId: candidate.runId,
      status: candidate.status,
      statusLabel: runStatusLabel(candidate.status),
      createdAt: candidate.createdAt,
      createdAtLabel: formatDateTime(candidate.createdAt),
      failureSource: candidate.failureSource,
      s6Attempts: attempts,
      note: attempts.length > 0 ? `映射到 S6 提交动作 ${attempts.length} 次` : "未映射到 S6 提交动作",
    };
  });

  const stepDurationSum = source.listSteps(run.chainId).reduce((sum, item) => sum + (item.durationMs > 0 ? item.durationMs : 0), 0);
  const durationMs = run.durationMs > 0 ? run.durationMs : stepDurationSum;
  const methodType = normalizeMethodType(run.strategyType);
  const warnings = [...rawIndex.warnings];
  if (rawIndex.error) warnings.push(rawIndex.error);
  if (steps.length === 0) warnings.push("该运行没有步骤记录，无法回放动作");

  return {
    chainId: run.chainId,
    runId: run.runId,
    site: run.site,
    siteName: siteInfo?.name ?? run.site,
    purpose: run.purpose,
    purposeLabel: purposeLabel(run.purpose),
    status: run.status,
    statusLabel: runStatusLabel(run.status),
    failureSource: run.failureSource,
    createdAt: run.createdAt,
    createdAtLabel: formatDateTime(run.createdAt),
    strategyType: run.strategyType,
    methodLabel: METHOD_LABELS[methodType],
    strategy: run.strategy,
    methodologyVersion: run.methodologyVersion,
    deviceModel: run.deviceModel,
    browser: run.browser,
    channel: run.channel,
    resolution: run.resolution,
    dpr: run.dpr,
    tokenIn: run.tokenIn,
    tokenOut: run.tokenOut,
    durationMs,
    durationBasis: run.durationMs > 0 ? "chains.duration_ms" : "steps.duration_ms 合计（旧库链耗时为 0）",
    steps,
    stepGroups,
    stepDefs: STEP_DEFINITIONS,
    history,
    warnings,
    targetName: rawIndex.targetName,
  };
}
