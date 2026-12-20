import { escapeHtml as h, formatMs } from "../ui.js";
import { checkDraft, makeDraft, resolveMethod } from "./dictionary.js";
import { composition } from "./assets.js";
import { tags } from "./editor.js";
import { p75Ms, siteTitle, table } from "./shell.js";
import { heading, navigation, selection } from "./chain-tree.js";
import { handoff, parameters, review } from "./chain-review.js";
import { historyPanel, related } from "./attempts.js";
import { chainPage } from "./chain-page.js";
/** 历史策略按站内原名分组，单列成功耗时和已记账消耗，不以链路成绩推断动作能力。 */
function stats(runs) {
    const groups = new Map();
    for (const run of runs) {
        const key = run.strategy || "未采集";
        if (!groups.has(key))
            groups.set(key, []);
        groups.get(key).push(run);
    }
    return table("历史策略|方法|成功 / 运行|成功率|成功耗时 P75|记录 Token 合计", Array.from(groups, ([name, list]) => {
        const success = list.filter(r => r.status === "success");
        const p75 = p75Ms(success.map(r => r.durationMs));
        return `<tr><td>${h(name)}</td><td>${h([...new Set(list.map(r => r.method))].join(" / "))}</td>
        <td>${success.length} / ${list.length}</td><td>${(success.length / list.length * 100).toFixed(1)}%</td>
        <td>${p75 === null ? "未采集" : formatMs(p75)}</td>
        <td>${list.reduce((sum, r) => sum + r.tokenTotal, 0).toLocaleString()}</td></tr>`;
    }).join(""));
}
/** 链路页按节点和运行切换，允许通过浏览器地址恢复选中的证据。 */
export function chains(main, c) {
    if (c.page === "draft")
        return workspace(main, c);
    // 带 chain 参数的链路优先动态切分页；无 chain 且没有旧版节点/运行参数时显示链路目录（保留草稿入口）。
    // 旧版 ?page=chains&id=...&run=...&tab=attempt 深链继续走原有链路树与逐次复盘，避免破坏历史证据链接。
    const hasLegacyTarget = c.params.has("id") || c.params.has("run") || c.params.get("tab") === "attempt";
    if (c.params.has("chain") || !hasLegacyTarget)
        return chainPage(main, c);
    const v = selection(c);
    const tab = c.params.get("tab") ?? (v.node.kind === "step" ? "methods" : "needs");
    main.className = tab === "attempt" ? "cr-focus" : "sd-split cr-layout";
    main.innerHTML = (tab === "attempt" ? "" : navigation(c, v, tab === "overview")) + '<section class="sd-body cr-body"></section>';
    const body = main.querySelector(".cr-body");
    if (tab === "overview")
        return overview(body, c, v);
    body.innerHTML = (tab === "attempt" ? "" : heading(c, v, tab)) + '<section id="cr-content" aria-live="polite">正在读取证据…</section>';
    const host = body.querySelector("#cr-content");
    void populate(host, c, v, tab).catch((e) => {
        host.innerHTML = `<p class="warn">${h(String(e))}</p><button data-reload>重新读取</button>`;
    });
}
/** 前置检查只读选定的运行，统计才读取本站历史。无效运行不得自动改用另一条。 */
async function populate(host, c, v, tab) {
    if (!v.run && (c.params.has("run") || tab === "attempt")) {
        host.innerHTML = `<p class="cr-missing">本站没有这次运行。</p><a href="${c.link("chains", { id: v.node.id })}">返回当前节点</a>`;
        return;
    }
    const run = v.run ? await c.detail(v.run.chainId) : undefined;
    if (!host.isConnected)
        return;
    if (tab === "attempt" && run) {
        host.innerHTML = review(c, v, run);
        return;
    }
    const note = run && !related(v, run).length
        ? `<div class="cr-empty-run">运行 #${run.chainId} ${run.steps.length ? "未匹配到本节点" : "没有步骤记录"}。
      <a href="${c.link("logs", { run: run.chainId })}">查看该次日志 ↗</a></div>` : "";
    if (["methods", "tests", "issues"].includes(tab)) {
        host.innerHTML = note + '<section>正在汇总本站记录…</section>';
        return historyPanel(host.querySelector("section"), c, v, tab);
    }
    host.innerHTML = note + (tab === "params" ? parameters(c, v, run) : handoff(c, v, run));
}
/** 保留链路总览、交接信息和历史策略表，从左侧链路标题进入。 */
function overview(main, c, v) {
    const entries = c.lib.entries;
    const { actions, action: item, title } = v;
    const issues = checkDraft(entries, makeDraft(entries));
    main.innerHTML = `<section><small>${h(siteTitle(c.site))}　/　本站模板</small>
    <div class="sd-flex"><h1>${title}</h1><a class="push" href="${c.link("logs", { run: v.run?.chainId })}">测试记录 ↗</a>
      <a class="primary" href="${c.link("draft")}">${c.lib.draft ? "编辑草稿" : "新建草稿"}</a></div>
    <div class="sd-flow">${actions.map((a, i) => `<a href="${v.url(a, "needs")}" class="sd-node ${a === item ? "active" : ""}">
      <b>0${i + 1}　${h(a.name)}</b><span>${h(composition(a, entries))}</span>
      <small>${a.primary ? "动作整体指定" : a.steps.length + " 个步骤"}</small></a>`).join("")}</div>
    <div class="sd-flex"><h2>0${actions.indexOf(item) + 1}　${h(item.name)}</h2>${tags(item)}
    <a class="push" href="${v.url(item, "needs")}">前置条件与步骤 ↗</a></div>
    <div class="sd-triplet"><section><small>前置条件</small>${h(item.need.join(" · "))}</section>
    <section><small>补足策略</small>${h(item.remedy || "尚未配置")}</section>
    <section><small>输出</small>${h(item.give.join(" · "))}</section></div>
    <p class="quiet">${h(issues.join("；") || "输入输出在结构上匹配，实际场景需在运行时复验。")}</p>
    <h2>本站历史实测</h2>${stats(c.runs)}
    <p class="quiet">按策略名汇总，任务目标与环境可能不同。尚未绑定可比较的版本，不推荐首选。</p></section>`;
}
/** 编辑当前站点唯一的本地草稿。拖动仅改变顺序，步骤编号、可选方法及历史运行不受影响。 */
function workspace(main, c) {
    const entries = c.lib.entries;
    const draft = structuredClone(c.lib.draft ?? makeDraft(entries));
    const find = (id) => entries.find(e => e.id === id);
    let current = "search", dirty = false;
    let stepId = (draft.choices[current] ?? find(current).primary) ? "" : "find";
    main.className = "sd-editor-view";
    main.innerHTML = `<div class="sd-flex sd-top"><a href="${c.link("chains")}">← 返回链路</a>
    <h2>${h(siteTitle(c.site))} · 本地草稿</h2><small role="status" class="push"></small>
    <button id="sd-save" class="primary">保存草稿</button></div><div class="sd-work"></div>`;
    const work = main.querySelector(".sd-work");
    const status = main.querySelector("[role=status]");
    /** 从列表中移动同级项，支持拖放和键盘按钮。 */
    function move(items, from, to) {
        if (from < 0 || to < 0 || from >= items.length || to >= items.length || from === to)
            return;
        items.splice(to, 0, items.splice(from, 1)[0]);
        dirty = true;
        draw();
    }
    /** 为动作或内部步骤生成同一套排序控件。层级标识防止跨动作误拖。 */
    function line(id, i, parent = "") {
        const item = find(id);
        const selected = parent ? parent === current && stepId === id : current === id && !stepId;
        const length = parent ? draft.steps[parent].length : draft.order.length;
        return `<div draggable="true" class="sd-sort ${selected ? "chosen" : ""}" data-parent="${parent}" data-index="${i}">
      <span aria-hidden="true">⠿</span><button data-choose="${id}">0${i + 1}　${h(item.name)}</button>
      <small>${h(resolveMethod(item, draft, parent)?.tech ?? (parent ? "未指定" : "逐步指定"))}</small>
      <button aria-label="上移${h(item.name)}" data-move="-1" ${i ? "" : "disabled"}>↑</button>
      <button aria-label="下移${h(item.name)}" data-move="1" ${i === length - 1 ? "disabled" : ""}>↓</button></div>`;
    }
    /** 重画画布时计算输入输出缺项。切换整体方法会收起子步骤，内部方法配置仍保留。 */
    function draw() {
        const selected = find(stepId || current);
        const key = stepId ? current + "/" + stepId : current;
        const method = resolveMethod(selected, draft, stepId ? current : "");
        const errors = checkDraft(entries, draft);
        status.textContent = dirty ? "有未保存修改" : c.lib.draft ? "本机已保存" : "从模板创建";
        work.innerHTML = `<aside><h2>动作顺序</h2><div class="sd-items">${draft.order.map(id => `<button data-action="${id}" class="${id === current ? "chosen" : ""}">${h(find(id).name)}</button>`).join("")}</div>
      <p class="quiet">拖动同级动作或步骤排序。点击名称切换实现，↑ ↓ 可逐项移动。</p></aside>
      <section class="sd-canvas">${draft.order.map((id, i) => {
            const open = id === current && !(draft.choices[id] ?? find(id).primary);
            return `<article>${line(id, i)}${open ? draft.steps[id].map((s, j) => line(s, j, id)).join("") : ""}</article>`;
        }).join("")}</section>
      <aside><h2>${h(selected.name)}</h2>${tags(selected)}
      <h3>${stepId ? "本步骤的方法" : "本动作的方法"}</h3><select aria-label="选择实现" id="sd-override">
        ${stepId ? "" : '<option value="">逐步指定</option>'}
        ${selected.methods.map(m => `<option value="${h(m.id)}" ${method?.id === m.id ? "selected" : ""}>${m.tech} · ${h(m.name)}</option>`).join("")}</select>
      ${method ? `<pre>${h(JSON.stringify(method.params, null, 2))}</pre>` : ""}
      <h3>前置条件</h3>${h(selected.need.join("、"))}
      ${selected.guards?.length ? `<p>现场复验　${h(selected.guards.join("、"))}</p>` : ""}
      <h3>组装检查</h3><section id="sd-check">${errors.length ? errors.map(e => `<p class="warn">${h(e)}</p>`).join("") : "✓ 输入输出匹配"}</section>
      <p class="quiet">仅检查结构，未执行真实测试。保存后仍为本站草稿。</p>
      <button id="sd-default">恢复此项默认方法</button></aside>`;
        work.querySelector("#sd-override").onchange = e => {
            draft.choices[key] = e.target.value;
            dirty = true;
            draw();
        };
        work.querySelector("#sd-default").onclick = () => { delete draft.choices[key]; dirty = true; draw(); };
        for (const row of work.querySelectorAll("[data-index]")) {
            const parent = row.dataset.parent;
            const items = parent ? draft.steps[parent] : draft.order;
            const index = Number(row.dataset.index);
            row.ondragstart = e => e.dataTransfer?.setData("application/x-jdo", parent + ":" + index);
            row.ondragover = e => e.preventDefault();
            row.ondrop = e => {
                e.preventDefault();
                const [from, n] = (e.dataTransfer?.getData("application/x-jdo") ?? "").split(":");
                if (from === parent && Number.isInteger(Number(n)))
                    move(items, Number(n), index);
            };
            row.querySelectorAll("[data-move]").forEach(b => b.onclick = () => move(items, index, index + Number(b.dataset.move)));
        }
    }
    work.onclick = e => {
        const b = e.target instanceof Element && e.target.closest("button");
        if (!b)
            return;
        if (b.dataset.action) {
            current = b.dataset.action;
            stepId = "";
            draw();
        }
        if (b.dataset.choose) {
            const parent = b.closest("[data-parent]").dataset.parent;
            current = parent || b.dataset.choose;
            stepId = parent ? b.dataset.choose : "";
            draw();
        }
    };
    main.querySelector("#sd-save").onclick = () => {
        try {
            c.save({ ...c.lib, draft });
            dirty = false;
            draw();
        }
        catch (error) {
            status.textContent = String(error);
        }
    };
    draw();
}
