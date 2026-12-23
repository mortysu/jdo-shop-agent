import { buildRunDetail } from "./evidence.mts";
import { percentile75 } from "./geometry.mts";
import {
  METHOD_LABELS,
  PAGE_KINDS,
  PAGE_LABELS,
  PAGE_STATUSES,
  PAGE_STATUS_LABELS,
  categoryGroup,
  compareChainIds,
  formatDateTime,
  normalizeMethodType,
  purposeLabel,
  runStatusLabel,
  type ChainOverview,
  type LearningSource,
  type MatrixCell,
  type MatrixData,
  type MatrixFilters,
  type MatrixOptions,
  type MatrixRow,
  type MethodOverview,
  type MethodType,
  type PageKind,
  type PageStatus,
  type RunDetail,
  type RunRecord,
  type RunSummary,
  type SiteDetailData,
  type SiteInfo,
  type SiteMethodStat,
  type StepCode,
  type StepView,
} from "./types.mts";
import type { LearnConfig } from "../config.mts";

interface PageEvent {
  page: PageKind;
  chainId: string;
  runId: string;
  stepCode: StepCode;
  seq: number;
  stepLogId: string;
  passed: boolean;
  at: number;
}

interface PageObservation {
  page: PageKind;
  chainId: string;
  runId: string;
  stepCode: StepCode;
  seq: number;
  stepLogId: string;
  at: number;
}

interface RunAnalysis {
  run: RunRecord;
  detail: RunDetail;
  events: PageEvent[];
  observedPages: Map<PageKind, PageObservation>;
  blocked: boolean;
  durationMs: number;
}

const BLOCKED_PATTERN = /403|captcha|login|egress|blocked|人机|登录|验证/i;
const METHOD_ORDER: readonly MethodType[] = ["api", "dom", "gui"];
const CATEGORY_LABELS: Record<string, string> = {
  shopping: "购物",
  reservation: "预约",
  other: "其他",
};

function isBlockedRun(run: RunRecord): boolean {
  return run.status === "failed" && BLOCKED_PATTERN.test(run.failureSource);
}

function analyzeRun(source: LearningSource, run: RunRecord, config: LearnConfig): RunAnalysis {
  const detail = buildRunDetail(source, run, config);
  const events: PageEvent[] = [];
  const observedPages = new Map<PageKind, PageObservation>();
  const createdMs = Date.parse(run.createdAt);
  const fallbackAt = Number.isNaN(createdMs) ? 0 : createdMs;
  const recordObservation = (page: PageKind, step: StepView): void => {
    if (step.stepCode === null) return;
    observedPages.set(page, {
      page,
      chainId: run.chainId,
      runId: run.runId,
      stepCode: step.stepCode,
      seq: step.seq,
      stepLogId: step.id,
      at: step.orderTime ?? fallbackAt,
    });
  };
  for (const step of detail.steps) {
    if (step.stepCode === "S1") recordObservation("home", step);
    if (step.stepCode === "S7" || step.stepCode === "S8" || step.stepCode === "S9") recordObservation("list", step);
    if (step.stepCode === "S9" || step.stepCode === "S10") recordObservation("detail", step);

    if (step.stepCode !== "S1" && step.stepCode !== "S7" && step.stepCode !== "S10") continue;
    if (step.actionType !== "assert" && step.actionType !== "wait") continue;
    const passed = step.replay.verification.assertionPassed;
    if (passed === null) continue;
    const page: PageKind = step.stepCode === "S1" ? "home" : step.stepCode === "S7" ? "list" : "detail";
    events.push({
      page,
      chainId: run.chainId,
      runId: run.runId,
      stepCode: step.stepCode,
      seq: step.seq,
      stepLogId: step.id,
      passed,
      at: step.orderTime ?? fallbackAt,
    });
  }
  return {
    run,
    detail,
    events,
    observedPages,
    blocked: isBlockedRun(run),
    durationMs: detail.durationMs,
  };
}

function analyzeSiteRuns(source: LearningSource, config: LearnConfig, site: string): RunAnalysis[] {
  const runs = source
    .listRuns()
    .filter((run) => run.site === site)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || compareChainIds(a.chainId, b.chainId));
  return runs.map((run) => analyzeRun(source, run, config));
}

