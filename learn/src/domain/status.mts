import type { LearnConfig } from "../config.mts";
import {
  METHOD_LABELS, PAGE_KINDS, PAGE_STATUSES, PAGE_STATUS_LABELS, categoryGroup, compareChainIds,
  formatDateTime, purposeLabel, runStatusLabel,
  type LearningSource, type MatrixData, type MatrixFilters, type MatrixOptions, type MatrixRow,
  type MethodType, type RunSummary, type SiteDetailData, type SiteInfo,
} from "./types.mts";
import { analyzeRun, buildCell, furthestVerified, type RunAnalysis } from "./status/pages.mts";
import { METHOD_ORDER, aggregateOutcome, siteMethodStats, summarizeMethodOverviews } from "./status/methods.mts";
export { summarizeMethodOverviews, type MethodRunFact } from "./status/methods.mts";

const CATEGORY_LABELS: Record<string, string> = {
  shopping: "购物",
  reservation: "预约",
  other: "其他",
};

function newestFirst(a: RunAnalysis, b: RunAnalysis): number {
  return Date.parse(b.run.createdAt) - Date.parse(a.run.createdAt) || compareChainIds(b.run.chainId, a.run.chainId);
}

function buildRow(site: SiteInfo, analyses: RunAnalysis[]): MatrixRow {
  const latestRun = analyses[0]?.run;
  const methodType: MethodType = analyses[0]?.methodType ?? (site.channel === "api" ? "api" : "unknown");
  const methodLabel = !latestRun && site.channel === "api" ? "API（配置，未运行）" : METHOD_LABELS[methodType];
  const attemptedMethods = METHOD_ORDER.filter(type => analyses.some(run => run.methodType === type));
  const pages = {
    home: buildCell("home", analyses),
    list: buildCell("list", analyses),
    detail: buildCell("detail", analyses),
  };
  const furthest = furthestVerified(pages);
  const { successRuns: successCount, p75Ms: p75, tokenPerSuccess } = aggregateOutcome(analyses);
  const timedCount = analyses.filter(run => run.success && run.durationMs > 0).length;
  const methodStats = siteMethodStats(analyses, attemptedMethods);
  const bestMethod = methodStats.find((item) => item.p75Ms !== null) ?? null;
  const bestP75 = bestMethod?.p75Ms ?? null;
  const preferredMethod = "探索中";
  const preferredMethodBasis = "有效独立任务与评分口径尚未采集，暂不推荐首选方法（历史最快仅作参考，不等于首选）";
  const historicalFastestMethod = bestMethod && bestP75 !== null ? bestMethod.label : "暂无";
  const historicalFastestBasis =
    bestMethod && bestP75 !== null
      ? `历史最快（仅参考）：按成功耗时 P75 最短 ${bestMethod.label} ${bestP75 >= 1000 ? `${(bestP75 / 1000).toFixed(2)} 秒` : `${Math.round(bestP75)} ms`}（成功 ${bestMethod.successRuns} 次运行，未做有效任务去重）`
      : "暂无成功耗时样本，历史最快暂缺";
  const latestFailure = analyses.find(item => item.run.status === "failed")?.run;
  const recentIssue = latestFailure
    ? `运行 #${latestFailure.chainId}：${latestFailure.failureSource || "失败未记录原因"}`
    : null;

  let lastVerifiedMs: number | null = null;
  for (const { assertions } of analyses) {
    for (const event of assertions) {
      if (event.passed && (lastVerifiedMs === null || event.at > lastVerifiedMs)) lastVerifiedMs = event.at;
    }
  }
  const lastRunMs = latestRun ? Date.parse(latestRun.createdAt) : null;
  const lastActivityMs = Math.max(lastVerifiedMs ?? 0, lastRunMs && !Number.isNaN(lastRunMs) ? lastRunMs : 0);
  const purpose = latestRun?.purpose ?? (site.categoryGroup === "reservation" ? "reservation" : site.categoryGroup === "shopping" ? "shopping" : "");
  const category = site.category || (purpose === "shopping" ? "shopping" : purpose.startsWith("reservation") ? "reservation" : "unknown");
  const group = categoryGroup(category);
  const deviceModel = latestRun?.deviceModel && latestRun.deviceModel.trim() !== "" ? latestRun.deviceModel : null;

  const notes = ["有效任务去重口径尚未采集，成功数仅为运行级统计"];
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
    validCount: null,
    validNote: "有效任务去重口径尚未采集",
    p75Ms: p75,
    p75Basis: p75 === null ? "样本不足" : `成功运行 ${timedCount} 个；链耗时缺失时用步骤耗时合计`,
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
  const days = filters.since === "24h" ? 1 : filters.since === "7d" ? 7 : filters.since === "30d" ? 30 : null;
  const query = filters.site?.trim().toLowerCase();
  const { methodType, pageStatus, device, layout } = filters;
  return rows.filter(row => {
    if (query && !row.site.toLowerCase().includes(query) && !row.siteName.toLowerCase().includes(query)) return false;
    if (filters.category && row.categoryGroup !== filters.category) return false;
    if (methodType === "unknown") {
      if (row.attemptedMethods.length) return false;
    } else if (methodType && !row.attemptedMethods.some(type => type === methodType)) return false;
    if (pageStatus && !PAGE_KINDS.some(page => row.pages[page].status === pageStatus)) return false;
    if (device && row.deviceModel !== (device === "unknown" ? null : device)) return false;
    if (layout && row.layout !== (layout === "unknown" ? null : layout)) return false;
    return days === null || (row.lastActivityAt !== null && now - Date.parse(row.lastActivityAt) <= days * 86400000);
  });
}

