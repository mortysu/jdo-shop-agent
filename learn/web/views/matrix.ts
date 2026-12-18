import {
  fetchMatrix,
  type FilterOption,
  type MethodOverview,
  type PageCell,
  type MatrixFilters,
  type MatrixResponse,
  type MatrixRow,
  type SourceKind,
} from "../api.js";
import {
  buildUrl,
  detailUrl,
  errorHtml,
  escapeHtml,
  filtersFromParams,
  formatMs,
  formatTokens,
  loadingHtml,
  matrixUrl,
  statusMeta,
  topbar,
  truncate,
} from "../ui.js";
import { renderOverviewTable } from "./overview-table.js";

const FILTER_PARAM: Record<string, string> = {
  site: "fSite",
  category: "fCategory",
  methodType: "fMethod",
  pageStatus: "fStatus",
  since: "fSince",
  device: "fDevice",
  layout: "fLayout",
};

/** 生成一个筛选下拉框；当前值不在选项里时也保留显示，避免筛选条件“消失”。 */
function selectHtml(
  name: string,
  label: string,
  options: FilterOption[],
  current: string | undefined,
  allLabel = "全部",
): string {
  const value = current ?? "";
  const merged = [...options];
  if (value && !merged.some((option) => option.value === value)) {
    merged.push({ value, label: value });
  }
  const optionHtml = [`<option value="">${escapeHtml(allLabel)}</option>`]
    .concat(
      merged.map(
        (option) =>
          `<option value="${escapeHtml(option.value)}" ${option.value === value ? "selected" : ""}>${escapeHtml(option.label)}</option>`,
      ),
    )
    .join("");
  return `<label class="filter-field"><span>${escapeHtml(label)}</span><select data-filter="${escapeHtml(name)}">${optionHtml}</select></label>`;
}

/** 渲染一个页面格；状态用文字 + 图标 + 颜色三重表达。
 * 有证据（含仅观察但确有定位记录）→ 渲染成链接，打开该格证据所在的同一条记录；
 *   链接的 run / step / seq 全部来自单元格的结构化字段（同一条证据产出），禁止解析展示文本或按页面硬编码步骤。
 * 无运行证据 → 渲染成不可点击的状态文本（<div>，无 href），不再构造「站点默认运行」链接：
 *   那会让「未探索」的格子点开后显示别的页面的截图，像是该页面有了证据。查看默认运行走站点名称入口。
 * 参数：cell 单元格；row 所属行；filters/source 当前筛选与数据源，用于拼链接。返回 HTML 字符串，不抛异常。 */
function renderPageCell(cell: PageCell, row: MatrixRow, filters: MatrixFilters, source: SourceKind): string {
  const meta = statusMeta(cell.status);
  const body = `
      <span class="cell-top">
        <span class="status-icon" aria-hidden="true">${meta.icon}</span>
        <span class="status-text">${escapeHtml(meta.label)}</span>
      </span>
      <span class="cell-method">${escapeHtml(cell.methodLabel)}</span>
      <span class="cell-evidence">${escapeHtml(cell.latestEvidence)}</span>
      <span class="cell-counts">通过 ${cell.successCount} / 失败 ${cell.failureCount}</span>
  `;
  if (cell.observedChainId === null) {
    return `<div class="page-cell ${meta.className} cell-inert" data-page="${escapeHtml(cell.page)}" data-status="${escapeHtml(cell.status)}" title="${escapeHtml(cell.note)}" role="text">${body}</div>`;
  }
  const href = detailUrl(row.site, cell.observedChainId, cell.observedStep, filters, source, cell.observedSeq);
  return `<a class="page-cell ${meta.className}" href="${escapeHtml(href)}" data-page="${escapeHtml(cell.page)}" data-status="${escapeHtml(cell.status)}" title="${escapeHtml(cell.note)}">${body}</a>`;
}

/** 倍数文本：≥10 取整，否则保留 1 位小数。 */
function formatMultiple(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1);
}

