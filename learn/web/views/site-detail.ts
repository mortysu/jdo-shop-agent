import {
  fetchRun,
  fetchSiteDetail,
  type HistoryRun,
  type MatrixFilters,
  type RunDetail,
  type SiteDetailResponse,
  type SourceKind,
  type StepGroupView,
  type StepReplay,
  type StepView,
} from "../api.js";
import { buildOverlaySvg, imagePixelFromClient, renderCandidateResult, type OverlayState } from "../replay.js";
import { pickStep } from "../studio/step-select.js";
import {
  applyFiltersToParams,
  attemptMeta,
  detailUrl,
  errorHtml,
  escapeHtml,
  filtersFromParams,
  groupClass,
  loadingHtml,
  matrixUrl,
  topbar,
  truncate,
} from "../ui.js";

interface DetailState {
  selectedId: string;
  selectedGroup: string | null;
  side: "before" | "after";
  zoom: number;
  overlay: OverlayState;
  tab: "current" | "success" | "failed";
  candidate: { width: number; height: number } | null;
}

/** 链接指定的运行解析结果：命中则用指定运行，未传则用默认，传错给明确提示。 */
type RunSelection =
  | { kind: "specified"; chainId: string }
  | { kind: "default" }
  | { kind: "invalid"; reason: string };

const ZOOM_STEPS = [1, 1.5, 2, 3, 4];

/** 缺失值统一占位。 */
function missing(text = "尚未采集"): string {
  return `<span class="missing">${escapeHtml(text)}</span>`;
}

/** 来源小字。 */
function sourceNote(text: string): string {
  return `<div class="source-note">来源：${escapeHtml(text)}</div>`;
}

/** 生成固定顶部栏中的运行元信息。 */
function renderDetailHeader(siteData: SiteDetailResponse, run: RunDetail, filters: MatrixFilters, source: SourceKind): string {
  const site = siteData.site;
  const backHref = matrixUrl(filters, source);
  return `
    <header class="detail-header">
      <div class="detail-header-main">
        <a class="back-link" href="${escapeHtml(backHref)}" data-back-matrix>← 返回站点矩阵（保留筛选）</a>
        <div class="detail-title-row">
          <div>
            <h1>${escapeHtml(run.siteName)} <span class="domain-inline">${escapeHtml(run.site)}</span></h1>
            <div class="detail-tags">
              <span class="tag">${escapeHtml(site.categoryGroup === "reservation" ? "预约" : site.categoryGroup === "shopping" ? "购物" : "其他")}</span>
              <span class="tag">${escapeHtml(run.purposeLabel)}</span>
              <span class="tag tag-method">${escapeHtml(run.methodLabel)}</span>
              <span class="tag tag-version">路径版本 ${escapeHtml(run.methodologyVersion || "尚未采集")}</span>
              <span class="run-badge ${run.status === "success" ? "run-success" : "run-failed"}">运行 #${run.chainId} · ${escapeHtml(run.statusLabel)}</span>
            </div>
          </div>
          <div class="run-id" title="${escapeHtml(run.runId)}">run_id ${escapeHtml(run.runId)}</div>
        </div>
        <div class="meta-grid">
          <div><span>目标终点</span><strong title="来源：该次运行 plan.json 里的真实任务声明（cases[].name）；没有声明时显示未知，不按固定步骤猜">${escapeHtml(run.targetName ?? "未知")}</strong></div>
          <div><span>环境</span><strong>${escapeHtml(run.deviceModel || "设备尚未采集")} · ${escapeHtml(run.browser || "浏览器尚未采集")}</strong></div>
          <div><span>分辨率 / DPR</span><strong>${escapeHtml(run.resolution || "尚未采集")} · DPR ${run.dpr > 0 ? run.dpr.toFixed(3) : "尚未采集"}</strong></div>
          <div><span>运行时间</span><strong>${escapeHtml(run.createdAtLabel)}</strong></div>
          <div><span>路径版本</span><strong>${escapeHtml(run.methodologyVersion || "尚未采集")}</strong></div>
          <div><span>运行编号</span><strong>#${run.chainId}</strong></div>
        </div>
        ${run.failureSource ? `<div class="notice notice-error"><strong>最近障碍</strong>：${escapeHtml(run.failureSource)}</div>` : ""}
      </div>
    </header>
  `;
}

/** 生成步骤栏 S1–S10。 */
function renderRail(groups: StepGroupView[], selectedGroup: string | null): string {
  return `
    <div class="rail-title">固定步骤 <span>S1–S10</span></div>
    <div class="rail-list">
      ${groups
        .map((group) => {
          const active = group.code === selectedGroup ? "active" : "";
          const disabled = group.steps.length === 0 ? "disabled" : "";
          const attempts = group.attemptSeqs.length > 1 ? `<span class="rail-attempts">${group.attemptSeqs.length} 次尝试</span>` : "";
          return `
            <button class="rail-item ${groupClass(group.status)} ${active}" type="button" data-group="${escapeHtml(group.code)}" ${disabled} title="${escapeHtml(group.note)}">
              <span class="rail-code">${escapeHtml(group.code)}</span>
              <span class="rail-body">
                <span class="rail-name">${escapeHtml(group.name)}</span>
                <span class="rail-status">${escapeHtml(group.statusLabel)}${group.steps.length > 0 ? ` · seq ${escapeHtml(group.steps.join(", "))}` : ""}</span>
              </span>
              ${attempts}
            </button>
          `;
        })
        .join("")}
    </div>
    <p class="rail-note">步骤由动作语义映射；未执行与待验证不会自动填成通过。</p>
  `;
}

