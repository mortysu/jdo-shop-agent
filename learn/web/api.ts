import type { SourceKind, MatrixFilters, RunDetail, MatrixData, SiteDetailData } from "../src/domain/views.mjs";
export type {
  SourceKind, MatrixCell as PageCell, SiteMethodStat, MatrixRow,
  MatrixOptions, ChainOverview, MethodOverview, MatrixFilters,
  SiteInfo, RunSummary, ScreenshotView, PointView,
  RectView, Size, NormalizedPoint, ControlView,
  VerificationView, DbConflictView, StepReplay, StepView,
  StepGroupView, HistoryRun, RunDetail
} from "../src/domain/views.mjs";
import type { ChainCatalogResult, ChainSliceView, ChainVersionView, ChainActionAssetView, ChainPendingRun } from "../src/domain/chain-types.mjs";
export type {
  ChainCatalogEntry, ChainPendingRun, ChainVersionView as ChainVersion, ChainRunRecord,
  ChainStepView as ChainStepRecord, ChainStepAssetView as ChainStepAsset, ChainActionAssetView as ChainActionAsset, ChainSummary,
  ChainSliceOption, AlignmentSiteStat, AlignmentGroup, AlignmentIncomplete
} from "../src/domain/chain-types.mjs";

interface ResponseMeta {
  source: SourceKind;
  demo: boolean;
  generatedAt: string;
}

export interface TaskItem {
  action: string;
  code: string;
  name: string;
  expected: string;
}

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

export function trialHistory(taskId:string):Promise<TrialRun[]> {
  return fetchJson(trialUrl+"&taskId="+encodeURIComponent(taskId));
}

export function startTrial(input:TrialInput):Promise<TrialRun> {
  return fetchJson(trialUrl,input);
}

export function listLearningTasks(): Promise<TaskSummary[]> { return fetchJson(taskUrl); }

export function getLearningTask(id:string): Promise<LearningTask> {
  return fetchJson(taskUrl+"&id="+encodeURIComponent(id));
}

export function taskReferences(site:string): Promise<TaskReference[]> {
  return fetchJson(taskUrl+"&reference="+encodeURIComponent(site));
}

export function saveLearningTask(command:TaskCommand): Promise<LearningTask> {
  return fetchJson(taskUrl,command);
}

export interface ReviewStep {
  id: string;
  stepCode: string;
  methodTech: string;
  behavior: string;
  targetKey: string;
}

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

export interface ReviewState {
  bound: boolean;
  chainCode: string;
  review: RunReview;
  actions: Record<string, string>;
  basis: string;
  history: Array<{ revision: number; at: string; operation: string; reason: string; name: string; version: number }>;
}

export function reviewRun(run: string, body?: RunReview & { operation?: "revoke" }): Promise<ReviewState> {
  return fetchJson<ReviewState>("/api/attribution?source=sqlite&run=" + encodeURIComponent(run), body);
}

export type { FilterOption } from "../src/domain/views.mjs";

export interface MatrixResponse extends MatrixData, ResponseMeta {
  taskCenter?: boolean;
  warnings?: string[];
}

export interface SiteDetailResponse extends SiteDetailData, ResponseMeta {
  warnings?: string[];
}

export interface RunResponse extends ResponseMeta {
  run: RunDetail;
}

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

export async function fetchMatrix(filters: MatrixFilters, source: SourceKind): Promise<MatrixResponse> {
  const query = filtersToQuery(filters);
  query.set("source", source);
  return normalizeMatrix(await fetchJson<MatrixResponse & { testRuns?: Array<{ chainId: unknown }> }>(`/api/matrix?${query.toString()}`));
}

export async function fetchSiteDetail(site: string, source: SourceKind): Promise<SiteDetailResponse> {
  const query = new URLSearchParams({ source });
  const data = await fetchJson<SiteDetailResponse>(`/api/sites/${encodeURIComponent(site)}?${query.toString()}`);
  return {
    ...data,
    selectedChainId: idTextOrNull(data.selectedChainId),
    runs: data.runs.map((run) => ({ ...run, chainId: idText(run.chainId) })),
  };
}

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

export interface ChainCatalogResponse extends ChainCatalogResult, ResponseMeta {
  reviewIndex?: Record<string, string>;
  nativeRuns?: string[];
}

export interface ChainSliceResponse extends ChainSliceView, ResponseMeta {
  available: boolean;
  reason: string;
  chain: { chainCode: string; name: string; versions: ChainVersionView[] };
  actions: ChainActionAssetView[];
  pending: { count: number; runs: ChainPendingRun[] };
}

export async function fetchChainCatalog(source: SourceKind): Promise<ChainCatalogResponse> {
  return fetchJson<ChainCatalogResponse>(`/api/chains?source=${encodeURIComponent(source)}`);
}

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