function buildCell(page: PageKind, analyses: RunAnalysis[]): MatrixCell {
  const events = analyses
    .flatMap((analysis) => analysis.events.filter((event) => event.page === page))
    .sort((a, b) => {
      const runA = analyses.find((item) => item.run.chainId === a.chainId);
      const runB = analyses.find((item) => item.run.chainId === b.chainId);
      const createdA = runA ? Date.parse(runA.run.createdAt) : 0;
      const createdB = runB ? Date.parse(runB.run.createdAt) : 0;
      return createdA - createdB || compareChainIds(a.chainId, b.chainId) || a.at - b.at || a.seq - b.seq || compareChainIds(a.stepLogId, b.stepLogId);
    });
  const observed = analyses
    .map((analysis) => analysis.observedPages.get(page) ?? null)
    .filter((item): item is PageObservation => item !== null)
    .sort((a, b) => {
      const runA = analyses.find((item) => item.run.chainId === a.chainId);
      const runB = analyses.find((item) => item.run.chainId === b.chainId);
      const createdA = runA ? Date.parse(runA.run.createdAt) : 0;
      const createdB = runB ? Date.parse(runB.run.createdAt) : 0;
      return createdA - createdB || compareChainIds(a.chainId, b.chainId) || a.at - b.at || a.seq - b.seq || compareChainIds(a.stepLogId, b.stepLogId);
    });
  const passedCount = events.filter((event) => event.passed).length;
  const failedCount = events.filter((event) => !event.passed).length;
  const latest = events.length > 0 ? events[events.length - 1] : undefined;
  const latestObserved = observed.length > 0 ? observed[observed.length - 1] : undefined;

  let status: PageStatus = "unexplored";
  let note = "无运行记录或尚未到达该页面";
  if (latest) {
    const latestAnalysis = analyses.find((analysis) => analysis.run.chainId === latest.chainId);
    if (latest.passed) {
      status = "verified";
      note = "最近一次页面级断言通过";
    } else if (passedCount > 0) {
      status = "needs_recheck";
      note = "历史有通过记录，但最近一次页面断言未通过";
    } else if (latestAnalysis?.blocked) {
      status = "blocked";
      note = "最近运行受 403、登录、人机验证或出口阻断，尚无可信页面结论";
    } else {
      status = "observed";
      note = "有页面级断言但未通过，尚无通过记录";
    }
  } else if (observed.length > 0) {
    status = "observed";
    note = "有动作或截图到达该页面，但没有页面级断言";
  }

  const latestEvidence = latest
    ? `运行 #${latest.chainId} · seq ${latest.seq} 断言${latest.passed ? "通过" : "未通过"}`
    : latestObserved
      ? `运行 #${latestObserved.chainId} · 仅观察，无页面断言`
      : "无运行证据";

  const evidence = latest ?? latestObserved ?? null;

  const evidenceRun = evidence ? (analyses.find((analysis) => analysis.run.chainId === evidence.chainId)?.run ?? null) : null;
  const evidenceMethodType: MethodType = evidenceRun ? normalizeMethodType(evidenceRun.strategyType) : "unknown";
  const evidenceMethodLabel = evidenceMethodType === "unknown" ? METHOD_LABELS.unknown : METHOD_LABELS[evidenceMethodType];

  return {
    page,
    pageLabel: PAGE_LABELS[page],
    status,
    statusLabel: PAGE_STATUS_LABELS[status],
    methodType: evidenceMethodType,
    methodLabel: evidenceMethodLabel,
    latestEvidence,
    successCount: passedCount,
    failureCount: failedCount,
    observedChainId: evidence?.chainId ?? null,
    observedStep: evidence?.stepCode ?? null,
    observedSeq: evidence?.seq ?? null,
    observedStepLogId: evidence?.stepLogId ?? null,
    note,
  };
}

