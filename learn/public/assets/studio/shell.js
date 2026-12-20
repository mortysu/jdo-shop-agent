import { fetchMatrix, fetchRun } from "../api.js";
import { buildUrl, detailUrl, escapeHtml as h, loadingHtml } from "../ui.js";
import { readLibrary, storageKey } from "./dictionary.js";
import { editEntry } from "./editor.js";
import { sites } from "./sites.js";
import { chains } from "./chains.js";
import { chainPage } from "./chain-page.js";
import { assets } from "./assets.js";
import { evidence } from "./evidence.js";
const menu = { sites: "站点", chains: "链路", actions: "动作", steps: "步骤", issues: "问题库", pictures: "图片库", logs: "运行日志" };
const titles = { ...menu, draft: "链路草稿", learn: "新站学习", dictionary: "方法与标签字典" };
const aliases = {
    "www.nitori-net.jp": "Nitori", "www.amazon.co.jp": "Amazon 日本", "www.starbucks.co.jp": "星巴克日本官网",
    "product.starbucks.co.jp": "星巴克商品目录", "tabelog.com": "Tabelog", "input-primitive.local": "本地输入测试",
};
/** 只替换缺少友好名称的域名，保留站点 ID 作为路由和字典键。 */
export function siteTitle(site) {
    return aliases[site.site] ?? site.siteName;
}
/** 生成站点的本地文字标记，无外部图标请求。 */
export function mark(site) {
    const name = site.site.replace(/^(www|shopping|beauty)\./, "");
    return `<b class="sd-mark" data-brand="${h(name.split(".")[0])}">${h(name[0]?.toUpperCase())}</b>`;
}
/** 用统一的表格语义显示可横向滚动的数据；调用方传入已转义的行。 */
export function table(columns, rows) {
    const heads = columns.split("|");
    return `<div class="sd-scroll"><table><thead><tr>${heads.map(x => `<th>${h(x)}</th>`).join("")}</tr></thead>
    <tbody>${rows || `<tr><td colspan="${heads.length}" class="quiet">暂无匹配记录</td></tr>`}</tbody></table></div>`;
}
/** 将已采集的毫秒数按线性插值计算第 75 百分位。空样本返回空值，不默认耗时为零。 */
export function p75Ms(values) {
    const sorted = values.filter((n) => n !== null && Number.isFinite(n)).sort((a, b) => a - b);
    if (!sorted.length)
        return null;
    const x = (sorted.length - 1) * 0.75;
    const lo = Math.floor(x);
    return sorted[lo] + (sorted[Math.ceil(x)] - sorted[lo]) * (x - lo);
}
/** 生成带可访问名称的选项，选中后同步指定查询参数。 */
export function select(key, label, choices, current = "") {
    return `<select aria-label="${h(label)}" data-query="${h(key)}">${choices.map(([id, name]) => `<option value="${h(id)}" ${id === current ? "selected" : ""}>${h(name)}</option>`).join("")}</select>`;
}
/** 统一展示北京时间，起止时间缺失时保留空值供调用方标明来源。 */
export function date(value) {
    return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" }) : "未采集";
}
/** 站点切换会一起切换动作、步骤、字典与草稿，分类可先限制候选站点。 */
export function scope(c) {
    const group = c.site.categoryGroup;
    const category = [["shopping", "购物"], ["reservation", "预约"], ["other", "其他"]]
        .filter(([k]) => c.data.rows.some(r => r.categoryGroup === k));
    return `<div class="sd-scope">${select("category", "功能分类", category, group)}
    ${select("site", "选择站点", c.data.rows.filter(r => r.categoryGroup === group).map(r => [r.site, siteTitle(r)]), c.site.site)}</div>`;
}
/** 将菜单指向同一站点，避免把上一个页面的筛选条件带到另一层对象。 */
function header(c) {
    const active = c.page === "draft" ? "chains" : c.page === "learn" ? "sites" : c.page;
    const demo = c.data.demo;
    return `<header class="sd-bar"><a class="sd-logo" href="${c.link("sites")}"><svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
    <path fill="#007964" d="M18 1h9v15L16 27H1v-9h17Z"/><path fill="#005d4a" d="M18 18l9-2-11 11Z"/></svg>JDO Learn</a>
    <nav>${Object.entries(menu).map(([id, title]) => `<a href="${c.link(id)}" ${active === id ? 'aria-current="page"' : ""}>${title}</a>`).join("")}</nav>
    <a class="sd-dict" href="${c.link("dictionary")}" ${active === "dictionary" ? 'aria-current="page"' : ""}>方法与标签字典</a>
    <details class="sd-source"><summary>${demo ? "演示数据" : "本地数据"} ⌄</summary><div>
      <a href="?view=studio&amp;source=${demo ? "sqlite" : "demo"}">切换到${demo ? "真实" : "演示"}数据</a>
      <a href="?view=matrix&amp;source=${c.data.source}">原版矩阵与手册</a>
      <button data-reload>刷新数据</button></div></details></header>`;
}
/** 装载共享样式，地址跟随编译模块，兼容静态快照的子路径。 */
export function loadStyles() {
    if (document.getElementById("studio-styles"))
        return;
    const sheet = document.createElement("link");
    sheet.id = "studio-styles";
    sheet.rel = "stylesheet";
    sheet.href = new URL("./styles.css", import.meta.url).href;
    document.head.append(sheet);
}
/** 初始化一个独立工作区。页内切换复用只读矩阵，详情按需取，浏览器回退时重新读取来源。 */
export async function renderStudio(root, source) {
    loadStyles();
    root.innerHTML = loadingHtml("正在读取站点和运行证据…");
    const pending = root.firstElementChild;
    const data = await fetchMatrix({}, source);
    if (!pending?.isConnected)
        return;
    if (!data.rows.length) {
        root.textContent = "暂无站点数据";
        return;
    }
    const cache = new Map();
    /** 只在本次页面生命周期内复用单次运行。失败时释放缓存，下次可重试。 */
    const detail = (id) => {
        const cached = cache.get(id);
        if (cached)
            return cached;
        const task = fetchRun(id, source).then(r => r.run).catch((error) => { cache.delete(id); throw error; });
        cache.set(id, task);
        return task;
    };
    /** 每次切换使用新的容器，使旧请求只能写回已移除的节点；状态只通过地址栏和本机存储传递。 */
    function draw() {
        let params = new URLSearchParams(location.search);
        // 旧书签仅在有明确目录、归属或跨站切分参数时迁移。动作树与单次复盘使用各自原地址。
        const catalogKeys = ["chain", "chainSite", "chainFunc", "review", "rawSite", "rawPage", "rawAll", "rawOpen", "reviewStatus"];
        if (params.get("page") === "chains" && catalogKeys.some(key => params.has(key))) {
            params.set("page", "logs");
            params.set("logTab", "chains");
            history.replaceState(null, "", "?" + params.toString() + location.hash);
        }
        const pageKey = params.get("page") ?? "sites";
        const page = Object.hasOwn(titles, pageKey) ? pageKey : "sites";
        let site = data.rows.find(r => r.site === params.get("site")) ?? data.rows.find(r => r.site === "www.rakuten.co.jp") ?? data.rows[0];
        // 旧错站日志/图库/问题树/旧版链路深链：先按显式 run（精确字符串 chainId）确认真实所属站点，
        // 再用 replaceState 修正上下文并保留 run/stepLog/seq 等全部参数；链路优先页（带 chain）的 site 只作旧工作区上下文，不在此改写。
        const requestedRun = (params.get("run") ?? "").trim();
        const byChain = page === "logs" && params.get("logTab") === "chains";
        const siteScoped = (page === "logs" && !byChain) || page === "pictures" || page === "issues" || page === "chains";
        if (requestedRun !== "" && siteScoped) {
            const targetRun = (data.testRuns ?? []).find(run => run.chainId === requestedRun);
            const targetRow = targetRun ? data.rows.find(row => row.site === targetRun.site) : undefined;
            if (targetRun && targetRow && targetRow.site !== site.site) {
                site = targetRow;
                const fixed = new URLSearchParams(params);
                fixed.set("site", targetRow.site);
                history.replaceState(null, "", `?${fixed.toString()}`);
                params = fixed;
            }
        }
        const key = storageKey(source, site.site);
        const host = document.createElement("div");
        host.className = "studio";
        root.replaceChildren(host);
        let snapshot;
        let lib;
        try {
            snapshot = localStorage.getItem(key);
            lib = readLibrary(key, site.categoryGroup === "reservation");
        }
        catch (e) {
            host.innerHTML = `<p>无法读取本站配置，已保留原数据。${h(String(e))}</p><a href="?view=matrix&source=${source}">查看原版矩阵</a>`;
            return;
        }
        /** 在工作区内切换页面；局部筛选替换历史，避免每个条件都产生新历史记录。 */
        function visit(url, replace = false) {
            if (replace)
                history.replaceState(null, "", url);
            else
                history.pushState(null, "", url);
            draw();
            if (!replace)
                window.scrollTo(0, 0);
        }
        const c = {
            root: host, page, params, data, site, detail, lib, runs: (data.testRuns ?? []).filter(r => r.site === site.site),
            link: (next, q = {}) => h(buildUrl({ view: "studio", source, page: next, site: site.site, ...q })),
            replay: (id, step = null, seq = null, stepLog = null) => h(detailUrl(site.site, id, step, {}, source, seq, stepLog)),
            go: (q, replace = true) => visit(buildUrl({ view: "studio", source, site: site.site, ...Object.fromEntries(params), ...q }), replace),
            save: (value) => {
                if (localStorage.getItem(key) !== snapshot)
                    throw new Error("其他标签页已更新此站点，请刷新后重试。");
                const next = JSON.stringify(value);
                localStorage.setItem(key, next);
                snapshot = next;
            }
        };
        document.title = titles[page] + " · JDO Learn";
        host.innerHTML = header(c) + '<main></main>';
        const main = host.querySelector("main");
        host.addEventListener("click", event => {
            if (!(event.target instanceof Element))
                return;
            const a = event.target.closest('a[href^="?view=studio"]');
            if (a && !(event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) && !a.target) {
                if (new URL(a.href).searchParams.get("source") !== source)
                    return;
                event.preventDefault();
                visit(a.href);
                return;
            }
            const button = event.target.closest("[data-edit]");
            if (button)
                editEntry(c, button.dataset.edit);
            if (event.target.closest("[data-reload]"))
                location.reload();
        });
        host.addEventListener("change", event => {
            const input = event.target;
            if (!(input instanceof HTMLSelectElement) || !input.dataset.query)
                return;
            const name = input.dataset.query;
            // 切换对照运行时清除旧尝试，逐次记录跟随运行，跨运行统计保留原有时间范围。
            if (page === "chains" && name === "run") {
                return c.go({ run: input.value, seq: undefined, stepLog: undefined, pane: undefined, sample: input.value,
                    tab: params.get("tab") === "attempt" ? "tests" : params.get("tab") ?? undefined }, false);
            }
            if (page === "chains" && name === "sample") {
                return c.go({ sample: input.value, run: input.value || params.get("run") || undefined });
            }
            if (name === "site" || name === "category") {
                const domain = name === "site" ? input.value : data.rows.find(r => r.categoryGroup === input.value)?.site;
                // 切站只保留业务对象与页签，清除方法 ID、标签等仅在原站有效的筛选。
                const keep = ["actions", "steps", "dictionary", "chains"].includes(page)
                    ? { kind: params.get("kind"), id: params.get("id"), tab: params.get("tab") === "attempt" ? "tests" : params.get("tab") } : {};
                return visit(buildUrl({ view: "studio", source, page, site: domain, ...keep }));
            }
            c.go({ [name]: input.value, ...(name === "run" ? { seq: undefined, stepLog: undefined, imageKind: undefined } : {}) });
        });
        if (page === "sites" || page === "learn")
            sites(main, c);
        else if (page === "chains" || page === "draft")
            chains(main, c);
        else if (["dictionary", "actions", "steps"].includes(page))
            assets(main, c);
        else if (page === "logs") {
            main.className = "sd-sites log-space";
            main.innerHTML = `<div class="sd-flex log-heading"><h1>运行日志</h1>
        <nav class="sd-tabs log-switch" aria-label="运行日志视图">
          <a ${byChain ? "" : 'aria-current="page" class="on"'} href="${c.link("logs")}">本站时间线</a>
          <a ${byChain ? 'aria-current="page" class="on"' : ""} href="${c.link("logs", { logTab: "chains" })}">全站归属与统计</a>
        </nav>
        <a class="push" href="${c.link("chains")}">查看本站链路 ↗</a></div><section id="log-content"></section>`;
            const panel = main.querySelector("#log-content");
            if (byChain)
                chainPage(panel, c);
            else
                evidence(panel, c);
        }
        else
            evidence(main, c);
    }
    draw();
}
