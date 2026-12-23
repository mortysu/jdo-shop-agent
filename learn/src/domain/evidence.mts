import type { LearnConfig } from "../config.mts";
import { normalizePoint, pointInRect } from "./geometry.mts";
import { getStepDefinition, inferStepCode, isStepCode, STEP_DEFINITIONS } from "./steps.mts";
import {
  compareChainIds,
  ATTEMPT_STATUS_LABELS,
  GROUP_STATUS_LABELS,
  METHOD_LABELS,
  formatDateTime,
  formatTime,
  isJsonObject,
  jsonArray,
  jsonBoolean,
  jsonNumber,
  jsonObject,
  jsonString,
  normalizeMethodType,
  purposeLabel,
  runStatusLabel,
  type AttemptStatus,
  type GroupStatus,
  type HistoryRun,
  type JsonValue,
  type LearningSource,
  type MappingSource,
  type Point,
  type PointView,
  type RawTask,
  type Rect,
  type RectView,
  type RunDetail,
  type RunRecord,
  type Size,
  type StepCode,
  type StepGroupView,
  type StepOverride,
  type StepReplay,
  type StepRecord,
  type StepView,
  type VerificationView,
} from "./types.mts";
import { type ResolvedStep, resolveRunEntries } from "./evidence/raw.mts";
import { hopKey, resolveBeforeScreenshot, resolveAfterScreenshot, buildDbConflict } from "./evidence/screenshots.mts";
export { loadRawRun } from "./evidence/raw.mts";
export { isCycleHop } from "./evidence/screenshots.mts";

interface CodeInfo {
  code: StepCode | null;
  source: MappingSource;
  note: string;
}

function parsePoint(value: unknown): Point | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const x = jsonNumber(value[0]);
  const y = jsonNumber(value[1]);
  if (x === null || y === null) return null;
  return { x, y };
}

function parseObjectPoint(value: unknown): Point | null {
  if (!isJsonObject(value)) return null;
  const directX = jsonNumber(value.x);
  const directY = jsonNumber(value.y);
  if (directX !== null && directY !== null) return { x: directX, y: directY };
  return parsePoint(value.center);
}

function parseRect(value: unknown): Rect | null {
  if (!isJsonObject(value)) return null;
  const left = jsonNumber(value.left);
  const top = jsonNumber(value.top);
  const width = jsonNumber(value.width);
  const height = jsonNumber(value.height);
  if (left === null || top === null || width === null || height === null) return null;
  if (width <= 0 || height <= 0) return null;
  return { left, top, width, height };
}

interface LocateInfo {
  center: Point | null;
  rect: Rect | null;
  description: string | null;
}

function emptyLocate(): LocateInfo {
  return { center: null, rect: null, description: null };
}

function extractActionLocate(task: RawTask | null): LocateInfo {
  if (!task) return emptyLocate();
  const locate = jsonObject(task.param.locate);
  return {
    center: parsePoint(locate.center),
    rect: parseRect(locate.rect),
    description: jsonString(locate.description),
  };
}

function extractPlanLocate(task: RawTask | null): LocateInfo {
  if (!task || !isJsonObject(task.output)) return emptyLocate();
  const element = jsonObject(task.output.element);
  const direct: LocateInfo = {
    center: parsePoint(element.center),
    rect: parseRect(element.rect),
    description: jsonString(element.description),
  };
  if (direct.center) return direct;
  for (const actionRaw of jsonArray(task.output.actions)) {
    if (!isJsonObject(actionRaw)) continue;
    const param = jsonObject(actionRaw.param);
    const locate = jsonObject(param.locate);
    const fromAction: LocateInfo = {
      center: parsePoint(locate.center),
      rect: parseRect(locate.rect),
      description: jsonString(locate.description),
    };
    if (fromAction.center) return fromAction;
  }
  return direct;
}

function extractDevicePoint(task: RawTask | null): Point | null {
  if (!task || !isJsonObject(task.output)) return null;
  for (const key of ["devicePoint", "actualPoint", "tapPoint", "executedPoint"]) {
    const point = parseObjectPoint(task.output[key]);
    if (point) return point;
  }
  return null;
}

