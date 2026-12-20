import { fetchChainCatalog, fetchChainSlice, type ChainCatalogResponse, type ChainPendingRun, type ChainRunRecord, type ChainSliceResponse, type ChainStepRecord, type ChainStepAsset } from "../api.js";
import { escapeHtml as h, formatMs } from "../ui.js";
import { date, type Context } from "./shell.js";
import { inspect } from "./evidence.js";
import { pickStep } from "./step-select.js";
import { bindRawRuns, rawRunsHtml } from "./chain-raw.js";
import { actionSection } from "./chain-action.js";
import { renderReview } from "./attribution.js";

/**
 * 运行日志下的跨站归属与版本统计页（区域状态：渲染/交互；数据读取在 sources + /api/chains*，纯计数与对齐在 domain/chain-slice.mts）。
 * URL 约定：page=logs&logTab=chains，选中统计时使用 chain=chain_code、chainSite、chainFunc、node=step:S6|action:search、run、stepLog、seq。
 * 工作区原有的 site 参数保持不变；筛选与节点变化都通过 c.go / c.link 写回地址栏，刷新、回退与返回可恢复。
 */

type ChainSliceOk = ChainSliceResponse;

interface DetailPick {
  stepLogId: string;
  seq: number;
  instruction: string;
  stepCode: string | null;
  behavior: string | null;
  targetKey: string | null;
  stepName: string;
  actionName: string;
  verdictLabel: string;
  actual: string;
  error: string;
  durationMs: number | null;
  tokens: number;
  imageCount: number;
  issueHitCount: number;
  siteName: string;
  functionLabel: string;
}

/** 当前页面的异步读取只写回仍连接的节点，避免旧请求覆盖新页面。 */
export function chainPage(main: HTMLElement, c: Context): void {
  main.className = "sd-body chain-page";
  main.innerHTML = `<div id="chain-catalog" role="status">正在读取链路目录…</div><div id="chain-view"></div>`;
  const chainCode = (c.params.get("chain") ?? "").trim();
  const source = c.data.source;
  void (async () => {
    try {
      const catalog = await fetchChainCatalog(source);
      if (c.params.has("review")) {
        if (!catalog.reviewIndex) throw new Error("当前数据源未开放人工归属。");
        await renderReview(main,c,catalog);
        return;
      }
      const slice = chainCode
        ? await fetchChainSlice(chainCode, source, {
            site: c.params.get("chainSite"),
            function: c.params.get("chainFunc"),
          })
        : null;
      if (!main.isConnected) return;
      drawLoaded(main, c, catalog, slice, chainCode);
    } catch (error: unknown) {
      if (!main.isConnected) return;
      // 未知链路等错误不回落第一条：明确提示并保留目录入口。
      main.innerHTML = `<div class="sd-note warn" role="alert">${h(error instanceof Error ? error.message : String(error))}</div>`;
    }
  })();
}

function chainOptionsLabel(value: string, label: string, runCount: number): string {
  return `${label || value}（${runCount}）`;
}

/** 目录与筛选后的主体。slice 为 /api/chains/:code 的响应（未选链路或旧库/演示数据时可能为 null 或 available=false）。 */
function drawLoaded(
  main: HTMLElement,
  c: Context,
  catalog: ChainCatalogResponse,
  slice: ChainSliceResponse | null,
  chainCode: string,
): void {
  const catalogHost = main.querySelector<HTMLElement>("#chain-catalog")!;
  const viewHost = main.querySelector<HTMLElement>("#chain-view")!;
  // 旧库/演示数据/迁移副本无资产：明确显示“尚无已归属数据”，仍可看原始运行或待归属入口；不渲染链路树。
  const unavailableView = Boolean(slice && !slice.available);
  catalogHost.innerHTML = catalogHtml(c, catalog, slice, chainCode, unavailableView);
  bindRawRuns(catalogHost, c);
  if (unavailableView) {
    viewHost.innerHTML = "";
    return;
  }
  if (!slice || !chainCode || !slice.available) {
    viewHost.innerHTML = "";
    return;
  }
  renderSlice(viewHost, c, catalog, slice);
}

