import { detailUrl, escapeHtml as h, formatMs } from "../ui.js";
import { fetchChainCatalog } from "../api.js";
import { isRelated } from "./assets.js";
import { attemptUrl, when } from "./attempts.js";
import { date, scope, select, siteTitle, table } from "./shell.js";
import { pickStep } from "./step-select.js";
/** 读取路由中的运行主键（TEXT）；只去首尾空白，不做数字转换。 */
function runParam(params) {
    return (params.get("run") ?? "").trim();
}
/** 只根据旧库的错误文字给出候选分类，不把症状当根因。 */
function issueGroup(run) {
    if (run.chainId === "23" && run.site === "www.nitori-net.jp")
        return "输入与回读";
    const text = run.failureSource;
    if (/popup|弹窗|遮挡/i.test(text))
        return "界面干扰";
    if (/回读|输入|paste/i.test(text))
        return "输入与回读";
    if (/egress|网络|代理|timeout|ERR_|403/i.test(text))
        return "网络与访问";
    if (/渲染|页面|加载|命中|render/i.test(text))
        return "页面与结果";
    return "其他待分析";
}
/** 把同站候选问题按类型与原始原因码编组。处理笔记按证据组保存，不能回填到历史行。 */
function issues(main, c) {
    const groups = new Map();
    const method = c.params.get("tech");
    for (const r of c.runs.filter(r => r.status === "failed" && (!method || r.method === method))) {
        const group = issueGroup(r);
        const code = r.failureSource.match(/^([a-z0-9_-]{2,45}):/i)?.[1] ?? `运行 #${r.chainId}`;
        if (!groups.has(group))
            groups.set(group, new Map());
        const branch = groups.get(group);
        if (!branch.has(code))
            branch.set(code, []);
        branch.get(code).push(r);
    }
    const records = Array.from(groups.values()).flatMap(branch => Array.from(branch.values()));
    const requested = runParam(c.params);
    const hit = records.find(list => list.some(r => r.chainId === requested)) ?? records[0];
    const current = hit?.find(r => r.chainId === requested) ?? hit?.[0];
    main.className = "sd-split";
    main.innerHTML = `<aside><h2>问题树</h2>${scope(c)}${select("tech", "技术类型", [["", "全部方法"], ["GUI", "GUI"], ["DOM", "DOM"], ["API", "API"]], method ?? "")}
    ${Array.from(groups, ([group, branch]) => `<details open><summary>${h(group)}</summary><div class="sd-items">
      ${Array.from(branch, ([k, v]) => `<a href="${c.link("issues", { run: v[0].chainId, tech: method ?? "" })}" class="${hit === v ? "chosen" : ""}">${h(k)}<small>${v.length}</small></a>`).join("")}</div></details>`).join("")}</aside>
    <section class="sd-body"></section>`;
    const body = main.querySelector(".sd-body");
    if (!current) {
        body.innerHTML = "<h2>暂无符合条件的失败记录</h2>";
        return;
    }
    const key = issueGroup(current) + "/" + (current.failureSource.match(/^([a-z0-9_-]{2,45}):/i)?.[1] ?? current.chainId);
    const pending = current.chainId === "23" && current.site.includes("nitori");
    body.innerHTML = `<small>问题库 / ${h(siteTitle(c.site))} / 候选归类</small>
    <h1>${pending ? "S5 回读为空，原因待核实" : h(issueGroup(current))} · #${current.chainId}</h1>
    <div class="sd-tags"><span>${h(current.method)}</span><span>${h(current.strategy)}</span><span>待核实</span></div>
    <div class="sd-duo"><section><h3>原始记录</h3>
    ${pending ? '<p>末次断言未通过。S5 为候选归类，日志中的归因未经复验。</p>' : ""}
    <details ${pending ? "" : "open"}><summary>查看原始报错</summary><p class="sd-note">${h(current.failureSource || "没有采集到错误说明")}</p></details>
    <h3>处理方案与复验笔记</h3>
    <textarea aria-label="处理方案" placeholder="记录识别条件、补足方法和复验编号…">${h(c.lib.notes[key])}</textarea>
    <button class="primary" id="sd-note">保存在本机</button> <small role="status"></small></section>
    <section id="sd-failure"></section></div>
    <h2>关联运行</h2><p class="quiet">按失败现象与原因码归类，根因和复验结果需另行确认。</p>
    ${table("时间|运行|方法|结果|证据", hit.map(r => `<tr><td>${stamp(r)}</td><td><a href="${c.link("issues", { run: r.chainId, tech: method ?? "" })}">#${r.chainId}</a></td>
      <td>${h(r.method)}</td><td>${h(r.statusLabel)}</td><td><a href="${c.link("logs", { run: r.chainId })}">查看日志 ↗</a></td></tr>`).join(""))}`;
    body.querySelector("#sd-note").onclick = () => {
        const status = body.querySelector("[role=status]");
        try {
            c.save({ ...c.lib, notes: { ...c.lib.notes, [key]: body.querySelector("textarea").value } });
            status.textContent = "已保存";
        }
        catch (e) {
            status.textContent = String(e);
        }
    };
    loadRun(body.querySelector("#sd-failure"), c, current.chainId, (run) => {
        // 同一次运行可能先等待失败、随后恢复。优先展示最后的失败证据，完整尝试仍可从日志回放。
        const step = lastFailure(run) ?? run.steps.at(-1);
        return step ? inspect(c, run, step) : "<p>没有步骤记录</p>";
    });
}
/** 依照回放顺序找到最后一次失败或受阻的记录，未判定失败时不推断原因。 */
function lastFailure(run) {
    return [...run.steps].reverse().find(s => s.status === "failed" || s.status === "blocked" || Boolean(s.error));
}
/** 标明测试起止和库内时间的差别，未知开始时间不使用文件名推算。 */
function stamp(r) {
    return date(r.startedAt ?? r.createdAt) + (r.startedAt ? "" : "（记录）");
}
/** 按需载入一次运行，保留无步骤失败并允许请求错误后重试。 */
function loadRun(host, c, id, draw) {
    host.textContent = "正在读取运行证据…";
    void c.detail(id).then(run => { if (host.isConnected)
        host.innerHTML = draw(run); }).catch((e) => {
        host.textContent = String(e);
        const retry = document.createElement("button");
        retry.textContent = "重试";
        retry.onclick = () => loadRun(host, c, id, draw);
        host.append(retry);
    });
}
/** 只显示有来源的点位，指令目标和设备回报不能互相代替。 */
function point(p) { return p.present ? `(${p.x}, ${p.y})` : "未采集"; }
/** 阶段文案：操作前 / 操作后。 */
function stageLabel(after) { return after ? "操作后" : "操作前"; }
/** 查看同序号的实际图与控件信息。图层只画在操作前的原始尺寸图上。
 * 截图状态严格区分：无引用为 null（正常未拍）；有引用但不可读为 missing；引用回指为 cycle。
 * 异常状态必须给出原因、运行号、原序号与阶段，不能同时显示成“没有截图”。 */
