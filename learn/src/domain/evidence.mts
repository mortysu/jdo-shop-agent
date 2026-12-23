import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { LearnConfig } from "../config.mts";
import { buildImageUrl } from "../http/image-guard.mts";
import { normalizePoint, pointInRect } from "./geometry.mts";
import { getStepDefinition, inferStepCode, isStepCode, STEP_DEFINITIONS } from "./steps.mts";
import {
  compareChainIds,
  ATTEMPT_STATUS_LABELS,
  EVIDENCE_KIND_LABELS,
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
  type DbConflictView,
  type EvidenceKind,
  type GroupStatus,
  type HistoryRun,
  type JsonValue,
  type LearningSource,
  type MappingSource,
  type Point,
  type PointView,
  type RawRecorderShot,
  type RawRunIndex,
  type RawTask,
  type RawUi,
  type Rect,
  type RectView,
  type RunDetail,
  type RunRecord,
  type ScreenshotView,
  type Size,
  type StepCode,
  type StepGroupView,
  type StepImageRecord,
  type StepOverride,
  type StepReplay,
  type StepRecord,
  type StepView,
  type VerificationView,
} from "./types.mts";

interface RawParseContext {
  file: string;
  orderIndex: number;
  execName: string;
  fallbackStart: number | null;
}

interface ResolvedStep {
  step: StepRecord;
  task: RawTask | null;
  rawSource: "raw_run" | "db_raw" | "db_columns";
  rawError: string | null;
  orderTime: number | null;
  orderTie: number;
}

interface CodeInfo {
  code: StepCode | null;
  source: MappingSource;
  note: string;
}

const SAFE_RUN_ID = /^[A-Za-z0-9_-]{1,96}$/;
const IMAGE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,140}\.(?:jpe?g|png|webp)$/i;

function stripExtension(value: string): string {
  return basename(value).replace(/\.(?:jpe?g|png|webp)$/i, "");
}