/** 目录/不可用/原始运行/待归属。旧库与演示数据只说明原因，不伪造链路或计数。 */
function catalogHtml(
  c: Context,
  catalog: ChainCatalogResponse,
  slice: ChainSliceResponse | null,
  chainCode: string,
  unavailableView = false,
): string {
  const scopeLabel = c.data.demo ? "演示数据" : "全站运行";
  const rawBlock = rawRunsHtml(c,catalog);
  const pendingBlock = pendingHtml(c, catalog.pending.runs, catalog.pending.count, true);
  const reason = (slice && !slice.available ? slice.reason : "") || catalog.reason || "尚无已归属数据；仍可查看原始运行。";

  if (unavailableView) {
    return `<div data-chain-unavailable="true" class="chain-unavailable">
      <div class="sd-flex"><h2>链路归属</h2><small>${scopeLabel}</small></div>
      <div class="sd-note" role="status"><strong>尚无已归属数据</strong>：${h(reason)}</div>
      ${pendingBlock}
      ${rawBlock}
    </div>`;
  }

  if (!catalog.available) {
    if (catalog.reviewIndex) return `<div class="sd-flex"><h2>历史运行归属</h2><small>全部站点</small></div>
      <p class="sd-note">从下方选择一次运行，核对链路版本与每次尝试。确认后可查看对应链路的统计与回放。</p>${rawBlock}`;
    return `<div class="sd-flex"><h2>链路归属</h2><small>${scopeLabel}</small></div>
      <div class="sd-note" role="status"><strong>尚无已归属数据</strong>：${h(reason)}</div>
      ${rawBlock}`;
  }

  const entries = catalog.chains.map((entry) =>
    `<a class="chain-entry" data-chain-entry="${h(entry.chainCode)}" href="${c.link("logs", {logTab:"chains", chain: entry.chainCode })}">
      <strong>${h(entry.chainCode)}</strong><span>${h(entry.name)}</span>
      <small>已归属运行 ${entry.boundRunCount} 次 · 站点 ${entry.siteCount} · 功能 ${entry.functionCount} · 版本 ${entry.versions}</small>
    </a>`).join("");
  // 首次进入没有选择链路：列目录并提示先选链路；空目录（迁移副本无资产）明确显示尚无已归属数据与待归属入口。
  const body = catalog.chains.length > 0
    ? `<div class="chain-entries">${entries}</div>${pendingBlock}`
    : `<div class="sd-note" role="status"><strong>尚无已归属数据</strong>：当前库还没有已归属的链路资产。待归属运行与原始运行仍可查看。</div>${pendingBlock}`;
  return `<div class="sd-flex"><h2>已归属链路</h2><small>${catalog.reviewIndex?"人工确认的链路按编码和版本分别统计。":"同编码模板、各站实例与版本合并为一个入口。"}</small></div>
    ${body}
    ${rawBlock}`;
}

/** 待归属运行列表：pending 不进入任何链路统计，保留独立入口。 */
function pendingHtml(c: Context, runs: ChainPendingRun[], count: number, withRowAttr: boolean): string {
  const rows = runs.map((run) =>
    `<tr ${withRowAttr ? `data-pending-run="${h(run.chainLogId)}"` : ""}>
      <td>#${h(run.chainLogId)}</td><td>${h(run.siteName || run.siteId)}</td>
      <td>${h(run.functionCode ?? "未采集")}</td><td>${h(run.result || "未采集")}</td>
      <td>${run.stepLogCount}</td><td>${run.issueHitCount}</td>
      <td>${h(run.failureSource || "未采集")}</td>
      <td><a class="chain-raw-link" href="${c.link("logs", { site: run.siteId, run: run.chainLogId })}">查看原始运行 ↗</a></td>
    </tr>`).join("");
  const table = rows
    ? `<div class="sd-scroll"><table><thead><tr><th>待归属运行</th><th>站点</th><th>功能</th><th>结果</th><th>步骤</th><th>问题命中</th><th>失败原因</th><th>入口</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p class="quiet">当前没有待归属运行。</p>`;
  return `<section class="chain-pending-block"><h2>待归属运行（${count}）</h2>
    <p class="quiet">pending 运行不计入链路统计，保留独立的待归属入口。</p>${table}</section>`;
}

