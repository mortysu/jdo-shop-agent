import { escapeHtml as h, formatMs } from "../ui.js";
import { siteTitle, table } from "./shell.js";
import { resolveMethod } from "./dictionary.js";
import { neighbours, numberOf } from "./chain-tree.js";
import { attemptUrl, related, testRows, when } from "./attempts.js";
import { inspect } from "./evidence.js";
import { pickStep } from "./step-select.js";
/** 为每个条件找配置上的直接上游。现场检查与链路输入不依赖其他步骤的产出。 */
function source(v, node, key) {
    if (node.guards?.includes(key))
        return "当前页面";
    if (node.kind === "step") {
        const prior = v.steps.slice(0, v.steps.indexOf(node)).reverse().find(s => s.give.includes(key));
        if (prior)
            return "步骤 " + numberOf(v.steps, prior);
        if (v.action.need.includes(key))
            return "动作入口";
    }
    const previous = v.actions.slice(0, v.actions.indexOf(v.action)).reverse().find(a => a.give.includes(key));
    return previous ? "动作 " + numberOf(v.actions, previous) + " 输出" : "链路输入";
}
/** 将参数要求和真实证据分列。上游断言属于页面证据，不能推断输入校验或正式前检已执行。 */
function checks(c, v, run) {
    const item = v.node;
    const keys = [...item.need, ...item.guards ?? []];
    const rows = keys.map(n => {
        const code = { "主页就绪": "S1", "列表页就绪": "S7", "回读一致": "S5" }[n];
        const first = run && related(v, run)[0]?.step;
        const prior = run && first ? run.steps.slice(0, run.steps.indexOf(first)) : [];
        const proof = code ? prior.reverse().find(s => s.stepCode === code && ["passed", "failed"].includes(s.status)) : undefined;
        const evidence = run ? (proof ? `<a href="${c.replay(run.chainId, proof.stepCode, proof.seq, proof.id)}">上游${h(proof.statusLabel)} · seq ${proof.seq} ↗</a>` : "未记录") : "—";
        const type = item.guards?.includes(n) ? "现场检查" : n.endsWith("就绪") ? "入口场景" : "输入数据";
        return `<tr><td>${type}</td><td>${h(n)}${n === "搜索词" ? "非空" : ""}</td><td>${source(v, item, n)}</td>
      <td>${evidence}</td><td>${h(n === "搜索词" ? "等待补充" : item.remedy || "暂停执行")}</td></tr>`;
    });
    if (keys.includes("搜索词"))
        rows.push("<tr><td>参数校验</td><td>搜索词为字符串</td><td>模板约定</td><td>未记录</td><td>暂停执行</td></tr>");
    return table("条件类型|必须满足|取值来源|本次证据|不满足时", rows.join(""));
}
/** 将动作内部的步骤逐行连到原记录，保留所有同位置尝试，动作末尾交接按模板明示。 */
export function handoff(c, v, run) {
    const next = v.actions[v.actions.indexOf(v.action) + 1];
    const rows = v.steps.map(s => {
        const items = run ? related(v, run, s) : [];
        const keys = [...s.need, ...s.guards ?? []];
        const results = items.map(a => `<a class="cr-result ${h(a.step.status)}" href="${attemptUrl(c, a)}">
      ${h(a.step.statusLabel)} · seq ${a.step.seq} ↗</a>`).join(" ");
        return `<tr><td><a href="${v.url(s)}">${numberOf(v.steps, s)}　${h(s.name)}</a></td>
      <td>${h(keys.join("、"))}</td><td>${[...new Set(keys.map(k => source(v, s, k)))].join(" + ")}</td>
      <td><div class="cr-evidence-links">${results || '<small>无匹配记录</small>'}</div></td><td>${h(s.give.join("、"))}</td></tr>`;
    }).join("");
    return `${neighbours(v)}<div class="sd-flex"><h2>${v.node === v.action ? "动作" : "步骤"}前置条件</h2>
    <small class="push">全部满足后执行</small></div>${checks(c, v, run)}
    <small>证据取自上游判定。未记录的检查仍需单独验证。</small>
    ${v.node === v.action ? `<div class="sd-flex"><h2>步骤衔接</h2><small>${v.steps.length} 步</small><small class="push">点击判定查看对应操作</small></div>
    ${v.action.primary ? "<p>当前配置使用动作整体方法。下表按逐步模板对照历史行为。</p>" : ""}
    <div class="cr-dependencies">${table("步骤|执行前必须满足|依据|操作判定 · 序号|本步输出", rows)}</div>
    <h2>动作出口</h2><div class="cr-handoff"><b>预期交接</b>　${h(v.action.give.join("　＋　"))}
    ${next ? `　→　<a href="${v.url(next)}">${numberOf(v.actions, next)}　${h(next.name)}</a>` : "　→　链路结束"}</div>` :
        `<h2>补足策略</h2><p>${h(v.node.remedy)}</p><h2>本次运行中的对应操作</h2>${testRows(c, run ? related(v, run) : [])}`}`;
}
/** 同屏区分历史尝试与字典参数。编辑仅改变模板，不能倒填步骤实参。 */
export function parameters(c, v, run) {
    const picked = resolveMethod(v.node);
    return `<div class="sd-flex"><h2>本次操作</h2><small>进入详情查看当时的参数和截图</small></div>
    ${testRows(c, run ? related(v, run) : [])}
    <div class="sd-flex"><h2>本站参数模板</h2><button class="push" data-edit="${v.node.id}">编辑方法与标签</button></div>
    ${v.node.methods.map(m => `<details class="cr-param" ${m === picked ? "open" : ""}>
    <summary>${h(m.name)}　${m.tech}${m === picked ? "　·　当前默认" : ""}</summary><pre>${h(JSON.stringify(m.params, null, 2))}</pre></details>`).join("")}`;
}
/** 用步骤日志内安全开放的字段显示当时的记录。原始载荷、密钥和私有推理均不导出。 */
function rawLog(a) {
    const { run: r, step: s } = a;
    const pairs = [
        ["运行", `#${r.chainId} · ${r.runId}`], ["步骤", `seq ${s.seq} · step_log_id ${s.id} · ${s.stepCode ?? "未归步"} · ${s.actionType}`],
        ["操作时间", when(s)], ["任务编号", s.taskId], ["记录来源", s.replay.rawSource], ["映射来源", s.mappingSource],
        ["映射依据", s.mappingNote], ["原指令", s.instruction], ["判定说明", s.replay.verification.note],
        ["报错", s.error], ["解析异常", s.replay.rawParseError], ["警告", s.replay.warnings.join("　")]
    ];
    return `<h2>原始日志</h2><small>仅展示本地只读接口提供的字段</small>
    <dl>${pairs.map(([k, val]) => `<dt>${h(k)}</dt><dd>${h(val || "—")}</dd>`).join("")}</dl>`;
}
/** 根据实际回放次序展示上下文和关联断言。相邻两条相同操作不自动认作重试、补足或复验。 */
function events(c, v, a) {
    const { step: s, run: r } = a;
    const pos = r.steps.indexOf(s);
    const verify = s.replay.verification;
    const rows = r.steps.filter((t, i) => Math.abs(i - pos) <= 2 || t.seq === verify.assertionSeq).map(t => `<tr class="${t === s ? "chosen" : ""}"><td>${when(t).split(" ").at(-1)}</td>
      <td><a data-step-log="${h(t.id)}" href="${c.link("logs", { run: r.chainId, stepLog: t.id, seq: t.seq })}">seq ${t.seq}</a></td>
      <td>${h(t.stepCode)} ${h(t.actionLabel)}</td><td><span class="cr-result ${h(t.status)}">${h(t.statusLabel)}</span></td><td>${formatMs(t.costMs)}</td></tr>`).join("");
    // 当前尝试的定位框属于可查证据，不能据此宣称初检通过或屏幕没有遮挡。
    const criteria = [...v.node.need, ...v.node.guards ?? []].map(n => {
        const rect = s.replay.control.rect;
        const evidence = n === "按钮矩形" && rect ? `位置已记录 · ${rect.width} × ${rect.height}` : source(v, v.node, n);
        return `<tr><td>${h(n)}</td><td>${evidence}</td><td>未记录</td><td>未记录</td></tr>`;
    }).join("");
    return `<div class="sd-flex"><h2>执行前检查</h2><small class="push">按当前模板核对</small></div>
    ${table("检查项|判断依据|初检|复验", criteria)}
    <div class="df-remedy"><div><b>预设补足方法</b>${h(v.node.remedy || "暂停")}</div>
    <div><b>复验仍未通过</b>暂停执行，记录问题</div></div>
    <div class="sd-flex"><h2>本次处理记录</h2><small class="push">${when(s).split(" ")[0]} · 北京时间</small></div>
    ${table("时间|序号|操作|判定|耗时", rows)}
    <p>展示相邻操作与关联断言。${verify.assertionSeq !== null ? `seq ${verify.assertionSeq} 为${verify.assertionRelation === "direct" ? "直接" : "间接"}关联。` : "无关联断言。"}</p>
    <p class="cr-verdict">${h(verify.note)}</p><a href="${c.link("logs", { run: r.chainId, stepLog: s.id, seq: s.seq })}">查看完整时间线 ↗</a>`;
}
/** 一次操作的证据页。只接受在同一运行且属于当前对象的原序号，过期链接绝不回退到另一张图。 */
export function review(c, v, run) {
    const attempts = related(v, run);
    const back = `<a class="cr-back" href="${v.url(v.action, "needs")}">← 返回动作</a>`;
    const pick = pickStep(attempts.map(x => x.step), c.params, `运行 #${run.chainId}`);
    if (pick.kind === "invalid")
        return `${back}<p class="cr-missing" role="alert">${h(pick.reason)}</p>`;
    if (pick.kind === "unspecified")
        return `${back}<p class="cr-missing">找不到与该节点匹配的原始序号，请重新选择记录。</p>`;
    const a = attempts.find(x => x.step.id === pick.item.id);
    if (!a)
        return `${back}<p class="cr-missing">找不到与该节点匹配的原始序号，请重新选择记录。</p>`;
    const s = a.step;
    const pane = c.params.get("pane") ?? "needs";
    const after = c.params.get("phase") === "after";
    const evidence = `<div class="sd-flex cr-phases"><h2>页面证据</h2>
    <a class="push" ${!after ? 'aria-current="true"' : ""} href="${attemptUrl(c, a, pane)}">操作前</a>
    <a ${after ? 'aria-current="true"' : ""} href="${attemptUrl(c, a, pane)}&amp;phase=after">操作后</a></div>${inspect(c, run, s, after)}`;
    const params = `<h2>执行参数</h2><p>历史运行策略　${h(run.strategy)} · ${h(run.methodLabel)}</p>
    <p>指令　${h(s.instruction || "未采集")}</p>
    <pre>${h(JSON.stringify({ 操作: s.actionType, 控件: s.replay.control, 点位: s.replay.points, 判定: s.replay.verification }, null, 2))}</pre>`;
    return `<article class="cr-detail"><div class="cr-path">${back}　/　${v.group}　/　${h(siteTitle(c.site))}　/　${v.title}　/　${h(v.action.name)}</div>
    <div class="sd-flex cr-heading"><h1>步骤 ${numberOf(v.steps, a.node)}　${h(a.node.name)}</h1>
      <div class="push cr-attempts"><strong>运行 #${h(run.chainId)}</strong>
      ${attempts.map(t => `<a data-seq="${t.step.seq}" data-step-log="${h(t.step.id)}" ${t === a ? 'aria-current="true"' : ""} href="${attemptUrl(c, t, pane)}${after ? "&amp;phase=after" : ""}">seq ${t.step.seq} <span class="cr-result ${h(t.step.status)}">${h(t.step.statusLabel)}</span></a>`).join("")}</div></div>
    <div class="cr-instruction"><b>执行指令</b><span>${h(s.instruction || "未采集")}</span><small>${h(when(s))} · ${formatMs(s.costMs)}</small></div>
    <div class="cr-review-nav">${neighbours(v)}<div class="sd-tabs">
    ${[["needs", "前置条件"], ["params", "执行参数"], ["images", "页面证据"], ["raw", "原始日志"]].map(([id, name]) => `<a class="${pane === id ? "on" : ""}" href="${attemptUrl(c, a, id)}${after ? "&amp;phase=after" : ""}">${name}</a>`).join("")}</div></div>
    <div class="cr-pair"><section>${pane === "raw" ? rawLog(a) : pane === "params" ? params : pane === "images" ?
        `<h2>操作前后对照</h2>${inspect(c, run, s, !after)}` : events(c, v, a)}</section><section>${evidence}</section></div></article>`;
}