function paramText(task: RawTask | null, keys: string[]): string | null {
  if (!task) return null;
  for (const key of keys) {
    const value = jsonString(task.param[key]);
    if (value && value.trim() !== "") return value;
  }
  return null;
}

function parseBooleanOutput(output: JsonValue | null): boolean | null {
  const direct = jsonBoolean(output);
  if (direct !== null) return direct;
  if (typeof output === "string") {
    if (output === "true") return true;
    if (output === "false") return false;
  }
  return null;
}

function outputText(output: JsonValue | null): string | null {
  if (output === null) return null;
  if (typeof output === "boolean") return output ? "true" : "false";
  if (typeof output === "string") return output;
  if (typeof output === "number") return String(output);
  return "（对象输出，详见原始记录）";
}

function missingPoint(source: string, note: string): PointView {
  return { present: false, x: null, y: null, source, confidence: "none", note };
}

function actionLabel(actionType: string, task: RawTask | null): string {
  const type = actionType.toLowerCase();
  if (type === "plan") {
    if (task?.subType === "Locate") return "定位计划";
    if (task?.subType === "LoadYaml") return "动作计划";
    return "规划";
  }
  if (type === "tap") return "点击";
  if (type === "input") return "输入";
  if (type === "assert") return "断言";
  if (type === "wait") return "等待";
  if (type === "launch") return "启动";
  if (type.includes("sleep")) return "等待";
  if (type.includes("scroll")) return "滚动";
  if (type.includes("error")) return "错误";
  return actionType || "未知";
}

function assignStepCodes(entries: ResolvedStep[], overrides: Map<number, StepOverride>): Map<string, CodeInfo> {
  const result = new Map<string, CodeInfo>();
  const seqCounts = new Map<number, number>();
  for (const entry of entries) seqCounts.set(entry.step.seq, (seqCounts.get(entry.step.seq) ?? 0) + 1);
  let previousCode: StepCode | null = null;
  for (const entry of entries) {
    const { step, task } = entry;
    const hinted = (step.stepCodeHint ?? "").trim();
    if (hinted !== "" && isStepCode(hinted)) {
      const info: CodeInfo = {
        code: hinted,
        source: "recorded",
        note: `步骤日志 step_code 快照：${hinted}（仅业务编号归步，不绑定模板版本）`,
      };
      result.set(step.id, info);
      previousCode = hinted;
      continue;
    }
    const override = overrides.get(step.seq);
    const overrideUsable = Boolean(override) && (step.seqKind !== "position" || seqCounts.get(step.seq) === 1);
    if (override && overrideUsable) {
      const info: CodeInfo = { code: override.step, source: override.source, note: override.note };
      result.set(step.id, info);
      previousCode = override.step;
      continue;
    }
    const text = [
      step.instruction,
      task?.execName ?? "",
      paramText(task, ["dataDemand", "prompt", "instruction"]) ?? "",
      extractActionLocate(task).description ?? "",
    ].join(" ");
    const inference = inferStepCode(step.actionType, text, previousCode);
    result.set(step.id, inference);
    if (inference.code) previousCode = inference.code;
  }
  return result;
}

function findPlanEntry(entries: ResolvedStep[], index: number): { entry: ResolvedStep; locate: LocateInfo } | null {
  let checked = 0;
  for (let cursor = index - 1; cursor >= 0 && checked < 5; cursor -= 1, checked += 1) {
    const candidate = entries[cursor];
    if (!candidate) continue;
    const locate = extractPlanLocate(candidate.task);
    if (locate.center) return { entry: candidate, locate };
  }
  return null;
}

