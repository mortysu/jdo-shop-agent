import type { NormalizedPoint, Point, Rect, Size } from "./types.mts";

export function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function normalizePoint(point: Point, size: Size | null): NormalizedPoint | null {
  if (!size || size.width <= 0 || size.height <= 0) return null;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  return {
    x: roundTo(point.x / size.width, 6),
    y: roundTo(point.y / size.height, 6),
  };
}

export function pointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.left + rect.width &&
    point.y >= rect.top &&
    point.y <= rect.top + rect.height
  );
}

export function convertByRatio(ratio: NormalizedPoint, size: Size): Point | null {
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return null;
  if (size.width <= 0 || size.height <= 0) return null;
  return {
    x: Math.round(ratio.x * size.width),
    y: Math.round(ratio.y * size.height),
  };
}

export function convertScreenPoint(point: Point, from: Size | null, to: Size): Point | null {
  const ratio = normalizePoint(point, from);
  if (!ratio) return null;
  return convertByRatio(ratio, to);
}

export function markerRadiusForZoom(shotW: number, baseW: number, zoom: number, screenRadius = 8): number {
  if (shotW <= 0 || baseW <= 0 || zoom <= 0) return 12;
  const screenScale = (baseW / shotW) * zoom;
  return screenRadius / screenScale;
}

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

export function computeBaseWidth(viewportWidth: number, maxWidth = 860, minWidth = 280): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return minWidth;
  return Math.max(minWidth, Math.min(maxWidth, Math.floor(viewportWidth - 28)));
}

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
