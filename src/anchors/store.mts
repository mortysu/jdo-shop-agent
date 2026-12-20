/* ================= 锚定复用核心(定比例・锁像素・跨机复用) =================
   方法论:模型只做第一次分析,成功即按比例锁定;此后确定性复用,换机器不重学。
   比例是资产,像素是推导值:px = ratio × 当前分辨率,唯一跨机换算入口是 toPixel()。
   锚点按「站点 × 页面 × 元素」三级键存 sites/anchors/<site>.json,随仓库版本管理;
   落点后必须廉价校验(a11y 文本/DOM 变化/局部特征),miss 累计触发回退模型重析并自愈更新。 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** 归一化比率 [0,1],相对基准区(basis) */
export interface Ratio { x: number; y: number }

/** 廉价校验指纹:任一命中即可放行;全不过记 miss(回退 A2 模型重析) */
export interface Verify { a11yText?: string; a11yTextRegex?: string; domChanged?: boolean; regionHash?: string }

export type Basis = "screen" | "content";

export interface AnchorEntry {
  kind: "tap" | "input" | "swipe";
  ratio: Ratio;
  /** 锚相对谁归一:全屏 / 内容区(WebView 内文档区,跨机时需现机器内容区偏移) */
  basis: Basis;
  verify?: Verify;
  /** 首析环境(证据留存,不参与计算——跨机复用只信 ratio) */
  recordedOn?: { w: number; h: number; note?: string };
  hits: number;
  misses: number;
}

/** 页面 = 站点下的一个稳定页面(页面改版时 miss 率上升,自然触发重析) */
export interface AnchorPage { site: string; page: string; anchors: Record<string, AnchorEntry> }

/** 当前机器视口:全屏 + 可选内容区(缺省按 basis=screen 处理) */
export interface Viewport { w: number; h: number; contentX?: number; contentY?: number; contentW?: number; contentH?: number }

/** sites/anchors/ 根目录(锚点库落仓,数据与代码分离) */
const ANCHOR_DIR = join(new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "../../sites/anchors");

/** 比例 → 当前机器像素:唯一换算入口。content 基准需提供内容区偏移,否则退全屏 */
export function toPixel(a: AnchorEntry, vp: Viewport): { x: number; y: number } {
  const cx = a.basis === "content" && vp.contentW ? (vp.contentX ?? 0) + a.ratio.x * vp.contentW : a.ratio.x * vp.w;
  const cy = a.basis === "content" && vp.contentH ? (vp.contentY ?? 0) + a.ratio.y * vp.contentH : a.ratio.y * vp.h;
  return { x: Math.round(cx), y: Math.round(cy) };
}

/** 现场像素 → 归一化比率(首析成功后调用;不存像素只存比率) */
export function toRatio(px: { x: number; y: number }, vp: Viewport, basis: Basis = "screen"): Ratio {
  if (basis === "content" && vp.contentW && vp.contentH) {
    return { x: (px.x - (vp.contentX ?? 0)) / vp.contentW, y: (px.y - (vp.contentY ?? 0)) / vp.contentH };
  }
  return { x: px.x / vp.w, y: px.y / vp.h };
}

/** 首析成功 → 锁定入页(recordedOn 留首析环境作证据) */
export function lock(page: AnchorPage, key: string, e: Omit<AnchorEntry, "hits" | "misses">): AnchorEntry {
  const entry: AnchorEntry = { ...e, hits: 0, misses: 0 };
  page.anchors[key] = entry;
  return entry;
}

export function recordHit(a: AnchorEntry): void { a.hits += 1; }
export function recordMiss(a: AnchorEntry): void { a.misses += 1; }
/** 自愈阈值:连续 miss 达到该值即判锚失效,须回退 A2 模型重析 */
export function stale(a: AnchorEntry, threshold = 2): boolean { return a.misses >= threshold; }

/** 锚点库读写(仓库级资产:仓库内版本管理,换机器原样可用) */
export function loadAnchors(site: string): AnchorPage {
  const f = join(ANCHOR_DIR, `${site}.json`);
  if (!existsSync(f)) return { site, page: "", anchors: {} };
  return JSON.parse(readFileSync(f, "utf8")) as AnchorPage;
}

export function saveAnchors(page: AnchorPage): void {
  const f = join(ANCHOR_DIR, `${page.site}.json`);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(page, null, 2));
}

/* ---- 自测:证明跨分辨率复用成立(node src/anchors/store.mts) ---- */
if (process.argv[1] && process.argv[1].endsWith("store.mts")) {
  /* 首析:在 8255 车机屏比例(1920×720)上,模型把搜索图标定在 (1785, 38) */
  const carViewport: Viewport = { w: 1920, h: 720 };
  const ratio = toRatio({ x: 1785, y: 38 }, carViewport);
  const entry = lock({ site: "example.com", page: "top", anchors: {} }, "search_icon", {
    kind: "tap", ratio, basis: "screen", verify: { a11yTextRegex: "検索|Search" },
    recordedOn: { w: 1920, h: 720, note: "首析环境留证" },
  });
  /* 复用:换小米平板(2560×1600)——旧比例直接算出新像素 */
  const tablet = toPixel(entry, { w: 2560, h: 1600 });
  const back = toPixel(entry, carViewport);
  const okScale = tablet.x === Math.round(1785 * 2560 / 1920) && tablet.y === Math.round(38 * 1600 / 720);
  const okRound = back.x === 1785 && back.y === 38;
  /* 内容区基准:WebView 偏移下同比例正确落点 */
  const inContent = toPixel({ ...entry, basis: "content" }, { w: 2000, h: 1000, contentX: 100, contentY: 60, contentW: 1800, contentH: 900 });
  const okContent = inContent.x === Math.round(100 + 0.9296875 * 1800) && inContent.y === Math.round(60 + (38 / 720) * 900);
  console.log(`✓ 比例锁定:${JSON.stringify(ratio)}(车机 1920×720 首析)`);
  console.log(`✓ 平板 2560×1600 复用 → tap (${tablet.x}, ${tablet.y})`);
  console.log(`✓ 回到车机 → (${back.x}, ${back.y})`);
  console.log(`✓ 内容区基准换算 → (${inContent.x}, ${inContent.y})`);
  console.log(okScale && okRound && okContent ? "自测通过:比例是资产,像素是推导值,跨机直接算" : "自测失败");
  process.exit(okScale && okRound && okContent ? 0 : 1);
}