function buildStepReplay(
  config: LearnConfig,
  run: RunRecord,
  entries: ResolvedStep[],
  index: number,
  codeInfo: CodeInfo,
): StepReplay {
  const entry = entries[index];
  if (!entry) throw new Error(`步骤索引越界: ${index}`);
  const { step, task, rawSource, rawError } = entry;
  const previous = index > 0 ? entries[index - 1] ?? null : null;
  const next = index < entries.length - 1 ? entries[index + 1] ?? null : null;
  const visited = new Set<string>([hopKey(step)]);
  const before = resolveBeforeScreenshot(config, run.runId, run.site, entry, previous, visited);
  const after = resolveAfterScreenshot(config, run.runId, run.site, entry, next, visited);

  const actionLocate = extractActionLocate(task);
  const planEntry = ["tap", "input"].includes(step.actionType) ? findPlanEntry(entries, index) : null;
  const planLocate = planEntry?.locate ?? emptyLocate();

  const planPoint: PointView = planEntry && planEntry.locate.center
    ? {
        present: true,
        x: planEntry.locate.center.x,
        y: planEntry.locate.center.y,
        source: `seq ${planEntry.entry.step.seq} output.element.center`,
        confidence: "high",
        note: "计划定位点，来自前序定位任务的输出",
      }
    : missingPoint("前序定位任务", "无计划点：当前动作前未找到带坐标的定位计划");

  let instructionPoint: PointView;
  if (actionLocate.center) {
    instructionPoint = {
      present: true,
      x: actionLocate.center.x,
      y: actionLocate.center.y,
      source: task ? "raw.param.locate.center" : "steps.center_x/center_y",
      confidence: "high",
      note: "执行动作自身参数，是模型/执行器指令目标，不是设备实际触点",
    };
  } else if (step.centerX > 0 && step.centerY > 0) {
    instructionPoint = {
      present: true,
      x: step.centerX,
      y: step.centerY,
      source: "steps.center_x/center_y（旧库回退）",
      confidence: "medium",
      note: "执行参数缺失，使用旧库结构化坐标；仍非设备实际触点",
    };
  } else {
    instructionPoint = missingPoint("raw.param.locate.center", "无坐标：执行动作参数与旧库结构化坐标均不可用");
  }

  const devicePointRaw = extractDevicePoint(task);
  const devicePoint: PointView = devicePointRaw
    ? {
        present: true,
        x: devicePointRaw.x,
        y: devicePointRaw.y,
        source: "raw.output.devicePoint",
        confidence: "medium",
        note: "设备回报点（兼容字段解析）；旧库格式未统一定义",
      }
    : missingPoint("raw.output.devicePoint", "无设备回报：旧库未记录设备实际触点");

  const screen: Size | null =
    task?.ui.shotW && task.ui.shotH && task.ui.shotW > 0 && task.ui.shotH > 0
      ? { width: task.ui.shotW, height: task.ui.shotH }
      : step.shotW > 0 && step.shotH > 0
        ? { width: step.shotW, height: step.shotH }
        : null;
  const dpr = task?.ui.dpr ?? (step.dpr > 0 ? step.dpr : null);
  const normalized =
    instructionPoint.present && instructionPoint.x !== null && instructionPoint.y !== null
      ? normalizePoint({ x: instructionPoint.x, y: instructionPoint.y }, screen)
      : null;

  const rectFromDb: Rect | null =
    step.rectW > 0 && step.rectH > 0
      ? { left: step.rectLeft, top: step.rectTop, width: step.rectW, height: step.rectH }
      : null;
  const rectSource = actionLocate.rect
    ? "raw.param.locate.rect"
    : planLocate.rect
      ? "前序计划 output.element.rect"
      : rectFromDb
        ? "steps.rect_*（旧库回退）"
        : "无";
  const rectValue = actionLocate.rect ?? planLocate.rect ?? rectFromDb;
  const rect: RectView | null = rectValue ? { ...rectValue, source: rectSource } : null;
  const description =
    actionLocate.description ?? planLocate.description ?? (step.elementDesc || step.instruction || "（无定位描述）");
  const descriptionSource = actionLocate.description
    ? "raw.param.locate.description"
    : planLocate.description
      ? "前序计划 output.element.description"
      : "steps.element_desc / instruction";

  const warnings: string[] = [];
  if (rawError) warnings.push(rawError);
  if (rawSource === "db_raw") warnings.push("未在原始 records 中匹配到任务，回退使用 steps.raw");
  if (rawSource === "db_columns") warnings.push("raw 不可用，仅使用旧库结构化字段");
  if (step.centerX === 0 && step.centerY === 0 && instructionPoint.present && instructionPoint.source === "raw.param.locate.center") {
    warnings.push("旧库结构化坐标为 0，已从 raw.param.locate 恢复");
  }
  if (!instructionPoint.present) warnings.push(instructionPoint.note);
  if (before && (before.kind === "missing" || before.kind === "cycle")) warnings.push(`前图问题：${before.note}`);
  if (after && (after.kind === "missing" || after.kind === "cycle")) warnings.push(`后图问题：${after.note}`);
  if (instructionPoint.present && instructionPoint.x !== null && instructionPoint.y !== null && rectValue) {
    if (!pointInRect({ x: instructionPoint.x, y: instructionPoint.y }, rectValue)) {
      warnings.push("指令目标点不在控件矩形内，请核对坐标来源");
    }
  }
  if (normalized) {
    if (normalized.x < 0 || normalized.x > 1 || normalized.y < 0 || normalized.y > 1) {
      warnings.push("归一化坐标超出 [0,1] 范围，可能坐标系不一致");
    }
  }
  const dbConflict = buildDbConflict(step, task);
  if (dbConflict.hasConflict) warnings.push(dbConflict.note);

  const verification = buildVerification(entries, index, codeInfo.code, step, task);

  let status: AttemptStatus;
  const rawStatus = (task?.status ?? step.resultStatus ?? "").toLowerCase();
  if (rawStatus.includes("fail") || rawStatus.includes("error")) {
    status = run.failureSource && /403|captcha|login|egress|blocked|人机|登录|验证/i.test(run.failureSource) ? "blocked" : "failed";
  } else if (step.actionType === "assert" || step.actionType === "wait") {
    status = verification.assertionPassed === true ? "passed" : verification.assertionPassed === false ? "failed" : "pending";
  } else if ((step.actionType === "tap" || step.actionType === "input") && verification.assertionPassed === true && verification.assertionRelation === "direct") {
    status = "passed";
  } else if ((step.actionType === "tap" || step.actionType === "input") && verification.assertionPassed === false && verification.assertionRelation === "direct") {
    status = "failed";
  } else {
    status = "pending";
  }

  return {
    stepCode: codeInfo.code,
    stepName: codeInfo.code ? getStepDefinition(codeInfo.code).name : null,
    mappingSource: codeInfo.source,
    mappingNote: codeInfo.note,
    seq: step.seq,
    taskId: task?.taskId ?? null,
    actionType: step.actionType,
    actionLabel: actionLabel(step.actionType, task),
    instruction: step.instruction,
    status,
    statusLabel: ATTEMPT_STATUS_LABELS[status],
    timing: {
      start: task?.timingStart ?? (Number.isNaN(Date.parse(step.at)) ? null : Date.parse(step.at)),
      end: task?.timingEnd ?? null,
      costMs: task?.costMs ?? (step.durationMs > 0 ? step.durationMs : null),
      startLabel: task?.timingStart ? formatTime(task.timingStart) : step.at ? formatTime(Date.parse(step.at)) : null,
    },
    before,
    after,
    points: { plan: planPoint, instruction: instructionPoint, device: devicePoint },
    control: {
      description,
      descriptionSource,
      role: null,
      roleNote: "旧库未单独采集控件角色（a11y/DOM）",
      rect,
      screen,
      contentArea: null,
      contentAreaNote: "尚未采集内容区尺寸；无法按内容区基准换算",
      coordinateUnit: screen ? `截图像素（${screen.width}×${screen.height}）` : "截图像素（尺寸尚未采集）",
      dpr,
      dprSource: task?.ui.dpr !== null && task?.ui.dpr !== undefined ? "raw.uiContext.deprecatedDpr / shrunkShotToLogicalRatio" : "steps.dpr（旧库回退）",
      normalized,
      normalizedSource: normalized ? "指令目标点 ÷ shotSize" : "无可用指令目标点或屏幕尺寸",
      basis: "截图全屏坐标（以 shotSize 为基准）",
      locateBasis: instructionPoint.present
        ? instructionPoint.source === "raw.param.locate.center"
          ? "执行动作参数 raw.param.locate（模型定位结果，不是设备触点）"
          : "旧库 steps.center_x/y（回退）"
        : "无",
    },
    verification,
    warnings,
    dbConflict,
    rawSource,
    rawParseError: rawError,
  };
}

