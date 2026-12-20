import { escapeHtml as h } from "../ui.js";
import { date, mark, siteTitle, table } from "./shell.js";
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
    <td><a href="${c.link(runs.length ? "chains" : "learn", { site: row.site })}">${runs.length ? "查看链路" : "制定计划"} ↗</a></td></tr>`;
}
/** 分页显示真实站点，在站点行、分类和当前证据之间保持同一选择。 */
export function sites(main, c) {
    if (c.page === "learn")
        return learning(main, c);
    const p = c.params, category = p.get("group") ?? c.site.categoryGroup;
    const entries = c.data.rows.filter(r => r.categoryGroup === category)
        .sort((a, b) => Number(b.site === "www.rakuten.co.jp") - Number(a.site === "www.rakuten.co.jp"));
    const categories = [["shopping", "购物"], ["reservation", "预约"], ["other", "其他"]].filter(([id]) => c.data.rows.some(s => s.categoryGroup === id));
    main.className = "sd-sites";
    main.innerHTML = `<div class="sd-flex sd-top"><h1>站点总览</h1>
    <div class="sd-tabs">${categories.map(([id, title]) => `<a class="${category === id ? "on" : ""}" href="${c.link("sites", { group: id, site: c.data.rows.find(r => r.categoryGroup === id)?.site })}">${title}</a>`).join("")}</div>
    <input aria-label="搜索站点" type="search" placeholder="搜索站点或域名" value="${h(p.get("q"))}">
    <a class="primary" href="${c.link("learn")}">＋ 新站学习</a></div>
    <section id="sd-rows"></section><section id="sd-preview"></section>`;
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
    <span class="quiet">各页面最近证据</span>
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
