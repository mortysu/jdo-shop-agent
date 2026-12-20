import { randomUUID } from "node:crypto";
import type { LearningTask, TrialInput, TrialRun, TrialStep, TaskItem } from "../../web/api.ts";
import { isJsonObject } from "./types.mts";
import { ReviewError } from "./attribution.mts";

/** 限定在本地演示页面可实现的检查点，禁止从字典中读取可执行脚本或目标地址。 */
const operations = {
  home:"检查主页", search:"输入并提交搜索，核对列表", list:"筛选并选定条目", detail:"进入并核对详情",
  launch:"打开主页", ready:"确认主页就绪", locate:"定位搜索框", focus:"检查输入焦点",
  type:"输入关键词", readback:"回读关键词", find:"定位搜索按钮", click:"提交搜索表单",
  verify:"核对关键词和可用结果", extract:"读取候选列表", choose:"选择可用条目",
  open:"打开选定条目", read:"核对名称与详情字段", unknown:"未支持的步骤",
};
export type Operation = keyof typeof operations;
const standard: ReadonlyMap<string,Operation> = new Map([
  ["S1","ready"],["S2","locate"],["S3","focus"],["S4","type"],["S5","readback"],
  ["S6","click"],["S7","verify"],["S8","choose"],["S9","open"],["S10","read"],
  ["home","home"],["search","search"],["list","list"],["detail","detail"],
]);

/** 标准步骤号有多种业务含义时按字典子步骤拆分；无法判断时保留明确的受阻记录。 */
export function operationFor(item:TaskItem):Operation {
  if(item.code==="S1" && item.name==="打开站点") return "launch";
  if(item.code==="S6" && item.name==="定位搜索按钮") return "find";
  if(item.code==="S8" && item.name==="读取列表") return "extract";
  return standard.get(item.code)??"unknown";
}

/** 收紧本机试运行参数，目标、步骤及类别均从已保存任务获取。 */
export function trialInput(body:unknown):TrialInput {
  if(!isJsonObject(body) || typeof body.taskId!=="string" || !body.taskId.trim() ||
    typeof body.revision!=="number" || !Number.isSafeInteger(body.revision)) throw new ReviewError(400,"缺少任务编号或修订号。");
  if(typeof body.keyword!=="string" || !body.keyword.trim() || body.keyword.trim().length>60 || /[\u0000-\u001f]/.test(body.keyword)) {
    throw new ReviewError(400,"请填写 1–60 字的单行演示关键词。");
  }
  if(typeof body.rank!=="number" || !Number.isInteger(body.rank) || body.rank<1 || body.rank>20) {
    throw new ReviewError(400,"候选顺位必须是 1–20 的整数。");
  }
  return {taskId:body.taskId,revision:body.revision,keyword:body.keyword.trim(),rank:body.rank};
}

/** 在浏览器启动前冻结任务、步骤位置和跳过项。所有步骤默认未执行，避免异常中断产生绿色结果。 */
export function prepareTrial(task:LearningTask,input:TrialInput):TrialRun {
  if(task.id!==input.taskId || task.revision!==input.revision) throw new ReviewError(409,"任务已更新，请刷新后试运行。");
  if(task.category==="other") throw new ReviewError(400,"本地试运行仅支持购物和预约任务。");
  const steps=task.checks.map((check,i):TrialStep=>{
    const item=task.reference.items[i];
    const skip=check.decision==="skip";
    return {position:check.position,code:item.code,name:item.name,operation:operations[operationFor(item)],
      status:skip?"skipped":"not_run",observed:skip?"本任务标为不适用。":"前序未完成，未执行。",durationMs:null};
  });
  if(steps.every(s=>s.status==="skipped")) throw new ReviewError(400,"没有可执行的检查点。");
  return {...input,id:randomUUID(),startedAt:new Date().toISOString(),durationMs:0,stage:task.plannedAt?"plan":"draft",
    fixture:task.category==="shopping"?"mall":"reserve",status:"blocked",steps};
}
