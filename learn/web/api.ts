export type SourceKind = "sqlite" | "demo";

/** 只允许带入业务结构，不包含历史坐标、脚本、评分、接口参数和设备凭据。 */
export interface TaskItem {
  action: string;
  code: string;
  name: string;
  expected: string;
}

/** 创建时冻结来源。链路按站点、版本和原始运行精确定位。 */
export interface TaskReference {
  site: string;
  kind: "template" | "draft" | "chain";
  chainCode: string;
  version: number;
  run: string;
  items: TaskItem[];
}

export interface TaskCheck {
  position: number;
  decision: "pending" | "reuse" | "adapt" | "skip";
  method: "" | "API" | "DOM" | "GUI";
  difference: string;
  criterion: string;
  result: "untested" | "pass" | "fail" | "blocked";
  evidence: string;
}

export interface TaskSummary {
  id: string;
  revision: number;
  host: string;
  goal: string;
  category: "shopping" | "reservation" | "other";
  status: "review" | "ready" | "testing" | "blocked" | "failed" | "done";
  updatedAt: string;
  reviewed: number;
  total: number;
  passed: number;
  included: number;
  referenceSite: string;
}

export interface LearningTask extends TaskSummary {
  createdAt: string;
  plannedAt: string | null;
  reference: TaskReference;
  checks: TaskCheck[];
}

export type TaskCommand =
  | {operation:"create"; host:string; goal:string; category:string; reference:TaskReference}
  | {operation:"save"|"plan"|"record"|"reopen"; id:string; revision:number; checks:TaskCheck[]};

const taskUrl = "/api/learning-tasks?source=sqlite";

/** 本地浏览器试运行只接受任务定位和检索参数，不接收脚本、地址或用户凭据。 */
export interface TrialInput {
  taskId: string;
  revision: number;
  keyword: string;
  rank: number;
}

export interface TrialStep {
  position: number;
  code: string;
  name: string;
  operation: string;
  status: "pass" | "fail" | "blocked" | "skipped" | "not_run";
  observed: string;
  durationMs: number | null;
}

export interface TrialRun extends TrialInput {
  id: string;
  startedAt: string;
  durationMs: number;
  fixture: "mall" | "reserve";
  stage: "draft" | "plan";
  status: "pass" | "fail" | "blocked";
  steps: TrialStep[];
}

const trialUrl = "/api/trials?source=sqlite";

/** 按任务编号读取本地试运行历史，最新记录在前。 */
export function trialHistory(taskId:string):Promise<TrialRun[]> {
  return fetchJson(trialUrl+"&taskId="+encodeURIComponent(taskId));
}

/** 以保存的修订执行一次断网试运行，返回逐次报告。 */
export function startTrial(input:TrialInput):Promise<TrialRun> {
  return fetchJson(trialUrl,input);
}

/** 读取本机独立任务摘要，按最后保存时间排序。 */
export function listLearningTasks(): Promise<TaskSummary[]> { return fetchJson(taskUrl); }

/** 读取单个任务及冻结的验证清单，使用独立任务主键。 */
export function getLearningTask(id:string): Promise<LearningTask> {
  return fetchJson(taskUrl+"&id="+encodeURIComponent(id));
}

/** 获取参考站点已经归属且含步骤的可选链路样本。 */
export function taskReferences(site:string): Promise<TaskReference[]> {
  return fetchJson(taskUrl+"&reference="+encodeURIComponent(site));
}

/** 提交新任务或修订，返回服务端校验和重新统计后的任务。 */
export function saveLearningTask(command:TaskCommand): Promise<LearningTask> {
  return fetchJson(taskUrl,command);
}

/** 单次尝试的人工判定。空字符串表示未判明，不能从运行级策略补齐。 */
export interface ReviewStep {
  id: string;
  stepCode: string;
  methodTech: string;
  behavior: string;
  targetKey: string;
}

/** 版本是链路定义版本，revision 是本条运行的乐观锁，两者独立。 */
export interface RunReview {
  run: string;
  site: string;
  revision: number;
  code: string;
  name: string;
  version: number;
  functionCode: string;
  reason: string;
  steps: ReviewStep[];
}

