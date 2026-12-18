import type { NormalizedPoint, StepReplay } from "./api.js";
import { escapeHtml } from "./ui.js";

export interface OverlayState {
  showRect: boolean;
  showPlan: boolean;
  showInstruction: boolean;
  showDevice: boolean;
}

/** 计算叠层标记在当前缩放下的图像像素半径，保证屏幕视觉大小稳定。 */
export function markerRadius(shotW: number, baseW: number, zoom: number, screenRadius = 8): number {
  if (shotW <= 0 || baseW <= 0 || zoom <= 0) return 12;
  return screenRadius / ((baseW / shotW) * zoom);
}

/** 把归一化比例换算为目标分辨率的候选像素点。 */
export function convertByRatio(ratio: NormalizedPoint, width: number, height: number): { x: number; y: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { x: Math.round(ratio.x * width), y: Math.round(ratio.y * height) };
}

/** 把鼠标视口坐标换算回原图像素坐标；与缩放、滚动共用同一矩形。 */
export function imagePixelFromClient(
  clientX: number,
  clientY: number,
  stageRect: { left: number; top: number; width: number; height: number },
  shotW: number,
  shotH: number,
): { x: number; y: number } | null {
  if (stageRect.width <= 0 || stageRect.height <= 0 || shotW <= 0 || shotH <= 0) return null;
  return {
    x: Math.round(((clientX - stageRect.left) / stageRect.width) * shotW),
    y: Math.round(((clientY - stageRect.top) / stageRect.height) * shotH),
  };
}

/** 生成截图上的 SVG 叠层：控件框、计划点、指令目标点、设备回报点共用 viewBox 变换。 */
export function buildOverlaySvg(replay: StepReplay, state: OverlayState, baseW: number, zoom: number): string {
  const screen = replay.control.screen;
  if (!screen) return "";
  const w = screen.width;
  const h = screen.height;
  const r = markerRadius(w, baseW, zoom, 8);
  const fontSize = Math.max(r * 0.9, 9 / Math.max((baseW / w) * zoom, 0.01));
  const parts: string[] = [];

  if (state.showRect && replay.control.rect) {
    const rect = replay.control.rect;
    const left = Math.max(0, Math.min(rect.left, w));
    const top = Math.max(0, Math.min(rect.top, h));
    const right = Math.max(left, Math.min(rect.left + rect.width, w));
    const bottom = Math.max(top, Math.min(rect.top + rect.height, h));
    parts.push(
      `<rect data-layer="rect" x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="none" stroke="#f59e0b" stroke-width="2" vector-effect="non-scaling-stroke" />`,
    );
  }

  const plan = replay.points.plan;
  if (state.showPlan && plan.present && plan.x !== null && plan.y !== null) {
    parts.push(
      `<circle data-marker="plan" cx="${plan.x}" cy="${plan.y}" r="${(r * 1.35).toFixed(2)}" fill="none" stroke="#38bdf8" stroke-width="2" vector-effect="non-scaling-stroke" />`,
    );
    parts.push(
      `<text x="${Math.min(w - 4, plan.x + r * 1.6).toFixed(2)}" y="${Math.max(fontSize, plan.y - r * 1.2).toFixed(2)}" font-size="${fontSize.toFixed(2)}" fill="#38bdf8" stroke="#0f172a" stroke-width="${(fontSize * 0.18).toFixed(2)}" paint-order="stroke">计划</text>`,
    );
  }

  const instruction = replay.points.instruction;
  if (state.showInstruction && instruction.present && instruction.x !== null && instruction.y !== null) {
    const x = instruction.x;
    const y = instruction.y;
    const arm = r * 1.7;
    parts.push(
      `<g data-marker="instruction-group">
        <line x1="${x - arm}" y1="${y}" x2="${x + arm}" y2="${y}" stroke="#ef4444" stroke-width="2" vector-effect="non-scaling-stroke" />
        <line x1="${x}" y1="${y - arm}" x2="${x}" y2="${y + arm}" stroke="#ef4444" stroke-width="2" vector-effect="non-scaling-stroke" />
        <circle data-marker="instruction" cx="${x}" cy="${y}" r="${r.toFixed(2)}" fill="#ef4444" fill-opacity="0.88" stroke="#ffffff" stroke-width="2" vector-effect="non-scaling-stroke" />
        <text x="${Math.min(w - 4, x + r * 1.6).toFixed(2)}" y="${Math.max(fontSize, y + r * 3.2).toFixed(2)}" font-size="${fontSize.toFixed(2)}" fill="#ef4444" stroke="#0f172a" stroke-width="${(fontSize * 0.18).toFixed(2)}" paint-order="stroke">指令</text>
      </g>`,
    );
  }

  const device = replay.points.device;
  if (state.showDevice && device.present && device.x !== null && device.y !== null) {
    const x = device.x;
    const y = device.y;
    const points = `${x},${y - r} ${x + r},${y} ${x},${y + r} ${x - r},${y}`;
    parts.push(
      `<polygon data-marker="device" points="${points}" fill="#22c55e" fill-opacity="0.9" stroke="#ffffff" stroke-width="2" vector-effect="non-scaling-stroke" />`,
    );
    parts.push(
      `<text x="${Math.min(w - 4, x + r * 1.6).toFixed(2)}" y="${Math.max(fontSize, y - r * 1.2).toFixed(2)}" font-size="${fontSize.toFixed(2)}" fill="#22c55e" stroke="#0f172a" stroke-width="${(fontSize * 0.18).toFixed(2)}" paint-order="stroke">设备</text>`,
    );
  }

  return `<svg class="overlay" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true" data-shot-w="${w}" data-shot-h="${h}">${parts.join("")}</svg>`;
}

/** 生成“另一分辨率换算候选点”的结果区；只做全屏比例换算，不声称已定位。 */
export function renderCandidateResult(replay: StepReplay, width: number, height: number): string {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return `<div class="candidate-warn">请输入大于 0 的整数分辨率。</div>`;
  }
  const screen = replay.control.screen;
  const lines: string[] = [];
  const plan = replay.points.plan;
  if (screen && plan.present && plan.x !== null && plan.y !== null) {
    const ratio = { x: plan.x / screen.width, y: plan.y / screen.height };
    const candidate = convertByRatio(ratio, width, height);
    if (candidate) lines.push(`计划点 → (${candidate.x}, ${candidate.y})`);
  }
  const instruction = replay.points.instruction;
  const normalized =
    replay.control.normalized ??
    (screen && instruction.present && instruction.x !== null && instruction.y !== null
      ? { x: instruction.x / screen.width, y: instruction.y / screen.height }
      : null);
  if (normalized) {
    const candidate = convertByRatio(normalized, width, height);
    if (candidate) lines.push(`指令目标点 → (${candidate.x}, ${candidate.y})`);
  }
  if (lines.length === 0) {
    return `<div class="candidate-warn">无可用坐标，无法换算候选点。</div>`;
  }
  return `
    <div class="candidate-lines">${lines.map((line) => `<div>${escapeHtml(line)}</div>`).join("")}</div>
    <p class="candidate-note">基于全屏比例换算，仅为候选点；需现场重定位并验证遮挡。${replay.control.contentArea ? "" : "内容区尺寸尚未采集，未做内容区偏移换算。"}后台不会发送点击。</p>
  `;
}