function furthestVerified(pages: Record<PageKind, MatrixCell>): { code: StepCode | null; label: string } {
  if (pages.detail.status === "verified") return { code: "S10", label: "S10 确认详情" };
  if (pages.list.status === "verified") return { code: "S7", label: "S7 确认列表" };
  if (pages.home.status === "verified") return { code: "S1", label: "S1 打开主页" };
  return { code: null, label: "未验证" };
}

function buildRow(source: LearningSource, config: LearnConfig, site: SiteInfo, runs: RunRecord[]): MatrixRow {
  const analyses = analyzeSiteRuns(source, config, site.site);
  const sortedRuns = [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || compareChainIds(b.chainId, a.chainId));
  const latestRun = sortedRuns[0] ?? null;
  const hasRuns = sortedRuns.length > 0;
  const methodType: MethodType = latestRun
    ? normalizeMethodType(latestRun.strategyType)
    : site.channel === "api"
      ? "api"
      : "unknown";
  const methodLabel = !hasRuns && site.channel === "api" ? "API（配置，未运行）" : METHOD_LABELS[methodType];
  const attemptedSet = new Set<MethodType>();
  for (const analysis of analyses) {
    const type = normalizeMethodType(analysis.run.strategyType);
    if (type !== "unknown") attemptedSet.add(type);
  }
  const attemptedMethods = METHOD_ORDER.filter((type) => attemptedSet.has(type));

  const pages = {
    home: buildCell("home", analyses),
    list: buildCell("list", analyses),
    detail: buildCell("detail", analyses),
  } satisfies Record<PageKind, MatrixCell>;

  const furthest = furthestVerified(pages);
  const successful = sortedRuns.filter((run) => run.status === "success");
  const successCount = successful.length;
  const validCount: number | null = null;
  const successDurations = analyses
    .filter((analysis) => analysis.run.status === "success" && analysis.durationMs > 0)
    .map((analysis) => analysis.durationMs);
  const p75 = percentile75(successDurations);
  const successfulTokens = successful.reduce((sum, run) => sum + run.tokenIn + run.tokenOut, 0);
  const tokenPerSuccess = successCount > 0 ? successfulTokens / successCount : null;
  const statsByMethod = new Map<MethodType, RunAnalysis[]>();
  for (const analysis of analyses) {
    const type = normalizeMethodType(analysis.run.strategyType);
    if (type === "unknown") continue;
    const bucket = statsByMethod.get(type);
    if (bucket) bucket.push(analysis);
    else statsByMethod.set(type, [analysis]);
  }
  const methodStats: SiteMethodStat[] = [];
  for (const [type, list] of statsByMethod) {
    const okRuns = list.filter((analysis) => analysis.run.status === "success");
    if (okRuns.length === 0) continue;
    const durations = okRuns.map((analysis) => analysis.durationMs).filter((value) => Number.isFinite(value) && value > 0);
    const tokens = okRuns.reduce((sum, analysis) => sum + analysis.run.tokenIn + analysis.run.tokenOut, 0);
    methodStats.push({
      methodType: type,
      label: METHOD_LABELS[type],
      successRuns: okRuns.length,
      p75Ms: percentile75(durations),
      tokenPerSuccess: tokens / okRuns.length,
    });
  }
  methodStats.sort(
    (a, b) =>
      (a.p75Ms ?? Number.POSITIVE_INFINITY) - (b.p75Ms ?? Number.POSITIVE_INFINITY) ||
      b.successRuns - a.successRuns ||
      a.label.localeCompare(b.label),
  );
  const bestMethod = methodStats.find((item) => item.p75Ms !== null) ?? null;
  const bestP75 = bestMethod?.p75Ms ?? null;
  const preferredMethod = "探索中";
  const preferredMethodBasis = "有效独立任务与评分口径尚未采集，暂不推荐首选方法（历史最快仅作参考，不等于首选）";
  const historicalFastestMethod = bestMethod && bestP75 !== null ? bestMethod.label : "暂无";
  const historicalFastestBasis =
    bestMethod && bestP75 !== null
      ? `历史最快（仅参考）：按成功耗时 P75 最短 ${bestMethod.label} ${bestP75 >= 1000 ? `${(bestP75 / 1000).toFixed(2)} 秒` : `${Math.round(bestP75)} ms`}（成功 ${bestMethod.successRuns} 次运行，未做有效任务去重）`
      : "暂无成功耗时样本，历史最快暂缺";
  const failedRuns = sortedRuns.filter((run) => run.status === "failed");
  const latestFailure = failedRuns[0] ?? null;
  const recentIssue = latestFailure
    ? `运行 #${latestFailure.chainId}：${latestFailure.failureSource || "失败未记录原因"}`
    : null;

  const passedEvents = analyses.flatMap((analysis) => analysis.events.filter((event) => event.passed));
  const lastVerifiedMs = passedEvents.length > 0 ? Math.max(...passedEvents.map((event) => event.at)) : null;
  const lastRunMs = latestRun ? Date.parse(latestRun.createdAt) : null;
  const lastActivityMs = Math.max(lastVerifiedMs ?? 0, lastRunMs && !Number.isNaN(lastRunMs) ? lastRunMs : 0);
  const purpose = latestRun?.purpose ?? (site.categoryGroup === "reservation" ? "reservation" : site.categoryGroup === "shopping" ? "shopping" : "");
  const category = site.category || (purpose === "shopping" ? "shopping" : purpose.startsWith("reservation") ? "reservation" : "unknown");
  const group = categoryGroup(category);
  const deviceModel = latestRun?.deviceModel && latestRun.deviceModel.trim() !== "" ? latestRun.deviceModel : null;

  const notes: string[] = [];
  if (validCount === null) notes.push("有效任务去重口径尚未采集，成功数仅为运行级统计");
  if (latestRun && latestRun.durationMs <= 0) notes.push("链 duration_ms 为 0，耗时用步骤耗时合计推导");
  if (p75 === null) notes.push("没有可用的成功耗时样本");
  if (deviceModel === null) notes.push("设备字段尚未采集");
  notes.push("布局字段尚未采集");

  return {
    site: site.site,
    siteName: site.name,
    category,
    categoryLabel: CATEGORY_LABELS[group] ?? "其他",
    categoryGroup: group,
    purpose,
    purposeLabel: purposeLabel(purpose),
    deviceModel,
    layout: null,
    methodType,
    methodLabel,
    attemptedMethods,
    pages,
    furthestVerifiedStep: furthest.code,
    furthestVerifiedLabel: furthest.label,
    preferredMethod,
    preferredMethodBasis,
    historicalFastestMethod,
    historicalFastestBasis,
    methodStats,
    successCount,
    validCount,
    validNote: "有效任务去重口径尚未采集",
    p75Ms: p75,
    p75Basis: p75 === null ? "样本不足" : `成功运行 ${successDurations.length} 个；链耗时缺失时用步骤耗时合计`,
    tokenPerSuccess,
    tokenBasis: "运行级粗算：成功运行 Token 合计 ÷ 成功运行数，非评分口径",
    recentIssue,
    recentIssueChainId: latestFailure?.chainId ?? null,
    lastVerifiedAt: lastVerifiedMs === null ? null : new Date(lastVerifiedMs).toISOString(),
    lastVerifiedLabel: lastVerifiedMs === null ? null : formatDateTime(lastVerifiedMs),
    lastRunAt: latestRun ? latestRun.createdAt : null,
    lastActivityAt: lastActivityMs > 0 ? new Date(lastActivityMs).toISOString() : null,
    notes,
  };
}

