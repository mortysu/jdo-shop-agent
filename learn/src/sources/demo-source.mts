import type { ChainCatalogResult, ChainDataset } from "../domain/chain-types.mts";
import {
  categoryGroup,
  type LearningSource,
  type MethodologyRecord,
  type RawRunIndex,
  type RunRecord,
  type SiteConfigFile,
  type SiteInfo,
  type SourceKind,
  type StepOverrideMap,
  type StepRecord,
} from "../domain/types.mts";

const DEMO_SITE_HOME = "demo-home-only.test";
const DEMO_SITE_RESERVE = "demo-reserve.test";
const DEMO_RUN_ID = "demo-run-1";
const DEMO_CHAIN_ID = "9001";
const DEMO_STEP_ID = "demo-step-1";

/** 隔离演示数据源：全部数据在内存里，不读旧库、不读截图、不触碰任何真实站点。 */
export class DemoSource implements LearningSource {
  readonly kind: SourceKind = "demo";
  readonly isDemo = true;
  private readonly now: string;
  private readonly run: RunRecord;
  private readonly steps: StepRecord[];
  private readonly sites: SiteInfo[];
  private readonly siteConfig: SiteConfigFile;

  constructor() {
    this.now = new Date().toISOString();
    this.run = {
      chainId: DEMO_CHAIN_ID,
      runId: DEMO_RUN_ID,
      site: DEMO_SITE_HOME,
      purpose: "shopping",
      createdAt: this.now,
      status: "success",
      failureSource: "",
      strategyType: "gui",
      strategy: "demo-visual",
      methodologyVersion: "demo-v1",
      durationMs: 5000,
      tokenIn: 1000,
      tokenOut: 200,
      tokenCached: 0,
      resolution: "1280x720",
      dpr: 1,
      deviceModel: "Demo Device",
      browser: "Demo Browser",
      channel: "browser",
      urlStart: "https://demo-home-only.test/",
      summary: "演示数据：仅首页冒烟通过，列表页与详情页未探索",
      evidenceDir: "",
      caseFile: "",
    };
    const start = Date.now() - 5000;
    const raw = JSON.stringify({
      taskId: "demo-task-home",
      type: "Insight",
      subType: "Assert",
      status: "finished",
      param: { dataDemand: "The homepage has loaded and is visible." },
      timing: { start, end: start + 800, cost: 800 },
      uiContext: { shotSize: { width: 1280, height: 720 }, deprecatedDpr: 1 },
      output: true,
    });
    this.steps = [
      {
        id: DEMO_STEP_ID,
        chainId: DEMO_CHAIN_ID,
        seq: 1,
        at: new Date(start).toISOString(),
        phase: "case",
        actionType: "assert",
        targetKind: "demo",
        strategy: "demo-visual",
        instruction: "The homepage has loaded and is visible.",
        elementDesc: "",
        centerX: 0,
        centerY: 0,
        rectLeft: 0,
        rectTop: 0,
        rectW: 0,
        rectH: 0,
        shotW: 1280,
        shotH: 720,
        dpr: 1,
        ratioX: 0,
        ratioY: 0,
        resultStatus: "finished",
        resultOutput: "true",
        error: "",
        failureSource: "",
        screenshotBefore: "",
        screenshotAfter: "",
        imageBefore: "",
        imageAfter: "",
        durationMs: 800,
        tokenIn: 300,
        tokenOut: 50,
        tokenCached: 0,
        raw,
      },
    ];
    this.sites = [
      {
        site: DEMO_SITE_HOME,
        name: "演示站·仅首页通过",
        category: "shopping",
        categoryGroup: categoryGroup("shopping"),
        channel: "browser",
        entry: "https://demo-home-only.test/",
        domains: [DEMO_SITE_HOME],
        configured: true,
        runCount: 1,
        statusText: "演示数据：仅首页冒烟通过，用于验证“首页通过不让整行变绿”",
      },
      {
        site: DEMO_SITE_RESERVE,
        name: "演示站·预约未探索",
        category: "reservation-restaurant",
        categoryGroup: categoryGroup("reservation-restaurant"),
        channel: "api",
        entry: "https://demo-reserve.test/",
        domains: [DEMO_SITE_RESERVE],
        configured: true,
        runCount: 0,
        statusText: "演示数据：尚无运行记录",
      },
    ];
    this.siteConfig = {
      version: 1,
      updated: "",
      description: "隔离演示数据源，非真实站点配置",
      rules: {},
      sites: [],
    };
  }

  /** 返回两条演示站点。 */
  listSiteInfos(): SiteInfo[] {
    return this.sites.map((site) => ({ ...site }));
  }

  /** 按站点键查演示站点。 */
  getSiteInfo(site: string): SiteInfo | null {
    return this.sites.find((item) => item.site === site) ?? null;
  }

  /** 返回演示运行。 */
  listRuns(): RunRecord[] {
    return [{ ...this.run }];
  }

  /** 只允许演示 chainId 或演示 runId；真实运行编号不会在这里命中。 */
  getRun(runIdOrChainId: string): RunRecord | null {
    const key = runIdOrChainId.trim();
    if (key === DEMO_CHAIN_ID || key === DEMO_RUN_ID) return { ...this.run };
    return null;
  }

  /** 返回演示步骤。 */
  listSteps(chainId: string): StepRecord[] {
    return chainId === DEMO_CHAIN_ID ? this.steps.map((step) => ({ ...step })) : [];
  }

  /** 演示数据不包含真实方法论文档。 */
  listMethodologies(): MethodologyRecord[] {
    return [];
  }

  /** 演示数据没有原始运行目录，明确返回不可用，避免误读真实文件。 */
  getRawRun(runId: string): RawRunIndex {
    return {
      runId,
      available: false,
      tasks: [],
      tasksById: new Map(),
      warnings: ["演示数据没有原始运行目录"],
      error: "演示数据没有原始运行记录",
      targetName: null,
    };
  }

  /** 演示数据不使用人工确认覆盖。 */
  getStepOverrides(): StepOverrideMap {
    return new Map();
  }

  /** 返回演示配置占位。 */
  getSiteConfig(): SiteConfigFile {
    return this.siteConfig;
  }

  /** 演示数据不参与链路实测统计：没有已归属链路、没有链路日志绑定，避免示例混入真实切分。 */
  getChainCatalog(): ChainCatalogResult {
    return {
      available: false,
      reason: "演示数据不纳入链路实测统计（尚无已归属数据），未与真实链路混合；请切换到本地真实只读数据查看已归属链路。",
      chains: [],
      pending: { count: 0, runs: [] },
    };
  }

  /** 演示数据没有 learn_* 链路资产与绑定日志。 */
  getChainDataset(_chainCode: string): ChainDataset | null {
    void _chainCode;
    return null;
  }

  /** 演示数据源无告警。 */
  getWarnings(): string[] {
    return [];
  }

  /** 内存数据源无需关闭资源。 */
  close(): void {
    // 无资源需要释放。
  }
}
