import { type StepInference, inferStepCode, isStepCode, STEP_DEFINITIONS } from "../steps.mts";
import {
  GROUP_STATUS_LABELS,
  type GroupStatus,
  type LearningSource,
  type RunRecord,
  type StepCode,
  type StepGroupView,
  type StepOverride,
  type StepView,
} from "../types.mts";
import { type ResolvedStep, resolveRunEntries } from "./raw.mts";
import { extractActionLocate } from "./replay.mts";
import { taskInstruction } from "./verification.mts";

export function assignStepCodes(entries: ResolvedStep[], overrides: Map<number, StepOverride>): Map<string, StepInference> {
  const result = new Map<string, StepInference>();
  const seqCounts = new Map<number, number>();
  for (const entry of entries) seqCounts.set(entry.step.seq, (seqCounts.get(entry.step.seq) ?? 0) + 1);
  let previousCode: StepCode | null = null;
  for (const entry of entries) {
    const { step, task } = entry;
    const hinted = (step.stepCodeHint ?? "").trim();
    if (hinted !== "" && isStepCode(hinted)) {
      const info: StepInference = {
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
      const info: StepInference = { code: override.step, source: override.source, note: override.note };
      result.set(step.id, info);
      previousCode = override.step;
      continue;
    }
    const text = [
      step.instruction,
      task?.execName ?? "",
      taskInstruction(task) ?? "",
      extractActionLocate(task).description ?? "",
    ].join(" ");
    const inference = inferStepCode(step.actionType, text, previousCode);
    result.set(step.id, inference);
    if (inference.code) previousCode = inference.code;
  }
  return result;
}

export function buildStepGroups(views: StepView[]): StepGroupView[] {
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

export function findStepAttempts(source: LearningSource, run: RunRecord, target: StepCode): number[] {
  const { entries } = resolveRunEntries(source, run);
  const overrides = source.getStepOverrides().get(run.runId) ?? new Map<number, StepOverride>();
  const codes = assignStepCodes(entries, overrides);
  return entries
    .filter((entry) => codes.get(entry.step.id)?.code === target && (entry.step.actionType === "tap" || entry.step.actionType === "input"))
    .map((entry) => entry.step.seq);
}
