import type { NormalizedPoint, Point, Rect, Size } from "./types.mts";

/** 四舍五入到指定小数位，避免界面展示长浮点尾巴。 */
export function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 把图像像素坐标归一化到 [0,1] 屏幕比例；尺寸无效时返回 null。 */
export function normalizePoint(point: Point, size: Size | null): NormalizedPoint | null {
  if (!size || size.width <= 0 || size.height <= 0) return null;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  return {
    x: roundTo(point.x / size.width, 6),
    y: roundTo(point.y / size.height, 6),
  };
}

/** 判断点是否落在矩形内（含边界）；用于发现执行参数自相矛盾。 */
export function pointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.left + rect.width &&
    point.y >= rect.top &&
    point.y <= rect.top + rect.height
  );
}

/** 按归一化比例换算到另一分辨率的候选像素点。 */
export function convertByRatio(ratio: NormalizedPoint, size: Size): Point | null {
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return null;
  if (size.width <= 0 || size.height <= 0) return null;
  return {
    x: Math.round(ratio.x * size.width),
    y: Math.round(ratio.y * size.height),
  };
}

/** 按全屏比例把源图上的点换算到目标分辨率；不处理内容区偏移。 */
export function convertScreenPoint(point: Point, from: Size | null, to: Size): Point | null {
  const ratio = normalizePoint(point, from);
  if (!ratio) return null;
  return convertByRatio(ratio, to);
}

/** 计算叠层标记在当前缩放下的图像像素半径，保证屏幕上的视觉大小稳定。 */
export function markerRadiusForZoom(shotW: number, baseW: number, zoom: number, screenRadius = 8): number {
  if (shotW <= 0 || baseW <= 0 || zoom <= 0) return 12;
  const screenScale = (baseW / shotW) * zoom;
  return screenRadius / screenScale;
}

/** 把浏览器视口坐标换算回原图像素坐标；与缩放、滚动共用同一套矩形变换。 */
export function imagePixelFromClient(
  clientX: number,
  clientY: number,
  stageRect: { left: number; top: number; width: number; height: number },
  shotW: number,
  shotH: number,
): Point | null {
  if (stageRect.width <= 0 || stageRect.height <= 0 || shotW <= 0 || shotH <= 0) return null;
  return {
    x: Math.round(((clientX - stageRect.left) / stageRect.width) * shotW),
    y: Math.round(((clientY - stageRect.top) / stageRect.height) * shotH),
  };
}

/** 计算图片适配查看器的基准宽度，限制在合理范围，避免小屏溢出。 */
export function computeBaseWidth(viewportWidth: number, maxWidth = 860, minWidth = 280): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return minWidth;
  return Math.max(minWidth, Math.min(maxWidth, Math.floor(viewportWidth - 28)));
}

/** 线性插值 P75；样本不足 1 个返回 null。 */
export function percentile75(values: number[]): number | null {
  const clean = values.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0] ?? null;
  const position = (clean.length - 1) * 0.75;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const lowValue = clean[lower];
  const highValue = clean[upper];
  if (lowValue === undefined || highValue === undefined) return null;
  return lowValue + (highValue - lowValue) * (position - lower);
}

/** 把矩形限制在图像边界内，供旧数据异常时安全绘制。 */
export function clampRect(rect: Rect, size: Size): Rect {
  const left = Math.max(0, Math.min(rect.left, size.width));
  const top = Math.max(0, Math.min(rect.top, size.height));
  const right = Math.max(left, Math.min(rect.left + rect.width, size.width));
  const bottom = Math.max(top, Math.min(rect.top + rect.height, size.height));
  return { left, top, width: right - left, height: bottom - top };
}
