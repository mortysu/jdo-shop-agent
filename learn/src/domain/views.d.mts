export type SourceKind = "sqlite" | "demo";

export type PageKind = "home" | "list" | "detail";

export type StepCode = "S1" | "S2" | "S3" | "S4" | "S5" | "S6" | "S7" | "S8" | "S9" | "S10";

export type PageStatus = "unexplored" | "observed" | "verified" | "partial" | "blocked" | "needs_recheck" | "not_applicable";

export type MethodType = "gui" | "dom" | "api" | "unknown";

export type MappingSource = "manual" | "rule" | "recorded" | "pending";

export type AttemptStatus = "pending" | "passed" | "failed" | "blocked";

export type GroupStatus = "not_executed" | "pending" | "passed" | "failed" | "blocked" | "not_applicable";

export type EvidenceKind = "direct" | "indirect_next" | "indirect_prev" | "db_fallback" | "missing" | "cycle";

export type Confidence = "high" | "medium" | "low" | "none";

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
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
  rawSource: "raw_run" | "db_raw" | "db_columns";
  rawParseError: string | null;
}

export interface StepView {
  id: string;
  seq: number;
  chainPos: number | null;
  actionPos: number | null;
  retrySeq: number | null;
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
  stepDefs: StepDefinition[];
  history: HistoryRun[];
  warnings: string[];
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
  observedChainId: string | null;
  observedStep: StepCode | null;
  observedSeq: number | null;
  observedStepLogId: string | null;
  note: string;
}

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
  attemptedMethods: MethodType[];
  pages: Record<PageKind, MatrixCell>;
  furthestVerifiedStep: StepCode | null;
  furthestVerifiedLabel: string;
  preferredMethod: string;
  preferredMethodBasis: string;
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

export interface MatrixFilters {
  site?: string;
  category?: string;
  methodType?: string;
  pageStatus?: string;
  since?: string;
  device?: string;
  layout?: string;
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
  methodType: MethodType;
  label: string;
  title: string;
  tagline: string;
  totalRuns: number;
  successRuns: number;
  siteCount: number;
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

export interface MatrixData {
  generatedAt: string;
  rows: MatrixRow[];
  total: number;
  options: MatrixOptions;
  methods: MethodOverview[];
  notes: string[];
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

export interface SiteDetailData {
  generatedAt: string;
  site: SiteInfo;
  runs: RunSummary[];
  selectedChainId: string | null;
  matrixRow: MatrixRow | null;
  notes: string[];
}
