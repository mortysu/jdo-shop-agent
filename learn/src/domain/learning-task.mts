import { randomUUID } from "node:crypto";
import type { LearningTask, TaskCheck, TaskReference, TaskItem } from "../../web/api.ts";
import { isJsonObject } from "./types.mts";
import { ReviewError } from "./attribution.mts";

/** 抛出可供表单直接展示的参数错误。 */
function invalid(message: string): never { throw new ReviewError(400,message); }

/** 校验输入字符和上限，丢弃首尾空白，允许未完成的备注留空。 */
function field(value: unknown, name: string, size: number, optional=false): string {
  if (typeof value !== "string" || (!optional && !value.trim()) || value.trim().length>size ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) invalid(`请检查${name}，最多 ${size} 字。`);
  return value.trim();
}

/** 按给定枚举验证输入，返回类型已收窄的值。 */
function option<T extends string>(value: unknown, choices: readonly T[], label: string): T {
  const found = choices.find(choice=>choice===value);
  if (found===undefined) invalid(`${label}无效。`);
  return found;
}

/** 标准化目标域名，只保留主机及非默认端口。仅在内存解析，不向外请求。 */
function hostOf(value: unknown): string {
  const raw=field(value,"目标域名",512);
  let url: URL;
  try { url=new URL(raw.includes("://")?raw:"https://"+raw); }
  catch { invalid("请输入有效的目标域名。"); }
  if (!["http:","https:"].includes(url.protocol) || url.username || url.password || !url.hostname ||
      url.hostname.length>253 || /[\\\s]/.test(raw) ||
      (!url.hostname.startsWith("[") && url.hostname.split(".").some(s=>!/^([a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/i.test(s)))) {
    invalid("请填写有效的 HTTP 或 HTTPS 站点，不能包含账号或密码。");
  }
  return url.host;
}

/** 仅从本机模板或草稿拷贝结构字段，保留顺序和同一编号下的多个动作。 */
export function localReference(value: unknown, site: string): TaskReference {
  if (!isJsonObject(value) || !Array.isArray(value.items) || !value.items.length || value.items.length>200) {
    invalid("参考计划须包含 1 至 200 个步骤。");
  }
  const kind=option(value.kind,["draft","template"] as const,"参考来源");
  const items=value.items.map((row):TaskItem=>{
    if (!isJsonObject(row)) invalid("参考步骤格式错误。");
    return {action:field(row.action,"动作",100), code:field(row.code,"步骤编号",64),
      name:field(row.name,"步骤名称",120),expected:field(row.expected,"验证条件",500,true)};
  });
  return {site,kind,chainCode:"",version:0,run:"",items};
}

/** 从目标信息和清洗后的结构生成独立任务，初始状态统一为未核对、未验证。 */
export function createTask(input: unknown, reference: TaskReference): LearningTask {
  if (!isJsonObject(input)) invalid("缺少目标信息。");
  const now=new Date().toISOString();
  const checks=reference.items.map((item,index):TaskCheck=>({
    position:index+1, decision:"pending",method:"",difference:"",criterion:item.expected,result:"untested",evidence:"",
  }));
  return {id:randomUUID(),revision:1,host:hostOf(input.host),goal:field(input.goal,"业务目标",200),
    category:option(input.category,["shopping","reservation","other"] as const,"业务分类"),
    referenceSite:reference.site,reference,checks,createdAt:now,updatedAt:now,plannedAt:null,
    reviewed:0,total:checks.length,included:0,passed:0,status:"review"};
}

/** 校验每个位置的迁移决策。保存可留空，正式生成时必须有独立的验证口径和方法。 */
function reviewItem(row: Record<string,unknown>, old: TaskCheck, planning: boolean): TaskCheck {
  const label=`第 ${old.position} 项`;
  const decision=option(row.decision,["pending","reuse","adapt","skip"] as const,label+"差异判定");
  const method=option(row.method,["","API","DOM","GUI"] as const,label+"技术方法");
  const criterion=field(row.criterion,label+"验收条件",500,true);
  const difference=field(row.difference,label+"差异说明",500,true);
  if (planning) {
    if (decision==="pending") invalid(label+"尚未核对。");
    if ((decision==="adapt"||decision==="skip") && !difference) invalid(label+"请说明调整或跳过原因。");
    if (decision!=="skip" && (!criterion || !method)) invalid(label+"请明确技术方法和验收条件。");
  }
  return {...old,decision,method:decision==="skip"?"":method,criterion,difference,result:"untested",evidence:""};
}

/** 仅接收已入计划步骤的人工验证结果。结论必须附证据，不能随验证请求修改计划本身。 */
function recordItem(row: Record<string,unknown>, old: TaskCheck): TaskCheck {
  if (old.decision==="skip") return old;
  const result=option(row.result,["untested","pass","fail","blocked"] as const,"验证结果");
  const evidence=field(row.evidence,"证据与现象",800,true);
  if (result!=="untested" && !evidence) invalid(`第 ${old.position} 项请补充证据编号或实测现象。`);
  return {...old,result,evidence};
}

/** 执行状态转换，按有效明细重算进度；重新规划会另存修订并清空旧验证结果。 */
export function reviseTask(task: LearningTask, input: unknown): LearningTask {
  if (!isJsonObject(input) || input.id!==task.id || input.revision!==task.revision) {
    throw new ReviewError(409,"任务已更新，请刷新后重新核对。");
  }
  const op=option(input.operation,["save","plan","record","reopen"] as const,"操作");
  if (Boolean(task.plannedAt)!==(op==="record"||op==="reopen")) invalid("当前阶段不能执行该操作。");
  const rows=input.checks;
  if (!Array.isArray(rows) || rows.length!==task.checks.length) invalid("清单长度不一致，请重新加载。");
  const checks=task.checks.map((old,i):TaskCheck=>{
    const row=rows[i];
    if (!isJsonObject(row) || row.position!==old.position) invalid("步骤位置缺失或顺序已变化。");
    if (op==="reopen") return {...old,result:"untested",evidence:""};
    return op==="record"?recordItem(row,old):reviewItem(row,old,op==="plan");
  });
  const now=new Date().toISOString();
  const plannedAt=op==="plan"?now:op==="reopen"?null:task.plannedAt;
  const included=checks.filter(s=>s.decision==="reuse"||s.decision==="adapt").length;
  if (plannedAt && !included) invalid("请至少保留一个需要验证的步骤。");
  const passed=checks.filter(s=>s.result==="pass").length;
  const status=!plannedAt?"review":checks.some(s=>s.result==="blocked")?"blocked":
    checks.some(s=>s.result==="fail")?"failed":passed===included?"done":passed?"testing":"ready";
  return {...task,checks,updatedAt:now,revision:task.revision+1,plannedAt,status,passed,included,
    reviewed:checks.filter(s=>s.decision!=="pending").length};
}
