import { escapeHtml as h } from "../ui.js";
import { date, type Context, type TestRun } from "./shell.js";
import type { ChainCatalogResponse } from "../api.js";


const RAW_PAGE_SIZE = 20;

function allTestRuns(c: Context): TestRun[] {
  return c.data.testRuns ?? [];
}

function siteLabel(c: Context, site: string): string {
  const name = c.data.rows.find((row) => row.site === site)?.siteName?.trim() ?? "";
  return name && name !== site ? `${name}（${site}）` : site;
}

function rawUrl(c: Context, changes: Record<string, string | undefined>): string {
  const next = new URLSearchParams(c.params);
  if (next.has("chain")) next.set("rawOpen","1");
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined || value === "") next.delete(key);
    else next.set(key, value);
  }
  return `?${next.toString()}`;
}

function siteFilterHtml(c: Context, all: TestRun[], current: string): string {
  const counts = new Map<string, number>();
  for (const run of all) counts.set(run.site, (counts.get(run.site) ?? 0) + 1);
  const options = [`<option value="" ${current === "" ? "selected" : ""}>全部站点（${all.length}）</option>`];
  const entries = Array.from(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [site, count] of entries) {
    options.push(`<option value="${h(site)}" ${current === site ? "selected" : ""}>${h(siteLabel(c, site))}（${count}）</option>`);
  }
  if (current !== "" && !counts.has(current)) {
    options.push(`<option value="${h(current)}" selected>${h(siteLabel(c, current))}（0）</option>`);
  }
  return `<label>原始运行站点 <select aria-label="原始运行站点筛选" data-raw-filter="site">${options.join("")}</select></label>`;
}

