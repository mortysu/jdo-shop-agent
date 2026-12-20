import { escapeHtml as h, formatMs } from "../ui.js";
import { isRelated } from "./assets.js";
import { date, p75Ms, select, table } from "./shell.js";
/** 用操作自己的毫秒时间显示北京时间。缺少计时时明确标记，不使用建档时间补齐。 */
export function when(s) {
    const ms = s.replay.timing.start;
    return ms === null ? "时间未知" : date(new Date(ms).toISOString()) + "." + String(ms % 1000).padStart(3, "0");
}
/** 仅按已识别的业务行为定位，动作页逐步展开，不把一次操作计成一次动作成功。 */
export function related(v, run, node = v.node) {
    const scope = node.kind === "action" ? v.steps : [node];
    return run.steps.flatMap(step => {
        const target = scope.find(e => isRelated(e, step));
        return target ? [{ run, step, node: target }] : [];
    });
}
/** 所有详情入口同时携带本次运行的真实站点、对象、运行和原序号，避免错站深链。 */
export function attemptUrl(c, a, pane = "needs") {
    return c.link("chains", { site: a.run.site || c.site.site, id: a.node.id, tab: "attempt", run: a.run.chainId, stepLog: a.step.id, seq: a.step.seq, pane });
}
/** 以旧库暴露的原始行为和策略分组，避免把一个技术标签误认作某个方法版本。 */
function groupKey(a) {
    return [a.node.name, a.step.actionLabel, a.run.strategy || a.run.methodLabel].join(" · ");
}
/** 计算有原始计时的中位数；未记录耗时的样本不以零值代替。 */
function median(times) {
    const values = times.filter((v) => v !== null).sort((a, b) => a - b);
    return values.length ? (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2 : null;
}
/** 用原始操作状态统计判定覆盖范围。仅以明确通过和失败的操作计算通过率。 */
function distribution(items) {
    const passed = items.filter(a => a.step.status === "passed").length;
    const failed = items.filter(a => a.step.status === "failed").length;
    const decided = passed + failed;
    const times = items.map(a => a.step.costMs);
    return `<div class="cr-distribution">
    <div><small>已判定通过率</small><b>${decided ? (100 * passed / decided).toFixed(1) + "%" : "—"}</b>
    <span>已判定 ${decided} / ${items.length} 次</span></div>
    <div><small>操作判定</small><div class="cr-counts"><span>通过 <b>${passed}</b></span><span>失败 <b>${failed}</b></span>
    <span>待验证或受阻 <b>${items.length - decided}</b></span></div>
    <div class="cr-ratio" aria-hidden="true"><progress value="${passed}" max="${items.length || 1}"></progress><progress value="${decided}" max="${items.length || 1}"></progress></div></div>
    <div><small>耗时中位数 · P50</small><b>${formatMs(median(times))}</b></div>
    <div><small>耗时 · P75</small><b>${formatMs(p75Ms(times))}</b></div></div>`;
}
/** 用已判定的操作作分母。连胜、重试与排名都需要独立任务和方法版本，旧记录不足以推导。 */
function compare(c, v, items) {
    const groups = new Map();
    for (const entry of items) {
        const key = groupKey(entry);
        if (!groups.has(key))
            groups.set(key, []);
        groups.get(key).push(entry);
    }
    const rows = Array.from(groups, ([key, list]) => {
        const passed = list.filter(a => a.step.status === "passed").length;
        const failed = list.filter(a => a.step.status === "failed").length;
        const known = passed + failed;
        const pct = known ? passed / known * 100 : null;
        const times = list.map(a => a.step.costMs);
        const avg = list.reduce((sum, a) => sum + a.step.tokenTotal, 0) / list.length;
        return `<tr><td>${h(key)}</td><td>${list.length}</td><td>${passed} / ${known}</td>
      <td>${pct === null ? "—" : `${pct.toFixed(1)}%<meter value="${pct}" max="100"></meter>`}</td>
      <td>${list.length - known}</td><td>${formatMs(median(times))}</td><td>${formatMs(p75Ms(times))}</td>
      <td>${avg.toLocaleString("zh-CN", { maximumFractionDigits: 1 })}</td><td>—</td><td>—</td><td>—</td></tr>`;
    }).join("");
    const current = v.node.methods.find(m => m.id === v.node.primary);
    const cols = "操作与运行策略|次数|通过 / 已判定|通过率|待验或受阻|P50 耗时|P75 耗时|平均 Token|连胜|重试率|评分";
    return `${distribution(items)}<div class="sd-flex"><h2>实测统计</h2><small>本站历史操作 · 按行为与策略分组</small>
    <details class="cr-columns push"><summary>对比列</summary><div>
    ${cols.split("|").slice(1).map((name, i) => `<label><input type="checkbox" checked data-col="${i + 2}"> ${name}</label>`).join("")}
    </div></details></div>
    <div class="cr-metrics">${table(cols, rows)}</div>
    <p class="quiet">通过率只统计已判定的操作，耗时只统计有计时的记录。缺少方法版本或任务关联的指标显示为 —。</p>
    <div class="cr-recommend"><div class="sd-flex"><h2>推荐方案</h2><span class="quiet">探索中</span>
      <a class="push" href="${v.url(v.node, "params")}">查看方法参数 ↗</a></div>
      <div class="sd-flex"><b>当前配置</b><strong>${h(current?.name ?? "逐步指定")}</strong>
      <span class="quiet">历史版本与设备布局未对齐，暂不自动排名。</span></div>
      <div class="sd-flex cr-options">${v.node.methods.map(m => `<span class="${m === current ? "cr-current" : ""}"><small data-tech="${m.tech}">${m.tech}</small> ${h(m.name)}</span>`).join("")}
      <button class="push" data-edit="${v.node.id}">编辑方法与标签</button></div></div>`;
}
/** 展示每条操作的时间、设备、计量和证据，方法归属不明时仅显示运行策略。 */
export function testRows(c, items) {
    return `<div class="cr-tests">${table("操作时间 ↓|运行 / 原序号|操作|机型|耗时|Token|判定|证据", items.map(a => {
        const { step: s, run: r } = a;
        return `<tr><td title="${when(s)}">${when(s).replace(/^\d{4}-/, "")}</td>
      <td>#${r.chainId} · ${s.seq}</td><td>${h(s.actionLabel)}</td><td>${h(r.deviceModel || "未采集")}</td>
      <td>${formatMs(s.costMs)}</td><td>${s.tokenTotal.toLocaleString()}</td>
      <td><span class="cr-result ${h(s.status)}">${h(s.statusLabel)}</span></td>
      <td><a data-log="${r.chainId}-${s.seq}" data-step-log="${h(s.id)}" href="${attemptUrl(c, a)}">详情 ↗</a></td></tr>`;
    }).join(""))}</div>`;
}
/** 显示统计和逐次记录。按需读取当前站点，局部请求失败时保留其他历史并明确样本缺口。 */
export async function historyPanel(host, c, v, tab) {
    const list = [];
    const missing = [];
    const period = c.params.get("period") ?? "";
    const cutoff = period ? Date.now() - Number(period) * 86400000 : 0;
    for (const r of c.runs) {
        if (!host.isConnected)
            return;
        if (!r.stepsCount)
            continue;
        try {
            const run = await c.detail(r.chainId);
            list.push(...related(v, run).filter(a => !cutoff || (a.step.replay.timing.start ?? 0) >= cutoff));
        }
        catch {
            missing.push(r.chainId);
        }
    }
    if (!host.isConnected)
        return;
    list.sort((a, b) => (b.step.replay.timing.start ?? 0) - (a.step.replay.timing.start ?? 0));
    const header = `<div class="sd-flex cr-period"><small>本站 · ${list.length} 条相关操作 · 北京时间</small>
    ${select("period", "统计时间", [["", "全部时间"], ["7", "近 7 天"], ["30", "近 30 天"]], period)}</div>
    ${missing.length ? `<p class="warn">部分记录读取失败　#${missing.join("、#")} <button data-reload>重试</button></p>` : ""}`;
    if (tab === "issues") {
        const bad = list.filter(a => a.step.status === "failed" || a.step.status === "blocked");
        host.innerHTML = header + `<h2>关联问题 · ${bad.length} 条异常操作</h2>
      <p>按当前节点的失败与受阻记录筛选，包含最终成功运行中的异常。根因与修复关系待复核。</p>
      ${testRows(c, bad)}<p><a href="${c.link("issues")}">查看本站运行级问题 ↗</a></p>`;
        return;
    }
    const options = [["", "全部运行"], ...c.runs.map(r => [String(r.chainId), `#${r.chainId} · ${r.method}`])];
    const filter = c.params.get("sample") ?? "";
    const filtered = list.filter(a => !filter || String(a.run.chainId) === filter);
    const expand = tab === "tests" || !!filter;
    host.innerHTML = header + (tab === "methods" ? compare(c, v, list) : "") + `<div class="sd-flex"><h2>测试记录</h2>
    ${select("sample", "按运行筛选记录", options, filter)}
    <a class="push" href="${c.link("chains", { id: v.node.id, run: v.run?.chainId, tab: tab === "tests" ? "methods" : "tests", period })}">${tab === "tests" ? "返回方法对比" : "全部 " + list.length + " 条 →"}</a></div>
    ${testRows(c, expand ? filtered : filtered.slice(0, 6))}`;
    // 只改变对照表的展示列。原始记录和统计分母不受隐藏列影响。
    for (const input of host.querySelectorAll("[data-col]")) {
        input.onchange = () => host.querySelectorAll(`.cr-metrics tr > :nth-child(${input.dataset.col})`)
            .forEach(cell => cell.hidden = !input.checked);
    }
}