function buildVerification(
  entries: ResolvedStep[],
  index: number,
  code: StepCode | null,
  step: StepRecord,
  task: RawTask | null,
): VerificationView {
  const isSelfAssertion = step.actionType === "assert" || step.actionType === "wait";
  if (isSelfAssertion) {
    const expected = paramText(task, ["dataDemand", "prompt", "instruction"]) ?? step.instruction ?? null;
    const bool = parseBooleanOutput(task?.output ?? null);
    const text = outputText(task?.output ?? null);
    return {
      expected,
      expectedSource: "本步骤断言条件（raw.param.dataDemand / instruction）",
      readback: text === null ? null : bool === null ? text : `${text}（${bool ? "通过" : "未通过"}）`,
      readbackValue: text,
      readbackSource: task ? `seq ${step.seq} 断言输出` : "旧库结果字段（raw 不可用）",
      assertionSeq: step.seq,
      assertionStepId: step.id,
      assertionRelation: "direct",
      assertionPassed: bool,
      note: bool === true ? "本步骤自身断言通过" : bool === false ? "本步骤自身断言未通过" : "本步骤断言结果尚未采集",
    };
  }

  let assertionIndex = -1;
  for (let cursor = index + 1; cursor < entries.length; cursor += 1) {
    const candidate = entries[cursor];
    if (!candidate) continue;
    if (candidate.step.actionType === "assert" || candidate.step.actionType === "wait") {
      assertionIndex = cursor;
      break;
    }
  }
  if (assertionIndex < 0) {
    const definition = code ? getStepDefinition(code) : null;
    return {
      expected: definition ? `${definition.purpose}（待后续断言验证）` : null,
      expectedSource: "步骤定义（无后续断言）",
      readback: null,
      readbackValue: null,
      readbackSource: "尚未采集",
      assertionSeq: null,
      assertionStepId: null,
      assertionRelation: "none",
      assertionPassed: null,
      note: "后续没有可用的页面断言，不能判定本动作通过",
    };
  }

  const assertionEntry = entries[assertionIndex];
  if (!assertionEntry) {
    return {
      expected: null,
      expectedSource: "无",
      readback: null,
      readbackValue: null,
      readbackSource: "尚未采集",
      assertionSeq: null,
      assertionStepId: null,
      assertionRelation: "none",
      assertionPassed: null,
      note: "后续断言条目不可用",
    };
  }
  const assertionTask = assertionEntry.task;
  const expected =
    paramText(assertionTask, ["dataDemand", "prompt", "instruction"]) ??
    assertionEntry.step.instruction ??
    null;
  const bool = parseBooleanOutput(assertionTask?.output ?? null);
  const text = outputText(assertionTask?.output ?? null);

  const between = entries.slice(index + 1, assertionIndex);
  const sameStepActionBetween = between.some(
    (candidate) =>
      candidate.step.id !== step.id &&
      (candidate.step.actionType === "tap" || candidate.step.actionType === "input") &&
      inferStepCode(candidate.step.actionType, `${candidate.step.instruction} ${candidate.task?.execName ?? ""}`, null).code === code,
  );

  let relation: VerificationView["assertionRelation"] = "indirect";
  let note = "后续断言不是本动作的直接验证，仅作旁证";
  if (code === "S6") {
    const assertionCodeForS6 = inferStepCode(assertionEntry.step.actionType, `${assertionEntry.step.instruction} ${assertionEntry.task?.execName ?? ""}`, null).code;
    if (assertionCodeForS6 === "S7" && !sameStepActionBetween) {
      relation = "direct";
      note = `直接证据：后续 seq ${assertionEntry.step.seq} 的列表断言${bool === true ? "通过" : bool === false ? "未通过" : "结果未知"}`;
    } else if (assertionCodeForS6 === "S7") {
      relation = "indirect";
      note = `间接证据：seq ${assertionEntry.step.seq} 的断言发生在下一次 S6 尝试之后，不能单独证明本次提交成功`;
    }
  } else if (code === "S8" || code === "S9") {
    const assertionCodeForTarget = inferStepCode(assertionEntry.step.actionType, `${assertionEntry.step.instruction} ${assertionEntry.task?.execName ?? ""}`, null).code;
    if (assertionCodeForTarget === "S10" && !sameStepActionBetween) {
      relation = "direct";
      note = `直接证据：后续 seq ${assertionEntry.step.seq} 的详情断言${bool === true ? "通过" : bool === false ? "未通过" : "结果未知"}`;
    }
  } else if (code === "S4" || code === "S5") {
    relation = "indirect";
    note = "后续页面断言不能替代 S5 回读确认，输入是否进入搜索框仍需单独证据";
  }

  return {
    expected,
    expectedSource: `后续断言 seq ${assertionEntry.step.seq}（raw.param.dataDemand / instruction）`,
    readback: text === null ? null : bool === null ? text : `${text}（${bool ? "通过" : "未通过"}）`,
    readbackValue: text,
    readbackSource: assertionTask ? `seq ${assertionEntry.step.seq} 断言输出` : "旧库结果字段（raw 不可用）",
    assertionSeq: assertionEntry.step.seq,
    assertionStepId: assertionEntry.step.id,
    assertionRelation: relation,
    assertionPassed: bool,
    note,
  };
}

