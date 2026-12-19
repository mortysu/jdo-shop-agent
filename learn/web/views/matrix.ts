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
  detailUrl,
  errorHtml,
  escapeHtml,
  filtersFromParams,
  formatMs,
  formatTokens,
  loadingHtml,
  matrixUrl,
  statusMeta,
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


/** 图标路径只取本地常量，快照离线时也能辨认各个入口。 */
const glyphs = {
  grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  chart: "M4 20V9m8 11V4m8 16v-7",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2",
  retry: "M21 4v6h-6 M3 20v-6h6 M20.5 10a8.5 8.5 0 0 0-16-2 M3.5 14a8.5 8.5 0 0 0 16 2",
  more: "M4 7h6m4 0h6M4 17h11m4 0h1 M10 4v6m6 4v6",
  check: "M5 12l4 4L19 6",
  fold: "M6 9l6 6 6-6",
  go: "M5 12h14m-6-6 6 6-6 6",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20 M12 2q-9 10 0 20 9-10 0-20",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 11v5m0-9v.5",
  lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
};

/** 按语义名生成装饰图标，按钮名称由相邻文字或 aria-label 提供。 */
function icon(key: keyof typeof glyphs): string {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" class="glyph"><path d="${glyphs[key]}"/></svg>`;
}

/** 顶栏按数据源提供区段入口。切换数据源时清空原库特有的域名筛选，避免进入空列表。 */
function matrixHeader(source: SourceKind): string {
  const demo = source === "demo";
  return `<header class="learn-head"><div class="learn-width">
    <a class="learn-brand" href="${escapeHtml(matrixUrl({}, source))}">
      <svg width="34" height="36" viewBox="0 0 34 36" aria-hidden="true">
        <path fill="#b1b7ff" d="M17 16 34 25 17 35 0 25Z"/><path fill="#8186ff" d="M17 9 34 18 17 28 0 18Z"/>
        <path fill="#5046ed" d="M17 1 34 10 17 20 0 10Z"/><path fill="#fff" d="M17 7 23 10 17 14 11 10Z"/>
      </svg>JDO Learn</a>
    <nav class="learn-nav" aria-label="学习后台">
      <button data-jump="sites" aria-current="location">${icon("grid")}站点总览</button>
      <button data-jump="methods">${icon("chart")}方法对比</button>
      ${demo ? "" : `<button data-jump="handbook">${icon("book")}站点手册</button>`}
    </nav>
    <span class="read-mode">${icon("lock")}只读</span>
    <nav class="source-switch" aria-label="数据源切换">
      <a class="source-link ${demo ? "" : "active"}" href="?view=matrix&amp;source=sqlite">真实数据</a>
      <a class="source-link ${demo ? "active" : ""}" href="?view=matrix&amp;source=demo">演示数据</a>
    </nav>
  </div></header>`;
}

/** 从站点行提取易读的短名，配置没有名称时才按已知域名补充。定位始终使用原域名。 */
function displaySite(row: MatrixRow): string {
  const names: Record<string, string> = {
    "tabelog.com": "Tabelog", "www.starbucks.co.jp": "星巴克日本官网",
    "product.starbucks.co.jp": "星巴克商品目录", "www.nitori-net.jp": "Nitori",
    "www.amazon.co.jp": "Amazon 日本", "input-primitive.local": "本地输入测试",
  };
  return row.siteName === row.site ? names[row.site] ?? row.site : row.siteName;
}

/** 单元格与复验清单复用同一条服务端证据。定位不完整时返回空值，避免跳转到默认步骤。 */
function evidenceUrl(row: MatrixRow, cell: PageCell, filters: MatrixFilters, source: SourceKind): string | null {
  if (cell.observedChainId === null || cell.observedStep === null || cell.observedSeq === null) return null;
  return escapeHtml(detailUrl(row.site, cell.observedChainId, cell.observedStep, filters, source, cell.observedSeq));
}

