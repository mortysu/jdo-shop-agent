import type { IncomingMessage } from "node:http";
import type { LearnConfig } from "../config.mts";
import type { LearningSource, RunRecord } from "../domain/types.mts";
import type { ChainCatalogResult } from "../domain/chain-types.mts";
import { buildRunDetail } from "../domain/evidence.mts";
import { ReviewError, actions, localCode, reviewedDataset, suggest, validateReview } from "../domain/attribution.mts";
import { identity, type AttributionStore } from "../sources/attribution-store.mts";
import type { ReviewState, RunReview } from "../../web/api.ts";

/** 业务库中已有正式绑定的日志由业务库独占；旧库无绑定概念。 */
function nativeIds(source: LearningSource, catalog: ChainCatalogResult): Set<string> {
  if (!catalog.available) return new Set();
  const pending = new Set(catalog.pending.runs.map(r => r.chainLogId));
  return new Set(source.listRuns().map(r => r.chainId).filter(id => !pending.has(id)));
}

/** 把本地确认结果合到原生目录；保留业务库已归属的运行，排除已撤回和换库重号记录。 */
export function withReviews(source: LearningSource, config: LearnConfig, store: AttributionStore, original: ChainCatalogResult) {
  const native = nativeIds(source,original);
  const active = store.active();
  const groups = new Map<string,Array<{ record: RunRecord; review: RunReview }>>();
  const reviewIndex: Record<string,string> = Object.create(null);
  for (const record of source.listRuns()) {
    const review = active.get(identity(record));
    if (!review || native.has(record.chainId)) continue;
    const code = localCode(review);
    if (original.chains.some(c=>c.chainCode===code)) continue;
    const group = groups.get(code) ?? [];
    group.push({record,review});
    groups.set(code,group);
    reviewIndex[record.chainId] = code;
  }
  const pending = original.pending.runs.filter(r => !reviewIndex[r.chainLogId]);
  const entries = Array.from(groups,([chainCode,items]) => ({
    chainCode, name:items[0].review.name, versions:1, boundRunCount:items.length,
    siteCount:new Set(items.map(i=>i.record.site)).size, functionCount:new Set(items.map(i=>i.review.functionCode)).size,
  }));
  const catalog = {
    ...original, available:original.available || entries.length>0, reason:entries.length?"":original.reason,
    chains:[...original.chains,...entries], pending:{ count:pending.length, runs:pending },
    reviewIndex, nativeRuns:[...native],
  };
  /** 只展开用户点开的版本，目录请求无需重新加载截图和回放。 */
  function dataset(code: string) {
    const items = groups.get(code);
    if (!items) return null;
    return reviewedDataset(items.map(({record,review}) => ({run:buildRunDetail(source,record,config),review})));
  }
  return {catalog,dataset};
}

/** 只接受同源本机 JSON 保存，限制请求体大小并给出明确的格式错误。 */
export async function readDecision(req: IncomingMessage): Promise<unknown> {
  const host = req.headers.host;
  if (!host || !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host) || req.headers.origin !== "http://"+host) {
    throw new ReviewError(403,"仅允许从本机工作区保存。");
  }
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") throw new ReviewError(415,"请使用 JSON 请求。");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 1_048_576) throw new ReviewError(413,"请求超过 1 MiB。");
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new ReviewError(400,"无法解析提交的 JSON 数据。"); }
}

/** 从服务端按主键重取原始运行，读取候选或验证后追加修订，返回可直接重绘的复核状态。 */
export async function handleReview(req: IncomingMessage, url: URL, source: LearningSource, config: LearnConfig, store: AttributionStore): Promise<ReviewState> {
  if (url.searchParams.get("source") !== "sqlite" || source.isDemo) throw new ReviewError(403,"仅可核对本机真实数据。");
  const input = req.method === "POST" ? await readDecision(req) : undefined;
  const id = url.searchParams.get("run") ?? "";
  const record = source.getRun(id);
  if (!record || !id || record.chainId !== id) throw new ReviewError(404,"指定的运行不存在。");
  const catalog = source.getChainCatalog?.();
  if (catalog && nativeIds(source,catalog).has(id)) throw new ReviewError(409,"该运行已有正式归属，本地不可覆盖。");
  const run = buildRunDetail(source,record,config);
  const key = identity(record);
  const candidate = suggest(run,source.getSiteInfo(run.site)?.categoryGroup ?? "other");
  let events = store.history(key);
  if (input !== undefined) {
    const decision = validateReview(input,run,events[0]?.review ?? candidate);
    if (catalog?.chains.some(c=>c.chainCode===localCode(decision))) throw new ReviewError(409,"此编码已被正式链路占用。");
    store.append(key,decision,typeof input==="object" && input!==null && "operation" in input && input.operation==="revoke");
    events = store.history(key);
  }
  const latest = events[0];
  const previous = new Map(latest?.review.steps.map(s=>[s.id,s]));
  const review = latest ? { ...latest.review, steps:candidate.steps.map(s=>previous.get(s.id) ?? s) } : candidate;
  const count = candidate.steps.filter(s=>s.stepCode).length;
  return {
    review, bound:latest?.operation==="bind", chainCode:localCode(review), actions,
    basis:count ? `原始映射覆盖 ${count} / ${run.steps.length} 次尝试。按已观察的最远步骤建议「${candidate.name}」，请按实际任务目标核对。`
      : "缺少可定位的标准步骤，请依据任务声明或原始日志选择链路。仅确认运行不会补造步骤。",
    history:events.map(e=>({ at:e.at, operation:e.operation, revision:e.review.revision, reason:e.review.reason, name:e.review.name, version:e.review.version })),
  };
}