/** 生成右侧证据面板。 */
function renderEvidence(step: StepView): string {
  const r = step.replay;
  const c = r.control;
  const v = r.verification;
  const mappingClass = r.mappingSource === "manual" ? "badge-manual" : r.mappingSource === "rule" ? "badge-rule" : r.mappingSource === "recorded" ? "badge-recorded" : "badge-pending";
  const mappingLabel = r.mappingSource === "manual" ? "人工确认" : r.mappingSource === "rule" ? "规则推断" : r.mappingSource === "recorded" ? "日志快照" : "待确认";
  const relationLabel = v.assertionRelation === "direct" ? "直接证据" : v.assertionRelation === "indirect" ? "间接证据" : "无后续断言";
  const relationClass = v.assertionRelation === "direct" ? "badge-direct" : v.assertionRelation === "indirect" ? "badge-indirect" : "badge-pending";
  const rectText = c.rect
    ? `left ${c.rect.left} · top ${c.rect.top} · ${c.rect.width}×${c.rect.height}`
    : missing();
  const screenText = c.screen ? `${c.screen.width}×${c.screen.height}` : missing();
  const normalizedText = c.normalized ? `(${c.normalized.x.toFixed(4)}, ${c.normalized.y.toFixed(4)})` : missing("无可用坐标");
  const dprText = c.dpr !== null ? c.dpr.toFixed(3) : missing();
  const contentText = c.contentArea ? `${c.contentArea.width}×${c.contentArea.height}` : missing();
  const pointRow = (label: string, point: typeof r.points.plan, kind: string): string => `
    <div class="point-row">
      <span class="point-key">${escapeHtml(label)}</span>
      <span class="point-value">${point.present && point.x !== null && point.y !== null ? `(${point.x}, ${point.y})` : `<span class="missing">${escapeHtml(kind)}</span>`}</span>
      <span class="point-source">${escapeHtml(point.source)} · 置信度 ${escapeHtml(point.confidence)}</span>
    </div>
  `;
  const warnings = r.warnings.length
    ? `<ul class="warn-list">${r.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul>`
    : `<p class="muted">暂无数据质量告警。</p>`;
  return `
    <div class="panel-heading">
      <h2>方法与验证证据</h2>
      <span class="badge ${mappingClass}">${escapeHtml(mappingLabel)}</span>
    </div>
    <section class="evidence-block">
      <h3>动作与映射</h3>
      <dl class="kv">
        <dt>步骤</dt><dd>${r.stepCode ? `${escapeHtml(r.stepCode)} ${escapeHtml(r.stepName ?? "")}` : "未归步"}</dd>
        <dt>动作</dt><dd>${escapeHtml(r.actionLabel)} · <code>${escapeHtml(r.actionType)}</code></dd>
        <dt>尝试编号</dt><dd>seq ${r.seq}${r.taskId ? ` · task ${escapeHtml(r.taskId.slice(0, 8))}…` : ""}</dd>
        <dt>映射依据</dt><dd>${escapeHtml(r.mappingNote)}</dd>
        <dt>开始时间</dt><dd>${escapeHtml(r.timing.startLabel ?? "时间未知")}</dd>
        <dt>本步耗时</dt><dd>${r.timing.costMs === null ? missing() : `${r.timing.costMs} ms`}</dd>
      </dl>
      <p class="instruction-text">${escapeHtml(r.instruction)}</p>
    </section>

    <section class="evidence-block">
      <h3>控件与坐标</h3>
      <dl class="kv">
        <dt>控件文字 / 定位描述</dt><dd>${escapeHtml(c.description)}</dd>
        <dt>控件角色</dt><dd>${c.role ? escapeHtml(c.role) : missing()} <span class="inline-note">${escapeHtml(c.roleNote)}</span></dd>
        <dt>控件矩形</dt><dd>${rectText}${c.rect ? sourceNote(c.rect.source) : ""}</dd>
        <dt>屏幕尺寸</dt><dd>${screenText}</dd>
        <dt>内容区尺寸</dt><dd>${contentText} <span class="inline-note">${escapeHtml(c.contentAreaNote)}</span></dd>
        <dt>坐标单位</dt><dd>${escapeHtml(c.coordinateUnit)}</dd>
        <dt>DPR</dt><dd>${dprText}${sourceNote(c.dprSource)}</dd>
        <dt>归一化比例</dt><dd>${normalizedText}${sourceNote(c.normalizedSource)}</dd>
        <dt>坐标基准</dt><dd>${escapeHtml(c.basis)}</dd>
        <dt>定位依据</dt><dd>${escapeHtml(c.locateBasis)}</dd>
      </dl>
      <div class="point-table">
        ${pointRow("计划点", r.points.plan, "无计划点")}
        ${pointRow("指令目标点", r.points.instruction, "无坐标")}
        ${pointRow("设备实际回报点", r.points.device, "无设备回报")}
      </div>
      <p class="inline-note">指令目标点来自执行动作参数，不等于设备实际触点；后台只回放，不会向设备发送点击。</p>
    </section>

    <section class="evidence-block">
      <h3>预期与回读</h3>
      <dl class="kv">
        <dt>预期结果</dt><dd>${v.expected ? escapeHtml(v.expected) : missing()}${sourceNote(v.expectedSource)}</dd>
        <dt>回读值</dt><dd>${v.readback ? escapeHtml(v.readback) : missing()}${sourceNote(v.readbackSource)}</dd>
        <dt>后续断言</dt><dd>${v.assertionSeq !== null ? `<button class="link-btn" type="button" data-select-step="${escapeHtml(v.assertionStepId ?? "")}" data-select-seq="${v.assertionSeq}">查看 seq ${v.assertionSeq}</button>` : missing("无")} <span class="badge ${relationClass}">${escapeHtml(relationLabel)}</span></dd>
        <dt>验证结论</dt><dd><span class="attempt-badge ${attemptMeta(r.status).className}">${attemptMeta(r.status).icon} ${escapeHtml(r.statusLabel)}</span></dd>
      </dl>
      <p class="inline-note">${escapeHtml(v.note)}</p>
    </section>

    <section class="evidence-block">
      <h3>数据质量与截图来源</h3>
      <div class="shot-source-grid">
        <div><strong>前图</strong>：${r.before ? `${escapeHtml(r.before.kindLabel)} · ${escapeHtml(r.before.source)}<br><span class="inline-note">${escapeHtml(r.before.note)}</span>` : `<span class="inline-note">本步骤没有截图</span>`}</div>
        <div><strong>后图</strong>：${r.after ? `${escapeHtml(r.after.kindLabel)} · ${escapeHtml(r.after.source)}<br><span class="inline-note">${escapeHtml(r.after.note)}</span>` : `<span class="inline-note">本步骤没有截图</span>`}</div>
      </div>
      <div class="conflict-box ${r.dbConflict.hasConflict ? "has-conflict" : ""}">
        <strong>${r.dbConflict.hasConflict ? "库图不一致" : "库图一致性"}</strong>
        <p>${escapeHtml(r.dbConflict.note)}</p>
      </div>
      <div class="source-line">raw 来源：${escapeHtml(r.rawSource)}${r.rawParseError ? ` · 解析问题：${escapeHtml(r.rawParseError)}` : ""}</div>
      ${warnings}
    </section>
  `;
}