function buildOptions(rows: MatrixRow[]): MatrixOptions {
  const sites = rows.map((row) => ({ value: row.site, label: `${row.siteName} · ${row.site}` }));
  const categories = [
    { value: "shopping", label: "购物" },
    { value: "reservation", label: "预约" },
  ];
  const deviceSet = new Set<string>();
  const methodSet = new Set<MethodType>();
  let hasUnattempted = false;
  for (const row of rows) {
    if (row.deviceModel) deviceSet.add(row.deviceModel);
    if (row.attemptedMethods.length === 0) hasUnattempted = true;
    for (const type of row.attemptedMethods) methodSet.add(type);
  }
  const devices = [...deviceSet].sort().map((value) => ({ value, label: value }));
  devices.push({ value: "unknown", label: "尚未采集" });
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

export function buildMatrix(
  source: LearningSource,
  _config: LearnConfig,
  filters: MatrixFilters = {},
  now: number = Date.now(),
): MatrixData {
  const sites = source.listSiteInfos();
  const analyses = source.listRuns().map(run => analyzeRun(source, run));
  const bySite = new Map<string, RunAnalysis[]>();
  for (const analysis of analyses) {
    const group = bySite.get(analysis.site);
    if (group) group.push(analysis);
    else bySite.set(analysis.site, [analysis]);
  }
  const allRows = sites.map(site => buildRow(site, (bySite.get(site.site) ?? []).sort(newestFirst)));
  allRows.sort((a, b) => {
    if (a.lastActivityAt && b.lastActivityAt) return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
    if (a.lastActivityAt) return -1;
    if (b.lastActivityAt) return 1;
    return a.site.localeCompare(b.site);
  });
  const rows = applyFilters(allRows, filters, now);
  const methods = summarizeMethodOverviews(analyses);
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

function defaultRun(summaries: RunSummary[]): RunSummary | undefined {
  return summaries.reduce<RunSummary | undefined>((best, run) => {
    if (!best) return run;
    if ((run.stepsCount > 0) !== (best.stepsCount > 0)) return run.stepsCount > 0 ? run : best;
    if ((run.status === "success") !== (best.status === "success")) return run.status === "success" ? run : best;
    const diff = (Date.parse(run.createdAt) || 0) - (Date.parse(best.createdAt) || 0);
    return (diff || compareChainIds(run.chainId, best.chainId)) > 0 ? run : best;
  }, undefined);
}

export function buildSiteDetail(
  source: LearningSource,
  _config: LearnConfig,
  siteKey: string,
  now: number = Date.now(),
): SiteDetailData | null {
  const site = source.getSiteInfo(siteKey);
  if (!site) return null;
  const analyses = source.listRuns()
    .filter(run => run.site === siteKey)
    .map(run => analyzeRun(source, run))
    .sort(newestFirst);
  const summaries: RunSummary[] = analyses.map(({ run, stepsCount, tokenTotal }) => ({
    chainId: run.chainId,
    runId: run.runId,
    status: run.status,
    statusLabel: runStatusLabel(run.status),
    createdAt: run.createdAt,
    createdAtLabel: formatDateTime(run.createdAt),
    failureSource: run.failureSource,
    purposeLabel: purposeLabel(run.purpose),
    stepsCount,
    tokenTotal,
  }));
  const selected = defaultRun(summaries);
  const notes: string[] = [];
  if (!selected) notes.push("该站点尚无运行记录；矩阵中显示为未探索。");
  else if (!selected.stepsCount) notes.push("所选运行没有步骤记录，无法回放动作。");
  return {
    generatedAt: new Date(now).toISOString(),
    site,
    runs: summaries,
    selectedChainId: selected?.chainId ?? null,
    matrixRow: buildRow(site, analyses),
    notes,
  };
}
