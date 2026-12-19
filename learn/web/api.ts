export type SourceKind = "sqlite" | "demo";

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
  observedChainId: number | null;
  /** 证据所在业务步骤，与 observedChainId/observedSeq 同源；仅观察时为实际执行步骤（可能是 S8），不伪造断言步骤。 */
  observedStep: string | null;
  /** 证据的数值序号，与 observedChainId/observedStep 同源；未探索为 null。 */
  observedSeq: number | null;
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
  recentIssueChainId: number | null;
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

export interface SiteDetailResponse {
  source: SourceKind;
  demo: boolean;
  generatedAt: string;
  site: SiteInfo;
  runs: RunSummary[];
  selectedChainId: number | null;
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
  rawSource: string;
  rawParseError: string | null;
}

export interface StepView {
  seq: number;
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
async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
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

/** 获取站点矩阵。 */
export function fetchMatrix(filters: MatrixFilters, source: SourceKind): Promise<MatrixResponse> {
  const query = filtersToQuery(filters);
  query.set("source", source);
  return fetchJson<MatrixResponse>(`/api/matrix?${query.toString()}`);
}

/** 获取站点详情与运行列表。 */
export function fetchSiteDetail(site: string, source: SourceKind): Promise<SiteDetailResponse> {
  const query = new URLSearchParams({ source });
  return fetchJson<SiteDetailResponse>(`/api/sites/${encodeURIComponent(site)}?${query.toString()}`);
}

/** 获取单次运行的完整回放数据。 */
export function fetchRun(runKey: string | number, source: SourceKind): Promise<RunResponse> {
  const query = new URLSearchParams({ source });
  return fetchJson<RunResponse>(`/api/runs/${encodeURIComponent(String(runKey))}?${query.toString()}`);
}
