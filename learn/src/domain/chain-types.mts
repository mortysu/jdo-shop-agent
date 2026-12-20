/**
 * 链路优先与动态切分的共享类型（纯数据形状，不含逻辑与 IO）。
 * 数据读取见 sources/sqlite-source.mts，状态计算见 domain/chain-slice.mts，界面渲染见 web/studio/chain-page.ts。
 */

/** 链路目录入口：同 chain_code 的模板、各站实例与版本合并为一个入口。 */
export interface ChainCatalogEntry {
  chainCode: string;
  name: string;
  /** learn_chains 中同编码的版本行数（含模板与各站实例）。 */
  versions: number;
  /** 同编码下出现过的本站实例站点数（模板不计）。 */
  siteCount: number;
  /** 仅统计 attribution_status='bound' 的链路日志。 */
  boundRunCount: number;
  /** 已归属运行中出现过的非空 function_code 数。 */
  functionCount: number;
}

/** 待归属（pending）运行：不进入任何链路统计，保留独立入口。 */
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
  /** 待归属运行汇总：count 为全部 pending 数，runs 为列表（不进入任何链路统计）。 */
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
  /** 只取 learn_chain_logs.function_code，不用旧 purpose 回退。 */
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

/** 步骤日志原始记录（数据源输出，尚未附加运行上下文）。 */
export interface ChainStepRecord {
  stepLogId: string;
  chainLogId: string;
  chainPos: number | null;
  actionPos: number | null;
  retrySeq: number | null;
  prevAttemptId: string | null;
  /** 展示序号：旧 seq 优先，缺失时回退 chain_pos；主键始终是 stepLogId。 */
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

/** 带运行上下文的步骤视图（筛选后输出给界面与对齐计算）。 */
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
  /** 动作版本行实际来源：非空 site_id 列表（learn_actions.site_id，NULL 表示通用模板）。 */
  sourceSiteIds: string[];
  /** 动作版本行是否包含通用模板（site_id IS NULL）；与 sourceSiteIds 共同区分模板/实例/多站汇总。 */
  sourceHasTemplate: boolean;
  steps: ChainStepAssetView[];
}

export interface ChainDataset {
  chainCode: string;
  chainName: string;
  versions: ChainVersionView[];
  actions: ChainActionAssetView[];
  /** 该链路全部 bound 运行（未筛选）。 */
  runs: ChainRunRecord[];
  /** 该链路全部 bound 运行的步骤日志（未筛选）。 */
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

/** 链路级可改选值域：界面用它补齐当前另一筛选下计数为 0、但仍可切换的站点/功能项。 */
export interface ChainChoices {
  sites: ChainSliceOption[];
  functions: ChainSliceOption[];
}

export interface ChainSliceView {
  filters: ChainSliceFilter;
  options: ChainSliceOptions;
  /** 当前链路全部已归属运行出现过的站点/功能（不受筛选影响），只用于界面补齐可改选项。 */
  choices: ChainChoices;
  summary: ChainSummary;
  runs: ChainRunRecord[];
  steps: ChainStepView[];
  alignment: ChainAlignment;
  zeroStepFailed: ChainRunRecord[];
}