/** 生成时间线（实际执行顺序）与历史成功/近期失败列表。 */
function renderTimeline(
  run: RunDetail,
  state: DetailState,
  selectedStep: StepView,
  filters: MatrixFilters,
  source: SourceKind,
): string {
  const tab = state.tab;
  const tabs = `
    <div class="timeline-tabs" role="tablist" aria-label="动作时间线">
      <button type="button" class="timeline-tab ${tab === "current" ? "active" : ""}" data-tab="current">本次运行（${run.steps.length}）</button>
      <button type="button" class="timeline-tab ${tab === "success" ? "active" : ""}" data-tab="success">历史成功</button>
      <button type="button" class="timeline-tab ${tab === "failed" ? "active" : ""}" data-tab="failed">近期失败</button>
    </div>
  `;
  if (tab === "current") {
    const chips = run.steps
      .map((step) => {
        const active = step.id === selectedStep.id ? "active" : "";
        const meta = attemptMeta(step.status);
        const code = step.stepCode ?? "未归步";
        const attemptMark = step.stepCode === "S6" && (step.actionType === "tap" || step.actionType === "input") ? `<span class="attempt-mark">尝试</span>` : "";
        return `
          <button type="button" class="timeline-chip ${active}" data-seq="${step.seq}" data-step-log="${escapeHtml(step.id)}" title="${escapeHtml(step.instruction)}">
            <span class="chip-time">${escapeHtml(step.orderLabel)}</span>
            <span class="chip-seq">seq ${step.seq}</span>
            <span class="chip-code">${escapeHtml(code)}</span>
            ${attemptMark}
            <span class="chip-action">${escapeHtml(step.actionLabel)}</span>
            <span class="chip-status ${meta.className}">${meta.icon} ${escapeHtml(step.statusLabel)}</span>
            ${step.orderUncertain ? `<span class="uncertain">顺序不确定</span>` : ""}
          </button>
        `;
      })
      .join("");
    return `
      ${tabs}
      <div class="timeline-note">按实际执行时间、同组事件先后和稳定 ID 排序；seq 只作为稳定编号，不当步骤号。</div>
      <div class="timeline-list">${chips}</div>
    `;
  }
  const history = run.history.filter((item) => (tab === "success" ? item.status === "success" : item.status === "failed"));
  if (history.length === 0) {
    return `${tabs}<div class="empty-inline">${tab === "success" ? "暂无其他历史成功运行。" : "暂无近期失败运行。"}</div>`;
  }
  const items = history
    .map((item: HistoryRun) => {
      // 历史链接只指定站点、运行、筛选和数据源，不写 step / seq：
      // 多数历史运行没有 S6（只有 S1 或未归类步骤），硬写 step=S6 会被定位校验正确拒绝。
      // 详情页按 defaultStepId 选记录：有 S6 时取最近一次提交尝试，没有时打开该运行的可用记录。
      const href = detailUrl(run.site, item.chainId, null, filters, source);
      const attempts = item.s6Attempts.length > 0 ? `S6 提交动作 seq ${item.s6Attempts.join("、")}` : "未映射到 S6 提交动作";
      return `
        <a class="history-item" href="${escapeHtml(href)}" data-history-run="${item.chainId}">
          <span class="history-top"><strong>运行 #${item.chainId}</strong><span class="run-badge ${item.status === "success" ? "run-success" : "run-failed"}">${escapeHtml(item.statusLabel)}</span><span class="muted">${escapeHtml(item.createdAtLabel)}</span></span>
          <span class="history-note">${escapeHtml(item.note)} · ${escapeHtml(attempts)}</span>
          ${item.failureSource ? `<span class="history-issue">${escapeHtml(truncate(item.failureSource, 100))}</span>` : ""}
        </a>
      `;
    })
    .join("");
  return `${tabs}<div class="timeline-note">同站历史仅作参考；不同运行的证据不互相填充。</div><div class="history-list">${items}</div>`;
}

