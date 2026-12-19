/* 站点学习后台的领域类型与 JSON 窄化工具。
   约束：不使用 any；所有外部 JSON 先按 unknown 解析，再通过辅助函数收窄。 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** 判断未知值是否为普通 JSON 对象。 */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 读取字符串字段；非字符串返回 null。 */
export function jsonString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** 读取有限数字字段；NaN/Infinity/字符串一律返回 null。 */
export function jsonNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 读取布尔字段；其他类型返回 null。 */
export function jsonBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** 读取对象字段；不存在或类型不符时返回空对象。 */
export function jsonObject(value: unknown): JsonObject {
  return isJsonObject(value) ? value : {};
}

/** 读取数组字段；不存在或类型不符时返回空数组。 */
export function jsonArray(value: unknown): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

export const SOURCE_KINDS = ["sqlite", "demo"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const PAGE_KINDS = ["home", "list", "detail"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

export const PAGE_LABELS: Record<PageKind, string> = {
  home: "主页",
  list: "列表页",
  detail: "详情页",
};

export const STEP_CODES = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10"] as const;
export type StepCode = (typeof STEP_CODES)[number];

export const PAGE_STEP: Record<PageKind, StepCode> = {
  home: "S1",
  list: "S7",
  detail: "S10",
};

export const PAGE_STATUSES = [
  "unexplored",
  "observed",
  "verified",
  "partial",
  "blocked",
  "needs_recheck",
  "not_applicable",
] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];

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
export type MethodType = (typeof METHOD_TYPES)[number];

export const METHOD_LABELS: Record<MethodType, string> = {
  gui: "GUI",
  dom: "DOM",
  api: "API",
  unknown: "尚未采集",
};

export type MappingSource = "manual" | "rule" | "pending";
export const MAPPING_SOURCE_LABELS: Record<MappingSource, string> = {
  manual: "人工确认",
  rule: "规则推断",
  pending: "待确认",
};

export type AttemptStatus = "pending" | "passed" | "failed" | "blocked";
export const ATTEMPT_STATUS_LABELS: Record<AttemptStatus, string> = {
  pending: "待验证",
  passed: "通过",
  failed: "失败",
  blocked: "受阻",
};

export type GroupStatus = "not_executed" | "pending" | "passed" | "failed" | "blocked" | "not_applicable";
export const GROUP_STATUS_LABELS: Record<GroupStatus, string> = {
  not_executed: "未执行",
  pending: "待验证",
  passed: "通过",
  failed: "失败",
  blocked: "受阻",
  not_applicable: "不适用",
};

export type EvidenceKind = "direct" | "indirect_next" | "indirect_prev" | "db_fallback" | "missing" | "cycle";
export const EVIDENCE_KIND_LABELS: Record<EvidenceKind, string> = {
  direct: "原始记录",
  indirect_next: "间接证据（下一步前图）",
  indirect_prev: "间接证据（上一步后图）",
  db_fallback: "旧库回退",
  missing: "缺失原图",
  cycle: "引用循环",
};

export type Confidence = "high" | "medium" | "low" | "none";

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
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

export interface SiteInfo {
  site: string;
  name: string;
  category: string;
  categoryGroup: string;
  channel: string;
  entry: string;
  domains: string[];
  configured: boolean;
  runCount: number;
  statusText: string;
}

export interface RunRecord {
  chainId: number;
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

export interface StepRecord {
  id: number;
  chainId: number;
  seq: number;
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
  /** 运行目录 plan.json 里真实任务声明的目标（cases[].name 去重合并）；无计划文件或未声明时为 null，界面显示「未知」。 */
  targetName: string | null;
}

export interface StepOverride {
  seq: number;
  step: StepCode;
  source: MappingSource;
  note: string;
}

export type StepOverrideMap = Map<string, Map<number, StepOverride>>;

export interface StepDefinition {
  code: StepCode;
  name: string;
  purpose: string;
}

export interface ScreenshotView {
  kind: EvidenceKind;
  kindLabel: string;
  imageId: string | null;
  url: string | null;
  source: string;
  capturedAt: number | null;
  capturedAtLabel: string | null;
  width: number | null;
  height: number | null;
  note: string;
}

export interface PointView {
  present: boolean;
  x: number | null;
  y: number | null;
  source: string;
  confidence: Confidence;
  note: string;
}

export interface RectView extends Rect {
  source: string;
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface ControlView {
  description: string;
  descriptionSource: string;
  role: string | null;
  roleNote: string;
  rect: RectView | null;
  screen: Size | null;
  contentArea: Size | null;
  contentAreaNote: string;
  coordinateUnit: string;
  dpr: number | null;
  dprSource: string;
  normalized: NormalizedPoint | null;
  normalizedSource: string;
  basis: string;
  locateBasis: string;
}

export interface VerificationView {
  expected: string | null;
  expectedSource: string;
  readback: string | null;
  readbackValue: string | null;
  readbackSource: string;
  assertionSeq: number | null;
  assertionRelation: "direct" | "indirect" | "none";
  assertionPassed: boolean | null;
  note: string;
}

export interface DbConflictView {
  hasConflict: boolean;
  beforeDb: string | null;
  beforeRaw: string | null;
  afterDb: string | null;
  afterRaw: string | null;
  note: string;
}

export interface StepReplay {
  stepCode: StepCode | null;
  stepName: string | null;
  mappingSource: MappingSource;
  mappingNote: string;
  seq: number;
  taskId: string | null;
  actionType: string;
  actionLabel: string;
  instruction: string;
  status: AttemptStatus;
  statusLabel: string;
  timing: {
    start: number | null;
    end: number | null;
    costMs: number | null;
    startLabel: string | null;
  };
  before: ScreenshotView;
  after: ScreenshotView;
  points: {
    plan: PointView;
    instruction: PointView;
    device: PointView;
  };
  control: ControlView;
  verification: VerificationView;
  warnings: string[];
  dbConflict: DbConflictView;
  rawSource: "raw_run" | "db_raw" | "db_columns";
  rawParseError: string | null;
}

export interface StepView {
  seq: number;
  stableId: string;
  taskId: string | null;
  stepCode: StepCode | null;
  stepName: string | null;
  mappingSource: MappingSource;
  mappingNote: string;
  actionType: string;
  actionLabel: string;
  instruction: string;
  status: AttemptStatus;
  statusLabel: string;
  orderTime: number | null;
  orderLabel: string;
  orderUncertain: boolean;
  phase: string;
  execName: string;
  costMs: number | null;
  tokenTotal: number;
  error: string;
  replay: StepReplay;
}

export interface StepGroupView {
  code: StepCode;
  name: string;
  purpose: string;
  status: GroupStatus;
  statusLabel: string;
  steps: number[];
  attemptSeqs: number[];
  note: string;
}

export interface HistoryRun {
  chainId: number;
  runId: string;
  status: string;
  statusLabel: string;
  createdAt: string;
  createdAtLabel: string;
  failureSource: string;
  s6Attempts: number[];
  note: string;
}

export interface RunDetail {
  chainId: number;
  runId: string;
  site: string;
  siteName: string;
  purpose: string;
  purposeLabel: string;
  status: string;
  statusLabel: string;
  failureSource: string;
  createdAt: string;
  createdAtLabel: string;
  strategyType: string;
  methodLabel: string;
  strategy: string;
  methodologyVersion: string;
  deviceModel: string;
  browser: string;
  channel: string;
  resolution: string;
  dpr: number;
  tokenIn: number;
  tokenOut: number;
  durationMs: number;
  durationBasis: string;
  steps: StepView[];
  stepGroups: StepGroupView[];
  stepDefs: StepDefinition[];
  history: HistoryRun[];
  warnings: string[];
  /** 该次运行真实任务声明的目标终点（来自 plan.json 的 cases[].name）；缺失为 null，界面显示「未知」。 */
  targetName: string | null;
}

export interface MatrixCell {
  page: PageKind;
  pageLabel: string;
  status: PageStatus;
  statusLabel: string;
  methodType: MethodType;
  methodLabel: string;
  latestEvidence: string;
  successCount: number;
  failureCount: number;
  observedChainId: number | null;
  /** 证据所在业务步骤，与 observedChainId/observedSeq 同源；仅观察时为实际执行步骤（可能是 S8），不伪造断言步骤。 */
  observedStep: StepCode | null;
  /** 证据的数值序号，与 observedChainId/observedStep 同源；未探索为 null。 */
  observedSeq: number | null;
  note: string;
}

/** 单个站点内某方法类型的成功运行统计，用于矩阵「未选方案看各平台耗时、选中方案只看该平台」。 */
export interface SiteMethodStat {
  methodType: MethodType;
  label: string;
  successRuns: number;
  p75Ms: number | null;
  tokenPerSuccess: number | null;
}

export interface MatrixRow {
  site: string;
  siteName: string;
  category: string;
  categoryLabel: string;
  categoryGroup: string;
  purpose: string;
  purposeLabel: string;
  deviceModel: string | null;
  layout: string | null;
  methodType: MethodType;
  methodLabel: string;
  /** 本站实际尝试过的方法类型（有运行记录，含只有失败的运行）；方法筛选与筛选项按此判定，不按最近一次运行。 */
  attemptedMethods: MethodType[];
  pages: Record<PageKind, MatrixCell>;
  furthestVerifiedStep: StepCode | null;
  furthestVerifiedLabel: string;
  /** 当前首选方法：评分与有效任务口径接入前固定「探索中」，不按耗时临时推荐。 */
  preferredMethod: string;
  /** 首选依据（为何保持探索中）。 */
  preferredMethodBasis: string;
  /** 历史最快方案（仅参考）：本站成功运行耗时 P75 最短的方法标签；没有成功耗时样本时为「暂无」。 */
  historicalFastestMethod: string;
  /** 历史最快的依据说明（成功耗时 P75 最短，样本数）；无样本时说明缺失。 */
  historicalFastestBasis: string;
  /** 本站各方法类型的成功运行统计（仅有成功运行的方法），按耗时 P75 升序。 */
  methodStats: SiteMethodStat[];
  successCount: number;
  validCount: number | null;
  validNote: string;
  p75Ms: number | null;
  p75Basis: string;
  tokenPerSuccess: number | null;
  tokenBasis: string;
  recentIssue: string | null;
  recentIssueChainId: number | null;
  lastVerifiedAt: string | null;
  lastVerifiedLabel: string | null;
  lastRunAt: string | null;
  lastActivityAt: string | null;
  notes: string[];
}

export interface MatrixFilters {
  site?: string;
  category?: string;
  methodType?: string;
  pageStatus?: string;
  since?: string;
  device?: string;
  layout?: string;
}

export interface MatrixOptions {
  sites: Array<{ value: string; label: string }>;
  categories: Array<{ value: string; label: string }>;
  devices: Array<{ value: string; label: string }>;
  methods: Array<{ value: string; label: string }>;
  pageStatuses: Array<{ value: string; label: string }>;
  layouts: Array<{ value: string; label: string }>;
}

/** 单条链路（运行实际使用的 strategy，括号里的变体说明归并到基础链路）的成功运行汇总。 */
export interface ChainOverview {
  strategy: string;
  runs: number;
  successRuns: number;
  p75Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  tokenPerSuccess: number | null;
  /** 全部链路中成功耗时 P75 最小；没有耗时样本时不标。 */
  isFastest: boolean;
}

/** 方案（方法类型：API / DOM / GUI）的速度与 Token 优势汇总；基于全部站点运行，不受矩阵筛选影响。 */
export interface MethodOverview {
  methodType: MethodType;
  label: string;
  title: string;
  tagline: string;
  totalRuns: number;
  successRuns: number;
  /** 成功覆盖站数：在该方案下至少有一次成功运行的站点数。 */
  siteCount: number;
  /** 尝试站数：在该方案下有过运行记录的站点数（含只有失败记录的站点）。 */
  attemptedSiteCount: number;
  p75Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  tokenPerSuccess: number | null;
  /** GUI P75 ÷ 本方案 P75；仅非 GUI 且双方都有耗时样本时给出。 */
  speedupVsGui: number | null;
  /** 1 - 本方案每成功 Token ÷ GUI 每成功 Token；GUI 自身或 GUI 无 Token 样本时为 null。 */
  tokenSavingVsGui: number | null;
  /** 全部方案中成功耗时 P75 最小；没有耗时样本时不标。 */
  isFastest: boolean;
  /** 实际使用过的链路（去重归并），按成功次数、P75 排序。 */
  chains: ChainOverview[];
  basis: string;
}

export interface MatrixData {
  generatedAt: string;
  rows: MatrixRow[];
  total: number;
  options: MatrixOptions;
  methods: MethodOverview[];
  notes: string[];
}

export interface RunSummary {
  chainId: number;
  runId: string;
  status: string;
  statusLabel: string;
  createdAt: string;
  createdAtLabel: string;
  failureSource: string;
  purposeLabel: string;
  stepsCount: number;
  tokenTotal: number;
}

export interface SiteDetailData {
  generatedAt: string;
  site: SiteInfo;
  runs: RunSummary[];
  selectedChainId: number | null;
  matrixRow: MatrixRow | null;
  notes: string[];
}

export interface LearningSource {
  readonly kind: SourceKind;
  readonly isDemo: boolean;
  listSiteInfos(): SiteInfo[];
  getSiteInfo(site: string): SiteInfo | null;
  listRuns(): RunRecord[];
  getRun(runIdOrChainId: string): RunRecord | null;
  listSteps(chainId: number): StepRecord[];
  listMethodologies(): MethodologyRecord[];
  getRawRun(runId: string): RawRunIndex;
  getStepOverrides(): StepOverrideMap;
  getSiteConfig(): SiteConfigFile;
  getWarnings(): string[];
  close(): void;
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

/** 格式化 ISO 时间或毫秒时间戳；无效值返回“—”。 */
export function formatDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return DATE_TIME_FORMATTER.format(date);
}

/** 只格式化时分秒，用于动作时间线。 */
export function formatTime(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return TIME_FORMATTER.format(date);
}

/** 运行状态中文标签。 */
export function runStatusLabel(status: string): string {
  if (status === "success") return "成功";
  if (status === "failed") return "失败";
  if (status === "partial") return "部分运行";
  return status || "未知";
}

/** 场景中文标签。 */
export function purposeLabel(purpose: string): string {
  if (purpose === "shopping") return "购物";
  if (purpose.startsWith("reservation")) return "预约";
  return purpose || "未知";
}

/** 把站点分类归并为矩阵筛选用的两类。 */
export function categoryGroup(category: string): string {
  if (category === "shopping") return "shopping";
  if (category.startsWith("reservation")) return "reservation";
  return "other";
}

/** 把配置或旧库里的通道字段收窄为方法类型。 */
export function normalizeMethodType(raw: string): MethodType {
  const value = raw.trim().toLowerCase();
  if (value === "gui" || value === "browser") return "gui";
  if (value === "dom" || value === "crawler") return "dom";
  if (value === "api") return "api";
  return "unknown";
}
