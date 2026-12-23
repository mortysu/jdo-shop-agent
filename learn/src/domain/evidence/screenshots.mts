import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { LearnConfig } from "../../config.mts";
import { buildImageUrl } from "../../http/image-guard.mts";
import {
  EVIDENCE_KIND_LABELS,
  formatTime,
  type DbConflictView,
  type EvidenceKind,
  type RawRecorderShot,
  type RawTask,
  type ScreenshotView,
  type StepImageRecord,
  type StepRecord,
} from "../types.mts";
import { type ResolvedStep, safeImageFile } from "./raw.mts";

function stripExtension(value: string): string {
  return basename(value).replace(/\.(?:jpe?g|png|webp)$/i, "");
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

export function isCycleHop(current: number | string, candidate: number | string, visited: ReadonlySet<number | string>): boolean {
  return candidate === current || visited.has(candidate);
}

export function hopKey(step: StepRecord): string {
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

export function resolveBeforeScreenshot(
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

export function resolveAfterScreenshot(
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

export function buildDbConflict(step: StepRecord, task: RawTask | null): DbConflictView {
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