/** 审核数据、可选动作、当前状态与历史摘要。 */
export interface ReviewState {
  bound: boolean;
  chainCode: string;
  review: RunReview;
  actions: Record<string, string>;
  basis: string;
  history: Array<{ revision: number; at: string; operation: string; reason: string; name: string; version: number }>;
}

/** 按精确主键读取或提交归属；返回服务端确认后的最新版本及审计历史。 */
export function reviewRun(run: string, body?: RunReview & { operation?: "revoke" }): Promise<ReviewState> {
  return fetchJson<ReviewState>("/api/attribution?source=sqlite&run=" + encodeURIComponent(run), body);
}

export interface PageCell {
  page: "home" | "list" | "detail";
  pageLabel: string;
  status: string;
  statusLabel: string;
  methodType: string;
  methodLabel: string;
  latestEvidence: string;
  successCount: number;
  failureCount: number;
  observedChainId: string | null;
  /** 证据所在业务步骤，与 observedChainId/observedSeq 同源；仅观察时为实际执行步骤（可能是 S8），不伪造断言步骤。 */
  observedStep: string | null;
  /** 证据的数值序号，与 observedChainId/observedStep 同源；未探索为 null。 */
  observedSeq: number | null;
  /** 证据步骤的日志主键（step_log_id），用于精确回放定位；未探索为 null。 */
  observedStepLogId: string | null;
  note: string;
}

export interface SiteMethodStat {
  methodType: string;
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
  methodType: string;
  methodLabel: string;
  /** 本站实际尝试过的方法类型（有运行记录，含只有失败的）；方法筛选按此判定。 */
  attemptedMethods: string[];
  pages: Record<"home" | "list" | "detail", PageCell>;
  furthestVerifiedStep: string | null;
  furthestVerifiedLabel: string;
  preferredMethod: string;
  preferredMethodBasis: string;
  /** 历史最快方案（仅参考）：成功运行耗时 P75 最短；无样本为「暂无」。 */
  historicalFastestMethod: string;
  historicalFastestBasis: string;
  methodStats: SiteMethodStat[];
  successCount: number;
  validCount: number | null;
  validNote: string;
  p75Ms: number | null;
  p75Basis: string;
  tokenPerSuccess: number | null;
  tokenBasis: string;
  recentIssue: string | null;
  recentIssueChainId: string | null;
  lastVerifiedAt: string | null;
  lastVerifiedLabel: string | null;
  lastRunAt: string | null;
  lastActivityAt: string | null;
  notes: string[];
}

export interface FilterOption {
  value: string;
  label: string;
}

export interface MatrixOptions {
  sites: FilterOption[];
  categories: FilterOption[];
  devices: FilterOption[];
  methods: FilterOption[];
  pageStatuses: FilterOption[];
  layouts: FilterOption[];
}

export interface ChainOverview {
  strategy: string;
  runs: number;
  successRuns: number;
  p75Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  tokenPerSuccess: number | null;
  isFastest: boolean;
}

export interface MethodOverview {
  methodType: string;
  label: string;
  title: string;
  tagline: string;
  totalRuns: number;
  successRuns: number;
  siteCount: number;
  /** 尝试站数：该方案下有过运行记录的站点数（含只有失败的）。 */
  attemptedSiteCount: number;
  p75Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  tokenPerSuccess: number | null;
  speedupVsGui: number | null;
  tokenSavingVsGui: number | null;
  isFastest: boolean;
  chains: ChainOverview[];
  basis: string;
}