function applyFilters(rows: MatrixRow[], filters: MatrixFilters, now: number): MatrixRow[] {
  const sinceMs = filters.since === "24h" ? 24 * 3600 * 1000 : filters.since === "7d" ? 7 * 24 * 3600 * 1000 : filters.since === "30d" ? 30 * 24 * 3600 * 1000 : null;
  return rows.filter((row) => {
    if (filters.site) {
      const q = filters.site.trim().toLowerCase();
      if (!row.site.toLowerCase().includes(q) && !row.siteName.toLowerCase().includes(q)) return false;
    }
    if (filters.category && row.categoryGroup !== filters.category) return false;
    if (filters.methodType) {
      if (filters.methodType === "unknown") {
        if (row.attemptedMethods.length > 0) return false;
      } else if (!row.attemptedMethods.some((type) => type === filters.methodType)) {
        return false;
      }
    }
    if (filters.pageStatus) {
      if (!PAGE_KINDS.some((page) => row.pages[page].status === filters.pageStatus)) return false;
    }
    if (filters.device) {
      if (filters.device === "unknown") {
        if (row.deviceModel !== null) return false;
      } else if (row.deviceModel !== filters.device) {
        return false;
      }
    }
    if (filters.layout) {
      if (filters.layout === "unknown") {
        if (row.layout !== null) return false;
      } else if (row.layout !== filters.layout) {
        return false;
      }
    }
    if (sinceMs !== null) {
      const last = row.lastActivityAt ? Date.parse(row.lastActivityAt) : Number.NaN;
      if (Number.isNaN(last) || now - last > sinceMs) return false;
    }
    return true;
  });
}

