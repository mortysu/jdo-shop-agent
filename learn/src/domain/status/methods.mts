import { percentile75 } from "../geometry.mts";
import {
  METHOD_LABELS, type ChainOverview, type MethodOverview, type MethodType, type SiteMethodStat,
} from "../types.mts";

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

export const METHOD_ORDER = METHOD_OVERVIEW_META.map(item => item.methodType);

function chainBaseName(strategy: string): string {
  const base = strategy.replace(/[（(].*$/, "").trim();
  return base === "" ? "未命名链路" : base;
}

type OutcomeStats = Pick<ChainOverview, "successRuns" | "p75Ms" | "minMs" | "maxMs" | "tokenPerSuccess">;

export function aggregateOutcome(runs: MethodRunFact[]): OutcomeStats {
  let successRuns = 0;
  let tokens = 0;
  let minMs = Infinity;
  let maxMs = 0;
  const durations: number[] = [];
  for (const { success, durationMs, tokenTotal } of runs) {
    if (!success) continue;
    successRuns++;
    tokens += tokenTotal;
    if (!Number.isFinite(durationMs) || durationMs <= 0) continue;
    durations.push(durationMs);
    minMs = Math.min(minMs, durationMs);
    maxMs = Math.max(maxMs, durationMs);
  }
  return {
    successRuns,
    p75Ms: percentile75(durations),
    minMs: durations.length ? minMs : null,
    maxMs: durations.length ? maxMs : null,
    tokenPerSuccess: successRuns ? tokens / successRuns : null,
  };
}

export function siteMethodStats(facts: MethodRunFact[], attempted: MethodType[]): SiteMethodStat[] {
  const stats: SiteMethodStat[] = [];
  for (const methodType of attempted) {
    const { successRuns, p75Ms, tokenPerSuccess } = aggregateOutcome(facts.filter(fact => fact.methodType === methodType));
    if (successRuns) stats.push({ methodType, label: METHOD_LABELS[methodType], successRuns, p75Ms, tokenPerSuccess });
  }
  return stats.sort(
    (a, b) => (a.p75Ms ?? Infinity) - (b.p75Ms ?? Infinity)
      || b.successRuns - a.successRuns || a.label.localeCompare(b.label),
  );
}

function markFastest(items: Pick<ChainOverview, "successRuns" | "p75Ms" | "isFastest">[]): void {
  const timed = items.filter(item => item.p75Ms !== null && item.successRuns > 0);
  const best = timed.reduce((min, item) => Math.min(min, item.p75Ms ?? Infinity), Infinity);
  for (const item of timed) item.isFastest = item.p75Ms === best;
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
      ...total,
      siteCount: new Set(runs.filter((run) => run.success).map((run) => run.site)).size,
      attemptedSiteCount: new Set(runs.map((run) => run.site)).size,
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
  markFastest(methods);
  markFastest(methods.flatMap(method => method.chains));
  for (const method of methods) {
    method.chains.sort((a, b) => Number(b.isFastest) - Number(a.isFastest));
  }
  return methods;
}