/** 解析链接里的 run 参数：必须是本站、当前数据源下的运行；传错、跨站、找不到都不悄悄换运行。 */
export function resolveRequestedRun(siteData: SiteDetailResponse, params: URLSearchParams): RunSelection {
  const raw = params.get("run");
  if (raw === null || raw.trim() === "") return { kind: "default" };
  // TEXT 主键按字符串精确匹配：非数字编号、前导零与历史数字链接都不做 Number 转换。
  const requested = raw.trim();
  const matched = siteData.runs.find((item) => item.chainId === requested);
  if (!matched) {
    return {
      kind: "invalid",
      reason: `运行 #${requested} 不属于站点 ${siteData.site.site} 或当前数据源中不存在`,
    };
  }
  return { kind: "specified", chainId: matched.chainId };
}

/** 链接指定的步骤定位解析结果：明确指定且有效 / 未指定 / 明确指定但无效。 */
export type StepTarget =
  | { kind: "specified"; stepId: string; seq: number; stepCode: string | null }
  | { kind: "unspecified" }
  | { kind: "invalid"; reason: string };

/**
 * 解析链接里的 stepLog / seq / step 参数，决定打开运行里的哪一条记录。
 * - stepLog（step_log_id）优先，按字符串精确定位；同时给出 seq 时必须一致；
 * - 只给 seq 时仅当该 seq 唯一对应一条记录才命中，重复即报歧义并列出候选，不回落第一条；
 * - 空参数视为未指定；只传 step 时取该步骤组最后一条记录；
 * - 明确指定但无效时返回 invalid，调用方必须提示，禁止悄悄换成别的记录。
 */
export function resolveStepTarget(run: RunDetail, params: URLSearchParams): StepTarget {
  const rawStep = params.get("step");
  const hasStep = rawStep !== null && rawStep.trim() !== "";
  const pick = pickStep(run.steps, params, `运行 #${run.chainId}`);
  if (pick.kind === "invalid") return { kind: "invalid", reason: pick.reason };
  if (pick.kind === "unspecified") {
    if (!hasStep) return { kind: "unspecified" };
    const group = run.stepGroups.find((item) => item.code === rawStep);
    if (!group || group.steps.length === 0) {
      return { kind: "invalid", reason: `运行 #${run.chainId} 没有步骤 ${rawStep} 的记录` };
    }
    const lastId = group.stepIds[group.stepIds.length - 1];
    const step = lastId !== undefined ? run.steps.find((item) => item.id === lastId) : undefined;
    if (!step) {
      return { kind: "invalid", reason: `运行 #${run.chainId} 的步骤 ${rawStep} 缺少可定位的 step_log_id` };
    }
    return { kind: "specified", stepId: step.id, seq: step.seq, stepCode: group.code };
  }
  const step = pick.item;
  if (hasStep && step.stepCode !== rawStep) {
    return {
      kind: "invalid",
      reason: `运行 #${run.chainId} 的序号 ${step.seq}（step_log_id ${step.id}）属于步骤 ${step.stepCode ?? "未归类"}，与链接指定的步骤 ${rawStep} 不一致`,
    };
  }
  return { kind: "specified", stepId: step.id, seq: step.seq, stepCode: step.stepCode };
}

/** 默认打开的记录：优先 S6 最近一次提交尝试的主键，其次 S6 最后一条，再次运行的第一条。 */
export function defaultStepId(run: RunDetail): string | undefined {
  const s6 = run.stepGroups.find((group) => group.code === "S6");
  const fromGroup = s6?.attemptStepIds[s6.attemptStepIds.length - 1] ?? s6?.stepIds[s6.stepIds.length - 1];
  return fromGroup ?? run.steps[0]?.id;
}

/** 渲染指定记录无法打开时的占位页；说明原因，并提供打开该运行默认记录与返回矩阵的出口。 */
function renderStepUnavailable(
  root: HTMLElement,
  siteData: SiteDetailResponse,
  run: RunDetail,
  reason: string,
  filters: MatrixFilters,
  source: SourceKind,
): void {
  const defaultHref = detailUrl(run.site, run.chainId, null, filters, source);
  root.innerHTML = `
    ${topbar(source, filters, "detail")}
    ${renderDetailHeader(siteData, run, filters, source)}
    <main class="page">
      <div class="empty-state" role="alert">
        <strong>指定的记录无法打开</strong>
        <p>${escapeHtml(reason)}</p>
        <p class="muted">没有悄悄换成其他记录。可以打开运行 #${run.chainId} 的默认记录，或返回站点矩阵重新选择。</p>
        <div class="empty-actions">
          <a class="btn" href="${escapeHtml(defaultHref)}">打开运行 #${run.chainId} 的默认记录</a>
          <a class="btn" href="${escapeHtml(matrixUrl(filters, source))}" data-back-matrix>返回站点矩阵</a>
        </div>
      </div>
    </main>
  `;
}

