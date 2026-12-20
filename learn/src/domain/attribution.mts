import type { RunReview, ReviewStep } from "../../web/api.ts";
import type { ChainDataset, ChainStepRecord } from "./chain-types.mts";
import { isStepCode, STEP_DEFINITIONS } from "./steps.mts";
import { isZeroStepFailed } from "./chain-slice.mts";
import { isJsonObject, purposeLabel, type RunDetail } from "./types.mts";

/** 仅将已知业务错误及其状态码返回前端，数据库异常另行处理。 */
export class ReviewError extends Error {
  readonly status: number;
  /** 接收 HTTP 状态与用户可读的纠正建议，构造业务异常。 */
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** 版本独立统计；本地编码保留命名空间，避免覆盖业务库同名链路。 */
export function localCode(review: RunReview): string {
  return `local.${review.code}.v${review.version}`;
}

/** 按现有业务字典把标准步骤归到唯一动作；未知步骤保持未归类。 */
const groups = [
  { key: "home", name: "打开主页", codes: ["S1"] },
  { key: "search", name: "搜索", codes: ["S2","S3","S4","S5","S6","S7"] },
  { key: "list", name: "提取列表", codes: ["S8"] },
  { key: "detail", name: "查看详情", codes: ["S9","S10"] },
];
export const actions = Object.fromEntries(groups.flatMap(g => g.codes.map(code => [code,g.name])));

/** 依据可定位步骤推荐候选，缺少步骤时仅提供待核对分类；方法未知时绝不使用站点默认值。 */
export function suggest(run: RunDetail, category: string): RunReview {
  const codes = run.steps.map(s => s.stepCode);
  const detail = codes.some(code => code === "S9" || code === "S10");
  const search = codes.some(code => code && code !== "S1");
  return {
    site: run.site, run: run.chainId, version: 1, revision: 0,
    code: detail ? "search_view" : search ? "search" : codes.includes("S1") ? "home" : "other",
    name: detail ? "搜索并查看详情" : search ? "搜索与列表" : codes.includes("S1") ? "访问主页" : "其他任务",
    functionCode: ["shopping","reservation"].includes(category) ? category : "other", reason: "",
    steps: run.steps.map(s => ({
      id: s.id, stepCode: s.stepCode ?? "", methodTech: "", behavior: s.actionType, targetKey: "",
    })),
  };
}

/** 校验文本、长度与控制字符，返回去除首尾空白的业务字段。 */
function field(value: unknown, label: string, max: number, optional = false): string {
  if (typeof value !== "string" || (!optional && !value.trim()) || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw new ReviewError(400, `请检查${label}，最多 ${max} 字。`);
  }
  return value.trim();
}

/** 按真实运行逐项白名单重建判定；不接收前端传入的成绩、动作归属、截图或日志内容。 */
export function validateReview(input: unknown, run: RunDetail, current: RunReview): RunReview {
  if (!isJsonObject(input)) throw new ReviewError(400, "请求格式错误。");
  if (input.site !== run.site || input.run !== run.chainId || input.revision !== current.revision) {
    throw new ReviewError(409, "站点、运行或修订号不匹配，请重新打开核对。");
  }
  const reason = field(input.reason, "复核依据", 500);
  if (input.operation === "revoke") return { ...current, reason };
  if (input.operation !== undefined) throw new ReviewError(400, "未知归属操作。");
  const code = field(input.code, "链路编码", 48);
  const name = field(input.name, "链路名称", 60);
  const functionCode = field(input.functionCode, "业务分类", 20);
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(code)) throw new ReviewError(400,"链路编码须以小写字母开头，仅限小写字母、数字和下划线。");
  if (!["shopping","reservation","other"].includes(functionCode)) throw new ReviewError(400,"请选择有效的业务分类。");
  const version = input.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 9999) {
    throw new ReviewError(400, "链路版本必须是 1 至 9999 的整数。");
  }
  if (!Array.isArray(input.steps) || input.steps.length !== run.steps.length) throw new ReviewError(400, "必须逐次核对全部记录。");
  const seen = new Set<string>();
  const steps = input.steps.map((s: unknown, i): ReviewStep => {
    if (!isJsonObject(s) || typeof s.id !== "string" || s.id !== run.steps[i].id || seen.has(s.id)) {
      throw new ReviewError(400,"步骤主键缺失、重复或顺序已变化，请重新加载。");
    }
    seen.add(s.id);
    const stepCode = field(s.stepCode, "步骤编号", 3, true);
    const methodTech = field(s.methodTech, "技术类型", 3, true);
    if ((stepCode && !isStepCode(stepCode)) || !["","API","DOM","GUI"].includes(methodTech)) {
      throw new ReviewError(400,"步骤编号或方法类型无效。");
    }
    return { id: s.id, stepCode, methodTech, behavior: field(s.behavior,"行为",64,true), targetKey: field(s.targetKey,"目标键",80,true) };
  });
  return { run: run.chainId, site: run.site, revision: current.revision, reason, code, name, functionCode, version, steps };
}