interface SliceState {
  siteId: string | null;
  functionCode: string | null;
  node: string;
}

function parseNode(raw: string | null): SliceState["node"] {
  const value = (raw ?? "").trim();
  if (value.startsWith("step:") || value.startsWith("action:")) return value;
  return "";
}

/** 按当前筛选、节点与选中运行渲染主体，并把筛选/节点/精确定位绑定到 URL。 */
function renderSlice(host: HTMLElement, c: Context, catalog: ChainCatalogResponse, slice: ChainSliceResponse): void {
  if (!slice.available) return;
  const chain = slice.chain;
  const node = parseNode(c.params.get("node"));
  const filters = slice.filters;
  const siteNameById = new Map<string, string>();
  for (const option of slice.options.sites) siteNameById.set(option.value, option.label);
  for (const run of slice.runs) siteNameById.set(run.siteId, run.siteName);

  const versionLabel = (siteId: string | null): string =>
    siteId === null ? "通用模板" : siteNameById.get(siteId) ?? siteId;

  const versionsHtml = `<section id="chain-versions" class="sd-tabs" aria-label="实例版本">
    <strong>${h(chain.name || chain.chainCode)}</strong>
    <span class="quiet">${h(chain.chainCode)}</span>
    ${chain.versions.map((v) => `<span>${h(versionLabel(v.siteId))} · v${v.version} · ${h(v.name)}${v.siteId === null ? "" : `（本站实例）`}</span>`).join("")}
    <span class="push quiet">共 ${chain.versions.length} 个版本行，合并为同一链路入口</span>
  </section>`;

  const summary = slice.summary;
  const summaryHtml = `<section id="chain-summary" data-runs="${summary.runCount}" class="chain-summary" aria-live="polite">
    <span class="chain-total">运行 ${summary.runCount} 次</span>
    <span>成功 ${summary.successRuns} · 失败 ${summary.failedRuns}</span>
    <span>步骤 ${summary.stepLogCount}（成功 ${summary.stepSuccessCount}）</span>
    <span>图片 ${summary.imageCount}</span>
    <span>问题命中 ${summary.issueHitCount}（运行级 ${summary.runLevelHitCount}）</span>
    <span>Token ${summary.tokenTotal}</span>
    <span>耗时 ${formatMs(summary.durationMsTotal)}</span>
    <span>站点 ${summary.siteCount} · 功能 ${summary.functionCount}</span>
    <span>零步骤失败 ${summary.zeroStepFailedRuns}</span>
  </section>`;

  // 选项集只叠加另一筛选（API 的 options）；链路级 choices 只补齐当前筛选下计数为 0、但仍可改选的站点/功能。
  const mergeChoices = (primary: typeof slice.options.sites, universe: typeof slice.options.sites, byLabel: boolean): typeof slice.options.sites => {
    const map = new Map(primary.map((o) => [o.value, o]));
    for (const item of universe) if (!map.has(item.value)) map.set(item.value, { ...item, runCount: 0 });
    return Array.from(map.values()).sort((a, b) => byLabel
      ? (a.label < b.label ? -1 : a.label > b.label ? 1 : a.value < b.value ? -1 : a.value > b.value ? 1 : 0)
      : (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  };
  const siteChoices = mergeChoices(slice.options.sites, slice.choices?.sites ?? [], false);
  const functionChoices = mergeChoices(slice.options.functions, slice.choices?.functions ?? [], true);
  const siteOptions = [`<option value="" ${filters.siteId === null ? "selected" : ""}>全部站点</option>`]
    .concat(siteChoices.map((o) => `<option value="${h(o.value)}" ${filters.siteId === o.value ? "selected" : ""}>${h(chainOptionsLabel(o.value, o.label, o.runCount))}</option>`))
    .join("");
  const functionOptions = [`<option value="" ${filters.functionCode === null ? "selected" : ""}>全部功能</option>`]
    .concat(functionChoices.map((o) => `<option value="${h(o.value)}" ${filters.functionCode === o.value ? "selected" : ""}>${h(chainOptionsLabel(o.value, o.label, o.runCount))}</option>`))
    .join("");
  const filtersHtml = `<div class="sd-flex chain-filters">
    <label>站点 <select aria-label="切分站点" data-chain-filter="site">${siteOptions}</select></label>
    <label>功能 <select aria-label="切分功能" data-chain-filter="function">${functionOptions}</select></label>
    <button type="button" data-chain-clear="site">清空站点</button>
    <button type="button" data-chain-clear="function">清空功能</button>
    <button type="button" data-chain-clear="all">清空全部</button>
    <small class="push">选项来自本链路已归属运行；只叠加另一筛选，无匹配仍保留筛选值。</small>
  </div>`;

  const runs = slice.runs;
  const runsRows = runs.map((run) => {
    const logHref = c.link("logs", { site: run.siteId, run: run.chainLogId });
    return `<tr data-run="${h(run.chainLogId)}">
      <td>${h(run.siteName || run.siteId)}</td>
      <td>${h(run.functionLabel || "未采集")}</td>
      <td>${h(date(run.startedAt ?? run.recordedAt))}</td>
      <td>#${h(run.chainLogId)}<br><small>${h(run.runId)}</small></td>
      <td>${h(run.method || "未采集")}</td>
      <td>${h(run.resultLabel || "未采集")}${run.failureSource ? `<br><small>${h(run.failureSource)}</small>` : ""}</td>
      <td>${run.durationMs === null ? "未采集" : formatMs(run.durationMs)}</td>
      <td>${run.tokens === null ? "未采集" : run.tokens}</td>
      <td>${run.stepLogCount}（成功 ${run.stepSuccessCount}）</td>
      <td>${run.imageCount}</td>
      <td>${run.issueHitCount}${run.runLevelHitCount ? `（运行级 ${run.runLevelHitCount}）` : ""}</td>
      <td><a class="chain-log-link" href="${logHref}">查看运行日志 ↗</a>
        ${catalog.reviewIndex?.[run.chainLogId]===chain.chainCode?`<br><a href="${c.link("logs", {logTab:"chains",site:run.siteId,review:run.chainLogId})}">复核归属 →</a>`:""}</td>
    </tr>`;
  }).join("");
  const runsHtml = `<section id="chain-runs"><div class="sd-flex"><h2>测试记录（${runs.length} 条）</h2>
      <small class="push">仅统计已归属（bound）运行；按 chain_log_id 去重，步骤/图片/问题各自汇总不乘算。</small></div>
    <div class="sd-scroll"><table><thead><tr><th>站点</th><th>功能</th><th>时间</th><th>运行号</th><th>方法</th><th>结果</th><th>耗时</th><th>Token</th><th>步骤</th><th>图片</th><th>问题</th><th>证据入口</th></tr></thead>
    <tbody>${runsRows || `<tr><td colspan="12" class="quiet">当前筛选下 0 条运行（无匹配保留筛选值）。</td></tr>`}</tbody></table></div></section>`;

  // 选中节点对应的步骤记录（按 step_log_id 字符串保留每次尝试；同一步多次尝试分开列出）。
  let recordSteps: ChainStepRecord[];
  let nodeTitle = "";
  const actionNode = node.startsWith("action:") ? node.slice("action:".length) : "";
  const stepNode = node.startsWith("step:") ? node.slice("step:".length) : "";
  if (actionNode) {
    recordSteps = slice.steps.filter((s) => (s.actionCode ?? "") === actionNode);
    nodeTitle = `动作 ${actionNode} 下的逐次记录`;
  } else if (stepNode) {
    recordSteps = slice.steps.filter((s) => (s.stepCode ?? "") === stepNode);
    nodeTitle = `步骤 ${stepNode} 的逐次记录`;
  } else {
    recordSteps = slice.steps;
    nodeTitle = "全部步骤记录";
  }
  const recordsRows = recordSteps.map((s) => {
    const logHref = c.link("logs", { site: s.siteId, run: s.chainLogId, stepLog: s.stepLogId, seq: s.seq });
    return `<tr data-step-log="${h(s.stepLogId)}" data-run="${h(s.chainLogId)}">
      <td>${h(s.siteName || s.siteId)}</td>
      <td>${h(s.functionLabel || "未采集")}</td>
      <td>${h(date(s.startedAt ?? s.runStartedAt ?? s.runRecordedAt))}</td>
      <td>#${h(s.chainLogId)} · seq ${s.seq}</td>
      <td>${h(s.stepCode ?? "未归步")} · ${h(s.stepName || "")}<br><small>${h(s.behavior ?? "未采集")} · ${h(s.targetKey ?? "未采集")}</small></td>
      <td>${h(s.actionName || s.actionCode || "未采集")}${s.methodTech?`<br><small>${h(s.methodTech)}</small>`:""}</td>
      <td>${h(s.verdictLabel)}</td>
      <td>${s.durationMs === null ? "未采集" : formatMs(s.durationMs)}</td>
      <td>${s.tokens}</td>
      <td>${s.imageCount} 张图</td>
      <td>${s.issueHitCount} 个问题</td>
      <td><a class="chain-log-link" href="${logHref}">逐次日志 stepLog=${h(s.stepLogId)} ↗</a></td>
    </tr>`;
  }).join("");
  const recordsHtml = `<section id="chain-records"><div class="sd-flex"><h2>${h(nodeTitle)}（${recordSteps.length} 条）</h2>
      <small class="push">同一步的多次尝试按 step_log_id 独立的逐次日志入口定位，序号仅用于排列。</small></div>
    <div class="sd-scroll"><table><thead><tr><th>站点</th><th>功能</th><th>时间</th><th>运行 / 序号</th><th>步骤 / 行为 / 目标</th><th>动作</th><th>结果</th><th>耗时</th><th>Token</th><th>图片</th><th>问题</th><th>逐次日志</th></tr></thead>
    <tbody>${recordsRows || `<tr><td colspan="12" class="quiet">当前节点下 0 条记录。</td></tr>`}</tbody></table></div></section>`;

  const detailHtml = detailSection(c, slice, runs);
  const actionHtml = actionSection(slice, actionNode);
  const alignmentHtml = alignmentSection(slice);
  const zeroHtml = zeroStepHtml(c, slice);
  const pendingChainHtml = pendingHtml(c, slice.pending.runs, slice.pending.count, false).replace('<section class="chain-pending-block">', '<section id="chain-pending" class="chain-pending-block">');

  host.innerHTML = `${versionsHtml}
    <div class="chain-layout">
      <aside class="chain-side">${treeHtml(c, slice, node, siteNameById)}</aside>
      <div id="chain-body" class="chain-main">
        ${filtersHtml}
        ${summaryHtml}
        ${runsHtml}
        ${recordsHtml}
        ${detailHtml}
        ${actionHtml}
        ${alignmentHtml}
        ${zeroHtml}
        ${pendingChainHtml}
      </div>
    </div>`;

  // 目录切换入口（重新读取目录）放在主体上方时保持可点；同时绑定筛选与清空。
  bindFilters(host, c, slice);
  void loadDetail(host, c, slice);
}

/** 左侧链路 → 动作 → 步骤树。当前节点用 aria-current；切换节点写入 node 参数并压入历史。 */
function treeHtml(c: Context, slice: ChainSliceOk, node: string, _siteNames: Map<string, string>): string {
  const chain = slice.chain;
  const currentRun = (c.params.get("run") ?? "").trim();
  const keepRun: Record<string, string | number | undefined> = {};
  if (currentRun && slice.runs.some((r) => r.chainLogId === currentRun)) {
    keepRun.run = currentRun;
    keepRun.stepLog = c.params.get("stepLog") ?? undefined;
    keepRun.seq = c.params.get("seq") ?? undefined;
  }
  const href = (target: string): string =>
    c.link("logs", {logTab:"chains",
      chain: chain.chainCode,
      chainSite: slice.filters.siteId ?? undefined,
      chainFunc: slice.filters.functionCode ?? undefined,
      node: target || undefined,
      ...keepRun,
    });
  const actions = slice.actions;
  const actionNode = node.startsWith("action:") ? node.slice("action:".length) : "";
  const stepNode = node.startsWith("step:") ? node.slice("step:".length) : "";
  const actionHtml = actions.map((action) => {
    const isOpenAction = actionNode === action.actionCode;
    const steps = action.steps.map((step: ChainStepAsset) => {
      const key = `step:${step.stepCode}`;
      const current = stepNode === step.stepCode && !actionNode;
      return `<a data-node="${h(key)}" ${current ? 'aria-current="true"' : ""} href="${href(key)}">
        ${h(step.stepCode)}　${h(step.name)}<small>${h(step.behavior ?? "未采集")} · ${h(step.targetKey ?? "未采集")}${step.versions > 1 ? ` · ${step.versions} 版` : ""}</small></a>`;
    }).join("");
    return `<details open>
      <summary><a data-node="action:${h(action.actionCode)}" ${isOpenAction ? 'aria-current="true"' : ""} href="${href(`action:${action.actionCode}`)}">
        ${h(action.actionCode)}　${h(action.goal)}</a></summary>
      <div>${steps}</div>
    </details>`;
  }).join("");
  const chainCurrent = node === "";
  return `<div class="sd-flex cr-caption"><small>链路 → 动作 → 步骤</small><small class="push">${h(chain.chainCode)}</small></div>
    <div id="chain-tree">
      <a class="chain-root" data-node="chain" ${chainCurrent ? 'aria-current="true"' : ""} href="${href("")}">${h(chain.name || chain.chainCode)}<small>${h(chain.chainCode)} · ${slice.chain.versions.length} 个版本</small></a>
      ${actionHtml || `<p class="quiet">该链路尚无动作资产。</p>`}
    </div>
    <p class="quiet">模板与各站实例按 chain_code 合并；坐标不跨站借用，推荐分不跨站合并。</p>`;
}

/** 绑定两个切分器与清空按钮；筛选变化替换当前历史，旧运行不在新结果中时清掉详情参数。 */
function bindFilters(host: HTMLElement, c: Context, slice: ChainSliceOk): void {
  const siteSelect = host.querySelector<HTMLSelectElement>('[data-chain-filter="site"]');
  const funcSelect = host.querySelector<HTMLSelectElement>('[data-chain-filter="function"]');
  const apply = (change: { site?: string; func?: string }): void => {
    const curSite = (c.params.get("chainSite") ?? "").trim();
    const curFunc = (c.params.get("chainFunc") ?? "").trim();
    const nextSite = (change.site !== undefined ? change.site : curSite).trim();
    const nextFunc = (change.func !== undefined ? change.func : curFunc).trim();
    const changes: Record<string, string | undefined> = {
      chainSite: nextSite || undefined,
      chainFunc: nextFunc || undefined,
    };
    const oldRun = (c.params.get("run") ?? "").trim();
    if (oldRun) {
      const record = slice.runs.find((r) => r.chainLogId === oldRun);
      const siteOk = !nextSite || (record !== undefined && record.siteId === nextSite);
      const funcOk = !nextFunc || (record !== undefined && (record.functionCode ?? "") === nextFunc);
      if (!record || !siteOk || !funcOk) {
        changes.run = undefined;
        changes.stepLog = undefined;
        changes.seq = undefined;
      }
    }
    c.go(changes);
  };
  siteSelect?.addEventListener("change", () => apply({ site: siteSelect.value }));
  funcSelect?.addEventListener("change", () => apply({ func: funcSelect.value }));
  host.querySelector<HTMLButtonElement>('[data-chain-clear="site"]')?.addEventListener("click", () => apply({ site: "" }));
  host.querySelector<HTMLButtonElement>('[data-chain-clear="function"]')?.addEventListener("click", () => apply({ func: "" }));
  host.querySelector<HTMLButtonElement>('[data-chain-clear="all"]')?.addEventListener("click", () => apply({ site: "", func: "" }));
}

/** 精确定位：run + stepLog 优先，旧 seq 仅在运行内唯一时兼容；歧义/跨运行/不一致只提示不回落。 */
function detailSection(c: Context, slice: ChainSliceOk, runs: ChainRunRecord[]): string {
  const rawRun = (c.params.get("run") ?? "").trim();
  if (rawRun === "") return `<section id="chain-detail"></section>`;
  const run = runs.find((r) => r.chainLogId === rawRun);
  if (!run) {
    return `<section id="chain-detail"><div class="sd-note warn" role="alert">运行 #${h(rawRun)} 不在当前筛选结果中，已不显示旧详情。</div></section>`;
  }
  const items = slice.steps
    .filter((s) => s.chainLogId === rawRun)
    .map((s) => ({ id: s.stepLogId, seq: s.seq, step: s }));
  const pick = pickStep(items, c.params, `运行 #${rawRun}`);
  if (pick.kind === "invalid") {
    return `<section id="chain-detail"><div class="sd-note warn" role="alert" data-step-error="invalid">${h(pick.reason)}</div></section>`;
  }
  if (pick.kind === "unspecified") {
    return `<section id="chain-detail"><p class="quiet">选择一条步骤记录查看精确定位详情（run + stepLog）。</p></section>`;
  }
  const chosen = pick.item.step;
  const logHref = c.link("logs", { site: chosen.siteId, run: chosen.chainLogId, stepLog: chosen.stepLogId, seq: chosen.seq });
  return `<section id="chain-detail" data-detail-run="${h(rawRun)}" data-detail-step="${h(chosen.stepLogId)}">
    <div class="sd-flex"><h2>逐次详情</h2><small>运行 #${h(chosen.chainLogId)} · step_log_id ${h(chosen.stepLogId)} · seq ${chosen.seq}${chosen.retrySeq ? ` · 重试 ${chosen.retrySeq}` : ""}</small>
      <a class="chain-detail-log push" href="${logHref}">逐次日志 ↗</a></div>
    <div class="chain-detail-evidence" role="status">正在读取本次运行的证据…</div>
    <p class="sd-note">指令：${h(chosen.instruction || "未采集")}</p>
    <dl class="chain-detail-meta">
      <dt>站点 / 功能</dt><dd>${h(chosen.siteName)} / ${h(chosen.functionLabel)}</dd>
      <dt>步骤 / 行为 / 目标</dt><dd>${h(chosen.stepCode ?? "未归步")} · ${h(chosen.behavior ?? "未采集")} · ${h(chosen.targetKey ?? "未采集")}</dd>
      <dt>判定 / 实际</dt><dd>${h(chosen.verdictLabel)} · ${h(chosen.actual || "未采集")}${chosen.error ? ` · 报错：${h(chosen.error)}` : ""}</dd>
      <dt>耗时 / Token / 图片 / 问题</dt><dd>${chosen.durationMs === null ? "未采集" : formatMs(chosen.durationMs)} / ${chosen.tokens} / ${chosen.imageCount} / ${chosen.issueHitCount}</dd>
    </dl>
  </section>`;
}

/** 异步补充单次运行的截图与控件证据；只写回仍连接的节点。 */
async function loadDetail(host: HTMLElement, c: Context, slice: ChainSliceOk): Promise<void> {
  const box = host.querySelector<HTMLElement>("#chain-detail");
  if (!box) return;
  const stepLogId = box.dataset.detailStep;
  const runId = box.dataset.detailRun;
  if (!stepLogId || !runId) return;
  const evidence = box.querySelector<HTMLElement>(".chain-detail-evidence");
  if (!evidence) return;
  try {
    const run = await c.detail(runId);
    if (!evidence.isConnected) return;
    const step = run.steps.find((s) => String(s.id) === stepLogId);
    if (!step) {
      evidence.textContent = `本次运行的步骤证据里没有 step_log_id ${stepLogId}（仅列出当前筛选结果中的步骤）。`;
      return;
    }
    evidence.removeAttribute("role");
    evidence.innerHTML = inspect(c, run, step, c.params.get("phase") === "after");
  } catch (error: unknown) {
    if (!evidence.isConnected) return;
    evidence.textContent = `读取运行证据失败：${error instanceof Error ? error.message : String(error)}`;
  }
}

/** 跨站对齐：只按步骤编号、行为、操作目标完全一致分组；各站独立成行，不合并推荐分也不借用坐标。 */
function alignmentSection(slice: ChainSliceOk): string {
  const align = slice.alignment;
  const groupTable = (g: typeof align.singleSite[number], includeVerdicts: boolean): string => {
    const rows = g.sites.map((s) =>
      `<tr data-site="${h(s.siteId)}"><td>${h(s.siteName)}<br><small>${h(s.siteId)}</small></td>
        <td>${s.attempts}</td>${includeVerdicts ? `<td>${s.successCount}</td><td>${s.failCount}</td><td>${s.otherCount}</td>` : ""}
        <td>${s.avgDurationMs === null ? "未采集" : formatMs(s.avgDurationMs)}</td><td>${s.tokenTotal}</td></tr>`).join("");
    return `<div class="sd-scroll"><table><thead><tr><th>站点</th><th>尝试</th>${includeVerdicts ? "<th>成功</th><th>失败</th><th>其他</th>" : ""}<th>平均耗时</th><th>Token 合计</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  };
  const aligned = align.aligned.length
    ? align.aligned.map((g) =>
      `<section class="chain-align-group" data-step-code="${h(g.stepCode)}">
        <h3>${h(g.stepCode)} · ${h(g.behavior)} · ${h(g.targetKey)}<small>（${g.sites.length} 个站点，各自独立统计）</small></h3>
        ${groupTable(g, true)}
      </section>`).join("")
    : `<p class="quiet">当前筛选下没有跨站可对齐的步骤。</p>`;
  const single = align.singleSite.length
    ? align.singleSite.map((g) =>
      `<section class="chain-align-group" data-step-code="${h(g.stepCode)}">
        <h3>${h(g.stepCode)} · ${h(g.behavior)} · ${h(g.targetKey)}</h3>${groupTable(g, false)}
      </section>`).join("")
    : `<p class="quiet">没有仅单站出现的步骤分组。</p>`;
  const incomplete = align.incomplete.length
    ? `<div class="sd-scroll"><table><thead><tr><th>step_log_id</th><th>站点</th><th>运行</th><th>步骤</th><th>行为</th><th>操作目标</th><th>结果</th><th>缺失字段</th></tr></thead><tbody>${
      align.incomplete.map((item) =>
        `<tr data-step-log="${h(item.stepLogId)}"><td>${h(item.stepLogId)}</td><td>${h(item.siteName)}</td><td>#${h(item.chainLogId)}</td>
          <td>${h(item.stepCode ?? "未采集")}</td><td>${h(item.behavior ?? "未采集")}</td><td>${h(item.targetKey ?? "未采集")}</td>
          <td>${h(item.verdictLabel)}</td><td>${h(item.missing.join("、"))}</td></tr>`).join("")
    }</tbody></table></div>`
    : `<p class="quiet">当前没有字段不足而无法对齐的步骤记录。</p>`;
  return `<section id="chain-align">
    <h2>跨站对齐</h2>
    <p class="quiet">只按业务步骤编号、行为、操作目标三者完全一致对齐；各站独立比较，保留站点差异，不合并推荐分，不借用坐标。行为或目标不同的同名步骤在下方分开展示。</p>
    <div class="chain-align-aligned"><h3>可对齐（跨站字段一致）</h3>${aligned}</div>
    <div class="chain-unaligned"><h3>未对齐（仅单站出现）</h3>${single}</div>
    <div class="chain-incomplete"><h3>字段不足，无法对齐</h3>${incomplete}</div>
  </section>`;
}

/** 零步骤失败独立入口：bound 运行里没有步骤日志的非成功记录，不混入待归属统计。 */
function zeroStepHtml(c: Context, slice: ChainSliceOk): string {
  const list = slice.zeroStepFailed;
  const rows = list.map((run) =>
    `<tr data-run="${h(run.chainLogId)}"><td>#${h(run.chainLogId)}</td><td>${h(run.siteName)}</td><td>${h(run.functionLabel)}</td>
      <td>${h(run.resultLabel)}</td><td>${run.stepLogCount}</td><td>${h(run.failureSource || "未采集")}</td>
      <td><a class="chain-log-link" href="${c.link("logs", { site: run.siteId, run: run.chainLogId })}">查看运行日志 ↗</a></td></tr>`).join("");
  return `<section id="chain-zero-step"><h2>零步骤失败（${list.length}）</h2>
    <p class="quiet">已归属（bound）但步骤数为 0 的失败运行，计入链路次数但不伪装成步骤记录。</p>
    ${rows ? `<div class="sd-scroll"><table><thead><tr><th>运行</th><th>站点</th><th>功能</th><th>结果</th><th>步骤数</th><th>失败原因</th><th>入口</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<p class="quiet">当前筛选下零步骤失败 0 条。</p>`}</section>`;
}
