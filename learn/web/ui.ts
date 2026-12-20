import type { MatrixFilters, SourceKind } from "./api.js";

export const FILTER_KEYS = ["fSite", "fCategory", "fMethod", "fStatus", "fSince", "fDevice", "fLayout"] as const;

/** HTML 转义，所有来自数据库/文件的文本在拼入模板前都必须经过这里。 */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** 把查询参数对象拼成相对 URL。 */
export function buildUrl(params: Record<string, string | number | null | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === "") continue;
    query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : "?";
}

/** 从 URL 查询参数读取矩阵筛选条件（f* 前缀）。 */
export function filtersFromParams(params: URLSearchParams): MatrixFilters {
  return {
    site: params.get("fSite") ?? undefined,
    category: params.get("fCategory") ?? undefined,
    methodType: params.get("fMethod") ?? undefined,
    pageStatus: params.get("fStatus") ?? undefined,
    since: params.get("fSince") ?? undefined,
    device: params.get("fDevice") ?? undefined,
    layout: params.get("fLayout") ?? undefined,
  };
}

/** 把矩阵筛选条件写回 URL 参数（f* 前缀）。 */
export function applyFiltersToParams(params: URLSearchParams, filters: MatrixFilters): void {
  const mapping: Array<[string, string | undefined]> = [
    ["fSite", filters.site],
    ["fCategory", filters.category],
    ["fMethod", filters.methodType],
    ["fStatus", filters.pageStatus],
    ["fSince", filters.since],
    ["fDevice", filters.device],
    ["fLayout", filters.layout],
  ];
  for (const [key, value] of mapping) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
}

/** 构造矩阵 URL，保留筛选与数据源。 */
export function matrixUrl(filters: MatrixFilters, source: SourceKind): string {
  const params = new URLSearchParams();
  params.set("view", "matrix");
  params.set("source", source);
  applyFiltersToParams(params, filters);
  return `?${params.toString()}`;
}

/** 构造详情 URL，保留矩阵筛选与数据源；stepLog 是精确步骤主键，seq 仅作展示/旧链接兼容。 */
export function detailUrl(
  site: string,
  chainId: string | null,
  step: string | null,
  filters: MatrixFilters,
  source: SourceKind,
  seq: number | null = null,
  stepLog: string | null = null,
): string {
  const params = new URLSearchParams();
  params.set("view", "detail");
  params.set("source", source);
  params.set("site", site);
  if (chainId !== null) params.set("run", chainId);
  if (step) params.set("step", step);
  if (stepLog !== null && stepLog !== "") params.set("stepLog", stepLog);
  if (seq !== null) params.set("seq", String(seq));
  applyFiltersToParams(params, filters);
  return `?${params.toString()}`;
}

/** 页面主格对应的定位步骤。 */
export function pageStep(page: "home" | "list" | "detail"): string {
  if (page === "home") return "S1";
  if (page === "list") return "S7";
  return "S10";
}

/** 页面状态图标与样式类；始终文字 + 图标双编码。 */
export function statusMeta(status: string): { icon: string; label: string; className: string } {
  switch (status) {
    case "verified":
      return { icon: "✓", label: "已验证", className: "status-verified" };
    case "observed":
      return { icon: "◐", label: "已观察", className: "status-observed" };
    case "partial":
      return { icon: "◑", label: "部分可用", className: "status-partial" };
    case "blocked":
      return { icon: "!", label: "受阻", className: "status-blocked" };
    case "needs_recheck":
      return { icon: "↻", label: "待复验", className: "status-needs-recheck" };
    case "not_applicable":
      return { icon: "–", label: "不适用", className: "status-not-applicable" };
    default:
      return { icon: "○", label: "未探索", className: "status-unexplored" };
  }
}

/** 单次尝试状态图标与样式类。 */
export function attemptMeta(status: string): { icon: string; label: string; className: string } {
  switch (status) {
    case "passed":
      return { icon: "✓", label: "通过", className: "attempt-passed" };
    case "failed":
      return { icon: "×", label: "失败", className: "attempt-failed" };
    case "blocked":
      return { icon: "!", label: "受阻", className: "attempt-blocked" };
    default:
      return { icon: "…", label: "待验证", className: "attempt-pending" };
  }
}

/** 步骤分组状态样式类。 */
export function groupClass(status: string): string {
  if (status === "passed") return "group-passed";
  if (status === "failed") return "group-failed";
  if (status === "blocked") return "group-blocked";
  if (status === "pending") return "group-pending";
  if (status === "not_applicable") return "group-na";
  return "group-not-executed";
}

/** 数据源中文标签。 */
export function sourceLabel(source: SourceKind): string {
  return source === "demo" ? "隔离演示数据" : "真实只读数据";
}

/** 顶部栏：标题、数据源切换、只读说明；保留矩阵筛选。 */
export function topbar(source: SourceKind, filters: MatrixFilters, active: "matrix" | "detail"): string {
  const sqliteHref = matrixUrl(filters, "sqlite");
  const demoHref = matrixUrl(filters, "demo");
  return `
    <header class="topbar">
      <div class="brand">
        <a class="brand-link" href="${escapeHtml(sqliteHref)}">
          <span class="brand-mark" aria-hidden="true">◈</span>
          <span>
            <strong>站点学习后台</strong>
            <small>只读回放 · 不写库 · 不向设备发送动作</small>
          </span>
        </a>
      </div>
      <nav class="source-switch" aria-label="数据源切换">
        <a class="source-link ${source === "sqlite" ? "active" : ""}" href="${escapeHtml(sqliteHref)}">真实数据</a>
        <a class="source-link ${source === "demo" ? "active" : ""}" href="${escapeHtml(demoHref)}">演示数据</a>
      </nav>
    </header>
    ${
      source === "demo"
        ? `<div class="demo-banner" role="status"><strong>演示数据</strong>：以下内容为独立内存样例，不是真实云端学习结果，也不会写入旧库。</div>`
        : ""
    }
    <div class="readonly-strip"><span class="readonly-dot" aria-hidden="true"></span>当前页面：${active === "matrix" ? "站点矩阵" : "站点详情与动作回放"} · 数据源：${sourceLabel(source)}</div>
  `;
}

/** 格式化毫秒耗时。 */
export function formatMs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "样本不足";
  if (value >= 60000) return `${(value / 60000).toFixed(2)} 分钟`;
  if (value >= 1000) return `${(value / 1000).toFixed(2)} 秒`;
  return `${Math.round(value)} ms`;
}

/** 格式化 Token 数。 */
export function formatTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "无成功";
  return `${Math.round(value).toLocaleString("zh-CN")} Token`;
}

/** 截断长文本用于表格；完整内容放 title。 */
export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

/** 加载中占位。 */
export function loadingHtml(text: string): string {
  return `<div class="state-box" role="status"><span class="spinner" aria-hidden="true"></span>${escapeHtml(text)}</div>`;
}

/** 错误占位，带重试链接。 */
export function errorHtml(message: string): string {
  return `
    <div class="state-box error-box" role="alert">
      <strong>加载失败</strong>
      <p>${escapeHtml(message)}</p>
      <button class="btn" type="button" id="retry-btn">重试</button>
    </div>
  `;
}

/** 取 #app 根节点；缺失时抛出明确错误。 */
export function appRoot(): HTMLElement {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) throw new Error("页面缺少 #app 根节点");
  return root;
}