/** 从每次尝试与核对结果构造只读切分行。计数以真实步骤及可用前后图为准。 */
function toSteps(run: RunDetail, review: RunReview): ChainStepRecord[] {
  const byId = new Map(review.steps.map(s => [s.id,s]));
  return run.steps.map(s => {
    const choice = byId.get(s.id);
    const code = choice?.stepCode || null;
    const action = groups.find(g => code && g.codes.includes(code));
    return {
      stepLogId: s.id, chainLogId: run.chainId, seq: s.seq, chainPos: s.chainPos, actionPos: s.actionPos,
      retrySeq: s.retrySeq, prevAttemptId: null, stepCode: code, behavior: choice?.behavior || null,
      targetKey: choice?.targetKey || null, stepName: STEP_DEFINITIONS.find(d => d.code === code)?.name ?? null,
      actionCode: action?.key ?? null, actionId: action ? localCode(review)+"."+action.key : null,
      actionName: action?.name ?? null, verdict: s.status, verdictLabel: s.statusLabel,
      status: s.status === "passed" || s.status === "failed" ? s.status : "other",
      actual: s.replay.verification.readback ?? "", error: s.error, failClass: "", instruction: s.instruction, startedAt: null,
      durationMs: s.costMs, tokens: s.tokenTotal, methodTech: choice?.methodTech || null,
      imageCount: Number(!!s.replay.before?.url) + Number(!!s.replay.after?.url), issueHitCount: 0,
    };
  });
}

/** 复用已有的链路切分和对齐逻辑；只向它传递当前版本已确认的真实运行。 */
export function reviewedDataset(items: Array<{ run: RunDetail; review: RunReview }>): ChainDataset {
  const { review: first } = items[0];
  const chainCode = localCode(first);
  const dataset: ChainDataset = { chainCode, chainName:first.name, actions:[], steps:[], runs:[], versions:[] };
  for (const { run, review } of items) {
    const steps = toSteps(run, review);
    const chainId = chainCode + "@" + run.site;
    if (!dataset.versions.some(v => v.chainId === chainId)) {
      dataset.versions.push({ chainId, version:review.version, siteId:run.site, name:review.name, status:"人工确认" });
    }
    dataset.steps.push(...steps);
    const result = run.status === "partial" ? "部分成功" : run.statusLabel;
    dataset.runs.push({
      chainLogId:run.chainId, runId:run.runId, chainId, chainCode, version:review.version, chainName:review.name,
      siteId:run.site, siteName:run.siteName, functionCode:review.functionCode,
      functionLabel:review.functionCode === "other" ? "其他" : purposeLabel(review.functionCode),
      attributionStatus:"bound", mode:"人工归属", startedAt:null, endedAt:null, recordedAt:run.createdAt,
      durationMs:run.durationMs || null, tokens:run.tokenIn + run.tokenOut, tokenIn:run.tokenIn, tokenOut:run.tokenOut,
      result, resultLabel:result, failureSource:run.failureSource, method:run.methodLabel, strategy:run.strategy,
      deviceModel:run.deviceModel, stepLogCount:steps.length, stepSuccessCount:steps.filter(s=>s.status==="passed").length,
      imageCount:steps.reduce((sum,s)=>sum+s.imageCount,0), issueHitCount:0, runLevelHitCount:0,
      zeroStepFailed:isZeroStepFailed(result,steps.length),
    });
  }
  // 动作树严格取自已出现的步骤，零步骤运行不会生成动作或模板。
  for (const [index,g] of groups.entries()) {
    const rows = dataset.steps.filter(s => s.actionCode === g.key);
    if (!rows.length) continue;
    const sourceSiteIds = [...new Set(dataset.runs.filter(r=>rows.some(s=>s.chainLogId===r.chainLogId)).map(r=>r.siteId))];
    const actionId = chainCode + "." + g.key;
    dataset.actions.push({
      actionId, actionCode:g.key, version:first.version, versions:1, order:index+1, goal:g.name,
      techType:rows.every(s=>s.methodTech===rows[0].methodTech)?rows[0].methodTech:null,
      status:"人工确认", preCond:null, fixWays:null, postDo:null, inputData:null, outData:null, methods:[],
      sourceSiteIds, sourceHasTemplate:false,
      steps:STEP_DEFINITIONS.filter(d=>rows.some(s=>s.stepCode===d.code)).map(d=>{
        const matches = rows.filter(s=>s.stepCode===d.code);
        return {
          stepCode:d.code, stepId:actionId+"."+d.code, version:first.version, versions:1, order:Number(d.code.slice(1)),
          name:d.name, behavior:matches.every(s=>s.behavior===matches[0].behavior)?matches[0].behavior:null,
          targetKey:matches.every(s=>s.targetKey===matches[0].targetKey)?matches[0].targetKey:null,
          expected:d.purpose, execScene:null, resultScene:null, status:"人工确认", needData:[], outData:[], methods:[], params:{},
        };
      }),
    });
  }
  return dataset;
}