function safeImageFile(value: string | null): string | null {
  if (!value) return null;
  const file = basename(value);
  if (!IMAGE_FILE.test(file) || file.includes("..")) return null;
  return file;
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

function rawBeforeFile(task: RawTask | null): string | null {
  if (!task) return null;
  return safeImageFile(task.ui.shot ?? task.ui.image ?? task.ui.screenshotPath);
}

function rawAfterRecorder(task: RawTask | null): RawRecorderShot | null {
  if (!task) return null;
  const exact = task.recorder.find((shot) => shot.timing === "after-calling");
  if (exact) return exact;
  return task.recorder.find((shot) => shot.timing.includes("after")) ?? null;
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

export function isCycleHop(current: number | string, candidate: number | string, visited: ReadonlySet<number | string>): boolean {
  return candidate === current || visited.has(candidate);
}

function hopKey(step: StepRecord): string {
  return step.seqKind === "position" ? `step:${step.id}` : `seq:${step.seq}`;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("..");
}

function missingScreenshot(kind: EvidenceKind, note: string, source: string): ScreenshotView {
  return {
    kind,
    kindLabel: EVIDENCE_KIND_LABELS[kind],
    imageId: null,
    url: null,
    source,
    capturedAt: null,
    capturedAtLabel: null,
    width: null,
    height: null,
    note,
  };
}

function rawScreenshot(
  config: LearnConfig,
  runId: string,
  file: string,
  source: string,
  capturedAt: number | null,
  width: number | null,
  height: number | null,
): ScreenshotView | null {
  const safe = safeImageFile(file);
  if (!safe) return null;
  const path = join(config.runsRoot, runId, "records", "screenshots", safe);
  if (!existsSync(path)) return null;
  return {
    kind: "direct",
    kindLabel: EVIDENCE_KIND_LABELS.direct,
    imageId: stripExtension(safe),
    url: buildImageUrl({ kind: "raw", runId, file: safe }),
    source,
    capturedAt,
    capturedAtLabel: capturedAt === null ? null : formatTime(capturedAt),
    width,
    height,
    note: "原始运行截图",
  };
}

function evidenceScreenshot(config: LearnConfig, site: string, dbId: string, note: string): ScreenshotView | null {
  const id = stripExtension(dbId);
  if (!id) return null;
  for (const ext of [".jpeg", ".jpg", ".png"]) {
    const file = `${id}${ext}`;
    const path = join(config.evidenceRoot, site, "shots", file);
    if (!existsSync(path)) continue;
    return {
      kind: "db_fallback",
      kindLabel: EVIDENCE_KIND_LABELS.db_fallback,
      imageId: id,
      url: buildImageUrl({ kind: "evidence", site, file }),
      source: "steps.image_before/after",
      capturedAt: null,
      capturedAtLabel: null,
      width: null,
      height: null,
      note,
    };
  }
  return null;
}

const LEARN_IMAGE_REL = /^([A-Za-z0-9][A-Za-z0-9.-]{0,140})\/shots\/([A-Za-z0-9][A-Za-z0-9._-]{0,140}\.(?:jpe?g|png|webp))$/i;

function recordedImageScreenshot(
  config: LearnConfig,
  site: string,
  image: StepImageRecord,
  phase: "before" | "after",
): ScreenshotView {
  const source = `learn_images.shot_phase=${phase}`;
  const relPath = image.relPath;
  const match = LEARN_IMAGE_REL.exec(relPath);
  if (!match || match[1] !== site || !match[2] || match[2].includes("..") || relPath.includes("\\")) {
    return missingScreenshot("missing", `learn_images ${phase} 路径非法或越界：${relPath}`, source);
  }
  const file = safeImageFile(match[2]);
  if (!file) return missingScreenshot("missing", `learn_images ${phase} 路径非法或越界：${relPath}`, source);
  const root = join(config.evidenceRoot, site, "shots");
  const candidate = join(root, file);
  let readable = false;
  try {
    if (existsSync(root) && existsSync(candidate)) {
      const realRoot = realpathSync(root);
      const realCandidate = realpathSync(candidate);
      readable = isInsideRoot(realRoot, realCandidate) && statSync(realCandidate).isFile();
    }
  } catch {
    readable = false;
  }
  if (!readable) {
    return missingScreenshot("missing", `learn_images ${phase} 文件缺失或不可读：${relPath}`, source);
  }
  const shotMs = image.shotAt ? Date.parse(image.shotAt) : Number.NaN;
  const capturedAt = Number.isNaN(shotMs) ? null : shotMs;
  return {
    kind: "direct",
    kindLabel: EVIDENCE_KIND_LABELS.direct,
    imageId: stripExtension(file),
    url: buildImageUrl({ kind: "evidence", site, file }),
    source,
    capturedAt,
    capturedAtLabel: capturedAt === null ? null : formatTime(capturedAt),
    width: image.width,
    height: image.height,
    note: `步骤证据表 learn_images（${phase === "before" ? "操作前" : "操作后"}图）`,
  };
}

function resolveBeforeScreenshot(
  config: LearnConfig,
  runId: string,
  site: string,
  entry: ResolvedStep,
  previous: ResolvedStep | null,
  visited: Set<string>,
): ScreenshotView | null {
  const { step, task } = entry;
  if (step.beforeImage) return recordedImageScreenshot(config, site, step.beforeImage, "before");
  const rawFile = rawBeforeFile(task);
  const width = task?.ui.shotW ?? (step.shotW > 0 ? step.shotW : null);
  const height = task?.ui.shotH ?? (step.shotH > 0 ? step.shotH : null);
  const dbRef = step.imageBefore || step.screenshotBefore;
  if (rawFile) {
    const direct = rawScreenshot(config, runId, rawFile, "raw.uiContext.shot", task?.ui.capturedAt ?? null, width, height);
    if (direct) return direct;
    const fallback = evidenceScreenshot(config, site, dbRef, "原始前图缺失，回退旧库图");
    if (fallback) return fallback;
    return missingScreenshot("missing", `原始前图文件缺失：${rawFile}`, "raw.uiContext.shot");
  }
  if (previous) {
    const prevAfter = rawAfterRecorder(previous.task);
    if (prevAfter) {
      if (isCycleHop(hopKey(step), hopKey(previous.step), visited)) {
        return missingScreenshot("cycle", "前图引用循环：上一步指向当前步骤或已访问步骤，已停止查找", "引用保护");
      }
      const indirect = rawScreenshot(
        config,
        runId,
        prevAfter.file,
        `seq ${previous.step.seq} recorder 后图`,
        prevAfter.capturedAt,
        previous.task?.ui.shotW ?? (previous.step.shotW > 0 ? previous.step.shotW : null),
        previous.task?.ui.shotH ?? (previous.step.shotH > 0 ? previous.step.shotH : null),
      );
      if (indirect) {
        return {
          ...indirect,
          kind: "indirect_prev",
          kindLabel: EVIDENCE_KIND_LABELS.indirect_prev,
          note: "间接证据：当前步骤没有前图，使用上一步 recorder 后图",
        };
      }
    }
  }
  const fallback = evidenceScreenshot(config, site, dbRef, "raw 前图缺失，回退旧库图");
  if (fallback) return fallback;
  if (dbRef) return missingScreenshot("missing", `旧库前图文件缺失：${dbRef}`, "steps.image_before/after");
  return null;
}

function resolveAfterScreenshot(
  config: LearnConfig,
  runId: string,
  site: string,
  entry: ResolvedStep,
  next: ResolvedStep | null,
  visited: Set<string>,
): ScreenshotView | null {
  const { step, task } = entry;
  if (step.afterImage) return recordedImageScreenshot(config, site, step.afterImage, "after");
  const width = task?.ui.shotW ?? (step.shotW > 0 ? step.shotW : null);
  const height = task?.ui.shotH ?? (step.shotH > 0 ? step.shotH : null);
  const recorded = rawAfterRecorder(task);
  const dbRef = step.imageAfter || step.screenshotAfter;
  if (recorded) {
    const direct = rawScreenshot(config, runId, recorded.file, "raw.recorder after-calling", recorded.capturedAt, width, height);
    if (direct) return direct;
  }
  if (next) {
    const nextFile = rawBeforeFile(next.task);
    if (nextFile) {
      if (isCycleHop(hopKey(step), hopKey(next.step), visited)) {
        return missingScreenshot("cycle", "后图引用循环：下一步指回当前步骤或已访问步骤，已停止查找", "引用保护");
      }
      const indirect = rawScreenshot(
        config,
        runId,
        nextFile,
        `seq ${next.step.seq} uiContext.shot`,
        next.task?.ui.capturedAt ?? null,
        next.task?.ui.shotW ?? (next.step.shotW > 0 ? next.step.shotW : null),
        next.task?.ui.shotH ?? (next.step.shotH > 0 ? next.step.shotH : null),
      );
      if (indirect) {
        return {
          ...indirect,
          kind: "indirect_next",
          kindLabel: EVIDENCE_KIND_LABELS.indirect_next,
          note: "间接证据：动作本身没有 recorder 后图，仅有下一步前图",
        };
      }
    }
  }
  const fallback = evidenceScreenshot(config, site, dbRef, "raw 后图缺失，回退旧库图");
  if (fallback) return fallback;
  if (recorded) return missingScreenshot("missing", `recorder 后图文件缺失：${recorded.file}`, "raw.recorder after-calling");
  if (dbRef) return missingScreenshot("missing", `旧库后图文件缺失：${dbRef}`, "steps.image_before/after");
  return null;
}

function buildDbConflict(step: StepRecord, task: RawTask | null): DbConflictView {
  const beforeDb = stripExtension(step.imageBefore || step.screenshotBefore) || null;
  const afterDb = stripExtension(step.imageAfter || step.screenshotAfter) || null;
  const beforeRaw = rawBeforeFile(task) ? stripExtension(rawBeforeFile(task) ?? "") : null;
  const afterRecorder = rawAfterRecorder(task);
  const afterRaw = afterRecorder ? stripExtension(afterRecorder.file) : null;
  const beforeConflict = Boolean(beforeDb && beforeRaw && beforeDb !== beforeRaw);
  const afterConflict = Boolean(afterDb && afterRaw && afterDb !== afterRaw);
  const hasConflict = beforeConflict || afterConflict;
  const parts: string[] = [];
  if (beforeConflict) parts.push(`前图：库 ${beforeDb?.slice(0, 8)}… / raw ${beforeRaw?.slice(0, 8)}…`);
  if (afterConflict) parts.push(`后图：库 ${afterDb?.slice(0, 8)}… / raw ${afterRaw?.slice(0, 8)}…`);
  return {
    hasConflict,
    beforeDb,
    beforeRaw,
    afterDb,
    afterRaw,
    note: hasConflict ? `旧库截图字段与原始记录不一致（${parts.join("；")}），首版以 raw 为准` : "旧库截图字段与原始记录一致或旧库为空",
  };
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

function resolveRunEntries(source: LearningSource, run: RunRecord): { entries: ResolvedStep[]; rawIndex: RawRunIndex } {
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
