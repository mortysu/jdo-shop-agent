import type { IncomingMessage } from "node:http";
import { ReviewError } from "../domain/attribution.mts";
import { trialInput } from "../domain/trial.mts";
import { executeTrial } from "../sources/trial-runner.mts";
import type { LearningTaskStore } from "../sources/learning-task-store.mts";
import { readDecision } from "./attribution.mts";

/** 每个本机服务仅运行一个离线浏览器任务，避免同一页面连续点击重复启动。 */
const busy=new WeakSet<LearningTaskStore>();

/** 仅允许查询本机任务和同源提交试运行；任务快照在启动前锁定，保存时保持原修订。 */
export async function handleTrial(req:IncomingMessage,url:URL,root:string,tasks:LearningTaskStore) {
  if(url.searchParams.get("source")!=="sqlite") throw new ReviewError(403,"演示数据源不提供试运行。");
  if(req.method!=="POST") return tasks.trials(url.searchParams.get("taskId")??"");
  const input=trialInput(await readDecision(req));
  if(busy.has(tasks)) throw new ReviewError(409,"已有试运行进行中，请稍后再试。");
  const task=tasks.get(input.taskId);
  busy.add(tasks);
  try {
    const report=await executeTrial(root,task,input);
    return tasks.saveTrial(report);
  } finally { busy.delete(tasks); }
}
