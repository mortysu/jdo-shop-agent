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

export interface ChainCatalogResult {
  available: boolean;
  reason: string;
  chains: ChainCatalogEntry[];
  pending: { count: number; runs: ChainPendingRun[] };
}

export interface ChainVersionView {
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
  attributionStatus: "bound";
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
  stepName: string | null;
  actionId: string | null;
  actionCode: string | null;
  actionName: string | null;
  verdict: string | null;
  verdictLabel: string;
  status: "passed" | "failed" | "other";
  actual: string;
  error: string;
  failClass: string;
  instruction: string;
  startedAt: string | null;
  durationMs: number | null;
  tokens: number;
  methodTech: string | null;
  imageCount: number;
  issueHitCount: number;
}

export interface ChainStepView extends ChainStepRecord {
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

export interface ChainStepAssetView {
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

export interface ChainActionAssetView {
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
  sourceSiteIds: string[];
  sourceHasTemplate: boolean;
  steps: ChainStepAssetView[];
}

export interface ChainDataset {
  chainCode: string;
  chainName: string;
  versions: ChainVersionView[];
  actions: ChainActionAssetView[];
  runs: ChainRunRecord[];
  steps: ChainStepRecord[];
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

export interface ChainSliceOptions {
  sites: ChainSliceOption[];
  functions: ChainSliceOption[];
}

export interface ChainSliceFilter {
  siteId: string | null;
  functionCode: string | null;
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

export interface ChainAlignment {
  aligned: AlignmentGroup[];
  singleSite: AlignmentGroup[];
  incomplete: AlignmentIncomplete[];
}

export type ChainChoices = ChainSliceOptions;

export interface ChainSliceView {
  filters: ChainSliceFilter;
  options: ChainSliceOptions;
  choices: ChainChoices;
  summary: ChainSummary;
  runs: ChainRunRecord[];
  steps: ChainStepView[];
  alignment: ChainAlignment;
  zeroStepFailed: ChainRunRecord[];
}