export interface MatrixResponse {
  taskCenter?: boolean;
  source: SourceKind;
  demo: boolean;
  generatedAt: string;
  rows: MatrixRow[];
  total: number;
  options: MatrixOptions;
  methods: MethodOverview[];
  notes: string[];
  warnings?: string[];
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

export interface RunSummary {
  chainId: string;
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

export interface SiteDetailResponse {
  source: SourceKind;
  demo: boolean;
  generatedAt: string;
  site: SiteInfo;
  runs: RunSummary[];
  selectedChainId: string | null;
  matrixRow: MatrixRow | null;
  notes: string[];
  warnings?: string[];
}

export interface ScreenshotView {
  kind: string;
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
  confidence: string;
  note: string;
}

export interface RectView {
  left: number;
  top: number;
  width: number;
  height: number;
  source: string;
}

export interface Size {
  width: number;
  height: number;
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
  /** 断言步骤的主键（step_log_id）；定位必须用它，避免同 seq 多尝试歧义。 */
  assertionStepId: string | null;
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
  stepCode: string | null;
  stepName: string | null;
  mappingSource: string;
  mappingNote: string;
  seq: number;
  taskId: string | null;
  actionType: string;
  actionLabel: string;
  instruction: string;
  status: string;
  statusLabel: string;
  timing: {
    start: number | null;
    end: number | null;
    costMs: number | null;
    startLabel: string | null;
  };
  /** 无任何截图引用时为 null（步骤本来就不一定有截图，仅变化或有动作的步骤才有）；引用存在但读不到时才是 missing/cycle。 */
  before: ScreenshotView | null;
  after: ScreenshotView | null;
  points: {
    plan: PointView;
    instruction: PointView;
    device: PointView;
  };
  control: ControlView;
  verification: VerificationView;
  warnings: string[];
  dbConflict: DbConflictView;
  rawSource: string;
  rawParseError: string | null;
}

export interface StepView {
  /** 步骤日志主键（step_log_id）；跳转、定位与选中一律以它为准。 */
  id: string;
  seq: number;
  chainPos: number | null;
  actionPos: number | null;
  retrySeq: number | null;
  stableId: string;
  taskId: string | null;
  stepCode: string | null;
  stepName: string | null;
  mappingSource: string;
  mappingNote: string;
  actionType: string;
  actionLabel: string;
  instruction: string;
  status: string;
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
  code: string;
  name: string;
  purpose: string;
  status: string;
  statusLabel: string;
  steps: number[];
  attemptSeqs: number[];
  stepIds: string[];
  attemptStepIds: string[];
  note: string;
}

export interface HistoryRun {
  chainId: string;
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
  chainId: string;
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
  stepDefs: Array<{ code: string; name: string; purpose: string }>;
  history: HistoryRun[];
  warnings: string[];
  /** 该次运行真实任务声明的目标终点（plan.json cases[].name）；缺失为 null，界面显示「未知」。 */
  targetName: string | null;
}

export interface RunResponse {
  source: SourceKind;
  demo: boolean;
  generatedAt: string;
  run: RunDetail;
}

/** 把筛选对象编码为查询参数；空值不写入 URL。 */
export function filtersToQuery(filters: MatrixFilters): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.site) query.set("site", filters.site);
  if (filters.category) query.set("category", filters.category);
  if (filters.methodType) query.set("methodType", filters.methodType);
  if (filters.pageStatus) query.set("pageStatus", filters.pageStatus);
  if (filters.since) query.set("since", filters.since);
  if (filters.device) query.set("device", filters.device);
  if (filters.layout) query.set("layout", filters.layout);
  return query;
}

/** 读取 JSON 响应；非 2xx 时抛出带服务端消息的错误。 */
async function fetchJson<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? { headers: { Accept: "application/json" } } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    let message = `请求失败（HTTP ${response.status}）`;
    if (payload && typeof payload === "object" && "error" in payload) {
      const error = (payload as { error?: { message?: unknown } }).error;
      if (error && typeof error.message === "string") message = error.message;
    }
    throw new Error(message);
  }
  return payload as T;
}

/** 运行/步骤主键在新接口中一律是 TEXT 字符串。旧预览进程可能仍返回历史数字，
 * 在接口边界统一转为字符串（不做数值解析）；新接口返回字符串时为恒等转换。 */
function idText(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function idTextOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : idText(value);
}

function normalizeMatrix<T extends MatrixResponse & { testRuns?: Array<{ chainId: unknown }> }>(data: T): T {
  return {
    ...data,
    rows: data.rows.map((row) => ({
      ...row,
      recentIssueChainId: idTextOrNull(row.recentIssueChainId),
      pages: {
        home: { ...row.pages.home, observedChainId: idTextOrNull(row.pages.home.observedChainId) },
        list: { ...row.pages.list, observedChainId: idTextOrNull(row.pages.list.observedChainId) },
        detail: { ...row.pages.detail, observedChainId: idTextOrNull(row.pages.detail.observedChainId) },
      },
    })),
    ...(data.testRuns ? { testRuns: data.testRuns.map((item) => ({ ...item, chainId: idText(item.chainId) })) } : {}),
  };
}

