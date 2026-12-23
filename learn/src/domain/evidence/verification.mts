import { getStepDefinition, inferStepCode } from "../steps.mts";
import {
  jsonBoolean,
  jsonString,
  type JsonValue,
  type RawTask,
  type StepCode,
  type StepRecord,
  type VerificationView,
} from "../types.mts";
import type { ResolvedStep } from "./raw.mts";

export function taskInstruction(task: RawTask | null): string | null {
  if (!task) return null;
  for (const key of ["dataDemand", "prompt", "instruction"]) {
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

export function buildVerification(
  entries: ResolvedStep[],
  index: number,
  code: StepCode | null,
  step: StepRecord,
  task: RawTask | null,
): VerificationView {
  const isSelfAssertion = step.actionType === "assert" || step.actionType === "wait";
  if (isSelfAssertion) {
    const expected = taskInstruction(task) ?? step.instruction ?? null;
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
    taskInstruction(assertionTask) ??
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
