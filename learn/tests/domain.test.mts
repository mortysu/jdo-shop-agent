import test from "node:test";
import assert from "node:assert/strict";
import {
  computeBaseWidth,
  convertByRatio,
  convertScreenPoint,
  imagePixelFromClient,
  markerRadiusForZoom,
  normalizePoint,
  percentile75,
  pointInRect,
} from "../src/domain/geometry.mts";
import { inferStepCode, isStepCode, pageStep, STEP_DEFINITIONS } from "../src/domain/steps.mts";

test("几何换算：归一化、候选点与矩形判断", () => {
  const screen = { width: 3200, height: 2136 };
  const ratio = normalizePoint({ x: 2769, y: 628 }, screen);
  assert.ok(ratio);
  assert.ok(Math.abs(ratio.x - 0.8653125) < 1e-6);
  assert.ok(Math.abs(ratio.y - 0.294007) < 1e-6);

  const candidate = convertByRatio(ratio, { width: 1920, height: 720 });
  assert.deepEqual(candidate, { x: 1661, y: 212 });

  const candidate16 = convertScreenPoint({ x: 2749, y: 675 }, screen, { width: 1920, height: 720 });
  assert.deepEqual(candidate16, { x: 1649, y: 228 });

  assert.equal(pointInRect({ x: 2769, y: 628 }, { left: 2710, top: 592, width: 117, height: 73 }), true);
  assert.equal(pointInRect({ x: 10, y: 10 }, { left: 2710, top: 592, width: 117, height: 73 }), false);
  assert.equal(normalizePoint({ x: 1, y: 1 }, { width: 0, height: 0 }), null);
});

test("叠层几何：缩放后标记半径与鼠标坐标映射", () => {
  assert.equal(markerRadiusForZoom(3200, 800, 1, 8), 32);
  assert.equal(markerRadiusForZoom(3200, 800, 2, 8), 16);
  const hover = imagePixelFromClient(500, 317, { left: 100, top: 50, width: 800, height: 534 }, 3200, 2136);
  assert.ok(hover);
  assert.equal(hover.x, 1600);
  assert.equal(hover.y, 1068);
  assert.equal(computeBaseWidth(900), 860);
  assert.equal(computeBaseWidth(200), 280);
});

test("P75 使用线性插值，不把空样本填成 0", () => {
  assert.equal(percentile75([]), null);
  assert.equal(percentile75([10]), 10);
  assert.equal(percentile75([1, 2, 3, 4]), 3.25);
});

test("S1–S10 固定步骤定义完整", () => {
  assert.equal(STEP_DEFINITIONS.length, 10);
  assert.deepEqual(
    STEP_DEFINITIONS.map((item) => item.code),
    ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10"],
  );
  assert.equal(isStepCode("S6"), true);
  assert.equal(isStepCode("6"), false);
  assert.equal(pageStep("home"), "S1");
  assert.equal(pageStep("list"), "S7");
  assert.equal(pageStep("detail"), "S10");
});

test("步骤推断：按语义而不是 seq 映射", () => {
  assert.equal(inferStepCode("tap", "Tap - the red 検索 (search) button on the right side of the search box", null).code, "S6");
  assert.equal(inferStepCode("tap", "Tap - the first SONY WH-1000XM5 product (its image or name)", null).code, "S9");
  assert.notEqual(inferStepCode("tap", "Tap - the first SONY product", null).code, "S3");
  assert.equal(inferStepCode("plan", "Act - Find the search box on this page, type keyword, then submit the search.", null).code, "S2");
  assert.equal(inferStepCode("plan", "the red 検索 (search) button on the right of the search input field", null).code, "S6");
  assert.equal(inferStepCode("input", "Input - the active search input field", null).code, "S4");
  assert.equal(inferStepCode("assert", "A product list page is displayed", null).code, "S7");
  assert.equal(inferStepCode("assert", "A product detail page is displayed", null).code, "S10");
  assert.equal(inferStepCode("wait", "The homepage has fully loaded", null).code, "S1");
  assert.equal(inferStepCode("sleep", "Sleep", "S9").code, "S9");
  assert.equal(inferStepCode("unknown-action", "whatever", null).code, null);
});
