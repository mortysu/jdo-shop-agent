import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { LearnConfig } from "../../config.mts";
import {
  compareChainIds,
  isJsonObject,
  jsonArray,
  jsonNumber,
  jsonObject,
  jsonString,
  type LearningSource,
  type RawRecorderShot,
  type RawRunIndex,
  type RawTask,
  type RawUi,
  type RunRecord,
  type StepRecord,
} from "../types.mts";

interface RawParseContext {
  file: string;
  orderIndex: number;
  execName: string;
  fallbackStart: number | null;
}

export interface ResolvedStep {
  step: StepRecord;
  task: RawTask | null;
  rawSource: "raw_run" | "db_raw" | "db_columns";
  rawError: string | null;
  orderTime: number | null;
  orderTie: number;
}

const SAFE_RUN_ID = /^[A-Za-z0-9_-]{1,96}$/;

const IMAGE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,140}\.(?:jpe?g|png|webp)$/i;

export function safeImageFile(value: string | null): string | null {
  if (!value) return null;
  const file = basename(value);
  if (!IMAGE_FILE.test(file) || file.includes("..")) return null;
  return file;
}

function parseRawObject(value: unknown, context: RawParseContext): RawTask | null {
  if (!isJsonObject(value)) return null;
  const timing = jsonObject(value.timing);
  const uiContext = jsonObject(value.uiContext);
  const shotSize = jsonObject(uiContext.shotSize);
  const screenshot = jsonObject(uiContext.screenshot);
  const recorderRaw = jsonArray(value.recorder);
  const recorder: RawRecorderShot[] = [];
  for (const item of recorderRaw) {
    if (!isJsonObject(item)) continue;
    const shot = jsonObject(item.screenshot);
    const file = safeImageFile(jsonString(shot.path));
    if (!file) continue;
    recorder.push({
      timing: jsonString(item.timing) ?? "",
      file,
      capturedAt: jsonNumber(shot.capturedAt),
      ts: jsonNumber(item.ts),
    });
  }
  const ui: RawUi = {
    shot: jsonString(uiContext.shot),
    image: jsonString(uiContext.image),
    screenshotPath: jsonString(screenshot.path),
    shotW: jsonNumber(shotSize.width),
    shotH: jsonNumber(shotSize.height),
    dpr: jsonNumber(uiContext.deprecatedDpr) ?? jsonNumber(uiContext.shrunkShotToLogicalRatio),
    capturedAt: jsonNumber(screenshot.capturedAt),
  };
  const timingStart = jsonNumber(timing.start) ?? context.fallbackStart;
  return {
    taskId: jsonString(value.taskId),
    execName: context.execName,
    type: jsonString(value.type) ?? "",
    subType: jsonString(value.subType) ?? "",
    status: jsonString(value.status) ?? "",
    timingStart,
    timingEnd: jsonNumber(timing.end),
    costMs: jsonNumber(timing.cost),
    param: jsonObject(value.param),
    output: value.output === undefined ? null : value.output,
    ui,
    recorder,
    orderIndex: context.orderIndex,
    file: context.file,
  };
}

function readDeclaredTarget(config: LearnConfig, runId: string): string | null {
  const planPath = join(config.runsRoot, runId, "plan.json");
  if (!existsSync(planPath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(planPath, "utf8"));
    if (!isJsonObject(parsed)) return null;
    const names: string[] = [];
    for (const project of jsonArray(parsed.projects)) {
      if (!isJsonObject(project)) continue;
      for (const document of jsonArray(project.documents)) {
        if (!isJsonObject(document)) continue;
        for (const item of jsonArray(document.cases)) {
          if (!isJsonObject(item)) continue;
          const name = (jsonString(item.name) ?? "").trim();
          if (name !== "" && !names.includes(name)) names.push(name);
        }
      }
    }
    return names.length > 0 ? names.join(" / ") : null;
  } catch {
    return null;
  }
}