function buildStepGroups(views: StepView[]): StepGroupView[] {
  const byCode = new Map<StepCode, StepView[]>();
  for (const view of views) {
    if (!view.stepCode) continue;
    const list = byCode.get(view.stepCode) ?? [];
    list.push(view);
    byCode.set(view.stepCode, list);
  }
  const statusByCode = new Map<StepCode, GroupStatus>();
  for (const definition of STEP_DEFINITIONS) {
    const list = byCode.get(definition.code) ?? [];
    if (list.length === 0) {
      statusByCode.set(definition.code, "not_executed");
    } else if (list.some((view) => view.status === "failed")) {
      statusByCode.set(definition.code, "failed");
    } else if (list.some((view) => view.status === "blocked")) {
      statusByCode.set(definition.code, "blocked");
    } else if (list.some((view) => view.status === "passed")) {
      statusByCode.set(definition.code, "passed");
    } else {
      statusByCode.set(definition.code, "pending");
    }
  }
  const s10Passed = statusByCode.get("S10") === "passed";

  return STEP_DEFINITIONS.map((definition) => {
    const list = byCode.get(definition.code) ?? [];
    const steps = list.map((view) => view.seq);
    const stepIds = list.map((view) => view.id);
    const attempts = list
      .filter((view) => view.actionType === "tap" || view.actionType === "input" || (definition.code === "S1" && view.actionType === "launch"));
    const attemptSeqs = attempts.map((view) => view.seq);
    const attemptStepIds = attempts.map((view) => view.id);
    let status = statusByCode.get(definition.code) ?? "not_executed";
    let note = "";
    if (list.length === 0) {
      note = "本次运行没有对应动作；可能由其他动作合并完成，待确认";
    } else if ((definition.code === "S8" || definition.code === "S9") && status === "pending" && s10Passed) {
      status = "passed";
      note = "由后续 S10 详情断言确认";
    } else if (definition.code === "S6" && status === "passed") {
      note = "至少一次提交由后续 S7 列表断言确认；其余尝试见时间线";
    } else if (status === "pending") {
      note = "有动作记录，但没有直接验证证据";
    } else if (status === "passed") {
      note = "有通过的验证证据";
    } else if (status === "failed") {
      note = "至少一次尝试失败或断言未通过";
    } else if (status === "blocked") {
      note = "尝试受外部条件阻断";
    }
    return {
      code: definition.code,
      name: definition.name,
      purpose: definition.purpose,
      status,
      statusLabel: GROUP_STATUS_LABELS[status],
      steps,
      attemptSeqs,
      stepIds,
      attemptStepIds,
      note,
    };
  });
}