function buildOptions(rows: MatrixRow[]): MatrixOptions {
  const sites = rows.map((row) => ({ value: row.site, label: `${row.siteName} · ${row.site}` }));
  const categories = [
    { value: "shopping", label: "购物" },
    { value: "reservation", label: "预约" },
  ];
  const deviceSet = new Set<string>();
  for (const row of rows) if (row.deviceModel) deviceSet.add(row.deviceModel);
  const devices = [...deviceSet].sort().map((value) => ({ value, label: value }));
  devices.push({ value: "unknown", label: "尚未采集" });
  const methodSet = new Set<MethodType>();
  let hasUnattempted = false;
  for (const row of rows) {
    if (row.attemptedMethods.length === 0) hasUnattempted = true;
    for (const type of row.attemptedMethods) methodSet.add(type);
  }
  const methods: Array<{ value: string; label: string }> = METHOD_ORDER.filter((type) => methodSet.has(type)).map((type) => ({
    value: type,
    label: METHOD_LABELS[type],
  }));
  if (hasUnattempted) methods.push({ value: "unknown", label: METHOD_LABELS.unknown });
  return {
    sites,
    categories,
    devices,
    methods,
    pageStatuses: PAGE_STATUSES.map((value) => ({ value, label: PAGE_STATUS_LABELS[value] })),
    layouts: [{ value: "unknown", label: "尚未采集" }],
  };
}

export interface MethodRunFact {
  methodType: MethodType;
  strategy: string;
  site: string;
  success: boolean;
  durationMs: number;
  tokenTotal: number;
}

const METHOD_OVERVIEW_META: Array<{ methodType: MethodType; title: string; tagline: string }> = [
  { methodType: "api", title: "API 接口", tagline: "直连接口，不走界面与模型" },
  { methodType: "dom", title: "DOM 解析", tagline: "解析网页结构，不调视觉模型" },
  { methodType: "gui", title: "GUI 视觉", tagline: "看屏点击，无接口也能兜底" },
];

