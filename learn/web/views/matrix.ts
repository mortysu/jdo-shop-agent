import {
  fetchMatrix,
  type FilterOption,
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
  pageStep,
  statusMeta,
  topbar,
  truncate,
} from "../ui.js";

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

/** 渲染一个页面格；状态用文字 + 图标 + 颜色三重表达，点击进入对应站点/页面/步骤。 */
function renderPageCell(cell: PageCell, row: MatrixRow, filters: MatrixFilters, source: SourceKind): string {
  const meta = statusMeta(cell.status);
  const href = detailUrl(row.site, cell.observedChainId, pageStep(cell.page), filters, source);
  return `
    <a class="page-cell ${meta.className}" href="${escapeHtml(href)}" data-page="${escapeHtml(cell.page)}" data-status="${escapeHtml(cell.status)}" title="${escapeHtml(cell.note)}">
      <span class="cell-top">
        <span class="status-icon" aria-hidden="true">${meta.icon}</span>
        <span class="status-text">${escapeHtml(meta.label)}</span>
      </span>
      <span class="cell-method">${escapeHtml(cell.methodLabel)}</span>
      <span class="cell-evidence">${escapeHtml(cell.latestEvidence)}</span>
      <span class="cell-counts">通过 ${cell.successCount} / 失败 ${cell.failureCount}</span>
    </a>
  `;
}

/** 渲染站点矩阵表格行。 */
function renderRow(row: MatrixRow, filters: MatrixFilters, source: SourceKind): string {
  const siteHref = detailUrl(row.site, null, null, filters, source);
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
          <span class="tag tag-method">${escapeHtml(row.methodLabel)}</span>
        </div>
        <div class="site-env">${escapeHtml(row.deviceModel ?? "设备尚未采集")}</div>
      </td>
      <td class="page-col">${renderPageCell(row.pages.home, row, filters, source)}</td>
      <td class="page-col">${renderPageCell(row.pages.list, row, filters, source)}</td>
      <td class="page-col">${renderPageCell(row.pages.detail, row, filters, source)}</td>
      <td class="step-col">${furthest}</td>
      <td class="method-col"><span class="method-pill ${row.preferredMethod === "探索中" ? "muted-pill" : ""}">${escapeHtml(row.preferredMethod)}</span></td>
      <td class="metric-col" title="${escapeHtml(row.validNote)}">
        <div class="metric-main">成功 ${row.successCount} / 有效 ${row.validCount === null ? "尚未采集" : row.validCount}</div>
        <div class="metric-sub">有效任务口径尚未采集</div>
      </td>
      <td class="metric-col" title="${escapeHtml(row.p75Basis)}">
        <div class="metric-main">${escapeHtml(row.p75Ms === null ? "样本不足" : formatMs(row.p75Ms))}</div>
        <div class="metric-sub">${escapeHtml(row.p75Basis)}</div>
      </td>
      <td class="metric-col" title="${escapeHtml(row.tokenBasis)}">
        <div class="metric-main">${escapeHtml(formatTokens(row.tokenPerSuccess))}</div>
        <div class="metric-sub">运行级粗算</div>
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
                <th>耗时 P75</th>
                <th>每成功 Token</th>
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
          <p class="subtitle">按站点与场景查看主页、列表页、详情页各自能完成什么。点击任意页面格进入站点详情；筛选条件会保留在地址栏。</p>
        </div>
        <div class="snapshot-meta">只读快照：${escapeHtml(new Date(data.generatedAt).toLocaleString("zh-CN", { hour12: false }))} · 共 ${data.total} 个站点</div>
      </section>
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
