import { getLearningTask, listLearningTasks, saveLearningTask, taskReferences, startTrial, trialHistory } from "../api.js";
import { escapeHtml as h } from "../ui.js";
import { checkDraft, makeDraft, readLibrary, storageKey } from "./dictionary.js";
import { date, siteTitle } from "./shell.js";
const statuses = { review: "核对差异", ready: "待验证", testing: "验证中", blocked: "受阻", failed: "需复验", done: "人工验证完成" };
const categories = { shopping: "购物", reservation: "预约", other: "其他" };
const decisions = { pending: "待核对", reuse: "沿用逻辑", adapt: "本站调整", skip: "不适用" };
const methods = { "": "待选择", API: "API", DOM: "DOM", GUI: "GUI" };
const results = { untested: "未验证", pass: "通过", fail: "失败", blocked: "受阻" };
/** 将服务端或表单异常统一转换为可填入 textContent 的提示。 */
function message(error) { return error instanceof Error ? error.message : String(error); }
/** 输出安全的选项列表，按保存的业务编码恢复选中项。 */
function options(items, selected) {
    return Object.entries(items).map(([id, name]) => `<option value="${h(id)}" ${id === selected ? "selected" : ""}>${h(name)}</option>`).join("");
}
/** 任务详情始终使用独立编号，仅用参考站点为浏览器工作区提供上下文。 */
function link(c, t) {
    return c.link("learn", { site: t.referenceSite, task: t.id });
}
/** 按阶段显示进度，未生成计划时仅计核对项，开始验证后使用保留项作分母。 */
function progress(t) {
    const review = t.status === "review";
    const count = review ? t.reviewed : t.passed;
    const total = review ? t.total : t.included;
    return `<div class="lt-progress"><span>${review ? "已核对" : "已通过"} ${count} / ${total}</span>
    <progress aria-label="${review ? "差异核对" : "验证通过"}" value="${count}" max="${total}"></progress></div>`;
}
/** 按域名和目标匹配工作区搜索；申请中的站点单独呈现，避免误算进采集矩阵。 */
export async function taskOverview(host, c, query) {
    try {
        const tasks = await listLearningTasks();
        if (!host.isConnected || !tasks.length)
            return;
        /** 每次输入后展示最近的匹配任务，其他结果保留在任务中心。 */
        function paint() {
            const term = query();
            const rows = tasks.filter(t => (t.host + " " + t.goal).toLowerCase().includes(term));
            host.hidden = !rows.length;
            host.innerHTML = `<div class="sd-flex"><b>学习中的站点与任务 · ${rows.length}</b>
        <a class="push" href="${c.link("learn", { q: term })}">全部任务 →</a></div>
        <div class="lt-strip">${rows.slice(0, 3).map(t => `<a href="${link(c, t)}"><b>${h(t.host)}</b>
          <span>${statuses[t.status]} · ${h(t.goal)}</span></a>`).join("")}</div>`;
        }
        host.parentElement?.querySelector('input[type="search"]')?.addEventListener("input", paint);
        paint();
    }
    catch (error) {
        host.hidden = false;
        host.textContent = message(error);
    }
}
/** 渲染可搜索、按状态筛选的跨参考站任务列表，旧计划只在用户选择后导入。 */
async function list(main, c) {
    const tasks = await listLearningTasks();
    if (!main.isConnected)
        return;
    const legacy = [];
    for (const site of c.data.rows) {
        const key = storageKey(c.data.source, site.site);
        if (!localStorage.getItem(key))
            continue;
        try {
            const plan = readLibrary(key, site.categoryGroup === "reservation").plan;
            if (plan)
                legacy.push(`<a href="${c.link("learn", { site: site.site, mode: "new", legacy: "1" })}">导入 ${h(plan.host)} · ${h(siteTitle(site))} →</a>`);
        }
        catch {
            legacy.push(`<small>${h(site.site)} 的旧计划无法读取，请核对本机字典。</small>`);
        }
    }
    const stale = tasks.filter(t => t.status === "blocked" || t.status === "failed").length;
    const done = tasks.filter(t => t.status === "done").length;
    main.innerHTML = `<a href="${c.link("sites")}">← 站点总览</a>
    <div class="sd-flex"><h1>新站学习任务中心</h1><a class="primary push" href="${c.link("learn", { mode: "new" })}">＋ 新建任务</a></div>
    <div class="lt-metrics">${[["目标站点", new Set(tasks.map(t => t.host)).size], ["全部任务", tasks.length],
        ["受阻或需复验", stale], ["人工验证完成", done]].map(([title, n]) => `<div><span>${title}</span><strong>${n}</strong></div>`).join("")}</div>
    ${legacy.length ? `<details class="lt-note"><summary>当前浏览器有 ${legacy.length} 份旧计划 · 手动导入</summary>
      <p>复制目标与业务需求，原计划保留。请选择本次要使用的参考步骤。</p><div class="sd-flex">${legacy.join("")}</div></details>` : ""}
    <div class="sd-flex lt-toolbar"><input type="search" aria-label="搜索学习任务" placeholder="目标域名、业务目标或参考站点" value="${h(c.params.get("q"))}">
      <select aria-label="任务状态">${options({ "": "全部状态", ...statuses }, "")}</select><small class="push"></small></div>
    <div data-task-list></div>`;
    const search = main.querySelector("input");
    const state = main.querySelector("select");
    /** 仅筛选本地摘要，不触发重复请求。 */
    function paint() {
        const term = search.value.trim().toLowerCase();
        const visible = tasks.filter(t => (!state.value || t.status === state.value) &&
            [t.host, t.goal, t.referenceSite].some(s => s.toLowerCase().includes(term)));
        main.querySelector(".lt-toolbar small").textContent = `${visible.length} 项任务`;
        main.querySelector("[data-task-list]").innerHTML = visible.length ? visible.map(t => `<a class="lt-row" href="${link(c, t)}">
      <div><b>${h(t.host)}</b><span>${h(t.goal)}</span><small>${categories[t.category]} · 参考 ${h(t.referenceSite)}</small></div>
      <span class="lt-badge" data-status="${t.status}">${statuses[t.status]}</span>${progress(t)}
      <small>${h(date(t.updatedAt))} 更新</small><strong>查看 →</strong></a>`).join("") :
            `<div class="lt-empty"><h2>${tasks.length ? "没有符合条件的任务" : "开始学习第一个站点"}</h2>
      <p>${tasks.length ? "可清除搜索条件或切换任务状态。" : "选择参考链路、草稿或业务模板，为目标站点制定独立验证计划。"}</p>
      <a href="${c.link("learn", { mode: "new" })}">新建任务 →</a></div>`;
    }
    search.oninput = paint;
    state.onchange = paint;
    paint();
}
/** 解析模板或已保存草稿，按动作与步骤的真实顺序生成结构，整动作方法只生成一个检查点。 */
function structure(lib, site, kind) {
    const layout = kind === "draft" && lib.draft ? lib.draft : makeDraft(lib.entries);
    const errors = checkDraft(lib.entries, layout);
    if (errors.length)
        throw new Error(errors[0]);
    const items = layout.order.flatMap(id => {
        const action = lib.entries.find(e => e.id === id);
        const group = layout.choices[id] ?? action.primary;
        const entries = group ? [action] : layout.steps[id].map(key => lib.entries.find(e => e.id === key));
        return entries.map(e => ({ action: action.name, code: e.business || e.id, name: e.name, expected: e.give.join("、") }));
    });
    return { kind, site, chainCode: "", version: 0, run: "", items };
}
/** 生成可追溯的参考来源名称，明确区分模板、草稿和指定运行。 */
function sourceTitle(ref) {
    if (ref.kind === "chain")
        return `${ref.chainCode} · v${ref.version} · 运行 #${ref.run}`;
    return ref.kind === "template" ? "业务模板" : "本站已保存草稿";
}
/** 收集目标和需求，切换参考站时只刷新来源候选，不重置目标字段。 */
function create(main, c) {
    const old = c.params.has("legacy") ? c.lib.plan : undefined;
    const isReservation = c.site.categoryGroup === "reservation";
    const fromDraft = c.params.get("fromDraft") === "1";
    const target = c.params.get("target") ?? old?.host ?? (fromDraft ? (isReservation ? "reserve.test" : "mall.test") : "");
    const referenceSite = c.params.has("target") ?
        c.data.rows.find(r => r.categoryGroup === c.site.categoryGroup && c.data.testRuns?.some(run => run.site === r.site))?.site ?? c.site.site : c.site.site;
    main.innerHTML = `<a href="${c.link("learn")}">← 学习任务中心</a><h1>${old ? "从旧计划创建任务" : "新建学习任务"}</h1>
    ${fromDraft ? '<p class="lt-note">已保存本站草稿。新任务默认使用本地演示域名，可替换为计划中的目标站。试运行只操作本地演示页，创建后在任务详情开始。</p>' : ""}
    <form class="lt-create">
      <section><h2>01　目标站点</h2><div class="lt-grid">
      <label>目标域名<input name="host" required maxlength="512" placeholder="shop.example.com" value="${h(target)}"></label>
      <label>业务分类<select name="category">${options(categories, c.site.categoryGroup)}</select></label>
      <label class="lt-wide">业务目标<input name="goal" required maxlength="200" value="${h(old?.goal ?? (isReservation ? "搜索并查看服务" : "搜索并查看商品"))}"></label></div>
      <small>仅保留域名与非默认端口。每次创建独立任务，不覆盖之前的计划。</small></section>
      <section><h2>02　选择参考来源</h2><div class="lt-grid">
      <label>参考站点<select name="reference">${options(Object.fromEntries(c.data.rows.map(r => [r.site, siteTitle(r) + " · " + r.site])), referenceSite)}</select></label>
      <label>链路版本或本机结构<select name="source"></select></label></div>
      <small data-source-note></small><div id="lt-preview"></div></section>
      <p class="lt-note">只借鉴动作顺序和判定条件，不复制接口地址、脚本、坐标或历史成绩。创建任务不会访问目标站点。</p>
      <div class="sd-flex"><span role="alert"></span><button class="primary push" disabled>${fromDraft ? "创建任务并配置试运行 →" : "创建任务并核对差异 →"}</button></div>
    </form>`;
    const form = main.querySelector("form");
    const site = form.querySelector('[name=reference]');
    const pick = form.querySelector('[name=source]');
    const button = form.querySelector("button");
    const errorBox = form.querySelector("[role=alert]");
    let choices = [];
    let sequence = 0;
    /** 从冻结前的候选结构展示实际顺序和验收点。 */
    function preview() {
        const ref = choices[Number(pick.value)];
        button.disabled = !ref;
        form.querySelector("#lt-preview").innerHTML = ref ? `<h3>参考清单 · ${ref.items.length} 项</h3>
      <ol>${ref.items.map(s => `<li><b>${h(s.action)}</b>　${h(s.code)} · ${h(s.name)}<small>${h(s.expected || "本站待补充")}</small></li>`).join("")}</ol>` : "";
    }
    /** 用请求序号防止快速切站时旧站结果覆盖新站。无已归属样本时仍可选业务模板。 */
    async function changeSource() {
        const request = ++sequence;
        const current = c.data.rows.find(r => r.site === site.value);
        choices = [];
        preview();
        errorBox.textContent = "";
        pick.innerHTML = "<option>正在读取…</option>";
        const note = form.querySelector("[data-source-note]");
        note.textContent = "";
        try {
            const lib = readLibrary(storageKey(c.data.source, current.site), current.categoryGroup === "reservation");
            const samples = await taskReferences(current.site);
            if (request !== sequence || !form.isConnected)
                return;
            const messages = [];
            if (!samples.length)
                messages.push("该站暂无有步骤的已归属运行，可选择业务模板或已有草稿。");
            const items = [...samples];
            if (lib.draft) {
                try {
                    items.push(structure(lib, current.site, "draft"));
                }
                catch (error) {
                    messages.push("草稿未通过结构检查，请先修正。" + message(error));
                }
            }
            items.push(structure(lib, current.site, "template"));
            choices = items;
            note.textContent = messages.join(" ");
            const preferred = fromDraft ? items.findIndex(ref => ref.kind === "draft") : 0;
            pick.innerHTML = options(Object.fromEntries(items.map((ref, i) => [String(i), sourceTitle(ref)])), String(preferred));
            if (preferred < 0) {
                pick.selectedIndex = -1;
                errorBox.textContent = "当前站点没有可用草稿，请另选参考来源。";
                return;
            }
            preview();
        }
        catch (error) {
            if (request === sequence)
                errorBox.textContent = message(error);
        }
    }
    site.onchange = () => void changeSource();
    pick.onchange = () => { errorBox.textContent = ""; preview(); };
    void changeSource();
    form.onsubmit = async (event) => {
        event.preventDefault();
        const reference = choices[Number(pick.value)];
        if (!reference || button.disabled)
            return;
        const values = new FormData(form);
        button.disabled = true;
        try {
            const task = await saveLearningTask({ operation: "create", host: String(values.get("host")), goal: String(values.get("goal")),
                category: String(values.get("category")), reference });
            if (main.isConnected)
                c.go({ task: task.id, site: task.referenceSite, mode: undefined, target: undefined, legacy: undefined, fromDraft: undefined });
        }
        catch (error) {
            errorBox.textContent = message(error);
            button.disabled = false;
        }
    };
}
/** 对照冻结的来源显示单步核对或人工验证表单，不将参考站成绩当作本站结论。 */
function itemHtml(task, check) {
    const item = task.reference.items[check.position - 1];
    const planned = !!task.plannedAt;
    return `<article data-position="${check.position}">
    <div class="lt-key"><small>${String(check.position).padStart(2, "0")}　${h(item.action)}</small><b>${h(item.code)} · ${h(item.name)}</b>
      <span>${h(item.expected || "原始验证条件未提供")}</span></div>
    ${planned ? `<div class="lt-spec"><b>${decisions[check.decision]} · ${methods[check.method]}</b>
      <span>${h(check.criterion)}</span><small>${h(check.difference)}</small></div>
      <div class="lt-fields"><label>人工验证结果<select name="result">${options(results, check.result)}</select></label>
        <label>证据编号或实测现象<textarea name="evidence" rows="2" maxlength="800" placeholder="记录测试环境、运行或截图编号、实际结果">${h(check.evidence)}</textarea></label></div>` :
        `<div class="lt-fields"><label>差异判定<select name="decision">${options(decisions, check.decision)}</select></label>
      <label>本站技术方法<select name="method">${options(methods, check.method)}</select></label></div>
      <div class="lt-fields"><label>差异或不适用原因<input name="difference" maxlength="500" value="${h(check.difference)}" placeholder="调整或不适用时必填"></label>
        <label>本站验收条件<textarea name="criterion" rows="2" maxlength="500">${h(check.criterion)}</textarea></label></div>`}
  </article>`;
}
const trialLabels = { pass: "通过", fail: "失败", blocked: "受阻", skipped: "不适用", not_run: "未执行" };
/** 在本地结论旁展示启动参数和实际证据。旧修订使用自己的步骤名称，不与当前表单混合。 */
function trialReport(run, revision, open) {
    const failed = run.steps.find(s => s.status === "fail" || s.status === "blocked");
    const passed = run.steps.filter(s => s.status === "pass").length;
    const included = run.steps.filter(s => s.status !== "skipped").length;
    const current = run.revision === revision;
    return `<details class="trial-report" data-run-id="${h(run.id)}" ${open ? "open" : ""}>
    <summary><span class="trial-status" data-verdict="${run.status}">本地${trialLabels[run.status]}</span>
      <b>通过 ${passed} / ${included}</b>
      ${failed ? `<strong class="lt-error">停止于 ${h(failed.code)} · ${h(failed.name)}</strong>` : ""}
      <span>${current ? "当前修订" : "历史修订"} ${run.revision} · ${run.stage === "plan" ? "验证计划" : "草稿结构"}</span>
      <small>${h(date(run.startedAt))} · ${run.durationMs} ms</small></summary>
    ${failed ? `<p class="lt-error">第 ${failed.position} 项 · ${h(failed.observed)}</p>` : ""}
    ${current ? "" : '<p class="quiet">此报告属于之前保存的任务修订，不代表当前修订已经试跑。</p>'}
    <div class="trial-context"><span>${run.fixture === "mall" ? "本地商城" : "本地预约"}　关键词「${h(run.keyword)}」　可用候选第 ${run.rank} 项</span>
    ${failed ? '<label><input type="checkbox" data-only-problems> 只看失败与受阻</label>' : ""}</div>
    <div class="trial-log"><div class="trial-head"><span>步骤 / 检查内容</span><span>判定</span><span>实际回读</span><span>耗时</span></div>
    <ol>${run.steps.map(s => `<li data-trial-position="${s.position}" data-state="${s.status}">
      <span><b>${s.position}　${h(s.code)} · ${h(s.name)}</b><small>${h(s.operation)}</small></span>
      <span class="trial-status" data-verdict="${s.status}">${trialLabels[s.status]}</span>
      <span>${h(s.observed)}</span>
      <small>${s.durationMs === null ? "—" : s.durationMs + " ms"}</small></li>`).join("")}</ol></div>
    <small class="trial-id">试运行编号 ${h(run.id)}</small>
  </details>`;
}
/** 加载并关联当前任务的独立试运行报告。返回的回调用于阻止未保存的表单误用旧版本。 */
function trialPanel(host, task) {
    const mall = task.category === "shopping";
    if (task.category === "other") {
        host.innerHTML = "<b>本地试运行</b><p>目前提供购物和预约两个演示页。其他分类可继续人工核对。</p>";
        return () => undefined;
    }
    host.innerHTML = `<div class="sd-flex"><h2>本地试运行</h2><span class="lt-badge">${mall ? "商城" : "预约"} · 离线 DOM</span>
    <small class="push">修订 ${task.revision} · ${task.plannedAt ? "验证计划" : "草稿结构"}</small></div>
    <p class="quiet">仅检查演示页交互，不访问 ${h(task.host)}。目标站 API、GUI 及自定义条件需另行验证，人工结论保持不变。</p>
    <form class="sd-flex trial-controls">
      <label>演示关键词<input name="keyword" maxlength="60" required value="${mall ? "保温杯" : "焼肉"}"></label>
      <label>可用候选顺位<input name="rank" type="number" min="1" max="20" required step="1" value="1"></label>
      <button type="submit" class="primary">开始本地试运行</button>
    </form>
    <small>按页面顺序选取关键词匹配且${mall ? "有货的商品。商城页返回全部商品，在本机筛选。" : "可预约的店铺。"} 详情核对${mall ? "名称和价格" : "名称和评分"}，不进入交易。</small>
    <div class="trial-message" role="status"></div><div class="trial-history"></div>`;
    const form = host.querySelector("form");
    const messageBox = host.querySelector(".trial-message");
    const history = host.querySelector(".trial-history");
    const button = form.querySelector("button");
    const keyword = form.querySelector("[name=keyword]");
    const rank = form.querySelector("[name=rank]");
    let runs = [];
    let dirty = false;
    let busy = false;
    let generation = 0;
    /** 最新报告默认展开，历史按真实修订号展示；不把其他版本的步骤塞进当前清单。 */
    function show() {
        history.innerHTML = runs.length ? `<h3>试运行记录 · ${runs.length} 次</h3>${runs.map((run, i) => trialReport(run, task.revision, i === 0 && run.revision === task.revision)).join("")}` :
            "<p class='quiet'>本任务还没有本地试运行记录。</p>";
    }
    /** 显示当前保存边界与进行中的状态，禁止重复提交。 */
    function update() {
        button.disabled = busy || dirty;
        keyword.disabled = rank.disabled = busy;
        button.textContent = busy ? "正在试运行…" : "开始本地试运行";
        if (dirty) {
            delete messageBox.dataset.verdict;
            messageBox.textContent = "请先保存下面的修改，再按新修订试运行。";
        }
    }
    /** 读取服务端历史；重叠请求只能由最后发起的一次刷新界面。 */
    async function load() {
        const current = ++generation;
        try {
            const records = await trialHistory(task.id);
            if (current !== generation || !host.isConnected)
                return;
            runs = records;
            show();
        }
        catch (error) {
            if (current === generation)
                history.textContent = "记录读取失败 · " + message(error);
        }
    }
    void load();
    form.onsubmit = async (e) => {
        e.preventDefault();
        if (busy || dirty)
            return;
        const params = { taskId: task.id, revision: task.revision, keyword: keyword.value.trim(), rank: rank.valueAsNumber };
        busy = true;
        update();
        delete messageBox.dataset.verdict;
        messageBox.textContent = "已启动本机浏览器，本次最长运行 45 秒。";
        try {
            const report = await startTrial(params);
            if (!host.isConnected)
                return;
            if (report.taskId !== task.id || report.revision !== task.revision)
                throw new Error("任务版本不匹配，请刷新记录。");
            generation++;
            runs = [report, ...runs.filter(r => r.id !== report.id)];
            show();
            messageBox.dataset.verdict = report.status;
            messageBox.textContent = `本次本地试运行${trialLabels[report.status]}，报告已关联到修订 ${report.revision}。`;
            void load();
        }
        catch (error) {
            messageBox.dataset.verdict = "fail";
            messageBox.textContent = message(error);
        }
        finally {
            busy = false;
            update();
        }
    };
    return () => { dirty = true; update(); };
}
/** 绘制进度、核对清单和操作区，每次保存后使用服务器返回的新修订重绘。 */
function detail(main, c, task, notice = "") {
    const planned = !!task.plannedAt;
    const rows = task.checks.filter(row => !planned || row.decision !== "skip");
    const skipped = task.checks.filter(row => planned && row.decision === "skip");
    main.innerHTML = `<a href="${c.link("learn")}">← 学习任务中心</a>
    <div id="sd-plan"><div class="sd-flex"><h1>${h(task.host)}</h1>
      <span class="lt-badge" data-status="${task.status}">${statuses[task.status]}</span><span class="push"></span>${progress(task)}</div>
      <p>${categories[task.category]} · ${h(task.goal)}</p>
      <div class="lt-note lt-reference"><b>参考来源</b>　${h(task.referenceSite)}　${h(sourceTitle(task.reference))}
        ${task.reference.kind === "chain" ? `<a target="_blank" rel="noopener" href="${c.link("logs", { site: task.referenceSite, run: task.reference.run })}">查看来源证据 ↗</a>` : ""}
        <small>修订 ${task.revision} · ${h(date(task.updatedAt))} 保存　${task.plannedAt ? "计划生成于 " + h(date(task.plannedAt)) : "尚未生成验证计划"}</small></div></div>
    <nav class="lt-jump" aria-label="任务分区"><a href="#local-trial">本地试运行</a><a href="#manual-list">${planned ? "人工验证清单" : "逐项核对差异"} ↓</a></nav>
    <section class="lt-trial" id="local-trial" aria-label="本地试运行"></section>
    <h2 id="manual-list">${planned ? "人工验证清单" : "逐项核对差异"}</h2>
    <p class="quiet">${planned ? "在目标站点人工验证后记录证据。遇到 403、登录或人机验证时停止并标记受阻。结果不改变真实运行成绩。" :
        "逐项决定沿用逻辑、本站调整或不适用。调整和不适用需说明原因。保留的步骤都需要明确方法及可检查的验收条件。"}</p>
    <form class="lt-checks">
      ${rows.map(row => itemHtml(task, row)).join("")}
      ${skipped.length ? `<details class="lt-note"><summary>不适用 · ${skipped.length} 项</summary>
        ${skipped.map(s => `<p>${s.position}　${h(task.reference.items[s.position - 1].name)} · ${h(s.difference)}</p>`).join("")}</details>` : ""}
      <div class="lt-footer sd-flex"><span role="status">${h(notice)}</span>
        <div class="push sd-flex">${planned ?
        '<button type="button" data-op="reopen">重新规划</button><button class="primary" type="button" data-op="record">保存验证结果</button>' :
        '<button type="button" data-op="save">保存进度</button><button class="primary" type="button" data-op="plan">生成验证计划</button>'}
        </div></div>
    </form>`;
    const form = main.querySelector("form.lt-checks");
    form.onsubmit = e => e.preventDefault();
    const status = form.querySelector("[role=status]");
    const elements = [...form.querySelectorAll("article")];
    /** 只读当前阶段可编辑字段。未展示的跳过项保留原位置和原因。 */
    function values() {
        const checks = structuredClone(task.checks);
        for (const row of elements) {
            const check = checks[Number(row.dataset.position) - 1];
            const read = (key) => row.querySelector(`[name="${key}"]`).value;
            if (planned) {
                check.result = read("result");
                check.evidence = read("evidence");
            }
            else {
                check.decision = read("decision");
                check.method = read("method");
                check.difference = read("difference");
                check.criterion = read("criterion");
            }
        }
        return checks;
    }
    /** 按当前输入提示进度，只有保存后才修改数据库状态。 */
    function refresh() {
        const checks = values();
        const count = checks.filter(s => planned ? s.result === "pass" : s.decision !== "pending").length;
        for (const row of elements) {
            const check = checks[Number(row.dataset.position) - 1];
            if (!planned) {
                const skip = check.decision === "skip";
                row.querySelector("[name=method]").disabled = skip;
                row.querySelector("[name=criterion]").disabled = skip;
            }
        }
        status.textContent = `${planned ? "通过" : "已核对"} ${count} / ${rows.length} · 有未保存的修改`;
        status.classList.remove("lt-error");
    }
    if (!planned && task.checks.some(s => s.decision === "skip")) {
        refresh();
        status.textContent = notice;
    }
    const markDirty = trialPanel(main.querySelector(".lt-trial"), task);
    form.oninput = () => { refresh(); markDirty(); };
    const buttons = form.querySelectorAll("button[data-op]");
    for (const button of buttons)
        button.onclick = async () => {
            const operation = button.dataset.op;
            if (operation === "reopen" && !window.confirm("重新规划会清空当前验证结果和证据，之前保存的修订仍保留在学习库中。继续吗？"))
                return;
            const checks = values();
            buttons.forEach(b => b.disabled = true);
            status.textContent = "正在保存…";
            try {
                const next = await saveLearningTask({ operation, id: task.id, revision: task.revision, checks });
                if (!main.isConnected)
                    return;
                detail(main, c, next, operation === "plan" ? "已生成验证计划" : "已保存 · 修订 " + next.revision);
                if (operation === "plan" || operation === "reopen")
                    window.scrollTo(0, 0);
            }
            catch (error) {
                status.textContent = message(error);
                status.classList.add("lt-error");
                const position = /第 (\d+) 项/.exec(status.textContent);
                if (position)
                    form.querySelector(`[data-position="${position[1]}"]`)?.scrollIntoView({ block: "center" });
                buttons.forEach(b => b.disabled = false);
            }
        };
}
/** 从工作区路由打开任务清单、新建或详情。无效编号不会回落到其他任务。 */
export async function taskCenter(main, c) {
    main.className = "sd-body lt";
    main.innerHTML = "<p>正在读取学习任务…</p>";
    try {
        const id = c.params.get("task");
        if (id !== null) {
            const task = await getLearningTask(id);
            if (main.isConnected)
                detail(main, c, task);
        }
        else if (c.params.get("mode") === "new")
            create(main, c);
        else
            await list(main, c);
    }
    catch (error) {
        main.innerHTML = `<a href="${c.link("learn")}">← 任务中心</a><p role="alert">${h(message(error))}</p>`;
    }
}