function chainBaseName(strategy: string): string {
  const base = strategy.replace(/[（(].*$/, "").trim();
  return base === "" ? "未命名链路" : base;
}

interface OutcomeStats {
  successRuns: number;
  p75Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  tokenPerSuccess: number | null;
}

function aggregateOutcome(runs: MethodRunFact[]): OutcomeStats {
  const successful = runs.filter((run) => run.success);
  const durations = successful.map((run) => run.durationMs).filter((value) => Number.isFinite(value) && value > 0);
  const tokens = successful.reduce((sum, run) => sum + run.tokenTotal, 0);
  return {
    successRuns: successful.length,
    p75Ms: percentile75(durations),
    minMs: durations.length > 0 ? Math.min(...durations) : null,
    maxMs: durations.length > 0 ? Math.max(...durations) : null,
    tokenPerSuccess: successful.length > 0 ? tokens / successful.length : null,
  };
}

export function summarizeMethodOverviews(facts: MethodRunFact[]): MethodOverview[] {
  const methods: MethodOverview[] = [];
  for (const meta of METHOD_OVERVIEW_META) {
    const runs = facts.filter((fact) => fact.methodType === meta.methodType);
    if (runs.length === 0) continue;
    const total = aggregateOutcome(runs);
    const chainMap = new Map<string, MethodRunFact[]>();
    for (const run of runs) {
      const name = chainBaseName(run.strategy);
      const bucket = chainMap.get(name);
      if (bucket) bucket.push(run);
      else chainMap.set(name, [run]);
    }
    const chains: ChainOverview[] = [...chainMap.entries()].map(([strategy, items]) => ({
      strategy,
      runs: items.length,
      ...aggregateOutcome(items),
      isFastest: false,
    }));
    chains.sort(
      (a, b) =>
        b.successRuns - a.successRuns ||
        (a.p75Ms ?? Number.POSITIVE_INFINITY) - (b.p75Ms ?? Number.POSITIVE_INFINITY) ||
        b.runs - a.runs ||
        a.strategy.localeCompare(b.strategy),
    );
    methods.push({
      methodType: meta.methodType,
      label: METHOD_LABELS[meta.methodType],
      title: meta.title,
      tagline: meta.tagline,
      totalRuns: runs.length,
      successRuns: total.successRuns,
      siteCount: new Set(runs.filter((run) => run.success).map((run) => run.site)).size,
      attemptedSiteCount: new Set(runs.map((run) => run.site)).size,
      p75Ms: total.p75Ms,
      minMs: total.minMs,
      maxMs: total.maxMs,
      tokenPerSuccess: total.tokenPerSuccess,
      speedupVsGui: null,
      tokenSavingVsGui: null,
      isFastest: false,
      chains,
      basis: "成功运行耗时 P75（链耗时缺失时用步骤耗时合计）与每成功 Token（成功运行合计 ÷ 成功次数）",
    });
  }
  const gui = methods.find((item) => item.methodType === "gui") ?? null;
  for (const method of methods) {
    if (method.methodType === "gui") continue;
    if (gui && method.p75Ms !== null && gui.p75Ms !== null && method.p75Ms > 0) {
      method.speedupVsGui = gui.p75Ms / method.p75Ms;
    }
    if (gui && method.tokenPerSuccess !== null && gui.tokenPerSuccess !== null && gui.tokenPerSuccess > 0) {
      method.tokenSavingVsGui = Math.max(0, Math.min(1, 1 - method.tokenPerSuccess / gui.tokenPerSuccess));
    }
  }
  const timedMethods = methods.filter((item) => item.p75Ms !== null && item.successRuns > 0);
  if (timedMethods.length > 0) {
    const best = Math.min(...timedMethods.map((item) => item.p75Ms ?? Number.POSITIVE_INFINITY));
    for (const item of timedMethods) if (item.p75Ms === best) item.isFastest = true;
  }
  const timedChains = methods.flatMap((item) => item.chains).filter((chain) => chain.p75Ms !== null && chain.successRuns > 0);
  if (timedChains.length > 0) {
    const best = Math.min(...timedChains.map((chain) => chain.p75Ms ?? Number.POSITIVE_INFINITY));
    for (const chain of timedChains) if (chain.p75Ms === best) chain.isFastest = true;
  }
  for (const method of methods) {
    method.chains.sort((a, b) => Number(b.isFastest) - Number(a.isFastest));
  }
  return methods;
}

function collectMethodFacts(source: LearningSource, runs: RunRecord[]): MethodRunFact[] {
  const facts: MethodRunFact[] = [];
  for (const run of runs) {
    const methodType = normalizeMethodType(run.strategyType);
    if (methodType === "unknown") continue;
    const stepSum =
      run.durationMs > 0
        ? 0
        : source.listSteps(run.chainId).reduce((sum, item) => sum + (item.durationMs > 0 ? item.durationMs : 0), 0);
    facts.push({
      methodType,
      strategy: run.strategy,
      site: run.site,
      success: run.status === "success",
      durationMs: run.durationMs > 0 ? run.durationMs : stepSum,
      tokenTotal: run.tokenIn + run.tokenOut,
    });
  }
  return facts;
}

export function buildMatrix(
  source: LearningSource,
  config: LearnConfig,
  filters: MatrixFilters = {},
  now: number = Date.now(),
): MatrixData {
  const sites = source.listSiteInfos();
  const runs = source.listRuns();
  const allRows = sites.map((site) => buildRow(source, config, site, runs.filter((run) => run.site === site.site)));
  allRows.sort((a, b) => {
    if (a.lastActivityAt && b.lastActivityAt) return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
    if (a.lastActivityAt) return -1;
    if (b.lastActivityAt) return 1;
    return a.site.localeCompare(b.site);
  });
  const rows = applyFilters(allRows, filters, now);
  const methods = summarizeMethodOverviews(collectMethodFacts(source, runs));
  const notes = [
    "只读快照：不写库、不发布、不向设备发送动作。",
    "有效任务去重、排除原因与评分样本尚未结构化采集；本页成功/有效、P75、每成功 Token 均为运行级粗算。",
    "未选方案时「耗时 P75」「每成功 Token」按方案（API / DOM / GUI）分列；选中方案后只显示该方案的数据。",
    "「方法类型」筛选按站点实际尝试过该方法的运行判定（含只有失败记录的站点）；行内方法标签仍表示站点最近一次运行的技术。",
    "「当前首选方法」在有效独立任务去重与评分接入前固定为「探索中」；「历史最快」单列本站成功运行耗时 P75 最短的方案，仅作参考，不等于首选结论。",
    "方案对比按全部运行的方法类型分组（不受筛选影响）；链路名取运行实际使用的 strategy，括号里的变体说明归并到基础链路。",
    "首页断言通过只代表主页格；列表页、详情页各自需要页面级证据。",
  ];
  return {
    generatedAt: new Date(now).toISOString(),
    rows,
    total: rows.length,
    options: buildOptions(allRows),
    methods,
    notes,
  };
}

export function buildSiteDetail(
  source: LearningSource,
  config: LearnConfig,
  siteKey: string,
  now: number = Date.now(),
): SiteDetailData | null {
  const site = source.getSiteInfo(siteKey);
  if (!site) return null;
  const runs = source
    .listRuns()
    .filter((run) => run.site === siteKey)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || compareChainIds(b.chainId, a.chainId));
  const summaries: RunSummary[] = runs.map((run) => ({
    chainId: run.chainId,
    runId: run.runId,
    status: run.status,
    statusLabel: runStatusLabel(run.status),
    createdAt: run.createdAt,
    createdAtLabel: formatDateTime(run.createdAt),
    failureSource: run.failureSource,
    purposeLabel: purposeLabel(run.purpose),
    stepsCount: source.listSteps(run.chainId).length,
    tokenTotal: run.tokenIn + run.tokenOut,
  }));
  const selected = [...runs].sort((a, b) => {
    const stepsA = source.listSteps(a.chainId).length > 0 ? 1 : 0;
    const stepsB = source.listSteps(b.chainId).length > 0 ? 1 : 0;
    if (stepsA !== stepsB) return stepsB - stepsA;
    const successA = a.status === "success" ? 1 : 0;
    const successB = b.status === "success" ? 1 : 0;
    if (successA !== successB) return successB - successA;
    const timeA = Date.parse(a.createdAt);
    const timeB = Date.parse(b.createdAt);
    const safeA = Number.isNaN(timeA) ? 0 : timeA;
    const safeB = Number.isNaN(timeB) ? 0 : timeB;
    return safeB - safeA || compareChainIds(b.chainId, a.chainId);
  })[0] ?? null;
  const matrix = buildMatrix(source, config, {}, now);
  const matrixRow = matrix.rows.find((row) => row.site === siteKey) ?? null;
  const notes: string[] = [];
  if (runs.length === 0) notes.push("该站点尚无运行记录；矩阵中显示为未探索。");
  if (selected && source.listSteps(selected.chainId).length === 0) notes.push("所选运行没有步骤记录，无法回放动作。");
  return {
    generatedAt: new Date(now).toISOString(),
    site,
    runs: summaries,
    selectedChainId: selected?.chainId ?? null,
    matrixRow,
    notes,
  };
}
