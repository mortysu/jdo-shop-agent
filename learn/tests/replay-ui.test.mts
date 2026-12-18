import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, type Page } from "playwright";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";

const BROWSER_CANDIDATES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];
const executablePath = BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));

interface Alignment {
  dx: number;
  dy: number;
  imgW: number;
  imgH: number;
  overlayW: number;
  overlayH: number;
}

/** 读取图片、叠层、指令标记的屏幕矩形，验证标记中心是否落在原图坐标对应位置。 */
async function alignmentFor(page: Page, x: number, y: number, shotW = 3200, shotH = 2136): Promise<Alignment | null> {
  return page.evaluate(
    ({ px, py, w, h }) => {
      const img = document.querySelector("#viewer-image");
      const marker = document.querySelector('[data-marker="instruction"]');
      const overlay = document.querySelector(".overlay");
      if (!(img instanceof HTMLImageElement) || !(marker instanceof SVGGraphicsElement) || !(overlay instanceof SVGElement)) return null;
      const ir = img.getBoundingClientRect();
      const mr = marker.getBoundingClientRect();
      const or = overlay.getBoundingClientRect();
      const cx = mr.left + mr.width / 2;
      const cy = mr.top + mr.height / 2;
      const ex = ir.left + (px / w) * ir.width;
      const ey = ir.top + (py / h) * ir.height;
      return {
        dx: cx - ex,
        dy: cy - ey,
        imgW: ir.width,
        imgH: ir.height,
        overlayW: or.width,
        overlayH: or.height,
      };
    },
    { px: x, py: y, w: shotW, h: shotH },
  );
}

/** 等待查看器中的图片真正加载完成。 */
async function waitForImage(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const img = document.querySelector("#viewer-image");
    return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
  });
}

