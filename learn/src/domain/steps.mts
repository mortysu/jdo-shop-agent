import { existsSync, readFileSync } from "node:fs";
import {
  MAPPING_SOURCE_LABELS,
  STEP_CODES,
  isJsonObject,
  jsonArray,
  jsonNumber,
  jsonString,
  type MappingSource,
  type PageKind,
  type StepCode,
  type StepDefinition,
  type StepOverride,
  type StepOverrideMap,
} from "./types.mts";

export const STEP_DEFINITIONS: StepDefinition[] = [
  { code: "S1", name: "打开主页", purpose: "到达站点主页并确认页面可见" },
  { code: "S2", name: "定位搜索框", purpose: "找到可输入的搜索框本体" },
  { code: "S3", name: "点击并确认焦点", purpose: "让搜索框获得焦点并确认" },
  { code: "S4", name: "粘贴关键词", purpose: "把关键词灌入搜索框" },
  { code: "S5", name: "回读确认", purpose: "读回输入框内容，确认关键词已进入" },
  { code: "S6", name: "提交搜索", purpose: "点击搜索按钮或提交，进入结果列表" },
  { code: "S7", name: "确认列表", purpose: "确认结果列表至少有一张商品卡" },
  { code: "S8", name: "选目标", purpose: "在列表中锁定目标商品" },
  { code: "S9", name: "进入详情", purpose: "点击目标商品并进入详情页" },
  { code: "S10", name: "确认详情", purpose: "确认详情页名称、价格和按钮可见" },
];

const STEP_MAP = new Map<StepCode, StepDefinition>(STEP_DEFINITIONS.map((definition) => [definition.code, definition]));

/** 按步骤号取固定定义；调用方保证步骤号合法。 */
export function getStepDefinition(code: StepCode): StepDefinition {
  const definition = STEP_MAP.get(code);
  if (!definition) throw new Error(`未知步骤号: ${code}`);
  return definition;
}

/** 判断字符串是否为合法步骤号。 */
export function isStepCode(value: string): value is StepCode {
  return (STEP_CODES as readonly string[]).includes(value);
}

/** 页面主格对应的定位步骤：主页 S1、列表 S7、详情 S10。 */
export function pageStep(page: PageKind): StepCode {
  if (page === "home") return "S1";
  if (page === "list") return "S7";
  return "S10";
}

/** 步骤所属页面；用于页面级证据聚合。 */
export function stepPage(code: StepCode | null): PageKind | null {
  if (code === "S1") return "home";
  if (code === "S7" || code === "S8" || code === "S9") return "list";
  if (code === "S10") return "detail";
  return null;
}

/** 人工确认覆盖文件的读取结果。 */
export interface LoadedOverrides {
  map: StepOverrideMap;
  warning: string | null;
}

/** 读取 data/step-mappings.json；文件缺失或格式错误时回退空覆盖并给出原因。 */
export function loadStepOverrides(path: string): LoadedOverrides {
  const map: StepOverrideMap = new Map();
  if (!existsSync(path)) return { map, warning: "步骤映射覆盖文件不存在，全部使用规则推断" };
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isJsonObject(parsed)) return { map, warning: "步骤映射覆盖文件顶层不是对象，已忽略" };
    const runs = parsed.runs;
    if (!isJsonObject(runs)) return { map, warning: "步骤映射覆盖文件缺少 runs 对象，已忽略" };
    for (const [runId, value] of Object.entries(runs)) {
      if (!isJsonObject(value)) continue;
      const entries = jsonArray(value.entries);
      const bySeq = new Map<number, StepOverride>();
      for (const entry of entries) {
        if (!isJsonObject(entry)) continue;
        const seq = jsonNumber(entry.seq);
        const step = jsonString(entry.step);
        const sourceRaw = jsonString(entry.source) ?? "manual";
        if (seq === null || !Number.isInteger(seq) || step === null || !isStepCode(step)) continue;
        const source: MappingSource = sourceRaw === "rule" || sourceRaw === "pending" ? sourceRaw : "manual";
        bySeq.set(seq, {
          seq,
          step,
          source,
          note: jsonString(entry.note) ?? "人工确认覆盖",
        });
      }
      if (bySeq.size > 0) map.set(runId, bySeq);
    }
    return { map, warning: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { map, warning: `步骤映射覆盖文件解析失败：${message}` };
  }
}

