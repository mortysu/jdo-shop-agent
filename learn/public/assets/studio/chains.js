import { escapeHtml as h, formatMs } from "../ui.js";
import { checkDraft, makeDraft, resolveMethod } from "./dictionary.js";
import { composition } from "./assets.js";
import { tags } from "./editor.js";
import { mark, p75Ms, siteTitle, table } from "./shell.js";
import { heading, navigation, selection } from "./chain-tree.js";
import { handoff, parameters, review } from "./chain-review.js";
import { historyPanel, related } from "./attempts.js";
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
export function chains(main, c) {
    if (c.page === "draft")
        return workspace(main, c);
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
function draftParameters(params) {
    const labels = new Map([
        ["page", "页面"], ["selector", "元素选择器"], ["script", "执行脚本"], ["params", "附加参数"],
        ["url", "请求地址"], ["method", "请求方法"], ["input", "请求输入"], ["output", "响应输出"],
        ["control", "目标控件"], ["bounds", "控件边界"], ["screen", "屏幕尺寸"], ["model", "模型"],
    ]);
    const rows = Object.entries(params).map(([key, value]) => {
        const empty = value == null || value === "" || (typeof value === "object" && !Object.keys(value).length);
        const content = typeof value === "string" ? value : JSON.stringify(value);
        return `<tr><td>${h(labels.get(key) ?? "自定义参数")}</td><td><code>${h(key)}</code></td>
      <td>${empty ? "<small>未配置</small>" : h(content)}</td></tr>`;
    });
    return `<div class="df-section"><h2>方法参数</h2><small>本站字典</small></div>
    ${rows.length ? table("参数名称|字段|模板值", rows.join("")) : "<p class='quiet'>当前方法没有参数。</p>"}
    <details class="df-json"><summary>查看原始 JSON</summary><pre>${h(JSON.stringify(params, null, 2))}</pre></details>`;
}
function skillVersions(main, c, draft) {
    const entries = c.lib.entries;
    const endpoint = "/api/skills?source=sqlite&site=" + encodeURIComponent(c.site.site);
    const dialog = document.createElement("dialog");
    dialog.className = "sd-editor";
    dialog.innerHTML = `<form method="dialog"><div class="sd-flex"><h2>Skill 版本 · ${h(c.site.site)}</h2>
    <button data-close aria-label="关闭">×</button></div></form>
    <p>仅保存当前选中的方法和参数到本机学习库。请先移除敏感信息。保存不会发布或执行。</p>
    <div class="sd-flex"><button data-prev>上一版</button><b></b><button data-next>下一版</button>
    <a hidden>下载 JSON</a></div>
    <pre tabindex="0"></pre><footer><span role="status"></span><button class="primary" disabled>保存到学习库</button></footer>`;
    main.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    const save = dialog.querySelector("footer button");
    const prev = dialog.querySelector("[data-prev]");
    const next = dialog.querySelector("[data-next]");
    const link = dialog.querySelector("a");
    const status = dialog.querySelector("[role=status]");
    let latest = 0;
    let current = 0;
    function pick(id, parent) {
        const item = entries.find(e => e.id === id);
        const selected = resolveMethod(item, draft, parent);
        const method = selected && { key: selected.id, name: selected.name, tech: selected.tech, params: selected.params };
        return { id, name: item.name, tags: item.tags, remedy: item.remedy, method };
    }
    async function load(version = 0, write = false) {
        save.disabled = prev.disabled = next.disabled = true;
        status.textContent = write ? "正在保存…" : "正在读取…";
        try {
            let options;
            if (write) {
                const [error] = checkDraft(entries, draft);
                if (error)
                    throw new Error(error);
                const actions = draft.order.map(id => {
                    const a = pick(id);
                    return a.method ? a : { ...a, skills: draft.steps[id].map(step => pick(step, id)) };
                });
                options = { method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ schemaVersion: 1, baseVersion: latest, actions }) };
            }
            const response = await fetch(endpoint + (version ? "&version=" + version : ""), options);
            const data = await response.json();
            if (!response.ok)
                throw new Error(data.error.message);
            const unchanged = data.version === latest;
            current = data.version;
            if (!version)
                latest = current;
            dialog.querySelector("b").textContent = current ? `草稿 V${current} / ${latest}` : "尚未入库";
            dialog.querySelector("pre").textContent = current ? JSON.stringify(data, null, 2) : "";
            link.hidden = !current;
            link.href = endpoint + "&version=" + current;
            link.download = `${c.site.site}-v${current}.json`;
            status.textContent = write ? (unchanged ? "内容未变，沿用原版本" : "已保存") : current < latest ? "历史版本只读" : "";
        }
        catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
        }
        finally {
            prev.disabled = current < 2;
            next.disabled = current >= latest;
            save.disabled = current !== latest;
        }
    }
    prev.onclick = () => load(current - 1);
    next.onclick = () => load(current + 1);
    save.onclick = () => load(0, true);
    void load();
}
function workspace(main, c) {
    const entries = c.lib.entries;
    const draft = structuredClone(c.lib.draft ?? makeDraft(entries));
    const find = (id) => entries.find(e => e.id === id);
    let current = "search", dirty = false, saved = !!c.lib.draft;
    let stepId = (draft.choices[current] ?? find(current).primary) ? "" : "find";
    const { title, group } = selection(c);
    main.className = "df-view";
    main.innerHTML = `<header class="df-bar">
    <div class="df-path"><a href="${c.link("chains")}">← 返回链路</a><span>/</span>${group}<span>/</span>${h(title)}<span>/</span>本地草稿</div>
    <div class="df-tools"><small role="status"></small><button id="sd-save" class="${c.data.taskCenter ? "df-outline" : "primary"}">保存草稿</button>
    ${c.data.taskCenter ? '<button id="sd-skills" class="df-outline">Skill 版本</button><button id="sd-trial" class="primary" type="button">保存并准备试运行 →</button>' : ""}</div>
    </header><div class="sd-work df-work"></div>`;
    const work = main.querySelector(".sd-work");
    const status = main.querySelector("[role=status]");
    function revealSelection() {
        const tree = work.querySelector(".df-tree");
        const active = tree?.querySelector("[aria-current]");
        if (tree && active && tree.scrollHeight > tree.clientHeight) {
            tree.scrollTop += active.getBoundingClientRect().top - tree.getBoundingClientRect().top - (tree.clientHeight - active.offsetHeight) / 2;
        }
    }
    const observer = new ResizeObserver(() => {
        if (!work.isConnected)
            observer.disconnect();
        else
            revealSelection();
    });
    observer.observe(work);
    function move(items, from, to) {
        if (from < 0 || to < 0 || from >= items.length || to >= items.length || from === to)
            return;
        items.splice(to, 0, items.splice(from, 1)[0]);
        dirty = true;
        draw();
    }
    function line(id, i, parent = "") {
        const item = find(id);
        const selected = parent ? parent === current && stepId === id : current === id && !stepId;
        const length = parent ? draft.steps[parent].length : draft.order.length;
        const tech = resolveMethod(item, draft, parent)?.tech;
        return `<div draggable="true" class="df-node ${parent ? "df-child" : "df-parent"}" data-parent="${h(parent)}" data-index="${i}">
      <span class="df-grip" title="拖动排序" aria-hidden="true">⠿</span>
      <button ${parent ? "data-choose" : "data-action"}="${h(id)}" ${selected ? 'aria-current="true"' : ""}>
        <span>${String(i + 1).padStart(2, "0")}</span>${h(item.name)}</button>
      <small data-tech="${h(tech ?? "")}">${h(tech ?? (parent ? "未指定" : draft.steps[id].length + " 步"))}</small>
      <span class="df-move"><button aria-label="上移${h(item.name)}" data-move="-1" ${i ? "" : "disabled"}>↑</button>
      <button aria-label="下移${h(item.name)}" data-move="1" ${i === length - 1 ? "disabled" : ""}>↓</button></span></div>`;
    }
    function connections(item, ids, incoming) {
        const index = ids.indexOf(item.id);
        const neighbours = (incoming ? ids.slice(0, index).reverse() : ids.slice(index + 1)).map(find);
        const action = find(current);
        return (incoming ? item.need : item.give).map(field => {
            const adjacent = neighbours.find(node => (incoming ? node.give : node.need).includes(field));
            const boundary = stepId ? (incoming ? action.need : action.give).includes(field) : ["站点地址", "搜索词"].includes(field);
            const origin = incoming ? (boundary ? (stepId ? "动作输入" : "链路输入") : "缺少上游输入") : (stepId && boundary ? "动作输出" : "无后续引用");
            return `<div><b>${h(field)}</b>${adjacent ? `<button data-jump="${h(adjacent.id)}">${incoming ? "来自" : "交给"} ${h(adjacent.name)} ↗</button>` :
                `<small class="${incoming && !boundary ? "warn" : ""}">${origin}</small>`}</div>`;
        }).join("");
    }
    function summary() {
        return `<div class="df-section"><h2>执行步骤</h2><small>按草稿顺序执行</small></div>${table("步骤|实现方法|前置条件|输出", draft.steps[current].map((id, i) => {
            const node = find(id);
            const impl = resolveMethod(node, draft, current);
            return `<tr><td><button data-enter="${h(id)}">${String(i + 1).padStart(2, "0")}　${h(node.name)}</button></td>
          <td>${impl ? h(impl.tech + " · " + impl.name) : "未指定"}</td><td>${h(node.need.join("、"))}</td><td>${h(node.give.join("、"))}</td></tr>`;
        }).join(""))}`;
    }
    function draw() {
        const selected = find(stepId || current);
        const key = stepId ? current + "/" + stepId : current;
        const method = resolveMethod(selected, draft, stepId ? current : "");
        const errors = checkDraft(entries, draft);
        const ids = stepId ? draft.steps[current] : draft.order;
        const pos = ids.indexOf(selected.id);
        const mode = stepId ? "步骤" : "动作";
        const order = String(pos + 1).padStart(2, "0");
        status.textContent = dirty ? "有未保存修改" : saved ? "本机已保存" : "从模板创建";
        status.classList.toggle("warn", dirty);
        work.innerHTML = `<aside class="df-side">
      <div class="sd-site">${mark(c.site)}<div><strong>${h(siteTitle(c.site))}</strong><small>${h(c.site.site)}</small></div></div>
      <div class="df-section"><h2>链路结构</h2><small>${draft.order.length} 个动作</small></div>
      <div class="df-tree">${draft.order.map((id, i) => {
            const open = id === current && !(draft.choices[id] ?? find(id).primary);
            return `<section>${line(id, i)}${open ? draft.steps[id].map((s, j) => line(s, j, id)).join("") : ""}</section>`;
        }).join("")}</div>
      <small class="df-tip">拖动同级行排序，或使用行内的 ↑ ↓ 调整。</small>
      </aside>
      <section class="df-body">
      <div class="df-heading"><div>
        <div class="df-path">${stepId ? `<button data-parent-action="${h(current)}">${h(find(current).name)}</button><span>/</span>` : ""}${mode} ${order} / ${ids.length}</div>
        <h1>${h(selected.name)} ${selected.business ? `<small>${h(selected.business)}</small>` : ""}</h1>
        </div><div class="df-pager">
        <button aria-label="上一${stepId ? "步" : "个动作"}" data-jump="${h(ids[pos - 1] ?? "")}" ${pos ? "" : "disabled"}>‹</button>
        <button aria-label="下一${stepId ? "步" : "个动作"}" data-jump="${h(ids[pos + 1] ?? "")}" ${pos + 1 < ids.length ? "" : "disabled"}>›</button></div>
      </div>
      <section id="sd-check" aria-live="polite" class="${errors.length ? "warn" : "ok"}">${errors.length ?
            `<b>结构检查 · ${errors.length} 项待处理</b><div>${errors.map(e => `<div>${h(e)}</div>`).join("")}</div>` :
            '<b>输入输出匹配</b><small>仅检查草稿结构，尚未执行</small>'}</section>
      <div class="df-section"><h2>${mode}衔接</h2><small>${selected.tags.map(h).join(" · ")}</small></div>
      <div class="df-flow">
        <section><small>前置条件</small>${connections(selected, ids, true)}</section>
        <section class="df-method"><div><label for="sd-override">执行方法</label>
          <button id="sd-default" ${Object.hasOwn(draft.choices, key) ? "" : "disabled"}>恢复默认</button></div>
          <select aria-label="选择实现" id="sd-override">
          ${stepId ? "" : '<option value="">逐步指定</option>'}
          ${selected.methods.map(m => `<option value="${h(m.id)}" ${method?.id === m.id ? "selected" : ""}>${m.tech} · ${h(m.name)}</option>`).join("")}</select>
          <small>${Object.hasOwn(draft.choices, key) ? "当前草稿指定" : "沿用字典默认"} · ${selected.methods.length} 种${stepId ? "" : "整体"}方法可选</small>
        </section>
        <section><small>预期输出</small>${connections(selected, ids, false)}</section>
      </div>
      <div class="df-remedy">${selected.guards?.length ? `<div><b>现场复验</b>${h(selected.guards.join("、"))}</div>` : ""}
        <div><b>条件不满足时</b>${h(selected.remedy || "未配置处理方式")}</div></div>
      ${method ? draftParameters(method.params) : stepId ? "<p class='warn'>请指定有效的方法。</p>" : summary()}
      </section>`;
        revealSelection();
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
        if (b.dataset.parentAction) {
            stepId = "";
            draw();
        }
        if (b.dataset.enter) {
            stepId = b.dataset.enter;
            draw();
        }
        if (b.dataset.jump) {
            if (stepId)
                stepId = b.dataset.jump;
            else
                current = b.dataset.jump;
            draw();
        }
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
    function saveDraft(prepare) {
        const errors = checkDraft(entries, draft);
        if (prepare && errors.length) {
            status.textContent = "请先修正组装顺序。" + errors[0];
            return;
        }
        try {
            c.save({ ...c.lib, draft });
            dirty = false;
            saved = true;
            if (prepare)
                c.go({ page: "learn", mode: "new", fromDraft: "1" }, false);
            else
                draw();
        }
        catch (error) {
            status.textContent = String(error);
        }
    }
    main.querySelector("#sd-save").onclick = () => saveDraft(false);
    main.querySelector("#sd-skills")?.addEventListener("click", () => skillVersions(main, c, draft));
    main.querySelector("#sd-trial")?.addEventListener("click", () => saveDraft(true));
    draw();
}
