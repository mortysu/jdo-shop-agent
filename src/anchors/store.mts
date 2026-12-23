import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Ratio { x: number; y: number }

export interface Verify { a11yText?: string; a11yTextRegex?: string; domChanged?: boolean; regionHash?: string }

export type Basis = "screen" | "content";

export interface AnchorEntry {
  kind: "tap" | "input" | "swipe";
  ratio: Ratio;
  basis: Basis;
  verify?: Verify;
  recordedOn?: { w: number; h: number; note?: string };
  hits: number;
  misses: number;
}

export interface AnchorPage { site: string; page: string; anchors: Record<string, AnchorEntry> }

export interface Viewport { w: number; h: number; contentX?: number; contentY?: number; contentW?: number; contentH?: number }

const ANCHOR_DIR = join(new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "../../sites/anchors");

export function toPixel(a: AnchorEntry, vp: Viewport): { x: number; y: number } {
  const cx = a.basis === "content" && vp.contentW ? (vp.contentX ?? 0) + a.ratio.x * vp.contentW : a.ratio.x * vp.w;
  const cy = a.basis === "content" && vp.contentH ? (vp.contentY ?? 0) + a.ratio.y * vp.contentH : a.ratio.y * vp.h;
  return { x: Math.round(cx), y: Math.round(cy) };
}

export function toRatio(px: { x: number; y: number }, vp: Viewport, basis: Basis = "screen"): Ratio {
  if (basis === "content" && vp.contentW && vp.contentH) {
    return { x: (px.x - (vp.contentX ?? 0)) / vp.contentW, y: (px.y - (vp.contentY ?? 0)) / vp.contentH };
  }
  return { x: px.x / vp.w, y: px.y / vp.h };
}

export function lock(page: AnchorPage, key: string, e: Omit<AnchorEntry, "hits" | "misses">): AnchorEntry {
  const entry: AnchorEntry = { ...e, hits: 0, misses: 0 };
  page.anchors[key] = entry;
  return entry;
}

export function recordHit(a: AnchorEntry): void { a.hits += 1; }
export function recordMiss(a: AnchorEntry): void { a.misses += 1; }
export function stale(a: AnchorEntry, threshold = 2): boolean { return a.misses >= threshold; }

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

if (process.argv[1] && process.argv[1].endsWith("store.mts")) {
  const carViewport: Viewport = { w: 1920, h: 720 };
  const ratio = toRatio({ x: 1785, y: 38 }, carViewport);
  const entry = lock({ site: "example.com", page: "top", anchors: {} }, "search_icon", {
    kind: "tap", ratio, basis: "screen", verify: { a11yTextRegex: "検索|Search" },
    recordedOn: { w: 1920, h: 720, note: "首析环境留证" },
  });
  const tablet = toPixel(entry, { w: 2560, h: 1600 });
  const back = toPixel(entry, carViewport);
  const okScale = tablet.x === Math.round(1785 * 2560 / 1920) && tablet.y === Math.round(38 * 1600 / 720);
  const okRound = back.x === 1785 && back.y === 38;
  const inContent = toPixel({ ...entry, basis: "content" }, { w: 2000, h: 1000, contentX: 100, contentY: 60, contentW: 1800, contentH: 900 });
  const okContent = inContent.x === Math.round(100 + 0.9296875 * 1800) && inContent.y === Math.round(60 + (38 / 720) * 900);
  console.log(`✓ 比例锁定:${JSON.stringify(ratio)}(车机 1920×720 首析)`);
  console.log(`✓ 平板 2560×1600 复用 → tap (${tablet.x}, ${tablet.y})`);
  console.log(`✓ 回到车机 → (${back.x}, ${back.y})`);
  console.log(`✓ 内容区基准换算 → (${inContent.x}, ${inContent.y})`);
  console.log(okScale && okRound && okContent ? "自测通过:比例是资产,像素是推导值,跨机直接算" : "自测失败");
  process.exit(okScale && okRound && okContent ? 0 : 1);
}
