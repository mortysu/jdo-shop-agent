import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { LearnConfig } from "../config.mts";
import { isJsonObject, jsonString } from "../domain/types.mts";

export type ImageRootKind = "raw" | "evidence";

export interface ImageRef {
  kind: ImageRootKind;
  runId?: string;
  site?: string;
  file: string;
}

export interface ResolvedImage {
  path: string;
  mime: string;
  size: number;
}

const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,140}\.(?:jpe?g|png|webp)$/i;
const SAFE_RUN_ID = /^[A-Za-z0-9_-]{1,96}$/;
const SAFE_SITE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,140}$/;

function isSafeImageFile(file: string): boolean {
  return SAFE_FILE.test(file) && !file.includes("..") && !file.includes("/") && !file.includes("\\");
}

function isSafeRunId(runId: string): boolean {
  return SAFE_RUN_ID.test(runId) && !runId.includes("..");
}

function isSafeSite(site: string): boolean {
  return SAFE_SITE.test(site) && !site.includes("..") && !site.includes("/") && !site.includes("\\");
}

export function encodeImageRef(ref: ImageRef): string {
  return Buffer.from(JSON.stringify(ref), "utf8").toString("base64url");
}

export function decodeImageRef(token: string): ImageRef | null {
  if (!token || token.length > 512) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    if (!isJsonObject(parsed)) return null;
    const kind = jsonString(parsed.kind);
    const file = jsonString(parsed.file);
    if ((kind !== "raw" && kind !== "evidence") || !file || !isSafeImageFile(file)) return null;
    if (kind === "raw") {
      const runId = jsonString(parsed.runId);
      if (!runId || !isSafeRunId(runId)) return null;
      return { kind, runId, file };
    }
    const site = jsonString(parsed.site);
    if (!site || !isSafeSite(site)) return null;
    return { kind, site, file };
  } catch {
    return null;
  }
}

export function buildImageUrl(ref: ImageRef): string {
  return `/api/images/${encodeURIComponent(encodeImageRef(ref))}`;
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  return !rel.split(sep).includes("..");
}

function mimeForFile(file: string): string | null {
  const lower = file.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return null;
}

export function resolveImageFile(config: LearnConfig, token: string): ResolvedImage | null {
  const ref = decodeImageRef(token);
  if (!ref) return null;
  const mime = mimeForFile(ref.file);
  if (!mime) return null;

  const rootPath =
    ref.kind === "raw" && ref.runId
      ? join(config.runsRoot, ref.runId, "records", "screenshots")
      : ref.kind === "evidence" && ref.site
        ? join(config.evidenceRoot, ref.site, "shots")
        : null;
  if (!rootPath || !existsSync(rootPath)) return null;

  const candidate = join(rootPath, ref.file);
  if (!existsSync(candidate)) return null;
  try {
    const realRoot = realpathSync(rootPath);
    const realCandidate = realpathSync(candidate);
    if (!isWithinRoot(realRoot, realCandidate)) return null;
    const stat = statSync(realCandidate);
    if (!stat.isFile()) return null;
    return { path: realCandidate, mime, size: stat.size };
  } catch {
    return null;
  }
}