/** 获取站点矩阵。 */
export async function fetchMatrix(filters: MatrixFilters, source: SourceKind): Promise<MatrixResponse> {
  const query = filtersToQuery(filters);
  query.set("source", source);
  return normalizeMatrix(await fetchJson<MatrixResponse & { testRuns?: Array<{ chainId: unknown }> }>(`/api/matrix?${query.toString()}`));
}

/** 获取站点详情与运行列表。 */
export async function fetchSiteDetail(site: string, source: SourceKind): Promise<SiteDetailResponse> {
  const query = new URLSearchParams({ source });
  const data = await fetchJson<SiteDetailResponse>(`/api/sites/${encodeURIComponent(site)}?${query.toString()}`);
  return {
    ...data,
    selectedChainId: idTextOrNull(data.selectedChainId),
    runs: data.runs.map((run) => ({ ...run, chainId: idText(run.chainId) })),
  };
}

/** 获取单次运行的完整回放数据。 */
export async function fetchRun(runKey: string, source: SourceKind): Promise<RunResponse> {
  const query = new URLSearchParams({ source });
  const data = await fetchJson<RunResponse>(`/api/runs/${encodeURIComponent(runKey)}?${query.toString()}`);
  return {
    ...data,
    run: {
      ...data.run,
      chainId: idText(data.run.chainId),
      history: data.run.history.map((item) => ({ ...item, chainId: idText(item.chainId) })),
    },
  };
}

/** 链路目录（/api/chains）：同编码模板、实例与版本合并入口；pending 不计入链路统计。 */
export interface ChainCatalogEntry {
  chainCode: string;
  name: string;
  versions: number;
  siteCount: number;
  boundRunCount: number;
  functionCount: number;
}

export interface ChainPendingRun {
  chainLogId: string;
  runId: string;
  siteId: string;
  siteName: string;
  functionCode: string | null;
  result: string;
  failureSource: string;
  recordedAt: string;
  attributionReason: string;
  stepLogCount: number;
  issueHitCount: number;
}

export interface ChainCatalogResponse {
  reviewIndex?: Record<string, string>;
  nativeRuns?: string[];
  source: SourceKind;
  demo: boolean;
  generatedAt: string;
  available: boolean;
  reason: string;
  chains: ChainCatalogEntry[];
  pending: { count: number; runs: ChainPendingRun[] };
}

export interface ChainVersion {
  chainId: string;
  version: number;
  siteId: string | null;
  name: string;
  status: string;
}

export interface ChainRunRecord {
  chainLogId: string;
  runId: string;
  chainId: string;
  chainCode: string;
  version: number;
  chainName: string;
  siteId: string;
  siteName: string;
  functionCode: string | null;
  functionLabel: string;
  attributionStatus: string;
  mode: string;
  startedAt: string | null;
  endedAt: string | null;
  recordedAt: string;
  durationMs: number | null;
  tokens: number | null;
  tokenIn: number | null;
  tokenOut: number | null;
  result: string;
  resultLabel: string;
  failureSource: string;
  method: string;
  strategy: string;
  deviceModel: string;
  stepLogCount: number;
  stepSuccessCount: number;
  imageCount: number;
  issueHitCount: number;
  runLevelHitCount: number;
  zeroStepFailed: boolean;
}

export interface ChainStepRecord {
  stepLogId: string;
  chainLogId: string;
  chainPos: number | null;
  actionPos: number | null;
  retrySeq: number | null;
  prevAttemptId: string | null;
  seq: number;
  stepCode: string | null;
  behavior: string | null;
  targetKey: string | null;
  stepName: string;
  actionId: string | null;
  actionCode: string | null;
  actionName: string;
  verdict: string | null;
  verdictLabel: string;
  status: "passed" | "failed" | "other";
  actual: string;
  error: string;
  failClass: string | null;
  instruction: string;
  startedAt: string | null;
  durationMs: number | null;
  tokens: number;
  methodTech: string | null;
  imageCount: number;
  issueHitCount: number;
  siteId: string;
  siteName: string;
  functionCode: string | null;
  functionLabel: string;
  runResult: string;
  runResultLabel: string;
  runMethod: string;
  runStartedAt: string | null;
  runRecordedAt: string;
}

