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
import { summarizeMethodOverviews, type MethodRunFact } from "../src/domain/status.mts";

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

test("方案对比：按方法汇总耗时 P75 与 Token，标出最快方案与最快链路", () => {
  const facts: MethodRunFact[] = [
    // API：两次成功（600 / 1400 ms，0 Token）+ 一次失败（失败时长不进样本）
    { methodType: "api", strategy: "L0-api-direct", site: "a.test", success: true, durationMs: 600, tokenTotal: 0 },
    { methodType: "api", strategy: "L0-api-direct", site: "b.test", success: true, durationMs: 1400, tokenTotal: 0 },
    { methodType: "api", strategy: "L0-api-direct", site: "a.test", success: false, durationMs: 900, tokenTotal: 0 },
    // DOM：一次成功 15000 ms，0 Token；括号变体归并到基础链路
    { methodType: "dom", strategy: "L1-crawler-dom", site: "a.test", success: true, durationMs: 15000, tokenTotal: 0 },
    { methodType: "dom", strategy: "L1-crawler-dom(变体)", site: "c.test", success: false, durationMs: 0, tokenTotal: 0 },
    // GUI：三次成功带耗时 + 一次 0 耗时成功（不进耗时样本，但计入成功次数与 Token 平均）
    { methodType: "gui", strategy: "L4-visual-android", site: "a.test", success: true, durationMs: 30000, tokenTotal: 10000 },
    { methodType: "gui", strategy: "L4-visual-android", site: "b.test", success: true, durationMs: 60000, tokenTotal: 20000 },
    { methodType: "gui", strategy: "L4-visual-android(变体：清场)", site: "c.test", success: true, durationMs: 120000, tokenTotal: 30000 },
    { methodType: "gui", strategy: "L4-visual-android", site: "d.test", success: true, durationMs: 0, tokenTotal: 0 },
  ];
  const methods = summarizeMethodOverviews(facts);
  assert.deepEqual(methods.map((method) => method.methodType), ["api", "dom", "gui"]);

  const api = methods.find((method) => method.methodType === "api");
  const dom = methods.find((method) => method.methodType === "dom");
  const gui = methods.find((method) => method.methodType === "gui");
  assert.ok(api);
  assert.ok(dom);
  assert.ok(gui);

  // API：P75([600,1400])=1200；0 Token → Token 省 100%；P75 最小 → 时间最快
  assert.equal(api.totalRuns, 3);
  assert.equal(api.successRuns, 2);
  assert.equal(api.siteCount, 2);
  assert.equal(api.attemptedSiteCount, 2, "API 尝试站数含只有失败记录的站点（a/b 两站都试过）");
  assert.equal(api.p75Ms, 1200);
  assert.equal(api.minMs, 600);
  assert.equal(api.maxMs, 1400);
  assert.equal(api.tokenPerSuccess, 0);
  assert.equal(api.isFastest, true);
  assert.equal(api.speedupVsGui, 75); // GUI P75 90000 ÷ 1200
  assert.equal(api.tokenSavingVsGui, 1);

  // GUI：P75([30000,60000,120000])=90000；Token 平均 (10000+20000+30000+0)÷4=15000；不与自身比较
  assert.equal(gui.totalRuns, 4);
  assert.equal(gui.successRuns, 4);
  assert.equal(gui.siteCount, 4);
  assert.equal(gui.attemptedSiteCount, 4);
  assert.equal(gui.p75Ms, 90000);
  assert.equal(gui.minMs, 30000);
  assert.equal(gui.maxMs, 120000);
  assert.equal(gui.tokenPerSuccess, 15000);
  assert.equal(gui.isFastest, false);
  assert.equal(gui.speedupVsGui, null);
  assert.equal(gui.tokenSavingVsGui, null);
  // 括号变体与基础链路合并成一条链路
  assert.equal(gui.chains.length, 1);
  assert.equal(gui.chains[0]?.strategy, "L4-visual-android");
  assert.equal(gui.chains[0]?.runs, 4);
  assert.equal(gui.chains[0]?.successRuns, 4);
  assert.equal(gui.chains[0]?.p75Ms, 90000);
  assert.equal(gui.chains[0]?.isFastest, false);

  // DOM：P75 15000；比 GUI 快 6 倍；链路里只有成功样本的 P75 进了链路统计
  assert.equal(dom.p75Ms, 15000);
  assert.equal(dom.tokenPerSuccess, 0);
  assert.equal(dom.speedupVsGui, 6);
  assert.equal(dom.tokenSavingVsGui, 1);
  assert.equal(dom.attemptedSiteCount, 2, "DOM 尝试 2 站（a 成功、c 只有失败）");
  assert.equal(dom.siteCount, 1, "DOM 成功覆盖 1 站");
  assert.equal(dom.chains.length, 1);
  assert.equal(dom.chains[0]?.strategy, "L1-crawler-dom");
  assert.equal(dom.chains[0]?.runs, 2);
  assert.equal(dom.chains[0]?.successRuns, 1);
  assert.equal(dom.chains[0]?.p75Ms, 15000);

  // 最快链路 = API 直连（跨方案取 P75 最小，仅此一条）
  const fastestChains = methods.flatMap((method) => method.chains).filter((chain) => chain.isFastest);
  assert.deepEqual(fastestChains.map((chain) => chain.strategy), ["L0-api-direct"]);
  assert.equal(api.chains[0]?.strategy, "L0-api-direct");
  assert.equal(api.chains[0]?.p75Ms, 1200);
});

test("方案对比：没有 GUI 样本时不编造倍数，空事实返回空列表", () => {
  assert.deepEqual(summarizeMethodOverviews([]), []);
  const onlyApi = summarizeMethodOverviews([
    { methodType: "api", strategy: "L0-api-direct", site: "a.test", success: true, durationMs: 500, tokenTotal: 0 },
  ]);
  assert.equal(onlyApi.length, 1);
  assert.equal(onlyApi[0]?.methodType, "api");
  assert.equal(onlyApi[0]?.speedupVsGui, null);
  assert.equal(onlyApi[0]?.tokenSavingVsGui, null);
  assert.equal(onlyApi[0]?.isFastest, true);
  assert.equal(onlyApi[0]?.chains[0]?.isFastest, true);

  // 只有失败运行：没有耗时样本，不标最快，也不除零
  const failedOnly = summarizeMethodOverviews([
    { methodType: "gui", strategy: "L4-visual-android", site: "a.test", success: false, durationMs: 30000, tokenTotal: 100 },
  ]);
  assert.equal(failedOnly.length, 1);
  assert.equal(failedOnly[0]?.p75Ms, null);
  assert.equal(failedOnly[0]?.tokenPerSuccess, null);
  assert.equal(failedOnly[0]?.isFastest, false);
  assert.equal(failedOnly[0]?.chains[0]?.isFastest, false);
});