test(
  "界面验收：S6 两次提交、缩放后叠层对齐、缺失坐标与筛选返回保留",
  { skip: executablePath ? false : "未找到本机 Chrome/Edge，跳过浏览器验收" },
  async () => {
    if (!executablePath) return;
    const config = createConfig({ port: 0 });
    const sources = createSources(config);
    const app = await startServer({ config, ...sources, port: 0, quiet: true });
    const browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
      const base = app.url;
      // 复现固定场景：链接指定运行 #3，而站点默认选中的是另一条运行。
      // 这里记录实际请求的运行接口，确保打开的是链接指定的 #3 而不是默认运行。
      const requestedRuns: string[] = [];
      page.on("request", (request) => {
        const match = /\/api\/runs\/(\d+)/.exec(request.url());
        if (match?.[1]) requestedRuns.push(match[1]);
      });
      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14`, { waitUntil: "networkidle" });
      await page.waitForSelector('[data-marker="instruction"]');
      await waitForImage(page);

      // 点哪次运行，就打开哪次运行：只能请求 #3，绝不能换成默认运行。
      assert.deepEqual(requestedRuns, ["3"], `应只请求链接指定的运行 #3，实际请求了 ${requestedRuns.join(",")}`);
      const runBadge = await page.locator(".run-badge").first().innerText();
      assert.ok(runBadge.includes("运行 #3"), `运行徽标应显示 #3，实际：${runBadge}`);

      const title = await page.locator(".viewer-code-row").innerText();
      assert.ok(title.includes("S6"));
      assert.ok(title.includes("提交搜索"));
      const initial = await alignmentFor(page, 2769, 628);
      assert.ok(initial);
      assert.ok(Math.abs(initial.dx) < 2, `初始指令标记 X 偏移过大: ${initial.dx}`);
      assert.ok(Math.abs(initial.dy) < 2, `初始指令标记 Y 偏移过大: ${initial.dy}`);
      assert.ok(Math.abs(initial.overlayW - initial.imgW) < 0.5);
      assert.ok(Math.abs(initial.overlayH - initial.imgH) < 0.5);

      const rectCount = await page.locator('[data-layer="rect"]').count();
      assert.equal(rectCount, 1);
      const beforeText = await page.locator(".shot-meta").innerText();
      assert.ok(beforeText.includes("73b2342e"));

      await page.click('button[data-zoom="in"]');
      await page.waitForSelector('[data-marker="instruction"]');
      await page.click('button[data-zoom="in"]');
      await page.waitForSelector('[data-marker="instruction"]');
      assert.equal((await page.locator("#zoom-value").innerText()).trim(), "200%");
      const zoomed = await alignmentFor(page, 2769, 628);
      assert.ok(zoomed);
      assert.ok(zoomed.imgW > initial.imgW * 1.8);
      assert.ok(Math.abs(zoomed.dx) < 2, `200% 缩放后指令标记 X 偏移过大: ${zoomed.dx}`);
      assert.ok(Math.abs(zoomed.dy) < 2, `200% 缩放后指令标记 Y 偏移过大: ${zoomed.dy}`);
      assert.ok(Math.abs(zoomed.overlayW - zoomed.imgW) < 0.5);
      assert.ok(Math.abs(zoomed.overlayH - zoomed.imgH) < 0.5);

      await page.click('.attempt-btn[data-seq="16"]');
      await page.waitForSelector('[data-marker="instruction"]');
      await waitForImage(page);
      assert.ok((await page.locator(".attempt-btn.active").innerText()).includes("seq 16"));
      assert.ok((await page.locator(".viewer-instruction").innerText()).includes("on the right of the search input field"));
      const second = await alignmentFor(page, 2749, 675);
      assert.ok(second);
      assert.ok(Math.abs(second.dx) < 2, `seq16 指令标记 X 偏移过大: ${second.dx}`);
      assert.ok(Math.abs(second.dy) < 2, `seq16 指令标记 Y 偏移过大: ${second.dy}`);
      assert.ok((await page.locator(".shot-meta").innerText()).includes("af777222"));

      await page.click('button[data-side="after"]');
      await waitForImage(page);
      assert.ok((await page.locator(".shot-meta").innerText()).includes("d0cc5718"));
      const afterKind = await page.locator(".shot-badge").innerText();
      assert.ok(afterKind.includes("原始记录"));

      await page.uncheck('input[data-layer="showRect"]');
      assert.equal(await page.locator('[data-layer="rect"]').count(), 0);
      await page.check('input[data-layer="showRect"]');
      assert.equal(await page.locator('[data-layer="rect"]').count(), 1);

      await page.click('.attempt-btn[data-seq="14"]');
      await page.waitForSelector('[data-marker="instruction"]');
      await page.fill("#candidate-w", "1920");
      await page.fill("#candidate-h", "720");
      await page.click("#convert-btn");
      const candidateText = await page.locator("#candidate-result").innerText();
      assert.ok(candidateText.includes("(1661, 212)"), `候选点文本缺少 seq14 结果: ${candidateText}`);
      assert.ok(candidateText.includes("仅为候选点"));
      assert.ok(candidateText.includes("不会发送点击"));

      await page.click('#timeline-section button[data-seq="10"]');
      await page.waitForFunction(() => document.querySelector("#evidence-column")?.textContent?.includes("无坐标") === true);
      assert.ok((await page.locator("#evidence-column").innerText()).includes("无坐标"));
      assert.equal(await page.locator('[data-marker="instruction"]').count(), 0);

      // 矩阵筛选 → 列表页单元格 → 返回，筛选必须保留。
      // 单元格指向的是最近观察该页面的运行（活库会变），所以这里验证「打开的运行 = 单元格指向的运行」，
      // 而不是写死某条运行里的 seq。
      await page.goto(`${base}/?view=matrix&source=sqlite`, { waitUntil: "networkidle" });
      await page.selectOption('select[data-filter="site"]', "www.yodobashi.com");
      await page.waitForFunction(() => location.search.includes("fSite=www.yodobashi.com") && document.querySelectorAll("tbody tr").length === 1);
      const listCellHref = await page.locator('tbody tr[data-site="www.yodobashi.com"] .page-cell[data-page="list"]').getAttribute("href");
      assert.ok(listCellHref, "列表页单元格应有跳转地址");
      const listCellRun = /run=(\d+)/.exec(listCellHref)?.[1] ?? null;
      assert.ok(listCellRun, `列表页单元格地址应带 run 参数：${listCellHref}`);
      await page.click('tbody tr[data-site="www.yodobashi.com"] .page-cell[data-page="list"]');
      await page.waitForSelector(".detail-header");
      assert.ok((await page.locator(".run-badge").first().innerText()).includes(`运行 #${listCellRun}`));
      assert.ok((await page.locator(".viewer-code-row").innerText()).includes("S7"));
      // 切到 S6：默认选中的必须是该运行自己的第一次尝试，而不是别的运行里的 seq。
      await page.click('[data-group="S6"]');
      await page.waitForFunction(() => document.querySelector(".viewer-code-row")?.textContent?.includes("S6") === true);
      const firstAttemptSeq = await page.locator(".attempt-btn").first().getAttribute("data-seq");
      assert.equal(await page.locator(".attempt-btn.active").getAttribute("data-seq"), firstAttemptSeq, "S6 应默认选中本运行的第一条尝试");

      await page.click("[data-back-matrix]");
      await page.waitForSelector("table.matrix-table");
      assert.equal(await page.locator('select[data-filter="site"]').inputValue(), "www.yodobashi.com");
      assert.equal(await page.locator("tbody tr").count(), 1);

      // 刷新后仍是链接指定的运行 #3，不会退回默认运行。
      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14`, { waitUntil: "networkidle" });
      await page.waitForSelector('[data-marker="instruction"]');
      await waitForImage(page);
      assert.ok((await page.locator(".run-badge").first().innerText()).includes("运行 #3"));
      const urlAfterReload = page.url();
      assert.ok(urlAfterReload.includes("run=3"), `刷新后地址应保留 run=3，实际：${urlAfterReload}`);

      // 历史跳转：从 #3 的时间线切到另一条历史运行，地址和页面必须一起变。
      requestedRuns.length = 0;
      await page.click('.timeline-tab[data-tab="success"]');
      const historyItems = page.locator("[data-history-run]");
      const historyCount = await historyItems.count();
      if (historyCount > 0) {
        const targetChainId = await historyItems.first().getAttribute("data-history-run");
        await historyItems.first().click();
        await page.waitForSelector(".detail-header");
        const jumped = await page.locator(".run-badge").first().innerText();
        assert.ok(jumped.includes(`运行 #${targetChainId}`), `历史跳转应打开 #${targetChainId}，实际：${jumped}`);
      }

      // 传错运行：链接写 #999（不存在），必须明确提示，不悄悄换成其他运行。
      requestedRuns.length = 0;
      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=999`, { waitUntil: "networkidle" });
      await page.waitForSelector(".empty-state");
      const invalidText = await page.locator(".empty-state").innerText();
      assert.ok(invalidText.includes("指定的运行无法回放"), `应提示运行无法回放：${invalidText}`);
      assert.ok(invalidText.includes("#999"), `提示里应带上传错的运行编号：${invalidText}`);
      await page.waitForFunction(() => document.querySelector(".empty-state") !== null);
      assert.deepEqual(requestedRuns, [], `传错运行时不应请求任何运行接口，实际：${requestedRuns.join(",")}`);
    } finally {
      await browser.close();
      await app.close();
    }
  },
);
