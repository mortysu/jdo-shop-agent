import type { IncomingMessage } from "node:http";
import type { TaskItem, TaskReference } from "../../web/api.ts";
import type { LearnConfig } from "../config.mts";
import { isJsonObject, type LearningSource } from "../domain/types.mts";
import { createTask, localReference, reviseTask } from "../domain/learning-task.mts";
import { ReviewError } from "../domain/attribution.mts";
import { STEP_DEFINITIONS } from "../domain/steps.mts";
import type { AttributionStore } from "../sources/attribution-store.mts";
import type { LearningTaskStore } from "../sources/learning-task-store.mts";
import { readDecision, withReviews } from "./attribution.mts";

/** 按参考站点、链路版本和单次运行取步骤，保留实际顺序；不混用其他站点或版本的执行证据。 */
function references(source:LearningSource, config:LearnConfig, store:AttributionStore, site:string): TaskReference[] {
  const catalog=source.getChainCatalog?.();
  if (!catalog) return [];
  const local=withReviews(source,config,store,catalog);
  const choices:TaskReference[]=[];
  for (const entry of local.catalog.chains) {
    const dataset=local.dataset(entry.chainCode) ?? source.getChainDataset?.(entry.chainCode);
    if (!dataset) continue;
    const groups=new Map<string,TaskItem[]>();
    for (const s of dataset.steps) {
      if (!s.stepCode || !s.actionCode) continue;
      const items=groups.get(s.chainLogId)??[];
      const expected=STEP_DEFINITIONS.find(def=>def.code===s.stepCode)?.purpose ?? "";
      items.push({action:s.actionName||s.actionCode,code:s.stepCode,name:s.stepName||s.stepCode,expected});
      groups.set(s.chainLogId,items);
    }
    for (const run of dataset.runs) {
      const items=groups.get(run.chainLogId);
      if (run.siteId!==site || !items?.length || items.length>200) continue;
      choices.push({kind:"chain",site,chainCode:entry.chainCode,version:run.version,run:run.chainLogId,items});
    }
  }
  return choices;
}

/** 处理本机任务列表、参考样本、单项读取和修订。写入校验与归属接口共用同源规则。 */
export async function handleLearningTask(req:IncomingMessage,url:URL,source:LearningSource,config:LearnConfig,
  reviews:AttributionStore,tasks:LearningTaskStore) {
  if (source.isDemo || url.searchParams.get("source")!=="sqlite") throw new ReviewError(403,"仅允许本机真实数据源使用学习任务。");
  if (req.method!=="POST") {
    const site=url.searchParams.get("reference");
    if (site!==null) return references(source,config,reviews,site);
    const id=url.searchParams.get("id");
    return id===null ? tasks.list() : tasks.get(id);
  }
  const body=await readDecision(req);
  if (!isJsonObject(body)) throw new ReviewError(400,"任务请求格式错误。");
  if (body.operation!=="create") {
    if (typeof body.id!=="string") throw new ReviewError(400,"请指定任务编号。");
    return tasks.append(reviseTask(tasks.get(body.id),body));
  }
  const ref=body.reference;
  if (!isJsonObject(ref) || typeof ref.site!=="string" || !source.getSiteInfo(ref.site)) {
    throw new ReviewError(400,"参考站点不存在。");
  }
  if (ref.kind!=="chain") return tasks.append(createTask(body,localReference(ref,ref.site)));
  const sample=references(source,config,reviews,ref.site).find(item=>
    item.chainCode===ref.chainCode && item.version===ref.version && item.run===ref.run);
  if (!sample || JSON.stringify(sample.items)!==JSON.stringify(ref.items)) {
    throw new ReviewError(409,"参考版本或步骤已变化，请重新选择参考链路。");
  }
  return tasks.append(createTask(body,sample));
}