export function rawRunsHtml(c: Context, catalog: ChainCatalogResponse): string {
  const all = allTestRuns(c);
  const enabled = catalog.reviewIndex !== undefined;
  const native = new Set(catalog.nativeRuns);
  const bound = new Map(Object.entries(catalog.reviewIndex ?? {}));
  const state = enabled ? c.params.get("reviewStatus") : null;
  const rawSite = (c.params.get("rawSite") ?? "").trim();
  const scoped = rawSite === "" ? all : all.filter((run) => run.site === rawSite);
  const confirmed = scoped.filter(r=>bound.has(r.chainId)||native.has(r.chainId)).length;
  const filtered = scoped.filter(r=>!state || (state==="bound") === (bound.has(r.chainId)||native.has(r.chainId)));
  const expanded = c.params.get("rawAll") === "1";
  const pages = Math.max(1, Math.ceil(filtered.length / RAW_PAGE_SIZE));
  const rawPage = Number.parseInt(c.params.get("rawPage") ?? "", 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.min(rawPage, pages) : 1;
  const visible = expanded || filtered.length <= RAW_PAGE_SIZE
    ? filtered
    : filtered.slice((page - 1) * RAW_PAGE_SIZE, page * RAW_PAGE_SIZE);

  const rows = visible.map((run) => {
    const logHref = c.link("logs", { site: run.site, run: run.chainId });
    const code = bound.get(run.chainId);
    const review = c.link("logs",{logTab:"chains",site:run.site, review:run.chainId, rawSite, reviewStatus:state??undefined,
      rawPage:c.params.get("rawPage")??undefined,rawAll:c.params.get("rawAll")??undefined});
    const control = native.has(run.chainId) ? "已有正式归属" :
      `${code?`<a href="${c.link("logs",{logTab:"chains",chain:code})}">${h(code)}</a><br>`:""}<a data-review-run="${h(run.chainId)}" href="${review}">${code?"复核归属":"核对归属"} →</a>`;
    return `<tr data-raw-run="${h(run.chainId)}" data-site="${h(run.site)}">
      <td>#${h(run.chainId)}${run.task ? `<br><small>${h(run.task)}</small>` : ""}</td>
      <td>${h(siteLabel(c, run.site))}</td>
      <td>${h(date(run.startedAt ?? run.createdAt))}${run.startedAt ? "" : "（记录）"}</td>
      <td>${h(run.method || "未采集")}</td>
      <td>${h(run.statusLabel || run.status)}</td>
      ${enabled?`<td>${control}</td>`:""}
      <td><a class="chain-raw-link" data-log-site="${h(run.site)}" href="${logHref}">查看原始运行 #${h(run.chainId)} ↗</a></td>
    </tr>`;
  }).join("");
  const table = filtered.length === 0
    ? `<p class="quiet" data-raw-empty="true">${all.length === 0 ? "当前数据源没有可查看的原始运行。" : "没有符合当前筛选条件的运行，可切换站点或归属状态。"}</p>`
    : `<div class="sd-scroll"><table><thead><tr><th>运行</th><th>站点</th><th>时间</th><th>方法</th><th>结果</th>${enabled?"<th>链路归属</th>":""}<th>证据入口</th></tr></thead><tbody>${rows}</tbody></table></div>`;

  const summary = filtered.length === all.length
    ? `共 ${all.length} 次`
    : `${filtered.length} / ${all.length} 次`;
  const scopeLine = rawSite === ""
    ? `全库 ${all.length} 次，未纳入链路统计；站点列与筛选独立于工作区 site 参数。`
    : `当前站点筛选 ${h(siteLabel(c, rawSite))}：${filtered.length} 条 / 全库 ${all.length} 次；未纳入链路统计。`;
  const pager = filtered.length > RAW_PAGE_SIZE
    ? (expanded
      ? `<a data-raw-collapse="1" href="${h(rawUrl(c, { rawAll: undefined, rawPage: String(page) }))}">分页查看（每页 ${RAW_PAGE_SIZE} 条）</a>`
      : `<span>第 ${page} / ${pages} 页</span>
        ${page > 1 ? `<a data-raw-page="${page - 1}" href="${h(rawUrl(c, { rawAll: undefined, rawPage: String(page - 1) }))}">上一页</a>` : ""}
        ${Array.from({ length: pages }, (_, index) => index + 1).map((number) =>
          `<a data-raw-page="${number}" ${number === page ? 'aria-current="page"' : ""} href="${h(rawUrl(c, { rawAll: undefined, rawPage: String(number) }))}">${number}</a>`).join(" ")}
        ${page < pages ? `<a data-raw-page="${page + 1}" href="${h(rawUrl(c, { rawAll: undefined, rawPage: String(page + 1) }))}">下一页</a>` : ""}
        <a data-raw-expand="all" href="${h(rawUrl(c, { rawAll: "1", rawPage: undefined }))}">展开全部（${filtered.length} 条）</a>`)
    : "";

  const count = `待核对 ${scoped.length-confirmed} · 已归属 ${confirmed}`;
  return `<details class="chain-raw" ${enabled&&c.params.get("chain")&&!c.params.has("rawOpen")?"":"open"}><summary>原始运行（${summary}${enabled?"":"，未纳入链路统计"}）</summary>
    <div class="sd-flex chain-raw-controls">${siteFilterHtml(c, all, rawSite)}
      ${enabled?`<label>归属状态 <select data-raw-status><option value="">全部状态</option><option value="pending" ${state==="pending"?"selected":""}>待核对</option><option value="bound" ${state==="bound"?"selected":""}>已归属</option></select></label>`:""}
      <small class="push" data-raw-summary="${filtered.length}" data-raw-total="${all.length}">${enabled?count:scopeLine}</small></div>
    ${table}
    ${pager ? `<div class="sd-flex chain-raw-pages">${pager}</div>` : ""}
  </details>`;
}

export function bindRawRuns(root: ParentNode, c: Context): void {
  const status = root.querySelector<HTMLSelectElement>("[data-raw-status]");
  status?.addEventListener("change",()=>c.go({reviewStatus:status.value||undefined,rawPage:undefined,rawAll:undefined,rawOpen:1}));
  const select = root.querySelector<HTMLSelectElement>('[data-raw-filter="site"]');
  select?.addEventListener("change", () => {
    const value = select.value.trim();
    c.go({ rawSite: value || undefined, rawPage: undefined, rawAll: undefined, rawOpen:1 });
  });
}