export function inspect(c, run, s, after = false) {
    const { control, points } = s.replay;
    const shot = after ? s.replay.after : s.replay.before, rect = control.rect;
    const screen = control.screen;
    const stage = stageLabel(after);
    const position = `运行 #${run.chainId} · 原序号 seq ${s.seq} · ${stage}`;
    const shotUrl = shot?.url ?? "";
    const hasImage = Boolean(shot && shotUrl !== "");
    const canDraw = !after && hasImage && Boolean(screen && screen.width > 0 && screen.height > 0 && shot && shot.width === screen.width && shot.height === screen.height);
    const overlay = canDraw && screen ? `<svg viewBox="0 0 ${screen.width} ${screen.height}" aria-hidden="true">
    ${rect ? `<rect x="${rect.left}" y="${rect.top}" width="${rect.width}" height="${rect.height}" stroke="#1677ff" stroke-width="3" fill="none" vector-effect="non-scaling-stroke"/>` : ""}
    ${points.instruction.present ? `<circle cx="${points.instruction.x}" cy="${points.instruction.y}" r="${screen.width * 0.011}" fill="#ed7a13" stroke="white" stroke-width="3"/>` : ""}</svg>` : "";
    const indirect = shot !== null && (shot.kind === "indirect_next" || shot.kind === "indirect_prev");
    const shotBlock = shot && shotUrl !== ""
        ? `<a class="sd-photo" href="${h(shotUrl)}" target="_blank" rel="noopener"><img alt="${h(shot.kindLabel)} ${stage}" src="${h(shotUrl)}">${overlay}</a>
      <small class="shot-meta" data-shot-kind="${h(shot.kind)}">${h(shot.kindLabel)} · 来源 ${h(shot.source)} · ${h(shot.capturedAtLabel ?? "时间未采集")} · ${position}</small>
      ${indirect ? `<p class="sd-note" data-indirect="true">${h(shot.note)}</p>` : ""}`
        : shot
            ? `<div class="missing-shot" data-shot-state="${h(shot.kind)}" data-run="${run.chainId}" data-seq="${s.seq}" data-step-log="${h(s.id)}" data-stage="${after ? "after" : "before"}">
          <strong>${h(shot.kindLabel)}</strong><p>${h(shot.note)}</p><small>${position} · 来源 ${h(shot.source)}</small></div>`
            : `<p class="no-shot" data-shot-state="none" data-run="${run.chainId}" data-seq="${s.seq}" data-step-log="${h(s.id)}" data-stage="${after ? "after" : "before"}">本步骤没有截图</p>
        <small>${position} · 未截图属于正常情况</small>`;
    // 完整回放始终使用该次运行自己的路由站点（run.site），不从当前工作区站点推断，避免跨站记录被错站拦截。
    const replayHref = detailUrl(run.site || c.site.site, run.chainId, s.stepCode, {}, c.data.source, s.seq, s.id);
    return `<div class="sd-flex"><h3 data-step-log="${h(s.id)}">#${run.chainId} · seq ${s.seq}　${h(s.actionLabel)}</h3>
    <a class="push" href="${h(replayHref)}">完整回放 ↗</a></div>
    ${shotBlock}
    <dl><dt>步骤与判定</dt><dd>${h(s.stepCode ?? "未归步")} · ${h(s.statusLabel)}</dd>
    <dt>目标控件</dt><dd>${h(control.description || "未采集")}</dd>
    <dt>控件矩形</dt><dd>${rect ? `(${rect.left}, ${rect.top})　${rect.width} × ${rect.height}` : "未采集"}</dd>
    <dt>指令目标</dt><dd>${point(points.instruction)}</dd><dt>设备触点</dt><dd>${point(points.device)}</dd>
    <dt>控件定位依据</dt><dd>${h(control.locateBasis || "未采集")}</dd>
    <dt>耗时 / Token</dt><dd>${s.costMs === null ? "未采集" : formatMs(s.costMs)}　/　${s.tokenTotal.toLocaleString()}</dd>
    <dt>设备</dt><dd>${h(run.deviceModel || "未采集")}　${h(run.resolution)}</dd>
    <dt>浏览器 / 通道</dt><dd>${h(run.browser || "未采集")}　/　${h(run.channel || "未采集")}</dd>
    <dt>网络 / 模型</dt><dd>网络未采集　/　接口未提供模型</dd></dl>`;
}
/** 对照模板中的步骤开放单次复盘。无对应关系的事件保留时间、指令和原始回放。 */
function crossLink(c, run, step) {
    const node = c.lib.entries.find(e => e.kind === "step" && isRelated(e, step));
    const link = node ? `<a class="cr-open" href="${attemptUrl(c, { run, step, node })}">${h(node.name)} · 单次复盘 ↗</a>` : "暂无对应模板步骤";
    return `<div class="sd-flex cr-cross">${link}<small>${when(step)}　${h(step.replay.rawSource)}</small></div>`;
}
/** 在本站日志按运行主键显示归属。目录读取失败只影响归属列，时间线保持可用。 */
async function logAssignments(main, c) {
    const cells = main.querySelectorAll("[data-log-assignment]");
    if (!cells.length)
        return;
    try {
        const catalog = await fetchChainCatalog(c.data.source);
        if (!main.isConnected)
            return;
        const native = new Set(catalog.nativeRuns);
        const bindings = new Map(Object.entries(catalog.reviewIndex ?? {}));
        for (const cell of cells) {
            const id = cell.dataset.logAssignment;
            if (native.has(id)) {
                cell.textContent = "已有正式归属";
                continue;
            }
            if (!catalog.reviewIndex) {
                cell.textContent = "—";
                continue;
            }
            const code = bindings.get(id);
            const review = c.link("logs", { logTab: "chains", review: id, from: "timeline",
                day: c.params.get("day") ?? undefined, status: c.params.get("status") ?? undefined, q: c.params.get("q") ?? undefined,
                stepLog: c.params.get("run") === id ? c.params.get("stepLog") ?? undefined : undefined,
                seq: c.params.get("run") === id ? c.params.get("seq") ?? undefined : undefined });
            cell.innerHTML = `${code ? `<a href="${c.link("logs", { logTab: "chains", chain: code })}">${h(code)}</a>　` : ""}
        <a href="${review}">${code ? "复核" : "核对归属"} →</a>`;
        }
    }
    catch {
        cells.forEach(cell => { cell.textContent = "归属读取失败"; });
    }
}
/** 所有运行来自所选站点。筛选后同时约束列表和下方选中的时间线。 */
function logs(main, c) {
    const p = c.params, status = p.get("status") ?? "", q = p.get("q") ?? "", day = p.get("day") ?? "";
    const runs = c.runs.filter(r => (!status || (status === "empty" ? !r.stepsCount : r.status === status))
        && (!q || String(r.chainId) === q.replace(/^#/, "") || r.runId === q) && (!day || stamp(r).startsWith(day)));
    // 显式 run 参数必须在全量测试运行中按 chainLogId 精确字符串定位；未知运行明确提示，不静默回落到首条。
    const requested = runParam(p);
    const allRuns = c.data.testRuns ?? c.runs;
    const chosen = requested === "" ? runs[0] : allRuns.find(r => r.chainId === requested);
    const dates = [...new Set(c.runs.map(r => stamp(r).slice(0, 10)))];
    main.className = "log-timeline";
    main.innerHTML = `<div class="sd-flex sd-top">${scope(c)}
    ${select("day", "测试日期", [["", "全部日期"], ...dates.map(d => [d, d])], day)}
    ${select("status", "运行结果", [["", "全部结果"], ["success", "成功"], ["failed", "失败"], ["empty", "零步骤"]], status)}
    <form class="sd-flex push"><input type="search" placeholder="运行编号" aria-label="运行编号" value="${h(q)}"><button type="submit">查询</button></form></div>
    <div class="sd-flex"><small>北京时间 · ${runs.length} 次　缺少开始时间时标记为记录时间。</small>
    <a class="push" href="?view=matrix&source=${c.data.source}&logs=1">全站日志 ↗</a></div>
    <div class="sd-logtable">${table("开始时间|编号|任务 / 策略|方法|步骤|耗时|Token|结果|记录" + (c.data.taskCenter ? "|链路归属" : ""), runs.map(r => `<tr class="${chosen === r ? "chosen" : ""}">
      <td>${stamp(r)}</td><td><a href="${c.link("logs", { run: r.chainId, status, q, day })}">#${r.chainId}</a></td>
      <td class="sd-cut" title="${h(r.task || r.strategy)}">${h(r.task || r.strategy)}</td>
      <td>${h(r.method)}</td><td>${r.stepsCount}</td><td>${r.durationMs === null ? "—" : formatMs(r.durationMs)}</td><td>${r.tokenTotal.toLocaleString()}</td>
      <td class="${r.status === "success" ? "ok" : "warn"}">${h(r.statusLabel)}</td><td><a href="${c.link("logs", { run: r.chainId, status, q, day })}">展开 ↓</a></td>
      ${c.data.taskCenter ? `<td data-log-assignment="${h(r.chainId)}">读取中…</td>` : ""}</tr>`).join(""))}</div>
    <section id="sd-timeline"></section>`;
    void logAssignments(main, c);
    const search = main.querySelector("input");
    search.form.onsubmit = e => {
        e.preventDefault();
        c.go({ q: search.value.trim(), run: undefined, seq: undefined, stepLog: undefined });
    };
    // 右侧通过深链选中较早的运行时，滚动表格内部即可，避免改变整个页面的阅读位置。
    const logList = main.querySelector(".sd-logtable .sd-scroll");
    const selected = logList.querySelector("tr.chosen");
    if (selected)
        logList.scrollTop = selected.getBoundingClientRect().top - logList.getBoundingClientRect().top - 85;
    const timeline = main.querySelector("#sd-timeline");
    if (!chosen) {
        if (requested !== "") {
            timeline.innerHTML = `<div class="sd-note warn" role="alert" data-run-error="missing">未找到运行 #${h(requested)}（当前数据源不存在；不回落到其他运行）。</div>`;
        }
        return;
    }
    loadRun(timeline, c, chosen.chainId, run => {
        const pick = pickStep(run.steps, p, `运行 #${run.chainId}`);
        if (pick.kind === "invalid") {
            return `<div class="sd-note warn" role="alert" data-step-error="invalid">${h(pick.reason)}</div>`;
        }
        const s = pick.kind === "found" ? pick.item : ((run.status === "failed" ? lastFailure(run) : undefined) ?? run.steps[0]);
        if (!s)
            return `<div class="sd-note" role="alert">本次运行没有步骤记录。</div>`;
        return `<div class="sd-flex"><h2>运行 #${run.chainId} · ${h(siteTitle(c.site))}</h2>
      <a class="push" href="${c.replay(run.chainId, null, null, null)}">查看完整记录 ↗</a></div>
      <small>开始 ${date(chosen.startedAt)}　结束 ${date(chosen.endedAt)}　记录 ${date(run.createdAt)}　${h(run.deviceModel)}</small>
      ${run.failureSource ? `<p class="sd-note warn">${h(run.failureSource)}　<a href="${c.link("issues", { site: run.site || c.site.site, run: run.chainId })}">查看问题 ↗</a></p>` : ""}
      <div class="sd-duo"><section><h3>步骤时间线</h3>${table("时间|序号|步骤与操作|判定|耗时|Token", run.steps.map(t => `<tr class="${s.id === t.id ? "chosen" : ""}" data-step-log="${h(t.id)}"><td>${h(when(t).split(" ").at(-1))}</td><td>${t.seq}</td>
        <td><a data-step-log="${h(t.id)}" data-seq="${t.seq}" href="${c.link("logs", { run: run.chainId, status, q, day, stepLog: t.id, seq: t.seq })}">${h(t.stepCode)} ${h(t.actionLabel)}</a></td>
        <td>${h(t.statusLabel)}</td><td>${t.costMs === null ? "—" : formatMs(t.costMs)}</td><td>${t.tokenTotal.toLocaleString()}</td></tr>`).join(""))}</section>
        <section>${crossLink(c, run, s)}${inspect(c, run, s)}${s.instruction ? `<p class="sd-note">指令：${h(s.instruction)}</p>` : ""}${s.error ? `<p class="sd-note warn">报错：${h(s.error)}</p>` : ""}
        <a href="${c.link("pictures", { site: run.site || c.site.site, run: run.chainId, stepLog: s.id, seq: s.seq })}">查看图片库 ↗</a></section></div>`;
    });
}
/** 以运行和序号定位图库。只有服务端页面证据明确对应的截图才归入已确认的页面类型。 */
function pictures(main, c) {
    const p = c.params;
    const requested = runParam(p);
    const allRuns = c.data.testRuns ?? c.runs;
    // 显式 run 优先按字符串精确匹配（必要时跨站查全量），未知运行不回落首条；未指定时沿用本站观察链路。
    const run = requested !== ""
        ? (c.runs.find(r => r.chainId === requested) ?? allRuns.find(r => r.chainId === requested))
        : (c.runs.find(r => r.chainId === c.site.pages.home.observedChainId) ?? c.runs[0]);
    const phase = p.get("phase") === "after" ? "after" : "before";
    const kind = p.get("imageKind") ?? "";
    main.className = "sd-sites";
    main.innerHTML = `<div class="sd-flex sd-top"><h1>图片库</h1>${scope(c)}
    ${select("run", "运行", c.runs.map(r => [String(r.chainId), `#${r.chainId} · ${stamp(r).slice(0, 16)}`]), String(run?.chainId))}
    ${select("phase", "拍摄阶段", [["before", "操作前"], ["after", "操作后"]], phase)}</div>
    <div class="sd-tabs">${["", "主页", "列表页", "详情页", "待分类"].map(name => `<a class="${name === kind ? "on" : ""}" href="${c.link("pictures", { run: run?.chainId, phase, imageKind: name })}">${name || "全部"}</a>`).join("")}</div>
    <section id="sd-images">本站还没有运行记录。</section>`;
    if (!run) {
        if (requested !== "") {
            main.querySelector("#sd-images").innerHTML = `<div class="sd-note warn" role="alert" data-run-error="missing">未找到运行 #${h(requested)}（当前数据源不存在；不回落到其他运行）。</div>`;
        }
        return;
    }
    loadRun(main.querySelector("#sd-images"), c, run.chainId, r => {
        const stage = stageLabel(phase === "after");
        const pick = pickStep(r.steps, p, `运行 #${r.chainId}`);
        if (pick.kind === "invalid") {
            return `<div class="sd-note warn" role="alert" data-step-error="invalid">${h(pick.reason)}</div>`;
        }
        // null（正常未拍）不占图库位置；missing/cycle 有引用，必须保留在列表中并展示原因
        const list = r.steps.flatMap(s => {
            const match = Object.values(c.site.pages).find(cell => cell.observedChainId === run.chainId && (cell.observedStepLogId ? cell.observedStepLogId === s.id : cell.observedSeq === s.seq));
            const shot = s.replay[phase];
            if (!shot)
                return [];
            return [{ s, shot, name: phase === "before" && match?.status === "verified" ? match.pageLabel : "待分类" }];
        }).filter(x => !kind || kind === x.name);
        const requested = pick.kind === "found" ? pick.item.id : null;
        const target = requested !== null ? list.find(x => x.s.id === requested) : list[0];
        if (!target) {
            const reason = requested !== null
                ? `指定记录（step_log_id ${requested}）在${stage}没有截图（未截图属于正常情况）。`
                : `本次运行在${stage}没有截图（未截图属于正常情况）。`;
            return `<div class="sd-note" role="alert">${h(reason)}</div>`;
        }
        const phaseLink = (next) => c.link("pictures", { run: r.chainId, stepLog: target.s.id, seq: target.s.seq, phase: next, imageKind: kind });
        return `<div class="sd-flex sd-gallery-phase"><small>操作阶段</small>
      <a class="${phase === "before" ? "chosen" : ""}" href="${phaseLink("before")}">操作前</a>
      <a class="${phase === "after" ? "chosen" : ""}" href="${phaseLink("after")}">操作后</a></div>
      <div class="sd-duo"><section><h3>${h(siteTitle(c.site))} · ${list.length} 条记录</h3>
      <div class="sd-film">${list.map(({ s, shot, name }) => {
            const indirect = shot.kind === "indirect_next" || shot.kind === "indirect_prev";
            return `<a class="${s.id === target.s.id ? "chosen" : ""}" data-shot-state="${h(shot.kind)}" data-step-log="${h(s.id)}" data-seq="${s.seq}" href="${c.link("pictures", { run: r.chainId, stepLog: s.id, seq: s.seq, phase, imageKind: kind })}">
        ${shot.url
                ? `<img src="${h(shot.url)}" loading="lazy" alt="运行 #${r.chainId} seq ${s.seq} ${stage} ${h(shot.kindLabel)}">`
                : `<span class="film-missing"><strong>${h(shot.kindLabel)}</strong><p>${h(shot.note)}</p></span>`}
        <small>运行 #${r.chainId} · seq ${s.seq} · ${stage} · ${h(name)} · ${h(s.actionLabel)}</small>
        ${shot.url ? `<small class="shot-kind">${h(shot.kindLabel)}${indirect ? ` · 来源 ${h(shot.source)}` : ""}</small>` : ""}</a>`;
        }).join("")}</div></section>
      <section>${inspect(c, r, target.s, phase === "after")}<a href="${c.link("logs", { site: r.site || c.site.site, run: r.chainId, stepLog: target.s.id, seq: target.s.seq })}">对应日志 ↗</a></section></div>`;
    });
}
/** 切换证据视图时保持站点一致，各页面只读取与当前问题或运行有关的证据。 */
export function evidence(main, c) {
    if (c.page === "issues")
        return issues(main, c);
    if (c.page === "pictures")
        return pictures(main, c);
    logs(main, c);
}