export interface StepInference {
  code: StepCode | null;
  source: MappingSource;
  note: string;
}

/** 基于动作类型与指令语义推断固定步骤；绝不使用 seq 作为步骤号。 */
export function inferStepCode(actionType: string, text: string, previousCode: StepCode | null): StepInference {
  const type = actionType.toLowerCase();
  const lower = text.toLowerCase();
  const isRedSearchButton = /red\s*検索|検索.*button|search button/.test(lower);
  const isSearchInput = /find the search box|search box|search input|input field|active search|搜索框|输入框/.test(lower);
  const isSearchButton = isRedSearchButton || (!isSearchInput && /submit|提交/.test(lower));
  const isProductCard = /product|商品|first sony|open the first|its image or name/.test(lower);
  const isHome = /homepage|top page|首页|主页/.test(lower);
  const isList = /product list|search results|results page|列表页|搜索结果|結果一覧/.test(lower);
  const isDetail = /detail page|product detail|商品详情|详情页|詳細ページ/.test(lower);

  if (type.includes("launch")) return { code: "S1", source: "rule", note: "规则：启动/打开主页动作 → S1" };
  if (type.includes("error")) return { code: null, source: "pending", note: "规则：错误事件无法归入业务步骤，待确认" };
  if (type.includes("sleep")) {
    if (previousCode === "S9") return { code: "S9", source: "rule", note: "规则：跟随上一步 S9 的等待" };
    if (previousCode === "S6") return { code: "S6", source: "rule", note: "规则：跟随上一步 S6 的等待" };
    return { code: null, source: "pending", note: "规则：独立等待动作，业务步骤待确认" };
  }
  if (type === "input") {
    if (isSearchInput || isSearchButton || lower.includes("search")) {
      return { code: "S4", source: "rule", note: "规则：Input 动作且语义为搜索框 → S4" };
    }
    return { code: null, source: "pending", note: "规则：非搜索框输入，待确认" };
  }
  if (type === "tap") {
    if (isSearchButton) return { code: "S6", source: "rule", note: "规则：点击搜索按钮 → S6" };
    if (isProductCard) return { code: "S9", source: "rule", note: "规则：点击商品卡 → S9（不得按 seq 归 S3）" };
    if (isSearchInput) return { code: "S3", source: "rule", note: "规则：点击搜索框 → S3" };
    return { code: null, source: "pending", note: "规则：无法从指令判断点击对象，待确认" };
  }
  if (type === "assert" || type === "wait") {
    if (isList) return { code: "S7", source: "rule", note: "规则：列表/结果页断言或等待 → S7" };
    if (isDetail) return { code: "S10", source: "rule", note: "规则：详情页断言或等待 → S10" };
    if (isHome) return { code: "S1", source: "rule", note: "规则：主页断言或等待 → S1" };
    return { code: null, source: "pending", note: "规则：断言对象页面不明确，待确认" };
  }
  if (type === "plan") {
    if (isSearchButton) return { code: "S6", source: "rule", note: "规则：定位搜索按钮的计划 → S6" };
    if (isSearchInput) return { code: "S2", source: "rule", note: "规则：定位搜索框的计划 → S2" };
    if (isProductCard) return { code: "S8", source: "rule", note: "规则：选择目标商品的计划 → S8" };
    if (isList) return { code: "S7", source: "rule", note: "规则：确认列表的计划 → S7" };
    if (isDetail) return { code: "S10", source: "rule", note: "规则：确认详情的计划 → S10" };
    if (isHome) return { code: "S1", source: "rule", note: "规则：主页相关计划 → S1" };
    return { code: null, source: "pending", note: "规则：计划目标不明确，待确认" };
  }
  return { code: null, source: "pending", note: "规则：未覆盖的动作类型，待确认" };
}

/** 步骤映射出处中文标签。 */
export function mappingSourceLabel(source: MappingSource): string {
  return MAPPING_SOURCE_LABELS[source];
}