export interface ChainStepAsset {
  stepCode: string;
  stepId: string;
  version: number;
  versions: number;
  order: number;
  name: string;
  behavior: string | null;
  targetKey: string | null;
  expected: string | null;
  execScene: string | null;
  resultScene: string | null;
  status: string;
  needData: unknown;
  outData: unknown;
  methods: unknown;
  params: unknown;
}

export interface ChainActionAsset {
  actionCode: string;
  actionId: string;
  version: number;
  versions: number;
  order: number;
  goal: string;
  techType: string | null;
  status: string;
  preCond: unknown;
  fixWays: unknown;
  postDo: unknown;
  inputData: unknown;
  outData: unknown;
  methods: unknown;
  /** 动作版本行实际来源：非空 site_id 列表（NULL 为通用模板），用于标注模板/实例/多站汇总。 */
  sourceSiteIds: string[];
  sourceHasTemplate: boolean;
  steps: ChainStepAsset[];
}

export interface ChainSummary {
  runCount: number;
  successRuns: number;
  failedRuns: number;
  zeroStepFailedRuns: number;
  stepLogCount: number;
  stepSuccessCount: number;
  imageCount: number;
  issueHitCount: number;
  runLevelHitCount: number;
  tokenTotal: number;
  durationMsTotal: number;
  siteCount: number;
  functionCount: number;
}

export interface ChainSliceOption {
  value: string;
  label: string;
  runCount: number;
}

export interface AlignmentSiteStat {
  siteId: string;
  siteName: string;
  attempts: number;
  successCount: number;
  failCount: number;
  otherCount: number;
  avgDurationMs: number | null;
  tokenTotal: number;
}

export interface AlignmentGroup {
  key: string;
  stepCode: string;
  behavior: string;
  targetKey: string;
  sites: AlignmentSiteStat[];
}

export interface AlignmentIncomplete {
  stepLogId: string;
  chainLogId: string;
  siteId: string;
  siteName: string;
  stepCode: string | null;
  behavior: string | null;
  targetKey: string | null;
  seq: number;
  verdictLabel: string;
  missing: string[];
}

export interface ChainSliceResponse {
  source: SourceKind;
  demo: boolean;
  generatedAt: string;
  available: boolean;
  reason: string;
  chain: { chainCode: string; name: string; versions: ChainVersion[] };
  actions: ChainActionAsset[];
  filters: { siteId: string | null; functionCode: string | null };
  options: { sites: ChainSliceOption[]; functions: ChainSliceOption[] };
  choices: { sites: ChainSliceOption[]; functions: ChainSliceOption[] };
  summary: ChainSummary;
  runs: ChainRunRecord[];
  steps: ChainStepRecord[];
  alignment: { aligned: AlignmentGroup[]; singleSite: AlignmentGroup[]; incomplete: AlignmentIncomplete[] };
  zeroStepFailed: ChainRunRecord[];
  pending: { count: number; runs: ChainPendingRun[] };
}

/** 获取链路目录；旧库/演示数据返回 available=false 与原因，不伪造链路。 */
export async function fetchChainCatalog(source: SourceKind): Promise<ChainCatalogResponse> {
  return fetchJson<ChainCatalogResponse>(`/api/chains?source=${encodeURIComponent(source)}`);
}

/** 获取指定链路的动态切片：显式传递 chain_code、站点与功能筛选（只取已归属 bound 运行）。 */
export async function fetchChainSlice(
  chainCode: string,
  source: SourceKind,
  filter: { site?: string | null; function?: string | null } = {},
): Promise<ChainSliceResponse> {
  const query = new URLSearchParams({ source });
  if (filter.site) query.set("site", filter.site);
  if (filter.function) query.set("function", filter.function);
  return fetchJson<ChainSliceResponse>(`/api/chains/${encodeURIComponent(chainCode)}?${query.toString()}`);
}