/** 渲染运行无法回放时的占位页；明确说明原因，保留返回矩阵与切到默认运行的入口。 */
function renderRunUnavailable(
  root: HTMLElement,
  siteData: SiteDetailResponse,
  reason: string,
  filters: MatrixFilters,
  source: SourceKind,
): void {
  const defaultHref = detailUrl(siteData.site.site, siteData.selectedChainId, null, filters, source);
  root.innerHTML = `
    ${topbar(source, filters, "detail")}
    <main class="page">
      <section class="page-heading">
        <div>
          <a class="back-link" href="${escapeHtml(matrixUrl(filters, source))}" data-back-matrix>← 返回站点矩阵（保留筛选）</a>
          <h1>${escapeHtml(siteData.site.name)} <span class="domain-inline">${escapeHtml(siteData.site.site)}</span></h1>
        </div>
      </section>
      <div class="empty-state" role="alert">
        <strong>指定的运行无法回放</strong>
        <p>${escapeHtml(reason)}</p>
        <p class="muted">没有悄悄换成其他运行。可以打开默认运行，或返回站点矩阵重新选择。</p>
        <div class="empty-actions">
          ${siteData.selectedChainId !== null ? `<a class="btn" href="${escapeHtml(defaultHref)}">打开默认运行 #${siteData.selectedChainId}</a>` : ""}
          <a class="btn" href="${escapeHtml(matrixUrl(filters, source))}">返回站点矩阵</a>
        </div>
      </div>
    </main>
  `;
}

/** 渲染无运行记录的站点占位页。 */
function renderEmptySite(
  root: HTMLElement,
  siteData: SiteDetailResponse,
  filters: MatrixFilters,
  source: SourceKind,
): void {
  root.innerHTML = `
    ${topbar(source, filters, "detail")}
    <main class="page">
      <section class="page-heading">
        <div>
          <a class="back-link" href="${escapeHtml(matrixUrl(filters, source))}" data-back-matrix>← 返回站点矩阵（保留筛选）</a>
          <h1>${escapeHtml(siteData.site.name)} <span class="domain-inline">${escapeHtml(siteData.site.site)}</span></h1>
          <p class="subtitle">${escapeHtml(siteData.site.statusText || "该站点尚无运行记录")}</p>
        </div>
      </section>
      <div class="empty-state">
        <strong>尚无可回放运行</strong>
        <p>该站点在站点矩阵中显示为未探索；配置中的通道为 ${escapeHtml(siteData.site.channel)}，但还没有采集到运行记录。</p>
        <a class="btn" href="${escapeHtml(matrixUrl(filters, source))}">返回站点矩阵</a>
      </div>
      <section class="notes-box"><strong>说明</strong><ul>${siteData.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul></section>
    </main>
  `;
}

/** 渲染站点详情与动作回放主视图。 */
export async function renderSiteDetail(root: HTMLElement, source: SourceKind, params: URLSearchParams): Promise<void> {
  const filters = filtersFromParams(params);
  const siteKey = params.get("site");
  if (!siteKey) {
    location.href = matrixUrl(filters, source);
    return;
  }
  root.innerHTML = `${topbar(source, filters, "detail")}${loadingHtml("正在读取站点详情与动作证据…")}`;

  let siteData: SiteDetailResponse;
  try {
    siteData = await fetchSiteDetail(siteKey, source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    root.innerHTML = `${topbar(source, filters, "detail")}${errorHtml(message)}`;
    const button = root.querySelector<HTMLButtonElement>("#retry-btn");
    if (button) button.addEventListener("click", () => void renderSiteDetail(root, source, params));
    return;
  }
  if (siteData.selectedChainId === null && params.get("run") === null) {
    renderEmptySite(root, siteData, filters, source);
    return;
  }

  const runSelection = resolveRequestedRun(siteData, params);
  if (runSelection.kind === "invalid") {
    renderRunUnavailable(root, siteData, runSelection.reason, filters, source);
    return;
  }
  const targetChainId = runSelection.kind === "specified" ? runSelection.chainId : siteData.selectedChainId;
  if (targetChainId === null) {
    renderEmptySite(root, siteData, filters, source);
    return;
  }

  let run: RunDetail;
  try {
    const response = await fetchRun(targetChainId, source);
    run = response.run;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    root.innerHTML = `${topbar(source, filters, "detail")}${errorHtml(message)}`;
    const button = root.querySelector<HTMLButtonElement>("#retry-btn");
    if (button) button.addEventListener("click", () => void renderSiteDetail(root, source, params));
    return;
  }

  if (run.steps.length === 0) {
    root.innerHTML = `
      ${topbar(source, filters, "detail")}
      ${renderDetailHeader(siteData, run, filters, source)}
      <main class="page"><div class="empty-state"><strong>该运行没有步骤记录</strong><p>无法回放动作。可以返回矩阵选择其他运行。</p><a class="btn" href="${escapeHtml(matrixUrl(filters, source))}" data-back-matrix>返回站点矩阵</a></div></main>
    `;
    return;
  }

  const stepById = new Map<string, StepView>(run.steps.map((step) => [step.id, step]));
  const groupByCode = new Map<string, StepGroupView>(run.stepGroups.map((group) => [group.code, group]));

  const target = resolveStepTarget(run, params);
  if (target.kind === "invalid") {
    renderStepUnavailable(root, siteData, run, target.reason, filters, source);
    return;
  }
  const initialId = target.kind === "specified" ? target.stepId : defaultStepId(run);
  if (initialId === undefined) return;
  const initialStep = stepById.get(initialId);
  if (!initialStep) return;

  const state: DetailState = {
    selectedId: initialStep.id,
    selectedGroup: initialStep.stepCode,
    side: "before",
    zoom: 1,
    overlay: { showRect: true, showPlan: true, showInstruction: true, showDevice: true },
    tab: "current",
    candidate: null,
  };

  root.innerHTML = `
    ${topbar(source, filters, "detail")}
    ${renderDetailHeader(siteData, run, filters, source)}
    <main class="detail-page">
      ${run.warnings.length > 0 ? `<div class="notice notice-warn detail-warning"><strong>运行提示</strong><ul>${run.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul></div>` : ""}
      <div class="detail-grid">
        <aside class="step-rail" id="step-rail" aria-label="S1 到 S10 固定步骤"></aside>
        <section class="viewer-column" id="viewer-column" aria-label="动作截图与坐标叠层"></section>
        <aside class="evidence-column" id="evidence-column" aria-label="方法与验证证据"></aside>
      </div>
      <section class="timeline-section" id="timeline-section" aria-label="动作时间线"></section>
    </main>
  `;

  const rail = root.querySelector<HTMLElement>("#step-rail");
  const viewer = root.querySelector<HTMLElement>("#viewer-column");
  const evidence = root.querySelector<HTMLElement>("#evidence-column");
  const timeline = root.querySelector<HTMLElement>("#timeline-section");
  if (!rail || !viewer || !evidence || !timeline) return;

  /** 当前选中的步骤；所有更新函数共用。 */
  const currentStep = (): StepView => stepById.get(state.selectedId) ?? initialStep;

  /** 更新地址栏，保留筛选与当前尝试。 */
  const updateUrl = (): void => {
    const step = currentStep();
    const base = detailUrl(run.site, run.chainId, step.stepCode, filters, source, step.seq, step.id);
    history.replaceState(null, "", base);
  };

  /** 更新左侧步骤栏。 */
  const updateRail = (): void => {
    rail.innerHTML = renderRail(run.stepGroups, state.selectedGroup);
    rail.querySelectorAll<HTMLButtonElement>("button[data-group]").forEach((button) => {
      button.addEventListener("click", () => {
        const code = button.dataset.group;
        if (!code) return;
        const group = groupByCode.get(code);
        if (!group) return;
        const id = group.attemptStepIds[0] ?? group.stepIds[0];
        if (id !== undefined) selectStep(id);
      });
    });
  };

  /** 更新中间截图查看器：图片与叠层共用同一舞台和变换。 */
  const updateViewer = (): void => {
    const step = currentStep();
    const r = step.replay;
    const group = step.stepCode ? groupByCode.get(step.stepCode) : undefined;
    const attempts = group?.attemptStepIds ?? [];
    const shot = state.side === "before" ? r.before : r.after;
    const screen = r.control.screen;
    const columnWidth = viewer.clientWidth > 0 ? viewer.clientWidth : 820;
    const baseW = Math.max(280, Math.min(860, Math.floor(columnWidth - 28)));
    const baseH = screen ? Math.round((baseW * screen.height) / screen.width) : Math.round((baseW * 9) / 16);
    const zoom = state.zoom;
    const attemptHtml =
      attempts.length > 1
        ? `<div class="attempt-switch" aria-label="同一步尝试切换">${attempts
            .map((id, index) => {
              const candidate = stepById.get(id);
              if (!candidate) return "";
              const meta = attemptMeta(candidate.status);
              return `<button type="button" class="attempt-btn ${candidate.id === step.id ? "active" : ""}" data-seq="${candidate.seq}" data-step-log="${escapeHtml(candidate.id)}"><span>尝试 ${index + 1} · seq ${candidate.seq}</span><span class="attempt-state ${meta.className}">${meta.icon} ${escapeHtml(meta.label)}</span></button>`;
            })
            .join("")}</div>`
        : "";
    const layerToggle = (key: keyof OverlayState, label: string, available: boolean): string => `
      <label class="layer-toggle ${available ? "" : "disabled"}">
        <input type="checkbox" data-layer="${key}" ${state.overlay[key] && available ? "checked" : ""} ${available ? "" : "disabled"} />
        <span>${escapeHtml(label)}</span>
      </label>
    `;
    const stageContent = shot?.url
      ? `<img id="viewer-image" src="${escapeHtml(shot.url)}" alt="${state.side === "before" ? "动作前图" : "动作后图"}：${escapeHtml(step.stepCode ?? "未归步")} seq ${step.seq}" draggable="false" />${screen ? buildOverlaySvg(r, state.overlay, baseW, zoom) : ""}`
      : shot
        ? `<div class="missing-shot" data-missing="true"><strong>${escapeHtml(shot.kindLabel)}</strong><p>${escapeHtml(shot.note)}</p></div>`
        : `<div class="missing-shot" data-no-shot="true"><strong>本步骤没有截图</strong><p>只记录有变化或有动作的步骤截图，未截图属于正常情况。</p></div>`;
    const shotTools = shot
      ? `<span class="shot-badge shot-${escapeHtml(shot.kind)}">${escapeHtml(shot.kindLabel)}</span>
        <span class="shot-meta">${escapeHtml(shot.source)}${shot.capturedAtLabel ? ` · ${escapeHtml(shot.capturedAtLabel)}` : ""}${shot.imageId ? ` · ${escapeHtml(shot.imageId.slice(0, 8))}…` : ""}</span>`
      : `<span class="shot-meta">本步骤没有截图</span>`;
    const candidateHtml = state.candidate
      ? renderCandidateResult(r, state.candidate.width, state.candidate.height)
      : `<p class="candidate-note">输入目标分辨率，按全屏比例计算候选点；后台不会发送点击。</p>`;

    viewer.innerHTML = `
      <div class="viewer-head">
        <div class="viewer-title">
          <div class="viewer-code-row">
            <span class="step-code">${escapeHtml(step.stepCode ?? "未归步")}</span>
            <h2>${escapeHtml(step.stepName ?? "未归步动作")}</h2>
            <span class="attempt-badge ${attemptMeta(step.status).className}">${attemptMeta(step.status).icon} ${escapeHtml(step.statusLabel)}</span>
          </div>
          <p class="viewer-instruction">${escapeHtml(step.instruction)}</p>
        </div>
        ${attemptHtml}
      </div>

      <div class="viewer-toolbar">
        <div class="segmented" role="group" aria-label="动作前后图切换">
          <button type="button" class="seg-btn ${state.side === "before" ? "active" : ""}" data-side="before">动作前图</button>
          <button type="button" class="seg-btn ${state.side === "after" ? "active" : ""}" data-side="after">动作后图</button>
        </div>
        ${shotTools}
      </div>

      <div class="viewer-toolbar viewer-toolbar-second">
        <div class="layer-toggles" aria-label="叠层开关">
          ${layerToggle("showRect", "控件框", Boolean(r.control.rect))}
          ${layerToggle("showPlan", "计划点", r.points.plan.present)}
          ${layerToggle("showInstruction", "指令目标点", r.points.instruction.present)}
          ${layerToggle("showDevice", r.points.device.present ? "设备回报点" : "设备回报点（无）", r.points.device.present)}
        </div>
        <div class="zoom-controls" role="group" aria-label="缩放控制">
          <button type="button" class="zoom-btn" data-zoom="out" aria-label="缩小">−</button>
          <span class="zoom-value" id="zoom-value">${Math.round(zoom * 100)}%</span>
          <button type="button" class="zoom-btn" data-zoom="in" aria-label="放大">＋</button>
          <button type="button" class="zoom-btn zoom-reset" data-zoom="reset">重置</button>
        </div>
      </div>

      <div class="viewer-viewport" id="viewer-viewport" tabindex="0" aria-label="截图查看器，可滚动查看放大后的图像">
        <div class="viewer-canvas" id="viewer-canvas" style="width:${Math.round(baseW * zoom)}px;height:${Math.round(baseH * zoom)}px">
          <div class="viewer-stage" id="viewer-stage" style="width:${baseW}px;height:${baseH}px;transform:scale(${zoom})">${stageContent}</div>
        </div>
      </div>
      <div class="viewer-footer">
        <div class="hover-line" id="hover-coords">移动鼠标查看图像坐标</div>
        <div class="viewer-legend">
          <span><i class="legend-dot legend-plan"></i>计划点</span>
          <span><i class="legend-dot legend-instruction"></i>指令目标点</span>
          <span><i class="legend-dot legend-device"></i>设备回报点${r.points.device.present ? "" : "（无）"}</span>
          <span><i class="legend-box"></i>控件框</span>
        </div>
      </div>
      <p class="viewer-caption">${escapeHtml(shot?.note ?? "本步骤没有截图（只有变化或有动作的步骤才会截图）")} · 屏幕 ${screen ? `${screen.width}×${screen.height}` : "尚未采集"} · 缩放后图片与叠层共用同一变换。</p>

      <section class="candidate-box" aria-label="分辨率换算候选点">
        <h3>另一分辨率候选点</h3>
        <div class="candidate-form">
          <label>宽 <input id="candidate-w" type="number" min="1" step="1" value="${state.candidate?.width ?? 1920}" /></label>
          <label>高 <input id="candidate-h" type="number" min="1" step="1" value="${state.candidate?.height ?? 720}" /></label>
          <button type="button" class="btn btn-small" id="convert-btn">换算候选点</button>
        </div>
        <div id="candidate-result">${candidateHtml}</div>
      </section>
    `;

    const stage = viewer.querySelector<HTMLElement>("#viewer-stage");
    const image = viewer.querySelector<HTMLImageElement>("#viewer-image");
    const hover = viewer.querySelector<HTMLElement>("#hover-coords");
    if (stage && image && hover) {
      image.addEventListener("error", () => {
        const overlay = stage.querySelector(".overlay");
        if (overlay) overlay.remove();
        const message = document.createElement("div");
        message.className = "missing-shot";
        message.dataset.missing = "true";
        const strong = document.createElement("strong");
        strong.textContent = "图片加载失败";
        const paragraph = document.createElement("p");
        paragraph.textContent = "图片文件不可读或已被移除；叠层已隐藏，避免误导。";
        message.append(strong, paragraph);
        stage.appendChild(message);
      });
      stage.addEventListener("mousemove", (event) => {
        if (!screen) {
          hover.textContent = "图像尺寸尚未采集，无法换算悬浮坐标";
          return;
        }
        const rect = stage.getBoundingClientRect();
        const point = imagePixelFromClient(event.clientX, event.clientY, rect, screen.width, screen.height);
        if (!point) return;
        hover.textContent = `图像坐标 (${point.x}, ${point.y}) · 归一化 (${(point.x / screen.width).toFixed(4)}, ${(point.y / screen.height).toFixed(4)})`;
      });
      stage.addEventListener("mouseleave", () => {
        hover.textContent = "移动鼠标查看图像坐标";
      });
    }

    viewer.querySelectorAll<HTMLButtonElement>("button[data-side]").forEach((button) => {
      button.addEventListener("click", () => {
        state.side = button.dataset.side === "after" ? "after" : "before";
        updateViewer();
      });
    });
    viewer.querySelectorAll<HTMLButtonElement>("button[data-zoom]").forEach((button) => {
      button.addEventListener("click", () => {
        const action = button.dataset.zoom;
        if (action === "reset") state.zoom = 1;
        else if (action === "in") {
          const next = ZOOM_STEPS.find((value) => value > state.zoom + 0.01);
          state.zoom = next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1] ?? 1;
        } else {
          const previous = [...ZOOM_STEPS].reverse().find((value) => value < state.zoom - 0.01);
          state.zoom = previous ?? 1;
        }
        updateViewer();
      });
    });
    viewer.querySelectorAll<HTMLInputElement>("input[data-layer]").forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        const key = checkbox.dataset.layer;
        if (key === "showRect" || key === "showPlan" || key === "showInstruction" || key === "showDevice") {
          state.overlay[key] = checkbox.checked;
          updateViewer();
        }
      });
    });
    viewer.querySelectorAll<HTMLButtonElement>("button[data-step-log]").forEach((button) => {
      button.addEventListener("click", () => {
        const id = button.dataset.stepLog;
        if (id && stepById.has(id)) selectStep(id);
      });
    });
    const convertButton = viewer.querySelector<HTMLButtonElement>("#convert-btn");
    const candidateResult = viewer.querySelector<HTMLElement>("#candidate-result");
    if (convertButton && candidateResult) {
      convertButton.addEventListener("click", () => {
        const widthInput = viewer.querySelector<HTMLInputElement>("#candidate-w");
        const heightInput = viewer.querySelector<HTMLInputElement>("#candidate-h");
        const width = Number(widthInput?.value ?? "");
        const height = Number(heightInput?.value ?? "");
        if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
          candidateResult.innerHTML = renderCandidateResult(r, 0, 0);
          return;
        }
        state.candidate = { width, height };
        candidateResult.innerHTML = renderCandidateResult(r, width, height);
      });
    }
  };

  /** 更新右侧证据面板。 */
  const updateEvidence = (): void => {
    const step = currentStep();
    evidence.innerHTML = renderEvidence(step);
    evidence.querySelectorAll<HTMLButtonElement>("button[data-select-step]").forEach((button) => {
      button.addEventListener("click", () => {
        const id = button.dataset.selectStep;
        if (id && stepById.has(id)) {
          selectStep(id);
          return;
        }
        const seq = Number(button.dataset.selectSeq);
        const matches = run.steps.filter((step) => step.seq === seq);
        if (matches.length === 1) selectStep(matches[0]!.id);
      });
    });
  };

  /** 更新时间线并绑定切换事件。 */
  const updateTimeline = (): void => {
    const step = currentStep();
    timeline.innerHTML = renderTimeline(run, state, step, filters, source);
    timeline.querySelectorAll<HTMLButtonElement>("button[data-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        const tab = button.dataset.tab;
        if (tab === "current" || tab === "success" || tab === "failed") {
          state.tab = tab;
          updateTimeline();
        }
      });
    });
    timeline.querySelectorAll<HTMLButtonElement>("button[data-step-log]").forEach((button) => {
      button.addEventListener("click", () => {
        const id = button.dataset.stepLog;
        if (id && stepById.has(id)) {
          selectStep(id);
          return;
        }
        const seq = Number(button.dataset.seq);
        const matches = run.steps.filter((step) => step.seq === seq);
        if (matches.length === 1) selectStep(matches[0]!.id);
      });
    });
  };

  /** 切换步骤/尝试：以 step_log_id 为主键，重置缩放与前后图，保持筛选。 */
  const selectStep = (id: string): void => {
    const next = stepById.get(id);
    if (!next) return;
    state.selectedId = next.id;
    state.selectedGroup = next.stepCode;
    state.side = "before";
    state.zoom = 1;
    state.tab = "current";
    updateUrl();
    updateRail();
    updateViewer();
    updateEvidence();
    updateTimeline();
  };

  // 首次渲染。
  updateUrl();
  updateRail();
  updateViewer();
  updateEvidence();
  updateTimeline();

  // 窗口尺寸变化时重算基准宽度，保持叠层与图片同一变换。
  let resizeTimer: number | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      updateViewer();
    }, 120);
  });
}
