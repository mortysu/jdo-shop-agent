import type { ChainActionAsset, ChainSliceResponse } from "../api.js";
import { escapeHtml as h } from "../ui.js";

/** 链路动作节点渲染：保留动作前置、步骤交接、动作出口，并显式标注模板/实例/多站汇总来源。 */

/** 动作来源显式标注：通用模板 / 实际站点实例 / 多站汇总 / 未知，不使用工作区 c.site 猜测归属。 */
function actionSourceInfo(
  slice: ChainSliceResponse,
  action: ChainActionAsset,
): { kind: "template" | "site" | "multi" | "unknown"; label: string; note: string } {
  const nameOf = (siteId: string): string => {
    const option = slice.choices?.sites?.find((item) => item.value === siteId)
      ?? slice.options.sites.find((item) => item.value === siteId);
    const named = option?.label ?? slice.runs.find((run) => run.siteId === siteId)?.siteName ?? "";
    return named.trim() && named.trim() !== siteId ? named.trim() : siteId;
  };
  const known = Array.isArray(action.sourceSiteIds) && typeof action.sourceHasTemplate === "boolean";
  if (!known) {
    return {
      kind: "unknown",
      label: "未知来源",
      note: "动作版本记录未标明站点或模板来源，不能当作任何站点实测，也不能借用工作区站点作为来源标注。",
    };
  }
  const siteIds = action.sourceSiteIds.filter((id) => id.trim() !== "");
  const hasTemplate = action.sourceHasTemplate;
  if (!hasTemplate && siteIds.length === 0) {
    return {
      kind: "unknown",
      label: "未知来源",
      note: "动作资产没有版本来源信息，无法判明是模板还是站点实例，不标为当前工作区实测。",
    };
  }
  if (!hasTemplate && siteIds.length === 1) {
    const name = nameOf(siteIds[0]!);
    return {
      kind: "site",
      label: `${name}实例（${siteIds[0]}）`,
      note: `当前展示 v${action.version} 与动作前置来自 ${name} 的实际实例，仅代表该站来源，不标为其他站点实测。`,
    };
  }
  if (!hasTemplate && siteIds.length > 1) {
    return {
      kind: "multi",
      label: `多站汇总（${siteIds.map(nameOf).join("、")}）`,
      note: "当前展示版本与前置合并了多个站点实例，不是任何单站实测；各站差异需分别核对。",
    };
  }
  if (hasTemplate && siteIds.length === 0) {
    return {
      kind: "template",
      label: "通用模板",
      note: `当前展示 v${action.version} 与动作前置来自通用模板，不代表任何站点实测。`,
    };
  }
  return {
    kind: "multi",
    label: `通用模板＋${siteIds.map(nameOf).join("、")}实例`,
    note: "动作版本同时包含通用模板与站点实例，属多来源汇总，不标为当前站点实测。",
  };
}

/** 动作节点：保留动作前置、步骤交接与动作出口，以及跨版本资产合并说明。 */
export function actionSection(slice: ChainSliceResponse, actionCode: string): string {
  if (!actionCode) return `<section id="chain-action"></section>`;
  const action: ChainActionAsset | undefined = slice.actions.find((a) => a.actionCode === actionCode);
  if (!action) {
    return `<section id="chain-action"><div class="sd-note" role="alert">未找到动作 ${h(actionCode)} 的资产。</div></section>`;
  }
  const pre = action.preCond === null ? "未采集" : JSON.stringify(action.preCond);
  const fix = action.fixWays === null ? "未采集" : JSON.stringify(action.fixWays);
  const post = action.postDo === null ? "未采集" : JSON.stringify(action.postDo);
  const source = actionSourceInfo(slice, action);
  const steps = action.steps.map((s, i) =>
    `<tr data-step-code="${h(s.stepCode)}"><td>${i + 1}</td><td>${h(s.stepCode)}</td><td>${h(s.name)}</td>
      <td>${h(s.behavior ?? "未采集")}</td><td>${h(s.targetKey ?? "未采集")}</td>
      <td>${s.versions > 1 ? `v${s.version}（共 ${s.versions} 版）` : `v${s.version}`}</td>
      <td>${h(s.expected ?? "未采集")}</td></tr>`).join("");
  return `<section id="chain-action" data-action-source="${h(source.kind)}">
    <div class="sd-flex"><h2>动作 ${h(action.actionCode)} · ${h(action.goal)}</h2>
      <small class="push">技术类型 ${h(action.techType ?? "未采集")} · 当前展示 v${action.version}（共 ${action.versions} 版）</small></div>
    <p class="sd-note chain-action-source" data-action-source-label="${h(source.label)}">动作来源：${h(source.label)}。${h(source.note)}</p>
    <div class="sd-triplet">
      <section><h3>动作前置</h3><pre>${h(pre)}</pre><h3>补足策略</h3><pre>${h(fix)}</pre></section>
      <section><h3>步骤交接</h3>${steps
        ? `<div class="sd-scroll"><table><thead><tr><th>序</th><th>步骤</th><th>名称</th><th>行为</th><th>目标</th><th>版本</th><th>预期</th></tr></thead><tbody>${steps}</tbody></table></div>`
        : `<p class="quiet">该动作没有步骤资产。</p>`}
        <p class="quiet">步骤按业务顺序交接；逐次尝试见上方记录，序号仅用于排列。</p></section>
      <section><h3>动作出口</h3><pre>${h(post)}</pre><h3>输入 / 输出</h3>
        <pre>${h(action.inputData === null ? "未采集" : JSON.stringify(action.inputData))}</pre>
        <pre>${h(action.outData === null ? "未采集" : JSON.stringify(action.outData))}</pre></section>
    </div>
  </section>`;
}

