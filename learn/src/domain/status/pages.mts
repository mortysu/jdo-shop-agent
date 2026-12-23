import { resolveRunEntries } from "../evidence/raw.mts";
import { assignStepCodes } from "../evidence/steps.mts";
import { buildVerification } from "../evidence/verification.mts";
import {
  METHOD_LABELS, PAGE_LABELS, PAGE_STATUS_LABELS, compareChainIds, normalizeMethodType,
  type LearningSource, type MatrixCell, type PageKind, type PageStatus, type RunRecord, type StepCode, type StepOverride,
} from "../types.mts";
import type { MethodRunFact } from "./methods.mts";

interface Observation {
  run: RunRecord;
  createdAt: number;
  stepCode: StepCode;
  seq: number;
  stepLogId: string;
  at: number;
}

interface Assertion extends Observation {
  page: PageKind;
  passed: boolean;
}

export interface RunAnalysis extends MethodRunFact {
  run: RunRecord;
  stepsCount: number;
  assertions: Assertion[];
  observations: Partial<Record<PageKind, Observation>>;
}

const BLOCKED_PATTERN = /403|captcha|login|egress|blocked|人机|登录|验证/i;
const assertionPages: Partial<Record<StepCode, PageKind>> = { S1: "home", S7: "list", S10: "detail" };

export function analyzeRun(source: LearningSource, run: RunRecord): RunAnalysis {
  const { entries } = resolveRunEntries(source, run);
  const overrides = source.getStepOverrides().get(run.runId) ?? new Map<number, StepOverride>();
  const codes = assignStepCodes(entries, overrides);
  const assertions: Assertion[] = [];
  const observations: RunAnalysis["observations"] = {};
  const createdAt = Date.parse(run.createdAt);
  let stepDuration = 0;

  for (const [index, { step, task, orderTime }] of entries.entries()) {
    if (step.durationMs > 0) stepDuration += step.durationMs;
    const stepCode = codes.get(step.id)?.code;
    if (!stepCode) continue;
    const page = assertionPages[stepCode];
    if (!page && stepCode !== "S8" && stepCode !== "S9") continue;
    const observation = {
      run, createdAt, stepCode, seq: step.seq, stepLogId: step.id,
      at: orderTime ?? (Number.isNaN(createdAt) ? 0 : createdAt),
    };
    if (stepCode === "S8" || stepCode === "S9") observations.list = observation;
    if (stepCode === "S9") observations.detail = observation;
    if (!page) continue;
    observations[page] = observation;
    if (step.actionType !== "assert" && step.actionType !== "wait") continue;
    const { assertionPassed } = buildVerification(entries, index, stepCode, step, task);
    if (assertionPassed !== null) assertions.push({ ...observation, page, passed: assertionPassed });
  }

  return {
    run, assertions, observations, stepsCount: entries.length,
    site: run.site, strategy: run.strategy, methodType: normalizeMethodType(run.strategyType),
    success: run.status === "success", tokenTotal: run.tokenIn + run.tokenOut,
    durationMs: run.durationMs > 0 ? run.durationMs : stepDuration,
  };
}

function compareEvidence(a: Observation, b: Observation): number {
  return a.createdAt - b.createdAt || compareChainIds(a.run.chainId, b.run.chainId)
    || a.at - b.at || a.seq - b.seq || compareChainIds(a.stepLogId, b.stepLogId);
}

export function buildCell(page: PageKind, analyses: RunAnalysis[]): MatrixCell {
  let latest: Assertion | undefined;
  let latestObserved: Observation | undefined;
  let passedCount = 0;
  let failedCount = 0;
  for (const { observations, assertions } of analyses) {
    const seen = observations[page];
    if (seen && (!latestObserved || compareEvidence(seen, latestObserved) >= 0)) latestObserved = seen;
    for (const event of assertions) {
      if (event.page !== page) continue;
      if (event.passed) passedCount++;
      else failedCount++;
      if (!latest || compareEvidence(event, latest) >= 0) latest = event;
    }
  }

  let status: PageStatus = "unexplored";
  let note = "无运行记录或尚未到达该页面";
  if (latest) {
    if (latest.passed) {
      status = "verified";
      note = "最近一次页面级断言通过";
    } else if (passedCount > 0) {
      status = "needs_recheck";
      note = "历史有通过记录，但最近一次页面断言未通过";
    } else if (latest.run.status === "failed" && BLOCKED_PATTERN.test(latest.run.failureSource)) {
      status = "blocked";
      note = "最近运行受 403、登录、人机验证或出口阻断，尚无可信页面结论";
    } else {
      status = "observed";
      note = "有页面级断言但未通过，尚无通过记录";
    }
  } else if (latestObserved) {
    status = "observed";
    note = "有动作或截图到达该页面，但没有页面级断言";
  }

  const latestEvidence = latest
    ? `运行 #${latest.run.chainId} · seq ${latest.seq} 断言${latest.passed ? "通过" : "未通过"}`
    : latestObserved
      ? `运行 #${latestObserved.run.chainId} · 仅观察，无页面断言`
      : "无运行证据";

  const evidence = latest ?? latestObserved ?? null;

  const methodType = evidence ? normalizeMethodType(evidence.run.strategyType) : "unknown";

  return {
    page,
    pageLabel: PAGE_LABELS[page],
    status,
    statusLabel: PAGE_STATUS_LABELS[status],
    methodType,
    methodLabel: METHOD_LABELS[methodType],
    latestEvidence,
    successCount: passedCount,
    failureCount: failedCount,
    observedChainId: evidence?.run.chainId ?? null,
    observedStep: evidence?.stepCode ?? null,
    observedSeq: evidence?.seq ?? null,
    observedStepLogId: evidence?.stepLogId ?? null,
    note,
  };
}

export function furthestVerified(pages: Record<PageKind, MatrixCell>): { code: StepCode | null; label: string } {
  if (pages.detail.status === "verified") return { code: "S10", label: "S10 确认详情" };
  if (pages.list.status === "verified") return { code: "S7", label: "S7 确认列表" };
  if (pages.home.status === "verified") return { code: "S1", label: "S1 打开主页" };
  return { code: null, label: "未验证" };
}