/** 由本次筛选结果统计覆盖和验证进度。每一类页面排除不适用项，零分母不显示伪百分比。 */
function renderProgress(rows: MatrixRow[], filters: MatrixFilters, source: SourceKind): string {
  const visited = rows.filter((row) => row.lastRunAt !== null).length;
  const ratio = rows.length ? Math.round(100 * visited / rows.length) : 0;
  const bars = (["home", "list", "detail"] as const).map((page) => {
    const cells = rows.map((row) => row.pages[page]).filter((cell) => cell.status !== "not_applicable");
    const verified = cells.filter((cell) => cell.status === "verified").length;
    return `<div class="page-bar"><span>${escapeHtml(rows[0]?.pages[page].pageLabel)}</span>
      <progress aria-label="${escapeHtml(rows[0]?.pages[page].pageLabel)}已验证" max="${cells.length || 1}" value="${verified}"></progress>
      <span><b>${verified}</b> / ${cells.length}</span></div>`;
  });
  const pending = rows.flatMap((row) => Object.values(row.pages)
    .filter((cell) => cell.status === "needs_recheck" || cell.status === "blocked")
    .map((cell) => {
      const url = evidenceUrl(row, cell, filters, source);
      const text = `<b>${escapeHtml(displaySite(row))}</b><span>${escapeHtml(cell.pageLabel)} · ${escapeHtml(cell.statusLabel)}</span>`;
      return url ? `<a href="${url}">${text}${icon("go")}</a>` : `<div>${text}</div>`;
    }));
  return `<section class="learn-summary" aria-label="当前筛选概览">
    <article class="reach">
      <svg viewBox="0 0 235 176" class="art" aria-hidden="true">
        <defs>
          <linearGradient id="glass" x2=".85" y2=".9"><stop stop-color="#fff" stop-opacity=".78"/><stop offset="1" stop-color="#dedbff" stop-opacity=".16"/></linearGradient>
          <pattern id="points" width="15" height="15" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r=".85" fill="#fff" opacity=".34"/></pattern>
          <path id="layer" d="M55 60Q49 56 55 52L113 20Q120 16 127 20L185 51Q192 55 185 60L127 93Q120 97 113 93Z"/>
        </defs>
        <rect width="235" height="176" fill="url(#points)"/>
        <g fill="none" stroke="#e4e3ff" stroke-opacity=".42"><path d="m-3 116 70-40M128 42l96-55M123 154l61 32M170 104l70-40"/>
          <g fill="url(#glass)" stroke="#fff" stroke-opacity=".74" stroke-width="1.4">
            <use href="#layer" y="57" opacity=".52"/><use href="#layer" y="29" opacity=".78"/><use href="#layer"/>
          </g>
          <path d="M120 94v59M55 56v58M186 56v58" stroke-dasharray="3 4"/>
          <path d="M99 56l14 8 27-16" stroke="#fff" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>
        </g>
        <g fill="#fff"><circle cx="35" cy="94" r="3"/><circle cx="186" cy="9" r="3"/><circle cx="205" cy="84" r="3"/></g>
      </svg>
      <h2>${icon("globe")}已运行站点</h2>
      <div><strong>${visited}</strong> / ${rows.length}</div>
      <footer>覆盖率 ${ratio}%<i></i>${rows.length - visited} 个未运行</footer>
    </article>
    <article class="progress-box"><h2>${icon("chart")}页面验证进度<small>已验证 / 适用站点</small></h2>${bars.join("")}</article>
    <article class="pending"><h2>${icon("retry")}待处理页面<small>${pending.length}</small></h2>
      <div class="review-list">${pending.join("") || `<p>${icon("check")}暂无待复验或受阻页面</p>`}</div>
    </article>
  </section>`;
}

/** 用字段名、中文标签和选项生成筛选框 HTML。当前值不在选项里时保留显示。 */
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