function findStepAttempts(source: LearningSource, run: RunRecord, target: StepCode): number[] {
  const { entries } = resolveRunEntries(source, run);
  const overrides = source.getStepOverrides().get(run.runId) ?? new Map<number, StepOverride>();
  const codes = assignStepCodes(entries, overrides);
  return entries
    .filter((entry) => codes.get(entry.step.id)?.code === target && (entry.step.actionType === "tap" || entry.step.actionType === "input"))
    .map((entry) => entry.step.seq);
}

export function buildRunDetail(source: LearningSource, run: RunRecord, config: LearnConfig): RunDetail {
  const { entries, rawIndex } = resolveRunEntries(source, run);
  const overrides = source.getStepOverrides().get(run.runId) ?? new Map<number, StepOverride>();
  const codes = assignStepCodes(entries, overrides);

  const steps: StepView[] = entries.map((entry, index) => {
    const codeInfo = codes.get(entry.step.id) ?? { code: null, source: "pending" as const, note: "未映射" };
    const replay = buildStepReplay(config, run, entries, index, codeInfo);
    const orderTime = entry.orderTime;
    const previous = index > 0 ? entries[index - 1] : null;
    const orderUncertain = orderTime === null || Boolean(previous && previous.orderTime === orderTime && previous.orderTie === entry.orderTie);
    return {
      id: entry.step.id,
      seq: entry.step.seq,
      chainPos: entry.step.chainPos ?? entry.step.seq,
      actionPos: entry.step.actionPos ?? null,
      retrySeq: entry.step.retrySeq ?? null,
      stableId: entry.task?.taskId ?? `${run.runId}:step:${entry.step.id}`,
      taskId: entry.task?.taskId ?? null,
      stepCode: codeInfo.code,
      stepName: codeInfo.code ? getStepDefinition(codeInfo.code).name : null,
      mappingSource: codeInfo.source,
      mappingNote: codeInfo.note,
      actionType: entry.step.actionType,
      actionLabel: replay.actionLabel,
      instruction: entry.step.instruction,
      status: replay.status,
      statusLabel: replay.statusLabel,
      orderTime,
      orderLabel: orderTime === null ? "时间未知" : formatTime(orderTime),
      orderUncertain,
      phase: entry.step.phase,
      execName: entry.task?.execName ?? "",
      costMs: entry.task?.costMs ?? (entry.step.durationMs > 0 ? entry.step.durationMs : null),
      tokenTotal: entry.step.tokenIn + entry.step.tokenOut,
      error: entry.step.error,
      replay,
    };
  });

  const stepGroups = buildStepGroups(steps);
  const siteInfo = source.getSiteInfo(run.site);
  const historyRuns = source
    .listRuns()
    .filter((candidate) => candidate.site === run.site && candidate.runId !== run.runId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || compareChainIds(b.chainId, a.chainId));
  const history: HistoryRun[] = historyRuns.map((candidate) => {
    const attempts = findStepAttempts(source, candidate, "S6");
    return {
      chainId: candidate.chainId,
      runId: candidate.runId,
      status: candidate.status,
      statusLabel: runStatusLabel(candidate.status),
      createdAt: candidate.createdAt,
      createdAtLabel: formatDateTime(candidate.createdAt),
      failureSource: candidate.failureSource,
      s6Attempts: attempts,
      note: attempts.length > 0 ? `映射到 S6 提交动作 ${attempts.length} 次` : "未映射到 S6 提交动作",
    };
  });

  const stepDurationSum = source.listSteps(run.chainId).reduce((sum, item) => sum + (item.durationMs > 0 ? item.durationMs : 0), 0);
  const durationMs = run.durationMs > 0 ? run.durationMs : stepDurationSum;
  const methodType = normalizeMethodType(run.strategyType);
  const warnings = [...rawIndex.warnings];
  if (rawIndex.error) warnings.push(rawIndex.error);
  if (steps.length === 0) warnings.push("该运行没有步骤记录，无法回放动作");

  return {
    chainId: run.chainId,
    runId: run.runId,
    site: run.site,
    siteName: siteInfo?.name ?? run.site,
    purpose: run.purpose,
    purposeLabel: purposeLabel(run.purpose),
    status: run.status,
    statusLabel: runStatusLabel(run.status),
    failureSource: run.failureSource,
    createdAt: run.createdAt,
    createdAtLabel: formatDateTime(run.createdAt),
    strategyType: run.strategyType,
    methodLabel: METHOD_LABELS[methodType],
    strategy: run.strategy,
    methodologyVersion: run.methodologyVersion,
    deviceModel: run.deviceModel,
    browser: run.browser,
    channel: run.channel,
    resolution: run.resolution,
    dpr: run.dpr,
    tokenIn: run.tokenIn,
    tokenOut: run.tokenOut,
    durationMs,
    durationBasis: run.durationMs > 0 ? "chains.duration_ms" : "steps.duration_ms 合计（旧库链耗时为 0）",
    steps,
    stepGroups,
    stepDefs: STEP_DEFINITIONS,
    history,
    warnings,
    targetName: rawIndex.targetName,
  };
}
