import { escapeHtml as h, formatMs } from "../ui.js";
import { date, p75Ms, scope, siteTitle, table } from "./shell.js";
import { resolveMethod } from "./dictionary.js";
import { tags } from "./editor.js";
/** 动作选用整体方法时只报告该方法，否则从其子步骤归纳实际配置的技术集合。 */
export function composition(item, entries) {
    const selected = resolveMethod(item);
    if (selected)
        return selected.tech;
    return [...new Set(item.steps.map(id => entries.find(e => e.id === id)).map(s => s && resolveMethod(s)?.tech).filter(Boolean))].join(" ＋ ");
}
/** 旧日志没有模板对象 ID。相同业务编号内继续按真实操作区分，避免定位与点击共用一份成绩。 */
export function isRelated(item, step) {
    if (item.business !== step.stepCode)
        return false;
    switch (item.id) {
        case "launch": return step.actionType === "launch";
        case "ready": return ["assert", "wait"].includes(step.actionType);
        case "find": return step.actionType === "plan" && step.actionLabel.includes("定位");
        case "click": return ["tap", "click"].includes(step.actionType);
        case "extract": return /extract|query/i.test(step.actionType);
        case "choose": return step.actionType === "plan";
        default: return true;
    }
}
/** 以业务编号和原始操作分组，只统计执行事件。待验证单列，不并入失败或通过。 */
function metrics(groups) {
    return table("历史操作|次数|通过|失败|其他判定|耗时 P75|记录 Token 合计", Array.from(groups, ([key, list]) => {
        const passed = list.filter(s => s.status === "passed").length;
        const failed = list.filter(s => s.status === "failed").length;
        return `<tr><td>${h(key)}</td><td>${list.length}</td><td>${passed}</td><td>${failed}</td>
        <td>${list.length - passed - failed}</td><td>${formatMs(p75Ms(list.map(s => s.costMs)))}</td>
        <td>${list.reduce((sum, s) => sum + s.tokenTotal, 0).toLocaleString()}</td></tr>`;
    }).join(""));
}
/** 列出与业务位置相关的原始记录，历史操作和可编辑方法之间还没有一对一版本绑定。 */
function observations(zone, c, item) {
    const candidates = item.kind === "action" ? c.lib.entries.filter(e => item.steps.includes(e.id)) : [item];
    const codes = candidates.map(e => e.business);
    zone.innerHTML = loading();
    /** 按需分批查询，避免离开页面后继续遍历旧站点。 */
    async function collect() {
        const rows = [];
        const groups = new Map();
        for (const run of c.runs) {
            if (!zone.isConnected)
                return;
            const result = await c.detail(run.chainId);
            const matched = result.steps.filter(s => candidates.some(e => isRelated(e, s)));
            for (const s of matched) {
                const key = s.stepCode + " · " + s.actionLabel;
                if (!groups.has(key))
                    groups.set(key, []);
                groups.get(key).push(s);
                rows.push(`<tr><td>${date(run.startedAt ?? run.createdAt)}${run.startedAt ? "" : "（记录）"}</td>
          <td>#${run.chainId} · seq ${s.seq}</td><td>${h(s.stepCode)} ${h(s.actionLabel)}</td><td>${h(s.statusLabel)}</td>
          <td>${s.costMs === null ? "—" : formatMs(s.costMs)}</td><td>${s.tokenTotal.toLocaleString()}</td>
          <td><a data-step-log="${h(s.id)}" href="${c.replay(run.chainId, s.stepCode, s.seq, s.id)}">回放 ↗</a></td></tr>`);
            }
        }
        zone.innerHTML = `<p>相关业务编号　${h([...new Set(codes)].join(" / "))}　·　${rows.length} 条步骤记录</p>
      ${metrics(groups)}
      <p class="quiet">按本站业务编号与操作归类。耗时只统计有计时的尝试。历史记录未绑定具体方法版本，推荐仍在探索中。</p>
      <h3>逐次尝试</h3>
      ${table("运行时间|记录|步骤|判定|耗时|Token|证据", rows.join(""))}`;
    }
    void collect().catch((e) => { zone.textContent = String(e); });
}
/** 返回统一的读取中提示，保持面板位置不变。 */
function loading() { return '<p role="status">正在核对本站记录…</p>'; }
/** 展示当前对象的候选实现与选择依据，配置偏好、实测推荐始终分开。 */
function implementations(c, item) {
    const choice = item.methods.find(m => m.id === c.params.get("method")) ?? resolveMethod(item) ?? item.methods[0];
    return `<div class="sd-flex"><h2>可选方法</h2><span class="quiet">仅适用于此${item.kind === "action" ? "动作" : "步骤"}</span></div>
    ${table("实现方式|技术|配置|关联样本|耗时 P75|Token / 次|评分", item.methods.map(m => `<tr class="${choice === m ? "chosen" : ""}">
      <td><a href="${c.link(c.page, { id: item.id, kind: item.kind, method: m.id, tag: c.params.get("tag") ?? "" })}">${h(m.name)}</a></td>
      <td>${m.tech}</td><td>${m.id === item.primary ? "默认" : "候选"}</td><td>未绑定</td><td>—</td><td>—</td><td>—</td></tr>`).join(""))}
    <div class="sd-duo"><section><h3>当前配置</h3><b>${h(resolveMethod(item)?.name ?? "逐步指定")}</b>
      <p>实测推荐　<span class="quiet">探索中</span></p><small>待同站点、同目标及兼容环境的样本绑定到具体实现。</small>
      <p><a href="${c.link(c.page, { kind: item.kind, id: item.id, tab: "stats", tag: c.params.get("tag") ?? "" })}">查看历史操作实测 ↗</a></p></section>
      <section><h3>${h(choice.name)} · 参数模板</h3><pre>${h(JSON.stringify(choice.params, null, 2))}</pre></section></div>`;
}
/** 把每个步骤要求、输入来源、缺项处理和输出并列。模板只描述规则，检查结果须查真实日志。 */
function conditions(c, item) {
    const entries = c.lib.entries;
    const children = item.steps.map(id => entries.find(e => e.id === id));
    // 步骤优先从同一动作中排在它之前的步骤拿输入，跨动作交接看上游动作的输出。
    const parent = entries.find(e => e.steps.includes(item.id));
    const previous = parent?.steps.slice(0, parent.steps.indexOf(item.id)).reverse() ?? [];
    const upstream = (n) => previous.map(id => entries.find(e => e.id === id)).find(e => e?.give.includes(n))?.name
        ?? entries.find(e => e.kind === "action" && e.give.includes(n))?.name ?? "链路输入";
    const rows = item.need.map(n => `<tr><td>${h(n)}</td><td>${h(upstream(n))}</td><td>${h(n === "搜索词" ? "非空字符串" : "满足后执行")}</td>
    <td>${h(n === "搜索词" ? "等待补充" : item.remedy || "暂停")}</td></tr>`).join("");
    const guards = (item.guards ?? []).map(n => `<tr><td>${h(n)}</td><td>当前页面</td>
    <td>执行前现场检查</td><td>${h(item.remedy || "暂停")}</td></tr>`).join("");
    return `<h2>${children.length ? "动作" : "步骤"}前置条件</h2>
    ${table("必须满足|来源|检查规则|不足时处理", rows + guards)}
    ${children.length ? `<h2>步骤衔接</h2>
      ${item.primary ? "<p>当前使用动作整体方法。切回逐步指定后，以下步骤才参与组装。</p>" : ""}
      ${table("步骤|方法|执行前必须满足|补足方式|本步输出", children.map((step, i) => `<tr>
      <td><a href="${c.link("steps", { id: step.id })}">${String(i + 1).padStart(2, "0")}　${h(step.name)}</a></td>
      <td>${h(resolveMethod(step)?.name)} · ${h(composition(step, entries))}</td><td>${h([...step.need, ...step.guards ?? []].join("、"))}</td>
      <td>${h(step.remedy || "暂停")}</td><td>${h(step.give.join("、"))}</td></tr>`).join(""))}` : ""}
    <h3>输出与交接</h3><p>${h(item.give.join("、"))}</p>
    <p class="quiet">补足后重新检查。仍有条件不满足时暂停，未执行的步骤不计作方法失败。</p>`;
}
/** 字典页与两个对象库共享同一份站内配置。标签按交集匹配，查找时不重置用户已勾选条件。 */
export function assets(main, c) {
    const dictionary = c.page === "dictionary";
    const kind = c.page === "steps" || (dictionary && c.params.get("kind") === "step") ? "step" : "action";
    const noun = kind === "step" ? "步骤" : "动作";
    const entries = c.lib.entries.filter(e => e.kind === kind);
    const pool = new Set(entries.flatMap(e => e.tags));
    const selected = new Set((c.params.get("tag") ?? "").split("|").filter(t => pool.has(t)));
    const visible = entries.filter(e => [...selected].every(t => e.tags.includes(t)));
    const item = visible.find(e => e.id === c.params.get("id")) ?? visible[0];
    const query = { kind, tag: [...selected].join("|") };
    main.className = "sd-split";
    main.innerHTML = `<aside><h2>${dictionary ? "方法与标签字典" : noun + "库"}</h2>${scope(c)}
    ${dictionary ? `<div class="sd-tabs"><a class="${kind === "action" ? "on" : ""}" href="${c.link("dictionary")}">动作</a>
      <a class="${kind === "step" ? "on" : ""}" href="${c.link("dictionary", { kind: "step" })}">步骤</a></div>` : ""}
    <input type="search" aria-label="搜索对象" placeholder="搜索${noun}、方法或标签">
    <div class="sd-items">${visible.map(e => `<a class="${e === item ? "chosen" : ""}" href="${c.link(c.page, { ...query, id: e.id })}" data-terms="${h([e.name, ...e.tags, ...e.methods.map(m => m.tech + m.name)].join(" "))}">${h(e.name)}<small>${e.methods.length} 种</small></a>`).join("")}</div>
    <div class="sd-flex"><h3>标签筛选</h3><a class="push" href="${c.link(c.page, { kind })}">清空</a></div>
    <div class="sd-tags">${[...pool].map(t => `<button data-filter-tag="${h(t)}" aria-pressed="${selected.has(t)}">${h(t)}</button>`).join("")}</div></aside>
    <section class="sd-body"></section>`;
    const search = main.querySelector("input");
    search.oninput = () => {
        main.querySelectorAll("[data-terms]").forEach(e => {
            e.hidden = !e.dataset.terms?.toLowerCase().includes(search.value.trim().toLowerCase());
        });
    };
    main.querySelectorAll("[data-filter-tag]").forEach(b => b.onclick = () => {
        const t = b.dataset.filterTag;
        if (selected.has(t))
            selected.delete(t);
        else
            selected.add(t);
        c.go({ tag: [...selected].join("|"), method: undefined });
    });
    const body = main.querySelector(".sd-body");
    if (!item) {
        body.textContent = "没有同时满足这些标签的对象，请减少筛选条件。";
        return;
    }
    const tab = c.params.get("tab") ?? (dictionary || kind === "step" ? "methods" : "needs");
    const params = { ...query, id: item.id };
    const refs = c.lib.entries.filter(e => e.steps.includes(item.id));
    body.innerHTML = `<small>${h(siteTitle(c.site))}　/　${noun}　/　本站配置</small>
    <div class="sd-flex"><h1>${h(item.name)}</h1><small>${h(item.business)}</small>
    <button class="push primary" data-edit="${item.id}">编辑方法与标签</button></div>
    ${tags(item)}
    <div class="sd-tabs">${[["needs", "前置条件"], ["methods", "方法与参数"], ["stats", "实测记录"], ["refs", kind === "step" ? "使用位置" : "所属链路"]].map(([key, label]) => `<a class="${tab === key ? "on" : ""}" href="${c.link(c.page, { ...params, tab: key })}">${label}</a>`).join("")}</div>
    <section id="sd-tab"></section>`;
    const zone = body.querySelector("#sd-tab");
    if (tab === "stats")
        return observations(zone, c, item);
    if (tab === "refs") {
        zone.innerHTML = kind === "action" ? `<h2>业务模板</h2><a href="${c.link("chains", { id: item.id })}">查看链路结构 ↗</a>` :
            refs.map(e => `<h3><a href="${c.link("actions", { id: e.id })}">${h(e.name)} · 步骤 ${e.steps.indexOf(item.id) + 1} ↗</a></h3>`).join("");
    }
    else
        zone.innerHTML = tab === "needs" ? conditions(c, item) : implementations(c, item);
}