/** 页面格展示该次证据的方法与运行，详细断言、次数和序号留在悬停说明和回放里。无证据格不可点。 */
function renderPageCell(cell: PageCell, row: MatrixRow, filters: MatrixFilters, source: SourceKind): string {
  const meta = statusMeta(cell.status);
  const url = evidenceUrl(row, cell, filters, source);
  // 站点已有运行也可能没有页面证据（例如只做了接口取数），此时展示该格的采集状态。
  const waiting = !url && cell.status === "unexplored" && row.lastRunAt !== null;
  const label = escapeHtml(waiting ? cell.methodLabel : meta.label);
  const title = escapeHtml(`${meta.label} · ${cell.latestEvidence} · ${cell.note} · 通过 ${cell.successCount} / 失败 ${cell.failureCount}`);
  const attrs = `class="page-cell ${meta.className}${url ? "" : " cell-inert"}" data-page="${escapeHtml(cell.page)}" data-status="${escapeHtml(cell.status)}" title="${title}"`;
  const statusIcon = cell.status === "verified" ? icon("check") : cell.status === "needs_recheck" ? icon("retry") : meta.icon;
  const heading = `<span class="cell-top"><i aria-hidden="true">${statusIcon}</i><span class="${waiting ? "cell-method" : "status-text"}">${label}</span></span>`;
  if (!url) return `<div ${attrs}>${heading}<span class="cell-evidence">${escapeHtml(cell.latestEvidence)}</span></div>`;
  return `<a ${attrs} href="${url}" aria-label="${escapeHtml(cell.pageLabel)}，${label}，${escapeHtml(cell.methodLabel)}，${title}">
    ${heading}<span class="cell-reference"><span class="cell-method">${escapeHtml(cell.methodLabel)}</span> · #${cell.observedChainId}</span>
    <span class="cell-evidence">${escapeHtml(cell.latestEvidence)}</span></a>`;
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
        <span class="mc-champion-tag">时间最快</span>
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
        advantageParts.push("通过界面识别控件并执行操作");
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
            <div class="mc-title-row"><span class="mc-title">${escapeHtml(method.title)}</span>${method.isFastest ? '<span class="mc-fast-badge">时间最快</span>' : ""}</div>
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
        <div class="mc-foot">成功 ${method.successRuns} / ${method.totalRuns} 次运行 · 尝试 ${method.attemptedSiteCount} 站 · 成功 ${method.siteCount} 站</div>
      </a>`;
    })
    .join("");

  return `<section class="method-overview" id="methods" tabindex="-1" aria-label="方案速度与 Token 对比">
    <div class="method-overview-head">
      <h2>方法对比</h2>
      <span>全站运行汇总 · 点击方法卡片筛选站点</span>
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

/** 用站点品牌的首字母和稳定配色作标记，未收录的站点自动取域名首字母。 */
function siteMark(site: string): string {
  const name = site.replace(/^(www|shopping|beauty|product|store\.dsc)\./, "");
  const palette = new Map([["yahoo", 0], ["rakuten", 1], ["starbucks", 2], ["yodobashi", 3], ["tabelog", 4], ["hotpepper", 1]]);
  const color = palette.get(name.split(".")[0] ?? "") ?? name.charCodeAt(0) % 6;
  return `<span class="site-mark tone-${color}" aria-hidden="true">${escapeHtml(name.slice(0, 1).toUpperCase())}</span>`;
}

/** 页面使用的方法、站点最近方法和评分首选各自展示。明细保留成功样本、时间与失败原文，不参与判定。 */
function renderRow(row: MatrixRow, filters: MatrixFilters, source: SourceKind, index: number): string {
  const href = escapeHtml(detailUrl(row.site, null, null, filters, source));
  const methodUrl = matrixUrl({ ...filters, methodType: filters.methodType === row.methodType ? undefined : row.methodType }, source);
  const method = row.attemptedMethods.includes(row.methodType)
    ? `<a class="tag-method tech-${escapeHtml(row.methodType)}" title="筛选尝试过此方法的站点" href="${escapeHtml(methodUrl)}">${escapeHtml(row.methodLabel)}</a>`
    : `<span class="dim" title="${escapeHtml(row.methodLabel)}">${row.lastRunAt === null ? "未运行" : "尚未采集"}</span>`;
  const issue = row.recentIssueChainId === null ? "" : escapeHtml(detailUrl(row.site, row.recentIssueChainId, null, filters, source));
  const name = escapeHtml(displaySite(row));
  const target = `site-info-${index}`;
  return `<tr data-site="${escapeHtml(row.site)}">
    <td class="site-cell"><a class="site-link" title="${escapeHtml(row.site)} · 打开站点回放" href="${href}">${siteMark(row.site)}
      <span><b>${name}</b><small>${escapeHtml(row.site)}</small></span></a></td>
    <td class="scene-col">${escapeHtml(row.categoryLabel)}</td>
    <td class="page-col">${renderPageCell(row.pages.home, row, filters, source)}</td>
    <td class="page-col">${renderPageCell(row.pages.list, row, filters, source)}</td>
    <td class="page-col">${renderPageCell(row.pages.detail, row, filters, source)}</td>
    <td class="recent-col" aria-label="最近方法 ${escapeHtml(row.methodLabel)}">${method}</td>
    <td class="chosen-col"><span class="method-pill" title="${escapeHtml(row.preferredMethodBasis)}">${escapeHtml(row.preferredMethod)}</span></td>
    <td class="step-col">${row.furthestVerifiedStep ? escapeHtml(row.furthestVerifiedLabel) : '<span class="dim">未验证</span>'}</td>
    <td class="expand-col"><button aria-expanded="false" aria-controls="${target}" aria-label="${name}运行明细">明细${icon("fold")}</button></td>
  </tr>
  <tr id="${target}" class="detail-line" hidden><td colspan="9">
    <div class="run-stats">
      <div title="${escapeHtml(row.historicalFastestBasis)}"><b>历史最快</b>${escapeHtml(row.historicalFastestMethod)}
        <small>首选 · ${escapeHtml(row.preferredMethod)}</small></div>
      <div title="${escapeHtml(row.validNote)}"><b>成功运行</b>${row.successCount} 次<small>有效任务 · ${row.validCount ?? "尚未采集"}</small></div>
      <div title="${escapeHtml(row.p75Basis)}"><b>耗时 P75</b>${renderMethodMetrics(row, filters, "duration")}</div>
      <div title="${escapeHtml(row.tokenBasis)}"><b>每成功 Token</b>${renderMethodMetrics(row, filters, "token")}</div>
      <div><b>验证时间与设备</b>${escapeHtml(row.lastVerifiedLabel ?? "暂无验证")}<small>${escapeHtml(row.deviceModel || "设备尚未采集")}</small></div>
    </div>
    <div class="run-issue"><b>最近问题</b><span>${escapeHtml(row.recentIssue || "无失败记录")}</span>
      ${issue ? `<a href="${issue}">查看 #${row.recentIssueChainId} ${icon("go")}</a>` : ""}</div>
  </td></tr>`;
}

/** 用响应选项和当前数据源构造筛选区，额外条件生效时默认展开，清空只影响当前数据源。 */
function renderFilters(data: MatrixResponse, filters: MatrixFilters, source: SourceKind): string {
  const since = [{ value: "24h", label: "最近 24 小时" }, { value: "7d", label: "最近 7 天" }, { value: "30d", label: "最近 30 天" }];
  const extra = Boolean(filters.category || filters.since || filters.device || filters.layout);
  const options = data.options;
  return `<div id="matrix-filters">
    <div class="matrix-tools"><h2>站点矩阵<small>${data.rows.length}</small><span>点击页面状态查看回放</span></h2>
      ${selectHtml("site", "站点", options.sites, filters.site, "全部站点")}
      ${selectHtml("methodType", "方法", options.methods, filters.methodType, "全部方法")}
      ${selectHtml("pageStatus", "状态", options.pageStatuses, filters.pageStatus, "页面状态")}
      <button aria-controls="more-filters" aria-expanded="${extra}">${icon("more")}筛选</button>
      ${Object.values(filters).some(Boolean) ? `<a href="${escapeHtml(matrixUrl({}, source))}" data-clear-filters>清空</a>` : ""}
    </div>
    <div id="more-filters" ${extra ? "" : "hidden"}>
      ${selectHtml("category", "场景", options.categories, filters.category)}
      ${selectHtml("since", "时间", since, filters.since)}
      ${selectHtml("device", "设备", options.devices, filters.device)}
      ${selectHtml("layout", "布局", options.layouts, filters.layout)}
    </div>
  </div>`;
}

/** 在当前视图绑定区段导航、筛选和站点明细。只切换可见性，不重复请求运行或图片。 */
function bindPanels(root: HTMLElement): void {
  root.querySelectorAll<HTMLButtonElement>("button[aria-controls]").forEach((button) => {
    button.addEventListener("click", () => {
      const panel = document.getElementById(button.getAttribute("aria-controls") ?? "");
      if (!panel) return;
      panel.hidden = !panel.hidden;
      button.setAttribute("aria-expanded", String(!panel.hidden));
    });
  });
  root.querySelectorAll<HTMLButtonElement>("[data-jump]").forEach((button) => {
    const panel = document.getElementById(button.dataset.jump ?? "");
    button.hidden = !panel;
    button.addEventListener("click", () => {
      root.querySelector(".learn-nav [aria-current]")?.removeAttribute("aria-current");
      if (button.closest(".learn-nav")) button.setAttribute("aria-current", "location");
      if (panel instanceof HTMLDetailsElement) panel.open = true;
      panel?.scrollIntoView({ block: "start" });
      panel?.focus({ preventScroll: true });
    });
  });
}

/** 为当前根节点绑定下拉框。保留数据源、更新 URL 并重新拉取只读矩阵，无返回值。 */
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

/** 按失败时的数据源和查询参数绑定重试按钮。根节点没有按钮时跳过，无返回值。 */
function bindRetry(root: HTMLElement, source: SourceKind, params: URLSearchParams): void {
  const button = root.querySelector<HTMLButtonElement>("#retry-btn");
  if (button) button.addEventListener("click", () => void renderMatrix(root, source, params));
}

/** 组装矩阵，空结果仍保留筛选器。所有列在窄屏重排到对应站点下，复用原始链接。 */
function renderTable(data: MatrixResponse, filters: MatrixFilters, source: SourceKind): string {
  const rows = data.rows.map((row, i) => renderRow(row, filters, source, i));
  if (!rows.length) return `<div class="empty-state"><strong>没有符合筛选的站点</strong>
    <p>请放宽当前筛选条件。</p><a class="btn" href="${escapeHtml(matrixUrl({}, source))}">清空筛选</a></div>`;
  return `<div class="table-wrap"><table class="matrix-table" aria-label="站点页面验证状态">
    <thead><tr><th>站点</th><th>场景</th><th>主页</th><th>列表页</th><th>详情页</th>
    <th>最近方法</th><th>首选方法</th><th>最远验证</th><th>操作</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table></div>`;
}

/** 首屏优先呈现本次筛选的证据。全站方法和手工资料独立呈现，切换数据源后不混用。 */
export async function renderMatrix(root: HTMLElement, source: SourceKind, params: URLSearchParams): Promise<void> {
  const filters = filtersFromParams(params);
  const header = matrixHeader(source);
  root.innerHTML = header + loadingHtml("正在读取站点与页面证据…");
  // 用户连续筛选或切换到详情时，只有仍持有当前加载节点的请求可以更新界面。
  const pending = root.lastElementChild;
  let data: MatrixResponse;
  try {
    data = await fetchMatrix(filters, source);
  } catch (error) {
    if (!pending?.isConnected) return;
    root.innerHTML = header + errorHtml(error instanceof Error ? error.message : String(error));
    bindPanels(root);
    bindRetry(root, source, params);
    return;
  }
  if (!pending?.isConnected) return;
  const stamp = new Date(data.generatedAt).toLocaleString("zh-CN", { hour12: false });
  const warnings = data.warnings?.map((message) => `<div class="notice notice-warn">${escapeHtml(message)}</div>`).join("");
  root.innerHTML = `${header}
    <main class="learn-width learn-main" id="sites" tabindex="-1">
      <section class="learn-title">
        <h1>${source === "demo" ? "演示数据概览" : "站点学习概览"}${Object.values(filters).some(Boolean) ? "<small>已筛选</small>" : ""}</h1>
        <span>${icon("clock")}数据快照 · ${escapeHtml(stamp)}</span>
        <button data-jump="definitions">${icon("info")}统计说明</button>
      </section>
      ${warnings ?? ""}
      ${data.rows.length ? renderProgress(data.rows, filters, source) : ""}
      <section class="matrix-panel">
        ${renderFilters(data, filters, source)}
        ${renderTable(data, filters, source)}
      </section>
      ${renderMethodOverview(data.methods, filters, source)}
      ${source === "sqlite" ? `<details id="handbook" open tabindex="-1"><summary>${icon("book")}站点手册<small>人工整理</small>${icon("fold")}</summary>${renderOverviewTable()}</details>` : ""}
      <details id="definitions" tabindex="-1"><summary>${icon("info")}统计说明${icon("fold")}</summary>
        <ul>${data.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul>
      </details>
    </main>`;
  bindPanels(root);
  bindFilterEvents(root, source);
}