export function loadRawRun(config: LearnConfig, runId: string): RawRunIndex {
  const empty: RawRunIndex = {
    runId,
    available: false,
    tasks: [],
    tasksById: new Map<string, RawTask>(),
    warnings: [],
    error: null,
    targetName: null,
  };
  if (!SAFE_RUN_ID.test(runId) || runId.includes("..")) {
    return { ...empty, error: "运行编号非法，无法读取原始记录" };
  }
  const targetName = readDeclaredTarget(config, runId);
  const recordsDir = join(config.runsRoot, runId, "records");
  if (!existsSync(recordsDir)) {
    return { ...empty, targetName, error: `原始记录目录不存在：${recordsDir}` };
  }
  let files: string[] = [];
  try {
    files = readdirSync(recordsDir).filter((name) => name.endsWith(".json")).sort();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...empty, targetName, error: `原始记录目录读取失败：${message}` };
  }
  if (files.length === 0) {
    return { ...empty, targetName, error: "records 目录下没有 JSON 记录文件" };
  }

  const tasks: RawTask[] = [];
  const warnings: string[] = [];
  let orderIndex = 0;
  for (const file of files) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(recordsDir, file), "utf8"));
      if (!isJsonObject(parsed)) {
        warnings.push(`原始记录 ${file} 顶层不是对象，已跳过`);
        continue;
      }
      for (const executionRaw of jsonArray(parsed.executions)) {
        if (!isJsonObject(executionRaw)) continue;
        const execName = jsonString(executionRaw.name) ?? "";
        const logTime = jsonNumber(executionRaw.logTime);
        for (const taskRaw of jsonArray(executionRaw.tasks)) {
          orderIndex += 1;
          const task = parseRawObject(taskRaw, {
            file,
            orderIndex,
            execName,
            fallbackStart: logTime,
          });
          if (task) tasks.push(task);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`原始记录 ${file} 解析失败：${message}`);
    }
  }
  const tasksById = new Map<string, RawTask>();
  for (const task of tasks) {
    if (!task.taskId) continue;
    if (!tasksById.has(task.taskId)) tasksById.set(task.taskId, task);
  }
  return {
    runId,
    available: tasks.length > 0,
    tasks,
    tasksById,
    warnings,
    error: tasks.length === 0 ? "原始记录未解析出任何任务" : null,
    targetName,
  };
}

function parseDbRawStep(step: StepRecord): { task: RawTask | null; error: string | null } {
  if (!step.raw || step.raw.trim() === "") return { task: null, error: null };
  try {
    const parsed: unknown = JSON.parse(step.raw);
    if (!isJsonObject(parsed)) return { task: null, error: "steps.raw 顶层不是对象" };
    const atMs = Date.parse(step.at);
    const fallbackStart = Number.isNaN(atMs) ? null : atMs;
    const task = parseRawObject(parsed, {
      file: "steps.raw",
      orderIndex: step.seq,
      execName: step.instruction,
      fallbackStart,
    });
    return task ? { task, error: null } : { task: null, error: "steps.raw 缺少可解析字段" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { task: null, error: `steps.raw 解析失败：${message}` };
  }
}

function resolveStepRaw(step: StepRecord, rawIndex: RawRunIndex): { task: RawTask | null; source: ResolvedStep["rawSource"]; error: string | null } {
  const parsed = parseDbRawStep(step);
  const dbTask = parsed.task;
  if (dbTask?.taskId) {
    const matched = rawIndex.tasksById.get(dbTask.taskId);
    if (matched) return { task: matched, source: "raw_run", error: parsed.error };
  }
  if (dbTask?.timingStart !== null && dbTask?.timingStart !== undefined) {
    const candidates = rawIndex.tasks.filter(
      (task) => task.timingStart === dbTask.timingStart && task.type === dbTask.type && task.subType === dbTask.subType,
    );
    if (candidates.length === 1 && candidates[0]) {
      return { task: candidates[0], source: "raw_run", error: parsed.error };
    }
  }
  if (dbTask) return { task: dbTask, source: "db_raw", error: parsed.error };
  return { task: null, source: "db_columns", error: parsed.error };
}

export function resolveRunEntries(source: LearningSource, run: RunRecord): { entries: ResolvedStep[]; rawIndex: RawRunIndex } {
  const rawIndex = source.getRawRun(run.runId);
  const steps = source.listSteps(run.chainId);
  const entries: ResolvedStep[] = steps.map((step) => {
    const resolved = resolveStepRaw(step, rawIndex);
    const orderTime = resolved.task?.timingStart ?? (Number.isNaN(Date.parse(step.at)) ? null : Date.parse(step.at));
    const orderTie = resolved.task?.orderIndex ?? step.seq;
    return {
      step,
      task: resolved.task,
      rawSource: resolved.source,
      rawError: resolved.error,
      orderTime,
      orderTie,
    };
  });
  entries.sort((a, b) => {
    if (a.orderTime === null && b.orderTime === null) {
      return a.orderTie - b.orderTie || a.step.seq - b.step.seq || compareChainIds(a.step.id, b.step.id);
    }
    if (a.orderTime === null) return 1;
    if (b.orderTime === null) return -1;
    if (a.orderTime !== b.orderTime) return a.orderTime - b.orderTime;
    return a.orderTie - b.orderTie || a.step.seq - b.step.seq || compareChainIds(a.step.id, b.step.id);
  });
  return { entries, rawIndex };
}
