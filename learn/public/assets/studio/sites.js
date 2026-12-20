import { escapeHtml as h, formatMs } from "../ui.js";
import { renderOverviewTable } from "../views/overview-table.js";
import { date, mark, siteTitle, table } from "./shell.js";
import { taskCenter, taskOverview } from "./learning-task.js";
const pages = ["home", "list", "detail"];
const names = ["主页", "列表页", "详情页"];
/** 使用同一次判定的运行、步骤和序号。只有观察信息的格子不自动跳到默认步骤。 */
function proof(c, row, cell) {
    return cell.observedChainId && cell.observedSeq !== null && cell.observedStep
        ? c.link("pictures", { site: row.site, run: cell.observedChainId, stepLog: cell.observedStepLogId ?? undefined, seq: cell.observedSeq }) : "";
}
/** 返回一行站点概况。链路日志的次数只表示测试次数，不能替代可复用链路数。 */
function rowHtml(c, row, active) {
    const runs = c.data.testRuns?.filter(run => run.site === row.site) ?? [];
    const latest = runs[0];
    return `<tr class="${active ? "chosen" : ""}">
    <td><button class="sd-site" data-pick="${h(row.site)}">${mark(row)}<span><b>${h(siteTitle(row))}</b><small>${h(row.site)}</small></span></button></td>
    ${pages.map(key => {
        const p = row.pages[key], link = proof(c, row, p);
        const label = `<span class="sd-status ${h(p.status)}">${h(p.statusLabel)}</span>`;
        return `<td>${link ? `<a href="${link}" title="运行 #${p.observedChainId} · seq ${p.observedSeq}">${label}</a>` : label}</td>`;
    }).join("")}
    <td><a href="${c.link("logs", { site: row.site })}">${runs.length} 次</a></td>
    <td>${latest ? date(latest.startedAt ?? latest.createdAt).slice(5, 16) + (!latest.startedAt ? " 记录" : "") : "—"}</td>
    <td>${runs.length ? `<a href="${c.link("issues", { site: row.site })}">${runs.filter(r => r.status === "failed").length} 次</a>` : "—"}</td>
    <td><a href="${c.link(runs.length ? "chains" : "learn", { site: row.site, ...(!runs.length && c.data.taskCenter ? { mode: "new", target: row.site } : {}) })}">${runs.length ? "查看链路" : "制定计划"} ↗</a></td></tr>`;
}
/** 从当前数据源计算实测覆盖与各方案的成功成本，历史手册的数字不参与统计。 */
function results(c) {
    const { rows, methods, demo, testRuns = [] } = c.data;
    const tested = new Set(testRuns.map(run => run.site));
    const passed = testRuns.filter(run => run.status === "success").length;
    const failed = testRuns.filter(run => run.status === "failed").length;
    const pending = testRuns.length - passed - failed;
    const metrics = methods.map(m => {
        const query = new URLSearchParams({ view: "matrix", source: c.data.source, fMethod: m.methodType });
        return `<a class="sd-method" data-kind="${h(m.methodType)}" title="${h(m.basis)}" href="?${h(query.toString())}">
      <div><b>${h(m.title)}</b><span>${m.successRuns} / ${m.totalRuns} 次成功</span><span aria-hidden="true">↗</span></div>
      <div class="sd-method-stats">
        <span><small>成功站点 / 尝试</small><strong>${m.siteCount}<em> / ${m.attemptedSiteCount}</em></strong></span>
        <span><small>成功耗时 P75</small><strong>${m.p75Ms === null ? "—" : formatMs(m.p75Ms)}</strong></span>
        <span><small>每次成功 Token</small><strong>${m.tokenPerSuccess === null ? "—" : Math.round(m.tokenPerSuccess).toLocaleString("zh-CN")}</strong></span>
      </div>
      <progress aria-label="${h(m.label)} 成功运行占比" value="${m.successRuns}" max="${m.totalRuns || 1}"></progress>
    </a>`;
    }).join("");
    return `<header class="sd-results sd-top">
    <div><h1>${demo ? "演示数据概览" : "站点学习成果"}</h1>
      <div class="sd-coverage"><span>已实测 <b>${rows.filter(row => tested.has(row.site)).length} / ${rows.length}</b> 站</span>
        <span>运行 <b>${testRuns.length}</b> 次</span><span class="ok">成功 <b>${passed}</b></span>
        <span class="sd-failed">失败 <b>${failed}</b></span>${pending ? `<span>其他 <b>${pending}</b></span>` : ""}</div></div>
    <div class="sd-actions"><a href="#sd-matrix">站点实测 ↓</a>
      ${c.data.taskCenter ? `<a href="${c.link("learn")}">学习任务中心</a>` : ""}
      <a class="primary" href="${c.link("learn", c.data.taskCenter ? { mode: "new" } : {})}">＋ 新站学习</a></div>
    </header>
    ${c.data.warnings?.map(note => `<p class="warn">${h(note)}</p>`).join("") ?? ""}
    ${metrics ? `<section class="sd-methods" aria-label="各方案运行实测，按方案查看矩阵">${metrics}</section>` : ""}
    ${c.data.source === "sqlite" && !demo ? renderOverviewTable() : ""}`;
}
/** 只把手册中明确对应单一域名的站点接到图库。归并的环境探测行没有单一证据来源。 */
const handbookHosts = new Map([
    ["楽天市场", "www.rakuten.co.jp"], ["Yahoo 商城", "shopping.yahoo.co.jp"],
    ["Yodobashi", "www.yodobashi.com"], ["星巴克主站", "www.starbucks.co.jp"],
    ["星巴克商品目录", "product.starbucks.co.jp"], ["星巴克礼品卡", "store.dsc.starbucks.co.jp"],
    ["HotPepper Beauty", "beauty.hotpepper.jp"], ["食べログ Tabelog", "tabelog.com"],
    ["Amazon 日本", "www.amazon.co.jp"], ["ニトリ Nitori", "www.nitori-net.jp"],
]);
/** 在原表行下按需展开采集库中的证据。历史记录保留原文，当前截图不反向证明整理时的结论。 */
function bindHandbook(main, c) {
    const book = main.querySelector(".master-table-card");
    if (!book)
        return;
    // 只汇总手册里有明确数字的锚点。完整历史口径保留在表尾，避免和上方实时统计混读。
    const meta = book.querySelector(".mt-head>span");
    const anchors = Array.from(book.querySelectorAll(".mt-anchor"), node => Number(node.textContent)).filter(Number.isFinite);
    if (meta && anchors.length) {
        meta.title = meta.textContent ?? "";
        meta.textContent = anchors.length + " 个站点 · " + anchors.reduce((sum, n) => sum + n, 0) + " 个已记录锚点";
    }
    const labels = Array.from(book.querySelectorAll("thead th"), node => node.textContent ?? "");
    for (const row of book.querySelectorAll("tbody tr")) {
        Array.from(row.cells).forEach((cell, i) => cell.dataset.heading = labels[i]);
    }
    const hint = document.createElement("small");
    hint.textContent = "点击站名展开最新页面证据";
    book.querySelector(".mt-head")?.append(hint);
    for (const cell of book.querySelectorAll(".mt-site")) {
        const name = cell.firstChild?.textContent?.trim() ?? "";
        const host = handbookHosts.get(name);
        const row = c.data.rows.find(r => r.site === host);
        const line = cell.closest("tr");
        if (!line || !row || !cell.firstChild)
            continue;
        const trigger = document.createElement("button");
        trigger.dataset.proofSite = row.site;
        trigger.textContent = name;
        trigger.setAttribute("aria-expanded", "false");
        cell.firstChild.replaceWith(trigger);
        trigger.onclick = () => {
            const expanded = trigger.getAttribute("aria-expanded") === "true";
            book.querySelector(".sd-inline-shots")?.remove();
            book.querySelector("[aria-expanded=true]")?.setAttribute("aria-expanded", "false");
            if (expanded)
                return;
            trigger.setAttribute("aria-expanded", "true");
            const panel = document.createElement("tr");
            panel.className = "sd-inline-shots";
            const content = panel.insertCell();
            content.colSpan = line.cells.length;
            line.after(panel);
            showPreview(content, c, row);
            if (panel.getBoundingClientRect().bottom > window.innerHeight)
                line.scrollIntoView({ block: "start", inline: "nearest" });
        };
    }
}
/** 分页显示真实站点，在站点行、分类和当前证据之间保持同一选择。 */
export function sites(main, c) {
    if (c.page === "learn") {
        if (!c.data.taskCenter)
            return learning(main, c);
        void taskCenter(main, c);
        return;
    }
    const p = c.params, category = p.get("group") ?? c.site.categoryGroup;
    const entries = c.data.rows.filter(r => r.categoryGroup === category)
        .sort((a, b) => Number(b.site === "www.rakuten.co.jp") - Number(a.site === "www.rakuten.co.jp"));
    const categories = [["shopping", "购物"], ["reservation", "预约"], ["other", "其他"]].filter(([id]) => c.data.rows.some(s => s.categoryGroup === id));
    main.className = "sd-sites";
    main.innerHTML = `${results(c)}
    <div class="sd-flex sd-top sd-matrix-head" id="sd-matrix"><h2>站点实测</h2>
    <div class="sd-tabs">${categories.map(([id, title]) => `<a class="${category === id ? "on" : ""}" href="${c.link("sites", { group: id, site: c.data.rows.find(r => r.categoryGroup === id)?.site })}">${title}</a>`).join("")}</div>
    <input aria-label="搜索站点" type="search" placeholder="搜索站点或域名" value="${h(p.get("q"))}">
    <a href="?view=matrix&amp;source=${c.data.source}">完整矩阵 ↗</a></div>
    <section id="sd-tasks" hidden></section><section id="sd-rows"></section><section id="sd-preview"></section>`;
    bindHandbook(main, c);
    // 切页或切分类后定位到操作区，避免长表把刚选中的记录推到屏幕外。
    if (p.has("group"))
        requestAnimationFrame(() => main.querySelector("#sd-matrix")?.scrollIntoView({ block: "start" }));
    if (c.data.taskCenter)
        void taskOverview(main.querySelector("#sd-tasks"), c, searchText);
    /** 供异步加载的任务摘要读取当前搜索文本，避免与用户输入错位。 */
    function searchText() { return main.querySelector("input").value.trim().toLowerCase(); }
    const search = main.querySelector("input");
    const zone = main.querySelector("#sd-rows");
    const preview = main.querySelector("#sd-preview");
    const size = 5;
    /** 按当前筛选集计算页码，避免选中第二页的站点后重新搜索出现空页。 */
    function matches() {
        const term = search.value.trim().toLowerCase();
        return entries.filter(r => (r.site + siteTitle(r)).toLowerCase().includes(term));
    }
    let page = Math.max(0, Math.floor(matches().findIndex(r => r.site === c.site.site) / size));
    let chosen = c.site.site;
    /** 搜索只更新本地矩阵。选择与地址栏同步，切到其他栏目仍使用所选站点。 */
    function paint() {
        const rows = matches();
        const slice = rows.slice(page * size, page * size + size);
        const current = slice.find(s => s.site === chosen) ?? slice[0];
        zone.innerHTML = table("站点|主页|列表页|详情页|运行记录|最近测试|失败记录|操作", slice.map(r => rowHtml(c, r, r === current)).join("")) +
            `<div class="sd-page">共 ${rows.length} 站　<button data-shift="-1" ${page ? "" : "disabled"}>‹</button>
      ${page + 1} / ${Math.max(1, Math.ceil(rows.length / size))}<button data-shift="1" ${(page + 1) * size >= rows.length ? "disabled" : ""}>›</button></div>`;
        preview.replaceChildren();
        // 连续输入时只更新站点相关链接，保留搜索框焦点和输入法状态。
        const links = c.root.querySelectorAll(".sd-bar a[href*='page='],.sd-top .primary");
        for (const link of links) {
            const target = new URL(link.href);
            target.searchParams.set("site", current?.site ?? c.site.site);
            link.href = target.search;
        }
        if (!current)
            return;
        showPreview(preview, c, current);
    }
    zone.addEventListener("click", e => {
        if (!(e.target instanceof Element))
            return;
        const button = e.target.closest("button");
        if (button?.dataset.pick)
            c.go({ site: button.dataset.pick, group: category, q: search.value });
        if (button?.dataset.shift) {
            page += Number(button.dataset.shift);
            chosen = "";
            paint();
        }
    });
    search.addEventListener("input", () => { page = 0; paint(); });
    paint();
}
/** 每页按自身证据取图。跨运行图片明确标注编号，不会拼成一次实际执行。 */
function showPreview(host, c, row) {
    host.innerHTML = `<div class="sd-flex">${mark(row)}<h2>${h(siteTitle(row))}</h2>
    <span class="quiet">各页面最近证据 · 运行编号可能不同</span>
    <a class="push" href="${c.link("dictionary", { site: row.site })}">编辑本站字典</a>
    <a href="${c.link("logs", { site: row.site })}">查看运行日志 ↗</a></div>
    <div class="sd-gallery">${pages.map((key, i) => {
        const cell = row.pages[key], link = proof(c, row, cell);
        return `<article><h3>0${i + 1}　${names[i]}<span class="sd-status ${h(cell.status)}">${h(cell.statusLabel)}</span></h3>
      <div class="sd-shot" data-shot="${key}">${link ? "正在读取截图…" : "暂无可定位的截图"}</div>
      <div class="sd-flex">${link ? `<small>${h(cell.methodLabel)} · #${cell.observedChainId} · seq ${cell.observedSeq}</small>
        <a class="push" href="${link}">查看证据 ↗</a>` : `<small>${h(cell.note || "尚未采集")}</small>`}</div></article>`;
    }).join("")}</div>`;
    for (const key of pages) {
        const cell = row.pages[key], link = proof(c, row, cell);
        if (!link || !cell.observedChainId)
            continue;
        const container = host.querySelector(`[data-shot="${key}"]`);
        void c.detail(cell.observedChainId).then(run => {
            const step = cell.observedStepLogId !== null
                ? run.steps.find(s => s.id === cell.observedStepLogId)
                : run.steps.find(s => s.seq === cell.observedSeq);
            const replay = step?.replay;
            const img = replay?.before?.url ? replay.before : replay?.after;
            if (!img?.url) {
                container.textContent = "该条证据没有可用截图";
                return;
            }
            container.innerHTML = `<a href="${link}"><img src="${h(img.url)}" alt="${h(cell.pageLabel)}截图"></a>`;
            container.querySelector("img").onerror = () => { container.textContent = "原图不可用"; };
        }).catch((e) => { container.textContent = String(e); });
    }
}
/** 新站向导只生成本站待确认事项。不访问输入的域名，不带入历史成绩、坐标和参数。 */
function learning(main, c) {
    const plan = c.lib.plan;
    main.className = "sd-split";
    main.innerHTML = `<aside><a href="${c.link("sites")}">← 站点总览</a><h2>新站学习</h2>
    <p>01　确认站点与目标</p><p>02　选择参考链路</p><p>03　核对差异</p><p>04　生成验证计划</p></aside>
    <section class="sd-body"><h1>核对迁移差异</h1>
    <form><div class="sd-flex"><label>参考站点<select data-query="site">${c.data.rows.map(r => `<option value="${h(r.site)}" ${r === c.site ? "selected" : ""}>${h(siteTitle(r))}</option>`).join("")}</select></label>
    <label>目标域名<input name="host" required placeholder="shop.example.com" value="${h(plan?.host)}"></label>
    <label>业务目标<input name="goal" required value="${h(plan?.goal ?? (c.site.categoryGroup === "reservation" ? "搜索并查看服务" : "搜索并查看商品"))}"></label></div>
    <h2>步骤与参数</h2>${table("动作 / 步骤|可借鉴内容|本站待确认", c.lib.entries.map(e => `<tr><td>${h(e.name)}</td><td>${h(e.give.join("、"))}</td><td>${h(e.need.join("、"))} · ${h(e.methods.map(m => m.tech).filter((x, i, a) => a.indexOf(x) === i).join(" / "))} 参数</td></tr>`).join(""))}
    <p>只借鉴业务步骤和判定条件。接口、脚本、控件位置需重新核实，成绩从零开始。</p>
    <button class="primary">生成验证计划</button><p role="alert"></p></form><section id="sd-plan"></section></section>`;
    const form = main.querySelector("form");
    /** 根据目标和当前模板输出待验证顺序，可重复查看上次保存在本站的目标。 */
    const display = (host, goal) => {
        form.nextElementSibling.innerHTML = `<h2>${h(host)} · ${h(goal)}</h2><p>${c.lib.entries.filter(e => e.kind === "action").map(e => h(e.name)).join("　→　")}</p>
    <p class="quiet">仅生成计划，未发起请求。遇到 403、登录或人机验证时停止。</p>`;
    };
    if (plan)
        display(plan.host, plan.goal);
    form.onsubmit = e => {
        e.preventDefault();
        const data = new FormData(form);
        try {
            const raw = String(data.get("host")).trim();
            const url = new URL(raw.includes("://") ? raw : "https://" + raw);
            const goal = String(data.get("goal")).trim();
            if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || !goal)
                throw new Error("请填写有效站点和业务目标。");
            c.save({ ...c.lib, plan: { host: url.host, goal } });
            display(url.host, goal);
            form.querySelector("[role=alert]").textContent = "";
        }
        catch (error) {
            form.querySelector("[role=alert]").textContent = String(error);
        }
    };
}
