import type { SourceKind, PageKind, StepCode, PageStatus, MethodType, MappingSource, AttemptStatus, GroupStatus, EvidenceKind, SiteInfo } from "./views.mjs";
export type * from "./views.mjs";
import type { ChainCatalogResult, ChainDataset } from "./chain-types.mjs";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jsonString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function jsonNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function jsonBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function jsonObject(value: unknown): JsonObject {
  return isJsonObject(value) ? value : {};
}

export function jsonArray(value: unknown): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

export const SOURCE_KINDS = ["sqlite", "demo"] as const;

export const PAGE_KINDS = ["home", "list", "detail"] as const;

export const PAGE_LABELS: Record<PageKind, string> = {
  home: "主页",
  list: "列表页",
  detail: "详情页",
};

export const STEP_CODES = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10"] as const;

export const PAGE_STATUSES = [
  "unexplored",
  "observed",
  "verified",
  "partial",
  "blocked",
  "needs_recheck",
  "not_applicable",
] as const;

export const PAGE_STATUS_LABELS: Record<PageStatus, string> = {
  unexplored: "未探索",
  observed: "已观察",
  verified: "已验证",
  partial: "部分可用",
  blocked: "受阻",
  needs_recheck: "待复验",
  not_applicable: "不适用",
};

export const METHOD_TYPES = ["gui", "dom", "api", "unknown"] as const;

export const METHOD_LABELS: Record<MethodType, string> = {
  gui: "GUI",
  dom: "DOM",
  api: "API",
  unknown: "尚未采集",
};
export const ATTEMPT_STATUS_LABELS: Record<AttemptStatus, string> = {
  pending: "待验证",
  passed: "通过",
  failed: "失败",
  blocked: "受阻",
};
export const GROUP_STATUS_LABELS: Record<GroupStatus, string> = {
  not_executed: "未执行",
  pending: "待验证",
  passed: "通过",
  failed: "失败",
  blocked: "受阻",
  not_applicable: "不适用",
};
export const EVIDENCE_KIND_LABELS: Record<EvidenceKind, string> = {
  direct: "原始记录",
  indirect_next: "间接证据（下一步前图）",
  indirect_prev: "间接证据（上一步后图）",
  db_fallback: "旧库回退",
  missing: "缺失原图",
  cycle: "引用循环",
};

export interface Point {
  x: number;
  y: number;
}

export interface SiteConfigEntry {
  id: string;
  name: string;
  category: string;
  channel: string;
  domains: string[];
  entry: string;
  readTier: string;
  actions: string[];
  stopFlags: string[];
  status: string;
  api?: string;
  protection?: string;
}

export interface SiteConfigFile {
  version: number;
  updated: string;
  description: string;
  rules: Record<string, string>;
  sites: SiteConfigEntry[];
}

export interface RunRecord {
  chainId: string;
  runId: string;
  site: string;
  purpose: string;
  createdAt: string;
  status: string;
  failureSource: string;
  strategyType: string;
  strategy: string;
  methodologyVersion: string;
  durationMs: number;
  tokenIn: number;
  tokenOut: number;
  tokenCached: number;
  resolution: string;
  dpr: number;
  deviceModel: string;
  browser: string;
  channel: string;
  urlStart: string;
  summary: string;
  evidenceDir: string;
  caseFile: string;
}

export interface StepImageRecord {
  relPath: string;
  width: number | null;
  height: number | null;
  shotAt: string | null;
}

export interface StepRecord {
  id: string;
  chainId: string;
  seq: number;
  seqKind?: "legacy" | "position";
  chainPos?: number | null;
  actionPos?: number | null;
  retrySeq?: number | null;
  prevAttemptId?: string | null;
  stepCodeHint?: string;
  beforeImage?: StepImageRecord | null;
  afterImage?: StepImageRecord | null;
  at: string;
  phase: string;
  actionType: string;
  targetKind: string;
  strategy: string;
  instruction: string;
  elementDesc: string;
  centerX: number;
  centerY: number;
  rectLeft: number;
  rectTop: number;
  rectW: number;
  rectH: number;
  shotW: number;
  shotH: number;
  dpr: number;
  ratioX: number;
  ratioY: number;
  resultStatus: string;
  resultOutput: string;
  error: string;
  failureSource: string;
  screenshotBefore: string;
  screenshotAfter: string;
  imageBefore: string;
  imageAfter: string;
  durationMs: number;
  tokenIn: number;
  tokenOut: number;
  tokenCached: number;
  raw: string;
}

export interface MethodologyRecord {
  id: number;
  version: string;
  source: string;
  status: string;
  priority: number;
  replacedBy: string;
  notes: string;
  content: string;
}

export interface RawRecorderShot {
  timing: string;
  file: string;
  capturedAt: number | null;
  ts: number | null;
}

export interface RawUi {
  shot: string | null;
  image: string | null;
  screenshotPath: string | null;
  shotW: number | null;
  shotH: number | null;
  dpr: number | null;
  capturedAt: number | null;
}

export interface RawTask {
  taskId: string | null;
  execName: string;
  type: string;
  subType: string;
  status: string;
  timingStart: number | null;
  timingEnd: number | null;
  costMs: number | null;
  param: JsonObject;
  output: JsonValue | null;
  ui: RawUi;
  recorder: RawRecorderShot[];
  orderIndex: number;
  file: string;
}

export interface RawRunIndex {
  runId: string;
  available: boolean;
  tasks: RawTask[];
  tasksById: Map<string, RawTask>;
  warnings: string[];
  error: string | null;
  targetName: string | null;
}

export interface StepOverride {
  seq: number;
  step: StepCode;
  source: MappingSource;
  note: string;
}

export type StepOverrideMap = Map<string, Map<number, StepOverride>>;

export interface LearningSource {
  readonly kind: SourceKind;
  readonly isDemo: boolean;
  listSiteInfos(): SiteInfo[];
  getSiteInfo(site: string): SiteInfo | null;
  listRuns(): RunRecord[];
  getRun(runIdOrChainId: string): RunRecord | null;
  listSteps(chainId: string): StepRecord[];
  listMethodologies(): MethodologyRecord[];
  getRawRun(runId: string): RawRunIndex;
  getStepOverrides(): StepOverrideMap;
  getSiteConfig(): SiteConfigFile;
  getChainCatalog?(): ChainCatalogResult;
  getChainDataset?(chainCode: string): ChainDataset | null;
  getWarnings(): string[];
  close(): void;
}

export function compareChainIds(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const na = a.replace(/^0+(?=\d)/, "");
    const nb = b.replace(/^0+(?=\d)/, "");
    if (na.length !== nb.length) return na.length - nb.length;
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function formatDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return DATE_TIME_FORMATTER.format(date);
}

export function formatTime(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return TIME_FORMATTER.format(date);
}

export function runStatusLabel(status: string): string {
  if (status === "success") return "成功";
  if (status === "failed") return "失败";
  if (status === "partial") return "部分运行";
  return status || "未知";
}

export function purposeLabel(purpose: string): string {
  if (purpose === "shopping") return "购物";
  if (purpose.startsWith("reservation")) return "预约";
  return purpose || "未知";
}

export function categoryGroup(category: string): string {
  if (category === "shopping") return "shopping";
  if (category.startsWith("reservation")) return "reservation";
  return "other";
}

export function normalizeMethodType(raw: string): MethodType {
  const value = raw.trim().toLowerCase();
  if (value === "gui" || value === "browser") return "gui";
  if (value === "dom" || value === "crawler") return "dom";
  if (value === "api") return "api";
  return "unknown";
}