/** 0~1 的节省比例转百分比文本。 */
function formatSaving(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** 渲染「方案对比」区：API / DOM / GUI 三张方案卡，突出耗时与 Token 优势、实际使用的链路与最快链路。
 * 整张卡是跳转链接：点击后按该方案筛选下方矩阵（当前已筛选该方案时再点一次取消筛选）。
 * 参数：methods 服务端汇总的方案列表（缺省视为空）；filters/source 当前筛选与数据源，用于拼筛选链接。返回 HTML 字符串，不抛异常。 */
function renderMethodOverview(methods: MethodOverview[] | undefined, filters: MatrixFilters, source: SourceKind): string {
  if (!methods || methods.length === 0) return "";
  const fastest = methods.find((method) => method.isFastest) ?? null;
  const fastestChains = fastest ? fastest.chains.filter((chain) => chain.isFastest).map((chain) => chain.strategy) : [];
  const champion = fastest
    ? `<div class="method-champion" role="note">
        <span class="mc-champion-tag">推荐 · 时间最快</span>
        <span>${escapeHtml(fastest.title)}${fastestChains.length > 0 ? `（链路 ${fastestChains.map((name) => escapeHtml(name)).join(" / ")}）` : ""} 成功耗时 P75 <strong>${escapeHtml(formatMs(fastest.p75Ms))}</strong>${
          fastest.speedupVsGui !== null ? `，比 GUI 快 <strong>${escapeHtml(formatMultiple(fastest.speedupVsGui))} 倍</strong>` : ""
        }${fastest.tokenPerSuccess !== null ? `，每成功 <strong>${escapeHtml(formatTokens(fastest.tokenPerSuccess))}</strong>` : ""}</span>
      </div>`
    : "";

  const cards = methods
    .map((method) => {
      const active = filters.methodType === method.methodType;
      const nextFilters: MatrixFilters = active
        ? { ...filters, methodType: undefined }
        : { ...filters, methodType: method.methodType };
      const href = matrixUrl(nextFilters, source);
      const advantageParts: string[] = [];
      if (method.methodType === "gui") {
        advantageParts.push("耗时与 Token 成本最高，作为无接口站点的兜底方案");
      } else {
        if (method.speedupVsGui !== null) advantageParts.push(`比 GUI 快 ${formatMultiple(method.speedupVsGui)} 倍`);
        if (method.tokenSavingVsGui !== null && method.tokenSavingVsGui > 0) {
          advantageParts.push(`Token 省 ${formatSaving(method.tokenSavingVsGui)}`);
        }
        if (advantageParts.length === 0) advantageParts.push(method.tagline);
      }
      const rangeText =
        method.minMs !== null && method.maxMs !== null
          ? `最快 ${formatMs(method.minMs)} · 最慢 ${formatMs(method.maxMs)}`
          : "暂无可用的成功耗时样本";
      const successChains = method.chains.filter((chain) => chain.successRuns > 0);
      const hiddenChains = method.chains.length - successChains.length;
      const chainsHtml = successChains
        .map(
          (chain) => `<li class="mc-chain${chain.isFastest ? " is-fastest" : ""}">
            <span class="mc-chain-name">${escapeHtml(chain.strategy)}</span>
            ${chain.isFastest ? '<span class="mc-chain-fast">最快</span>' : ""}
            <span class="mc-chain-stat">成功 ${chain.successRuns}/${chain.runs} · ${chain.p75Ms === null ? "无耗时样本" : `P75 ${escapeHtml(formatMs(chain.p75Ms))}`} · ${escapeHtml(chain.tokenPerSuccess === null ? "—" : formatTokens(chain.tokenPerSuccess))}</span>
          </li>`,
        )
        .join("");
      return `<a class="method-card method-${escapeHtml(method.methodType)}${method.isFastest ? " is-fastest" : ""}${active ? " is-active" : ""}" href="${escapeHtml(href)}" data-method="${escapeHtml(method.methodType)}"${active ? ' aria-current="true"' : ""} title="${escapeHtml(method.basis)}">
        <div class="mc-head">
          <div>
            <div class="mc-title-row"><span class="mc-title">${escapeHtml(method.title)}</span>${method.isFastest ? '<span class="mc-fast-badge">推荐 · 时间最快</span>' : ""}</div>
            <div class="mc-tagline">${escapeHtml(method.tagline)}</div>
          </div>
          <span class="mc-go">${active ? "取消筛选" : "按此方案筛选"} →</span>
        </div>
        <div class="mc-metrics">
          <div class="mc-metric">
            <span class="mc-label">成功耗时 P75</span>
            <strong class="mc-value">${escapeHtml(method.p75Ms === null ? "样本不足" : formatMs(method.p75Ms))}</strong>
            <span class="mc-sub">${escapeHtml(rangeText)}</span>
          </div>
          <div class="mc-metric">
            <span class="mc-label">每成功 Token</span>
            <strong class="mc-value">${escapeHtml(method.tokenPerSuccess === null ? "无成功" : formatTokens(method.tokenPerSuccess))}</strong>
            <span class="mc-sub">成功运行合计 ÷ 成功次数</span>
          </div>
        </div>
        <div class="mc-advantage">${escapeHtml(advantageParts.join(" · "))}</div>
        <div class="mc-chains-title">使用的链路</div>
        ${chainsHtml ? `<ul class="mc-chains">${chainsHtml}</ul>` : '<div class="mc-chain-empty">暂无成功链路</div>'}
        ${hiddenChains > 0 ? `<div class="mc-chain-more">另有 ${hiddenChains} 个链路尚无成功样本</div>` : ""}
        <div class="mc-foot">成功 ${method.successRuns} / ${method.totalRuns} 次运行 · 覆盖 ${method.siteCount} 站</div>
      </a>`;
    })
    .join("");

  return `<section class="method-overview" aria-label="方案速度与 Token 对比">
    <div class="method-overview-head">
      <h2>各方案速度与 Token 对比</h2>
      <span>按全部运行的方法类型汇总（不受筛选影响）；点击卡片可按该方案筛选站点矩阵</span>
    </div>
    ${champion}
    <div class="method-grid">${cards}</div>
  </section>`;
}

/** 渲染耗时 / Token 指标列：未选方案时逐方法（平台）列出耗时，选中方案时只显示该方案的耗时。
 * 参数：row 所属行；filters 当前筛选（methodType 决定只看单一方案）；kind 指标类型（duration 耗时 / token 每成功 Token）。
 * 返回列内 HTML；不修改 row。 */
function renderMethodMetrics(row: MatrixRow, filters: MatrixFilters, kind: "duration" | "token"): string {
  const stats = filters.methodType ? row.methodStats.filter((item) => item.methodType === filters.methodType) : row.methodStats;
  if (stats.length > 0) {
    const lines = stats
      .map(
        (item) =>
          `<div class="metric-line metric-line-${escapeHtml(item.methodType)}"><span class="metric-method">${escapeHtml(item.label)}</span><span class="metric-value">${escapeHtml(
            kind === "duration"
              ? item.p75Ms === null
                ? "样本不足"
                : formatMs(item.p75Ms)
              : item.tokenPerSuccess === null
                ? "无成功"
                : formatTokens(item.tokenPerSuccess),
          )}</span></div>`,
      )
      .join("");
    const sub = filters.methodType ? `仅所选方案 · 成功 ${stats[0]?.successRuns ?? 0} 次` : `按方案分列（${stats.length} 个）`;
    return `<div class="metric-lines">${lines}</div><div class="metric-sub">${escapeHtml(sub)}</div>`;
  }
  if (filters.methodType) {
    return `<div class="metric-main">${kind === "duration" ? "样本不足" : "无成功"}</div><div class="metric-sub">所选方案暂无成功样本</div>`;
  }
  const fallback = kind === "duration" ? (row.p75Ms === null ? "样本不足" : formatMs(row.p75Ms)) : formatTokens(row.tokenPerSuccess);
  const note = kind === "duration" ? "暂无成功耗时样本" : "运行级粗算";
  return `<div class="metric-main">${escapeHtml(fallback)}</div><div class="metric-sub">${escapeHtml(note)}</div>`;
}

/** 渲染站点矩阵表格行。 */
function renderRow(row: MatrixRow, filters: MatrixFilters, source: SourceKind): string {
  const siteHref = detailUrl(row.site, null, null, filters, source);
  const methodTag =
    row.methodType === "unknown"
      ? `<span class="tag tag-method">${escapeHtml(row.methodLabel)}</span>`
      : `<a class="tag tag-method" href="${escapeHtml(
          matrixUrl(
            filters.methodType === row.methodType ? { ...filters, methodType: undefined } : { ...filters, methodType: row.methodType },
            source,
          ),
        )}" title="按 ${escapeHtml(row.methodLabel)} 方案筛选站点">${escapeHtml(row.methodLabel)}</a>`;
  const issue = row.recentIssue
    ? `<span class="issue-text" title="${escapeHtml(row.recentIssue)}">${escapeHtml(truncate(row.recentIssue, 58))}</span>`
    : `<span class="muted">无失败记录</span>`;
  const furthest = row.furthestVerifiedStep
    ? `<span class="step-badge">${escapeHtml(row.furthestVerifiedLabel)}</span>`
    : `<span class="muted">未验证</span>`;
  return `
    <tr data-site="${escapeHtml(row.site)}">
      <td class="sticky-col site-cell">
        <a class="site-link" href="${escapeHtml(siteHref)}">${escapeHtml(row.siteName)}</a>
        <div class="site-domain">${escapeHtml(row.site)}</div>
        <div class="site-tags">
          <span class="tag">${escapeHtml(row.categoryLabel)}</span>
          <span class="tag">${escapeHtml(row.purposeLabel)}</span>
          ${methodTag}
        </div>
        <div class="site-env">${escapeHtml(row.deviceModel ?? "设备尚未采集")}</div>
      </td>
      <td class="page-col">${renderPageCell(row.pages.home, row, filters, source)}</td>
      <td class="page-col">${renderPageCell(row.pages.list, row, filters, source)}</td>
      <td class="page-col">${renderPageCell(row.pages.detail, row, filters, source)}</td>
      <td class="step-col">${furthest}</td>
      <td class="method-col" title="${escapeHtml(row.preferredMethodBasis)}">
        <span class="method-pill ${row.preferredMethod === "探索中" ? "muted-pill" : ""}">${escapeHtml(row.preferredMethod)}</span>
        ${row.preferredMethod !== "探索中" ? '<div class="metric-sub">耗时最短推荐</div>' : ""}
      </td>
      <td class="metric-col" title="${escapeHtml(row.validNote)}">
        <div class="metric-main">成功 ${row.successCount} / 有效 ${row.validCount === null ? "尚未采集" : row.validCount}</div>
        <div class="metric-sub">有效任务口径尚未采集</div>
      </td>
      <td class="metric-col" title="${escapeHtml(row.p75Basis)}">
        ${renderMethodMetrics(row, filters, "duration")}
      </td>
      <td class="metric-col" title="${escapeHtml(row.tokenBasis)}">
        ${renderMethodMetrics(row, filters, "token")}
      </td>
      <td class="issue-col">${issue}</td>
      <td class="time-col">${escapeHtml(row.lastVerifiedLabel ?? "—")}</td>
    </tr>
  `;
}

/** 渲染筛选区。 */
function renderFilters(data: MatrixResponse, filters: MatrixFilters): string {
  const sinceOptions: FilterOption[] = [
    { value: "24h", label: "最近 24 小时" },
    { value: "7d", label: "最近 7 天" },
    { value: "30d", label: "最近 30 天" },
  ];
  return `
    <section class="filter-bar" id="matrix-filters" aria-label="站点筛选">
      ${selectHtml("site", "站点", data.options.sites, filters.site)}
      ${selectHtml("category", "场景", data.options.categories, filters.category)}
      ${selectHtml("methodType", "方法类型", data.options.methods, filters.methodType)}
      ${selectHtml("pageStatus", "页面状态", data.options.pageStatuses, filters.pageStatus)}
      ${selectHtml("since", "时间", sinceOptions, filters.since)}
      ${selectHtml("device", "设备", data.options.devices, filters.device)}
      ${selectHtml("layout", "布局", data.options.layouts, filters.layout)}
      <a class="clear-link" href="${escapeHtml(matrixUrl({}, "sqlite"))}" data-clear-filters>清空筛选</a>
    </section>
  `;
}

/** 绑定筛选下拉框：更新 URL 后重新拉取只读矩阵。 */
function bindFilterEvents(root: HTMLElement, source: SourceKind): void {
  const form = root.querySelector<HTMLElement>("#matrix-filters");
  if (!form) return;
  const selects = Array.from(form.querySelectorAll<HTMLSelectElement>("select[data-filter]"));
  for (const select of selects) {
    select.addEventListener("change", () => {
      const next = new URLSearchParams(location.search);
      next.set("view", "matrix");
      next.set("source", source);
      for (const item of selects) {
        const filterName = item.dataset.filter ?? "";
        const paramKey = FILTER_PARAM[filterName];
        if (!paramKey) continue;
        if (item.value) next.set(paramKey, item.value);
        else next.delete(paramKey);
      }
      history.replaceState(null, "", `?${next.toString()}`);
      void renderMatrix(root, source, next);
    });
  }
}

/** 绑定“重试”按钮。 */
function bindRetry(root: HTMLElement, source: SourceKind, params: URLSearchParams): void {
  const button = root.querySelector<HTMLButtonElement>("#retry-btn");
  if (button) button.addEventListener("click", () => void renderMatrix(root, source, params));
}

/** 渲染站点矩阵主视图。 */
export async function renderMatrix(root: HTMLElement, source: SourceKind, params: URLSearchParams): Promise<void> {
  const filters = filtersFromParams(params);
  root.innerHTML = `${topbar(source, filters, "matrix")}${loadingHtml("正在读取站点矩阵与证据索引…")}`;
  let data: MatrixResponse;
  try {
    data = await fetchMatrix(filters, source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    root.innerHTML = `${topbar(source, filters, "matrix")}${errorHtml(message)}`;
    bindRetry(root, source, params);
    return;
  }

  const warnings = data.warnings ?? [];
  const warningHtml = warnings.length
    ? `<div class="notice notice-warn" role="status"><strong>数据源提示</strong><ul>${warnings.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div>`
    : "";
  const rowsHtml = data.rows.map((row) => renderRow(row, filters, source)).join("");
  const tableHtml =
    data.rows.length > 0
      ? `
        <div class="table-wrap" tabindex="0" aria-label="站点矩阵表格，可横向滚动">
          <table class="matrix-table">
            <thead>
              <tr>
                <th class="sticky-col">站点 / 场景</th>
                <th>主页</th>
                <th>列表页</th>
                <th>详情页</th>
                <th>最远已验证</th>
                <th>当前首选方法</th>
                <th>成功 / 有效</th>
                <th title="未选方案时按方案分列各平台耗时；选中方案时只显示该方案">耗时 P75</th>
                <th title="未选方案时按方案分列；选中方案时只显示该方案">每成功 Token</th>
                <th>最近问题</th>
                <th>最后验证时间</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `
      : `
        <div class="empty-state">
          <strong>没有符合筛选的站点</strong>
          <p>当前筛选条件下没有站点。可以放宽站点、场景、方法类型或时间条件。</p>
          <a class="btn" href="${escapeHtml(matrixUrl({}, source))}">清空筛选</a>
        </div>
      `;

  const legend = ["unexplored", "observed", "verified", "partial", "blocked", "needs_recheck", "not_applicable"]
    .map((status) => {
      const meta = statusMeta(status);
      return `<span class="legend-item ${meta.className}"><span aria-hidden="true">${meta.icon}</span>${escapeHtml(meta.label)}</span>`;
    })
    .join("");

  root.innerHTML = `
    ${topbar(source, filters, "matrix")}
    <main class="page">
      <section class="page-heading">
        <div>
          <h1>站点矩阵</h1>
          <p class="subtitle">先看各方案的速度与 Token 对比，再看每个站点主页、列表页、详情页各自能完成什么。点击方案卡按方案筛选；点击任意页面格进入站点详情；筛选条件会保留在地址栏。</p>
        </div>
        <div class="snapshot-meta">只读快照：${escapeHtml(new Date(data.generatedAt).toLocaleString("zh-CN", { hour12: false }))} · 共 ${data.total} 个站点</div>
      </section>
      ${renderOverviewTable()}
      ${renderMethodOverview(data.methods, filters, source)}
      ${warningHtml}
      ${renderFilters(data, filters)}
      <section class="legend-row" aria-label="状态图例">
        <span class="legend-title">页面状态</span>${legend}
      </section>
      ${tableHtml}
      <section class="notes-box">
        <strong>口径说明</strong>
        <ul>${data.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul>
      </section>
    </main>
  `;
  bindFilterEvents(root, source);
}
