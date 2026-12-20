import { reviewRun } from "../api.js";
import { escapeHtml as h } from "../ui.js";
import { date } from "./shell.js";
/** 复用站点与分页条件返回原始列表，保留核对前的浏览位置。 */
function returnLink(c) {
    const timeline = c.params.get("from") === "timeline";
    const keys = timeline ? ["day", "status", "q", "stepLog", "seq"] : ["rawSite", "rawPage", "rawAll", "reviewStatus"];
    const filters = Object.fromEntries(keys.map(k => [k, c.params.get(k) ?? undefined]));
    return c.link("logs", timeline ? { ...filters, run: c.params.get("review") ?? undefined } : { ...filters, logTab: "chains" });
}
/** 为业务枚举生成经转义的选项，使用稳定编码而非显示文字提交。 */
function options(entries, current) {
    return entries.map(([key, label]) => `<option value="${h(key)}" ${current === key ? "selected" : ""}>${h(label)}</option>`).join("");
}
/** 列出该次运行的全部尝试，显示原始判断、证据定位和独立修正项，不按序号合并重试。 */
function attempts(c, run, state) {
    if (!run.steps.length)
        return '<p class="sd-note">本次没有步骤记录。可以确认运行归属，统计中步骤数保持为 0。</p>';
    const defs = [["", "未归步"], ...run.stepDefs.map(s => [s.code, s.code + " · " + s.name])];
    const labels = { manual: "人工映射", recorded: "原始记录", rule: "规则推断", pending: "待确认" };
    const methods = [["", "未知"], ["API", "API"], ["DOM", "DOM"], ["GUI", "GUI"]];
    return run.steps.map((s, i) => {
        const choice = state.review.steps[i];
        if (s.id !== choice?.id)
            throw new Error("步骤记录已变化，请刷新后再核对。");
        const url = c.link("logs", { site: run.site, run: run.chainId, stepLog: s.id, seq: s.seq });
        return `<article data-attempt="${i}">
      <div class="rv-evidence">
        <div class="sd-flex"><b>${h(s.actionLabel)} · #${s.seq}</b><small>${h(s.statusLabel)}</small>
          <a class="push" href="${url}" target="_blank" rel="noopener">原始证据 ↗</a></div>
        <div>${h(s.instruction || "未采集操作说明")}</div>
        <small>${h(labels[s.mappingSource] ?? s.mappingSource)} · ${h(s.stepCode ?? "未归步")} · 日志 ${h(s.id)}</small>
        ${s.mappingNote ? `<details><summary>映射依据</summary>${h(s.mappingNote)}</details>` : ""}
      </div>
      <div class="rv-fields">
        <label>动作 · <strong data-action-label>${h(state.actions[choice.stepCode] ?? "未归类")}</strong>
          <select aria-label="第 ${i + 1} 次尝试的步骤" name="stepCode">${options(defs, choice.stepCode)}</select></label>
        <label>技术方法<select name="methodTech">${options(methods, choice.methodTech)}</select></label>
        <label>行为<input name="behavior" maxlength="64" value="${h(choice.behavior)}" placeholder="如 tap"></label>
        <label>目标键<input name="targetKey" maxlength="80" value="${h(choice.targetKey)}" placeholder="如 search_button"></label>
      </div>
    </article>`;
    }).join("");
}
/** 按修订时间显示审核记录和原因；撤回后仍可核对旧版本。 */
function historyHtml(state) {
    if (!state.history.length)
        return "";
    return `<details class="rv-history"><summary>复核历史（${state.history.length}）</summary>
    ${state.history.map(item => `<p><b>第 ${item.revision} 次 · ${item.operation === "bind" ? "确认" : "撤回"}</b>　${h(date(item.at))}　${h(item.name)} v${item.version}<br>${h(item.reason)}</p>`).join("")}</details>`;
}
/** 读取精确运行与当前修订。仅对服务端允许复核的本机数据绘制编辑界面。 */
export async function renderReview(main, c, catalog) {
    const id = c.params.get("review") ?? "";
    const [run, state] = await Promise.all([c.detail(id), reviewRun(id)]);
    if (!main.isConnected)
        return;
    if (run.chainId !== id || run.site !== state.review.site)
        throw new Error("运行与站点不一致，请返回原始列表。");
    const data = state.review;
    const existing = catalog.chains.filter(row => Object.values(catalog.reviewIndex ?? {}).includes(row.chainCode));
    const functions = [["shopping", "购物"], ["reservation", "预约"], ["other", "其他"]];
    main.classList.add("rv");
    main.innerHTML = `<a href="${returnLink(c)}">← ${c.params.get("from") === "timeline" ? "返回本站时间线" : "返回原始运行"}</a>
    <div class="sd-flex"><h2>核对归属 · #${h(id)}</h2><span class="rv-pill">${state.bound ? "已归属" : "待核对"}</span>
    ${state.bound ? `<a class="push" href="${c.link("logs", { logTab: "chains", chain: state.chainCode })}">查看该版本统计 →</a>` : ""}</div>
    <div class="rv-info"><b>${h(run.siteName)} · ${h(run.site)}</b>　${h(run.statusLabel)}　${h(run.methodLabel)} / ${h(run.strategy)}　${h(date(run.createdAt))} 记录
      <p>任务目标　${h(run.targetName || "未采集")}</p>
      ${run.failureSource ? `<p>失败记录　${h(run.failureSource)}</p>` : ""}
      <small>${h(state.basis)}</small></div>
    ${historyHtml(state)}
    <form>
      <div class="sd-flex"><h2>01　链路与版本</h2>
      ${existing.length ? `<label class="push">沿用已有版本 <select id="rv-existing"><option value="">手动填写</option>
        ${existing.map((r, i) => `<option value="${i}">${h(r.name)} · ${h(r.chainCode)}</option>`).join("")}</select></label>` : ""}</div>
      <div class="rv-meta">
        <label>业务分类<select name="functionCode">${options(functions, data.functionCode)}</select></label>
        <label>链路名称<input name="name" required maxlength="60" value="${h(data.name)}"></label>
        <label>稳定编码<input name="code" required maxlength="48" pattern="[a-z][a-z0-9_]{0,47}" title="小写字母开头，仅限小写字母、数字和下划线" value="${h(data.code)}"></label>
        <label>链路版本<input type="number" required name="version" min="1" max="9999" step="1" value="${data.version}"></label>
      </div>
      <small>编码以小写字母开头，可含数字和下划线。同一编码与版本的运行共用名称，流程变更时请递增版本。</small>
      <div class="sd-flex"><h2>02　逐次核对</h2><span data-progress></span>
        ${run.steps.length ? '<label class="push"><input type="checkbox" id="rv-filter"> 只看未归步</label>' : ""}</div>
      <p class="quiet">动作随标准步骤自动更新。技术方法按这一次操作的证据选择，不确定请留为未知。跨站对齐需要相同的步骤、行为和目标键。</p>
      <div class="rv-list">${attempts(c, run, state)}</div>
      <h2>03　复核结论</h2>
      <label>复核依据（必填，最多 500 字）<textarea required name="reason" maxlength="500" placeholder="记录任务目标、证据编号和修正原因。撤回时请写明撤回原因。"></textarea></label>
      <div class="rv-footer sd-flex"><span role="status"></span><span class="push"></span>
        ${state.bound ? '<button type="button" id="rv-revoke">撤回归属</button>' : ""}
        <button type="submit" class="primary">${state.bound ? "保存修订" : "确认归属"}</button></div>
    </form>`;
    const form = main.querySelector("form");
    const status = form.querySelector("[role=status]");
    const rows = [...form.querySelectorAll("[data-attempt]")];
    const filter = form.querySelector("#rv-filter");
    const existingSelect = form.querySelector("#rv-existing");
    /** 按名称取表单控件，避免 name 与原生表单属性重名。 */
    function field(name, host = form) {
        return host.querySelector(`[name="${name}"]`);
    }
    /** 从核对后的步骤重新统计，不改变原始映射或丢弃被筛选隐藏的行。 */
    function refresh() {
        let mapped = 0;
        for (const row of rows) {
            const code = field("stepCode", row).value;
            if (code)
                mapped++;
            row.querySelector("[data-action-label]").textContent = state.actions[code] ?? "未归类";
            row.hidden = !!filter?.checked && !!code;
        }
        form.querySelector("[data-progress]").textContent = `已归步 ${mapped} / ${rows.length} · 未归步 ${rows.length - mapped}`;
    }
    refresh();
    form.addEventListener("change", refresh);
    existingSelect?.addEventListener("change", () => {
        if (!existingSelect.value)
            return;
        const item = existing[Number(existingSelect.value)];
        const [, code, version] = item.chainCode.split(".");
        field("code").value = code;
        field("name").value = item.name;
        field("version").value = version.slice(1);
    });
    /** 只提交人工字段。撤回沿用原版归属；服务端冲突时保留用户输入供对照。 */
    async function save(revoke) {
        const reason = field("reason").value.trim();
        if (!reason) {
            status.textContent = "请填写复核依据。";
            field("reason").focus();
            return;
        }
        if (revoke && !window.confirm(`撤回运行 #${id} 的归属？该运行将退出链路统计，原始记录和复核历史保留。`))
            return;
        const body = {
            ...data, code: field("code").value, name: field("name").value, version: Number(field("version").value),
            functionCode: field("functionCode").value, reason,
            steps: rows.map((row, i) => ({ id: data.steps[i].id, stepCode: field("stepCode", row).value,
                methodTech: field("methodTech", row).value, behavior: field("behavior", row).value, targetKey: field("targetKey", row).value })),
        };
        const buttons = form.querySelectorAll("button");
        buttons.forEach(b => b.disabled = true);
        status.textContent = "正在保存…";
        try {
            const result = await reviewRun(id, revoke ? { ...data, reason, operation: "revoke" } : body);
            if (!main.isConnected)
                return;
            main.innerHTML = `<section class="rv-info" role="status"><h2>${result.bound ? "已确认归属" : "已撤回归属"} · #${h(id)}</h2>
        <p>${h(run.siteName)} · ${h(result.review.name)} v${result.review.version} · 第 ${result.review.revision} 次修订</p>
        <div class="sd-flex">${result.bound ? `<a class="primary" href="${c.link("logs", { logTab: "chains", chain: result.chainCode })}">查看该版本统计 →</a>` : ""}
        <a href="${returnLink(c)}">${c.params.get("from") === "timeline" ? "返回本站时间线" : "返回原始运行"}</a><a href="${c.link("logs", { ...Object.fromEntries(c.params), logTab: "chains", review: id })}">重新核对</a></div></section>`;
            window.scrollTo(0, 0);
        }
        catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
            buttons.forEach(b => b.disabled = false);
        }
    }
    form.onsubmit = event => { event.preventDefault(); void save(false); };
    form.querySelector("#rv-revoke")?.addEventListener("click", () => void save(true));
}
