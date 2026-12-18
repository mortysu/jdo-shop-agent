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

/** 判断文件名是否在图片白名单内，拒绝路径分隔符与 ..。 */
function isSafeImageFile(file: string): boolean {
  return SAFE_FILE.test(file) && !file.includes("..") && !file.includes("/") && !file.includes("\\");
}

/** 判断运行编号是否只含安全字符，避免目录穿越。 */
function isSafeRunId(runId: string): boolean {
  return SAFE_RUN_ID.test(runId) && !runId.includes("..");
}

/** 判断站点目录名是否安全；允许域名中的点，但拒绝 .. 与路径分隔符。 */
function isSafeSite(site: string): boolean {
  return SAFE_SITE.test(site) && !site.includes("..") && !site.includes("/") && !site.includes("\\");
}

/** 把图片引用编码成不透明 URL 令牌；令牌只携带定位信息，不是访问任意路径的通行证。 */
export function encodeImageRef(ref: ImageRef): string {
  return Buffer.from(JSON.stringify(ref), "utf8").toString("base64url");
}

/** 解码并校验图片令牌；任何非法字段都返回 null，交给调用方返回 404。 */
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

/** 生成前端可用的图片 URL；只暴露令牌，不暴露文件系统路径。 */
export function buildImageUrl(ref: ImageRef): string {
  return `/api/images/${encodeURIComponent(encodeImageRef(ref))}`;
}

/** 判断候选真实路径是否严格位于允许根目录内。 */
function isWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  return !rel.split(sep).includes("..");
}

/** 根据扩展名返回图片 MIME；未知类型返回 null。 */
function mimeForFile(file: string): string | null {
  const lower = file.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return null;
}

/** 把令牌解析为白名单目录内的真实文件；越界、符号链接逃逸、缺失文件一律拒绝。 */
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
