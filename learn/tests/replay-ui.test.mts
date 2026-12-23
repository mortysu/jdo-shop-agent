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
      const requestedRuns: string[] = [];
      page.on("request", (request) => {
        const match = /\/api\/runs\/(\d+)/.exec(request.url());
        if (match?.[1]) requestedRuns.push(match[1]);
      });
      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14`, { waitUntil: "networkidle" });
      await page.waitForSelector('[data-marker="instruction"]');
      await waitForImage(page);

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

      await page.goto(`${base}/?view=matrix&source=sqlite`, { waitUntil: "networkidle" });
      await page.selectOption('select[data-filter="site"]', "www.yodobashi.com");
      await page.waitForFunction(() => location.search.includes("fSite=www.yodobashi.com") && document.querySelectorAll("tbody tr[data-site]").length === 1);
      const listCellHref = await page.locator('tbody tr[data-site="www.yodobashi.com"] .page-cell[data-page="list"]').getAttribute("href");
      assert.ok(listCellHref, "列表页单元格应有跳转地址");
      const listCellRun = /run=(\d+)/.exec(listCellHref)?.[1] ?? null;
      const listCellStep = /step=(S\d+)/.exec(listCellHref)?.[1] ?? null;
      const listCellSeq = /seq=(\d+)/.exec(listCellHref)?.[1] ?? null;
      assert.ok(listCellRun, `列表页单元格地址应带 run 参数：${listCellHref}`);
      assert.ok(listCellStep, `列表页单元格地址应带 step 参数（来自证据，不按页面硬编码）：${listCellHref}`);
      assert.ok(listCellSeq, `列表页单元格地址应带 seq 参数：${listCellHref}`);
      await page.click('tbody tr[data-site="www.yodobashi.com"] .page-cell[data-page="list"]');
      await page.waitForSelector(".detail-header");
      assert.ok((await page.locator(".run-badge").first().innerText()).includes(`运行 #${listCellRun}`));
      assert.ok((await page.locator(".viewer-code-row").innerText()).includes(listCellStep!), `打开的步骤应是 ${listCellStep}，而非按页面硬编码的 S7`);
      const listChip = page.locator("#timeline-section .timeline-chip.active");
      assert.equal(await listChip.count(), 1, "列表格打开后时间线应有且只有一条选中记录");
      assert.equal(await listChip.getAttribute("data-seq"), listCellSeq, "时间线选中的 seq 应等于单元格 href 的 seq");
      assert.ok(page.url().includes(`run=${listCellRun}`), `地址栏应保留 run=${listCellRun}，实际：${page.url()}`);
      await page.click('[data-group="S6"]');
      await page.waitForFunction(() => document.querySelector(".viewer-code-row")?.textContent?.includes("S6") === true);
      const firstAttemptSeq = await page.locator(".attempt-btn").first().getAttribute("data-seq");
      assert.equal(await page.locator(".attempt-btn.active").getAttribute("data-seq"), firstAttemptSeq, "S6 应默认选中本运行的第一条尝试");

      await page.click("[data-back-matrix]");
      await page.waitForSelector("table.matrix-table");
      assert.equal(await page.locator('select[data-filter="site"]').inputValue(), "www.yodobashi.com");
      assert.equal(await page.locator("tbody tr[data-site]").count(), 1);

      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14`, { waitUntil: "networkidle" });
      await page.waitForSelector('[data-marker="instruction"]');
      await waitForImage(page);
      assert.ok((await page.locator(".run-badge").first().innerText()).includes("运行 #3"));
      const urlAfterReload = page.url();
      assert.ok(urlAfterReload.includes("run=3"), `刷新后地址应保留 run=3，实际：${urlAfterReload}`);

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

      for (const chainId of [28, 73]) {
        const historyHref = await (async (): Promise<string> => {
          await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14`, { waitUntil: "networkidle" });
          await page.waitForSelector('[data-marker="instruction"]');
          await page.click('.timeline-tab[data-tab="success"]');
          await page.waitForSelector(`[data-history-run="${chainId}"]`);
          return (await page.locator(`[data-history-run="${chainId}"]`).getAttribute("href")) ?? "";
        })();
        assert.ok(!/[?&]step=/.test(historyHref), `历史链接不应硬写步骤参数（无 S6 的运行会被拒），实际：${historyHref}`);
        assert.ok(!/[?&]seq=/.test(historyHref), `历史链接不应拼 seq，实际：${historyHref}`);
        await page.click(`[data-history-run="${chainId}"]`);
        await page.waitForSelector(".detail-header");
        await page.waitForSelector("#timeline-section .timeline-chip");
        const bodyText = await page.locator("main").innerText();
        assert.ok(!bodyText.includes("指定的记录无法打开"), `#${chainId} 不应出现错误提示：${bodyText.slice(0, 200)}`);
        assert.ok(!bodyText.includes("没有步骤 S6 的记录"), `#${chainId} 不应提示缺 S6：${bodyText.slice(0, 200)}`);
        assert.ok((await page.locator(".run-badge").first().innerText()).includes(`运行 #${chainId}`), `应打开 #${chainId}`);
        const activeChip = page.locator("#timeline-section .timeline-chip.active");
        assert.equal(await activeChip.count(), 1, `#${chainId} 时间线应有且只有一条选中记录`);
        const activeSeq = await activeChip.getAttribute("data-seq");
        assert.ok(activeSeq, `#${chainId} 选中记录应有 data-seq`);
        const chipText = await activeChip.innerText();
        assert.ok(chipText.trim().length > 0, `#${chainId} 选中记录应有正文`);
        const runJson = (await (await fetch(`${base}/api/runs/${chainId}?source=sqlite`)).json()) as { run: { steps: Array<{ seq: number }> } };
        assert.ok(runJson.run.steps.some((step) => String(step.seq) === activeSeq), `#${chainId} 选中的 seq ${activeSeq} 不属于该运行`);
        assert.equal(await page.locator("#evidence-column").innerText().then((t) => t.length > 0), true, `#${chainId} 证据栏应有内容`);
      }
      {
        const zeroChainId = await (async () => {
          const siteJson = (await (await fetch(`${base}/api/sites/www.yodobashi.com?source=sqlite`)).json()) as { runs: Array<{ chainId: string; stepsCount: number }> };
          return siteJson.runs.find((item) => item.stepsCount === 0)?.chainId ?? null;
        })();
        if (zeroChainId !== null) {
          await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=${zeroChainId}`, { waitUntil: "networkidle" });
          await page.waitForSelector(".detail-header");
          const zeroText = await page.locator("main").innerText();
          assert.ok(zeroText.includes("该运行没有步骤记录"), `零步骤运行应显示「该运行没有步骤记录」，实际：${zeroText.slice(0, 200)}`);
          assert.ok(!zeroText.includes("指定的记录无法打开"), `零步骤运行不应报记录无法打开：${zeroText.slice(0, 200)}`);
        }
      }

      requestedRuns.length = 0;
      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=999`, { waitUntil: "networkidle" });
      await page.waitForSelector(".empty-state");
      const invalidText = await page.locator(".empty-state").innerText();
      assert.ok(invalidText.includes("指定的运行无法回放"), `应提示运行无法回放：${invalidText}`);
      assert.ok(invalidText.includes("#999"), `提示里应带上传错的运行编号：${invalidText}`);
      await page.waitForFunction(() => document.querySelector(".empty-state") !== null);
      assert.deepEqual(requestedRuns, [], `传错运行时不应请求任何运行接口，实际：${requestedRuns.join(",")}`);

      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=16`, { waitUntil: "networkidle" });
      await page.waitForSelector('[data-marker="instruction"]');
      await waitForImage(page);
      assert.equal(await page.locator(".attempt-btn.active").getAttribute("data-seq"), "16", "链接指定 seq 16 应直接打开 16");
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector('[data-marker="instruction"]');
      await waitForImage(page);
      assert.ok((await page.locator(".run-badge").first().innerText()).includes("运行 #3"));
      assert.equal(await page.locator(".attempt-btn.active").getAttribute("data-seq"), "16", "真刷新后应保持 seq 16");
      assert.ok(page.url().includes("run=3") && page.url().includes("seq=16"), `刷新后地址应保留 run=3&seq=16，实际：${page.url()}`);

      const badSeqCases: Array<{ seq: string; expect: string[] }> = [
        { seq: "999", expect: ["没有序号为 999 的记录"] },
        { seq: "9", expect: ["属于步骤 S10", "S6 不一致"] },
      ];
      for (const badCase of badSeqCases) {
        requestedRuns.length = 0;
        await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=${badCase.seq}`, { waitUntil: "networkidle" });
        await page.waitForSelector(".empty-state");
        const badText = await page.locator(".empty-state").innerText();
        assert.ok(badText.includes("指定的记录无法打开"), `seq=${badCase.seq} 应提示记录无法打开：${badText}`);
        assert.ok(badText.includes(badCase.seq), `提示里应带上无效的序号 ${badCase.seq}：${badText}`);
        for (const fragment of badCase.expect) {
          assert.ok(badText.includes(fragment), `seq=${badCase.seq} 的提示应包含「${fragment}」，实际：${badText}`);
        }
        assert.ok(badText.includes("没有悄悄换成其他记录"), `seq=${badCase.seq} 应说明没有换记录：${badText}`);
        assert.equal(await page.locator("#viewer-image").count(), 0, `seq=${badCase.seq} 无效时不应渲染任何记录截图`);
      }
      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=`, { waitUntil: "networkidle" });
      await page.waitForSelector('[data-marker="instruction"]');
      assert.ok((await page.locator(".run-badge").first().innerText()).includes("运行 #3"), "空 seq 应回落到默认记录而不是报错");
    } finally {
      await browser.close();
      await app.close();
    }
  },
);

test(
  "证据定位：矩阵每格打开同一运行的同一条记录；固定样例逐项核对；活库逐格错位为 0",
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

      const matrixResponse = await fetch(`${base}/api/matrix?source=sqlite`);
      assert.ok(matrixResponse.ok, `矩阵接口应可用，实际状态 ${matrixResponse.status}`);
      const matrix = (await matrixResponse.json()) as {
        rows: Array<{
          site: string;
          pages: Record<"home" | "list" | "detail", { observedChainId: string | null; observedStep: string | null; observedSeq: number | null; status: string; methodLabel: string }>;
        }>;
      };
      const runCache = new Map<string, Array<{ seq: number; stepCode: string | null }>>();
      const methodCache = new Map<string, string>();
      const misaligned: string[] = [];
      const methodMismatch: string[] = [];
      let checkedCells = 0;
      let cellsWithSeq = 0;
      let cellsWithEvidence = 0;
      for (const row of matrix.rows) {
        for (const pageKind of ["home", "list", "detail"] as const) {
          const cell = row.pages[pageKind];
          if (cell.observedChainId === null) {
            if (cell.observedStep !== null || cell.observedSeq !== null) {
              misaligned.push(`${row.site}/${pageKind}: 无运行号却带 step=${cell.observedStep} seq=${cell.observedSeq}`);
            }
            if (cell.methodLabel !== "尚未采集") {
              methodMismatch.push(`${row.site}/${pageKind}: 无运行证据却显示方法「${cell.methodLabel}」`);
            }
            continue;
          }
          checkedCells += 1;
          if (cell.observedStep === null) {
            misaligned.push(`${row.site}/${pageKind}: 有运行号 #${cell.observedChainId} 却没有步骤编码`);
            continue;
          }
          if (cell.observedSeq === null) {
            misaligned.push(`${row.site}/${pageKind}: 有运行号 #${cell.observedChainId} 却没有序号`);
            continue;
          }
          cellsWithSeq += 1;
          cellsWithEvidence += 1;
          const key = String(cell.observedChainId);
          let steps = runCache.get(key);
          if (!steps) {
            const runResponse = await fetch(`${base}/api/runs/${cell.observedChainId}?source=sqlite`);
            assert.ok(runResponse.ok, `运行 #${cell.observedChainId} 接口应可用，实际状态 ${runResponse.status}`);
            const run = (await runResponse.json()) as { run: { steps: Array<{ seq: number; stepCode: string | null }>; methodLabel: string } };
            steps = run.run.steps;
            runCache.set(key, steps);
            methodCache.set(key, run.run.methodLabel);
          }
          const matched = steps.find((step) => step.seq === cell.observedSeq);
          if (!matched) {
            misaligned.push(`${row.site}/${pageKind}: href 指向 #${cell.observedChainId} seq ${cell.observedSeq}，但该运行里没有这个序号`);
            continue;
          }
          if (matched.stepCode !== cell.observedStep) {
            misaligned.push(`${row.site}/${pageKind}: href 指向 #${cell.observedChainId} seq ${cell.observedSeq} step ${cell.observedStep}，但该序号实际属于 ${matched.stepCode ?? "未归类"}`);
          }
          const runMethod = methodCache.get(key);
          if (runMethod !== undefined && runMethod !== cell.methodLabel) {
            methodMismatch.push(`${row.site}/${pageKind}: 页面格显示「${cell.methodLabel}」，但证据运行 #${cell.observedChainId} 的方法是「${runMethod}」`);
          }
        }
      }
      assert.equal(misaligned.length, 0, `活库逐格核对发现 ${misaligned.length} 处错位：\n${misaligned.join("\n")}`);
      assert.equal(methodMismatch.length, 0, `活库逐格核对发现 ${methodMismatch.length} 处方法归属错位：\n${methodMismatch.join("\n")}`);
      assert.ok(checkedCells > 0, "活库里应有带运行号的单元格可核对");
      assert.ok(cellsWithSeq > 0, "活库里应有带明确序号的单元格可核对");
      assert.ok(cellsWithEvidence > 0, "活库里应有带证据的单元格可核对方法");

      const openCell = async (site: string, pageKind: "home" | "list" | "detail"): Promise<{ href: string; run: string; step: string; seq: string; evidence: string }> => {
        await page.goto(`${base}/?view=matrix&source=sqlite&fSite=${encodeURIComponent(site)}`, { waitUntil: "networkidle" });
        await page.waitForSelector(`tbody tr[data-site="${site}"] .page-cell[data-page="${pageKind}"]`);
        const cell = page.locator(`tbody tr[data-site="${site}"] .page-cell[data-page="${pageKind}"]`);
        const href = (await cell.getAttribute("href")) ?? "";
        const evidence = (await cell.locator(".cell-evidence").innerText()) ?? "";
        const run = /run=(\d+)/.exec(href)?.[1] ?? "";
        const step = /step=(S\d+)/.exec(href)?.[1] ?? "";
        const seq = /seq=(\d+)/.exec(href)?.[1] ?? "";
        assert.ok(run && step && seq, `${site}/${pageKind} 单元格地址应带 run/step/seq，实际：${href}`);
        await cell.click();
        await page.waitForSelector(".detail-header");
        return { href, run, step, seq, evidence };
      };
      const readOpened = async (): Promise<{ run: string; step: string; seq: string | null; chipText: string }> => {
        const badge = await page.locator(".run-badge").first().innerText();
        const codeRow = await page.locator(".viewer-code-row").innerText();
        const chip = page.locator("#timeline-section .timeline-chip.active");
        const seq = (await chip.count()) === 1 ? ((await chip.getAttribute("data-seq")) ?? null) : null;
        const chipText = (await chip.count()) === 1 ? ((await chip.innerText()) ?? "") : "";
        return { run: /#(\d+)/.exec(badge)?.[1] ?? "", step: /(S\d+)/.exec(codeRow)?.[1] ?? "", seq, chipText };
      };
      const assertOpenedMatchesCell = async (opened: { run: string; step: string; seq: string }, label: string): Promise<void> => {
        const actual = await readOpened();
        assert.equal(actual.run, opened.run, `${label}：打开的运行应等于单元格指向的运行`);
        assert.equal(actual.step, opened.step, `${label}：打开的步骤应等于单元格 href 的步骤`);
        assert.equal(actual.seq, opened.seq, `${label}：时间线选中的 seq 应等于单元格 href 的 seq`);
        assert.ok(actual.chipText.trim().length > 0, `${label}：时间线选中记录应有正文`);
        const runJson = (await (await fetch(`${base}/api/runs/${opened.run}?source=sqlite`)).json()) as {
          run: { steps: Array<{ seq: number; stepCode: string | null }> };
        };
        const matched = runJson.run.steps.find((step) => String(step.seq) === opened.seq);
        assert.ok(matched, `${label}：选中的 seq ${opened.seq} 不属于运行 #${opened.run}`);
        assert.equal(matched.stepCode, opened.step, `${label}：seq ${opened.seq} 的步骤编码应是 ${opened.step}`);
      };

      {
        const opened = await openCell("www.rakuten.co.jp", "list");
        assert.equal(opened.step, "S7", `乐天列表页应是 S7 断言，实际：${opened.href}`);
        await assertOpenedMatchesCell(opened, "乐天列表页");
      }
      {
        const opened = await openCell("www.yodobashi.com", "home");
        assert.equal(opened.step, "S1", `Yodobashi 主页应是 S1，实际：${opened.href}`);
        await assertOpenedMatchesCell(opened, "Yodobashi 主页");
      }
      {
        const opened = await openCell("www.starbucks.co.jp", "list");
        assert.ok(opened.evidence.includes("仅观察"), `星巴克列表页应是「仅观察」，实际：${opened.evidence}`);
        assert.ok(opened.evidence.includes(`#${opened.run}`), `证据文案应与 href 的运行号一致，文案：${opened.evidence}，href：${opened.href}`);
        assert.notEqual(opened.step, "S1", `星巴克列表页仅观察时不得跳到 S1，实际：${opened.href}`);
        await assertOpenedMatchesCell(opened, "星巴克列表页（仅观察）");
      }
    } finally {
      await browser.close();
      await app.close();
    }
  },
);

test(
  "无证据页面格：不可点击、不打开任何记录；仅观察与有断言的格子仍可点击",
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

      const inspectCell = async (source: string, site: string, pageKind: "home" | "list" | "detail") => {
        await page.goto(`${base}/?view=matrix&source=${source}&fSite=${encodeURIComponent(site)}`, { waitUntil: "networkidle" });
        const cell = page.locator(`tbody tr[data-site="${site}"] .page-cell[data-page="${pageKind}"]`);
        await cell.waitFor();
        return {
          tag: (await cell.evaluate((el) => el.tagName.toLowerCase())) as string,
          href: await cell.getAttribute("href"),
          evidence: (await cell.locator(".cell-evidence").innerText()) ?? "",
          status: (await cell.getAttribute("data-status")) ?? "",
        };
      };

      {
        const cell = await inspectCell("sqlite", "www.rakuten.co.jp", "detail");
        assert.equal(cell.status, "unexplored", "乐天详情页应为未探索");
        assert.ok(cell.evidence.includes("无运行证据"), `无证据格应显示「无运行证据」，实际：${cell.evidence}`);
        assert.equal(cell.href, null, `无证据格不应有跳转地址，实际：${cell.href}`);
        assert.notEqual(cell.tag, "a", `无证据格不应渲染成链接（<a>），实际：<${cell.tag}>`);
        await page.locator('tbody tr[data-site="www.rakuten.co.jp"] .page-cell[data-page="detail"]').click();
        await page.waitForTimeout(300);
        assert.ok(page.url().includes("view=matrix"), `点击无证据格不应离开矩阵页，实际到了：${page.url()}`);
        assert.equal(await page.locator(".detail-header").count(), 0, "点击无证据格不应打开任何详情");
        assert.equal(await page.locator("#viewer-image").count(), 0, "点击无证据格不应出现主页截图");
      }
      {
        const cell = await inspectCell("demo", "demo-home-only.test", "detail");
        assert.ok(cell.evidence.includes("无运行证据"), `演示数据无证据格应显示「无运行证据」，实际：${cell.evidence}`);
        assert.equal(cell.href, null, `演示数据无证据格不应有跳转地址，实际：${cell.href}`);
        assert.notEqual(cell.tag, "a", `演示数据无证据格不应渲染成链接，实际：<${cell.tag}>`);
      }
      {
        await page.goto(`${base}/?view=matrix&source=sqlite&fSite=www.rakuten.co.jp`, { waitUntil: "networkidle" });
        const siteLink = page.locator('tbody tr[data-site="www.rakuten.co.jp"] a.site-link, tbody tr[data-site="www.rakuten.co.jp"] .site-name a').first();
        const siteHref = await siteLink.getAttribute("href");
        assert.ok(siteHref && siteHref.includes("view=detail") && siteHref.includes("site=www.rakuten.co.jp"), `站点名应保留进入默认运行的入口，实际：${siteHref}`);
      }

      {
        const cell = await inspectCell("sqlite", "www.starbucks.co.jp", "list");
        assert.equal(cell.status, "observed", "星巴克列表页应为仅观察");
        assert.ok(cell.evidence.includes("仅观察"), `仅观察格应显示「仅观察」，实际：${cell.evidence}`);
        assert.equal(cell.tag, "a", `仅观察格应渲染成链接，实际：<${cell.tag}>`);
        assert.ok(cell.href && /run=\d+/.test(cell.href) && /step=S\d+/.test(cell.href) && /seq=\d+/.test(cell.href), `仅观察格 href 应带 run/step/seq，实际：${cell.href}`);
      }
      {
        const cell = await inspectCell("sqlite", "www.rakuten.co.jp", "list");
        assert.equal(cell.status, "verified", "乐天列表页应为已验证");
        assert.equal(cell.tag, "a", `有断言格应渲染成链接，实际：<${cell.tag}>`);
        assert.ok(cell.href && /run=\d+/.test(cell.href) && /step=S\d+/.test(cell.href) && /seq=\d+/.test(cell.href), `有断言格 href 应带 run/step/seq，实际：${cell.href}`);
      }
      for (const source of ["sqlite", "demo"]) {
        await page.goto(`${base}/?view=matrix&source=${source}`, { waitUntil: "networkidle" });
        await page.waitForSelector("table.matrix-table");
        const audit = await page.evaluate(() => {
          const problems: string[] = [];
          let inert = 0;
          let linked = 0;
          document.querySelectorAll("tbody tr[data-site] .page-cell").forEach((el) => {
            const site = el.closest("tr")?.getAttribute("data-site") ?? "?";
            const pageKind = el.getAttribute("data-page") ?? "?";
            const label = `${site}/${pageKind}`;
            const isLink = el.tagName.toLowerCase() === "a";
            const href = el.getAttribute("href");
            const text = el.textContent ?? "";
            if (text.includes("无运行证据")) {
              inert += 1;
              if (isLink || href) problems.push(`${label}: 无运行证据却是链接 href=${href}`);
            } else {
              linked += 1;
              if (!isLink || !href || !/run=\d+/.test(href)) problems.push(`${label}: 有证据却不可定位 isLink=${isLink} href=${href}`);
            }
          });
          return { problems, inert, linked };
        });
        assert.equal(audit.problems.length, 0, `[${source}] 页面格可点击性不一致：\n${audit.problems.join("\n")}`);
        assert.ok(audit.inert > 0 && audit.linked > 0, `[${source}] 应同时存在无证据格与有证据格，实际 inert=${audit.inert} linked=${audit.linked}`);
      }
    } finally {
      await browser.close();
      await app.close();
    }
  },
);

test(
  "界面验收：主页方案卡突出速度与 Token 优势、写出链路并按方案筛选跳转",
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
      const matrixJson = (await (await fetch(`${base}/api/matrix?source=sqlite`)).json()) as {
        total: number;
        rows: Array<{ site: string; methodLabel: string; attemptedMethods: string[]; preferredMethod: string; historicalFastestMethod: string }>;
        methods: Array<{
          methodType: string;
          title: string;
          attemptedSiteCount: number;
          siteCount: number;
          p75Ms: number | null;
          successRuns: number;
          speedupVsGui: number | null;
          tokenSavingVsGui: number | null;
          isFastest: boolean;
          chains: Array<{ strategy: string; successRuns: number; isFastest: boolean }>;
        }>;
      };
      await page.goto(`${base}/?view=matrix&source=sqlite`, { waitUntil: "networkidle" });
      await page.waitForSelector(".method-overview .method-card");

      assert.equal(await page.locator(".master-table-card").count(), 1, "真实数据矩阵应显示全站分层总表");
      const masterText = await page.locator(".master-table-card").innerText();
      assert.ok(masterText.includes("人工整理"), `总表应标明人工整理，实际：${masterText.slice(0, 120)}`);
      assert.ok(masterText.includes("2026-12-18"), "总表应标明数据日期");
      for (const row of matrixJson.rows) {
        assert.equal(row.preferredMethod, "探索中", `${row.site}: 首选应固定探索中`);
      }
      assert.equal(await page.locator(".method-card").count(), matrixJson.methods.length);
      assert.equal(await page.locator(".method-card").first().getAttribute("data-method"), "api");
      const fastestInfo = matrixJson.methods.find((method) => method.isFastest);
      assert.ok(fastestInfo, "服务端应标出时间最快方案");
      const fastestCard = page.locator(".method-card.is-fastest");
      assert.equal(await fastestCard.count(), 1);
      assert.equal(await fastestCard.getAttribute("data-method"), fastestInfo.methodType);
      assert.ok((await fastestCard.innerText()).includes("时间最快"));

      for (const method of matrixJson.methods) {
        const cardText = await page.locator(`.method-card[data-method="${method.methodType}"]`).innerText();
        assert.ok(cardText.includes("使用的链路"), `${method.methodType} 卡应写「使用的链路」`);
        for (const chain of method.chains.filter((item) => item.successRuns > 0)) {
          assert.ok(cardText.includes(chain.strategy), `${method.methodType} 卡应写出链路 ${chain.strategy}`);
        }
        assert.ok(cardText.includes("成功耗时 P75") && cardText.includes("每成功 Token"), `${method.methodType} 卡应展示耗时与 Token`);
        assert.ok(cardText.includes(`尝试 ${method.attemptedSiteCount} 站`) && cardText.includes(`成功 ${method.siteCount} 站`), `${method.methodType} 卡应区分尝试站数与成功站数，实际：${cardText}`);
      }
      const apiInfo = matrixJson.methods.find((method) => method.methodType === "api");
      assert.ok(apiInfo, "活库应包含 API 方案");
      const apiText = await page.locator('.method-card[data-method="api"]').innerText();
      assert.ok(apiInfo.speedupVsGui !== null && apiText.includes("比 GUI 快"), `API 卡应强调速度倍数，实际：${apiText}`);
      assert.ok(apiInfo.tokenSavingVsGui === 1 && apiText.includes("Token 省 100%"), `API 卡应强调 Token 优势，实际：${apiText}`);
      assert.equal(await page.locator(".mc-chain.is-fastest").count() >= 1, true, "应标出最快链路");
      assert.equal(
        await page.locator(".mc-chain.is-fastest .mc-chain-name").first().innerText(),
        matrixJson.methods.flatMap((method) => method.chains).find((chain) => chain.isFastest)?.strategy,
      );
      const champion = await page.locator(".method-champion").innerText();
      assert.ok(champion.includes("时间最快") && champion.includes(fastestInfo.title), `结论条应突出最快方案，实际：${champion}`);
      const fastestChain = fastestInfo.chains.find((chain) => chain.isFastest);
      if (fastestChain) assert.ok(champion.includes(fastestChain.strategy), `结论条应写出最快链路 ${fastestChain.strategy}，实际：${champion}`);

      await page.locator('.method-card[data-method="api"]').click();
      await page.waitForFunction(
        () => location.search.includes("fMethod=api") && document.querySelectorAll('.method-card.is-active[data-method="api"]').length === 1,
      );
      const expectedApiTotal = matrixJson.rows.filter((row) => row.attemptedMethods.includes("api")).length;
      await page.waitForFunction((expected) => document.querySelectorAll("tbody tr[data-site]").length === expected, expectedApiTotal);
      const visibleRows = await page.locator("tbody tr[data-site]").evaluateAll((els) =>
        els.map((el) => ({
          site: el.getAttribute("data-site") ?? "",
          tag: (el.querySelector(".tag-method")?.textContent ?? "").trim(),
        })),
      );
      const expectedApiSites = matrixJson.rows.filter((row) => row.attemptedMethods.includes("api")).map((row) => row.site).sort();
      assert.deepEqual(visibleRows.map((item) => item.site).sort(), expectedApiSites, "按 API 筛选后应恰好是尝试过 API 的站点");
      for (const item of visibleRows) {
        const meta = matrixJson.rows.find((row) => row.site === item.site);
        assert.ok(meta, `${item.site}: 应在矩阵数据里`);
        assert.equal(item.tag, meta.methodLabel.trim(), `${item.site}: 行内标签应是该站最近一次运行的方法，而不是筛选的方法`);
      }
      assert.equal(await page.locator('.method-card.is-active').getAttribute("aria-current"), "true");

      await page.locator('.method-card.is-active[data-method="api"]').click();
      await page.waitForFunction(
        (expected) => !location.search.includes("fMethod=") && document.querySelectorAll("tbody tr[data-site]").length === expected,
        matrixJson.total,
      );
      assert.equal(await page.locator(".method-card.is-active").count(), 0);

      const firstTag = page.locator("tbody tr[data-site] a.tag-method").first();
      const firstTagHref = await firstTag.getAttribute("href");
      assert.ok(firstTagHref && firstTagHref.includes("view=matrix") && /fMethod=(api|dom|gui)/.test(firstTagHref), `方法标签应是按方案筛选的跳转，实际：${firstTagHref}`);
      await firstTag.click();
      await page.waitForFunction(() => location.search.includes("fMethod=") && document.querySelectorAll(".method-card.is-active").length === 1);
      const activeMethod = await page.locator(".method-card.is-active").getAttribute("data-method");
      assert.ok(firstTagHref.includes(`fMethod=${activeMethod}`), `点击标签后应筛选到对应方案 ${activeMethod}`);

      await page.goto(`${base}/?view=matrix&source=demo`, { waitUntil: "networkidle" });
      await page.waitForSelector(".method-card");
      assert.equal(await page.locator(".master-table-card").count(), 0, "演示数据矩阵不应渲染真实全站分层总表");
      assert.equal(await page.locator("table.master-table").count(), 0, "演示数据不应出现总表表格");
      assert.equal(await page.locator(".method-card").count(), 1);
      const demoText = await page.locator(".method-card").innerText();
      assert.ok(demoText.includes("demo-visual"), `演示数据卡应写出链路 demo-visual，实际：${demoText}`);
      assert.ok(demoText.includes("1,200 Token"), `演示数据每成功 Token 应为 1200，实际：${demoText}`);
    } finally {
      await browser.close();
      await app.close();
    }
  },
);

test(
  "方案筛选与目标终点：DOM 在筛选选项、按尝试站点筛；详情目标取任务声明、缺失显示未知",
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
      const matrix = (await (await fetch(`${base}/api/matrix?source=sqlite`)).json()) as {
        rows: Array<{ site: string; methodType: string; attemptedMethods: string[] }>;
      };
      const domSites = matrix.rows.filter((row) => row.attemptedMethods.includes("dom")).map((row) => row.site).sort();
      assert.ok(domSites.length > 0, "活库应有尝试过 DOM 的站点");
      assert.ok(
        matrix.rows.some((row) => row.attemptedMethods.includes("dom") && row.methodType !== "dom"),
        "应存在「尝试过 DOM 但最近一次不是 DOM」的站点",
      );

      await page.goto(`${base}/?view=matrix&source=sqlite`, { waitUntil: "networkidle" });
      await page.waitForSelector("table.matrix-table");
      const options = await page.locator('select[data-filter="methodType"] option').evaluateAll((els) => els.map((el) => el.getAttribute("value") ?? ""));
      assert.ok(options.includes("dom"), `方法类型选项应包含 DOM，实际：${options.join(",")}`);
      await page.selectOption('select[data-filter="methodType"]', "dom");
      await page.waitForFunction((expected) => document.querySelectorAll("tbody tr[data-site]").length === expected, domSites.length);
      assert.equal(await page.locator(".empty-state").count(), 0, "按 DOM 筛选不应为空");
      const shown = await page.locator("tbody tr[data-site]").evaluateAll((els) => els.map((el) => el.getAttribute("data-site") ?? ""));
      assert.deepEqual([...shown].sort(), domSites, "按 DOM 筛选应展示所有尝试过 DOM 的站点（含只有失败记录的）");
      const domCard = page.locator('.method-card[data-method="dom"]');
      assert.equal(await domCard.count(), 1, "活库应渲染 DOM 方案卡");
      assert.ok((await domCard.innerText()).includes(`尝试 ${domSites.length} 站`), "DOM 卡应写出尝试站数");

      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14`, { waitUntil: "networkidle" });
      await page.waitForSelector(".detail-header");
      const target3 = (await page.locator(".detail-header .meta-grid > div").filter({ hasText: "目标终点" }).innerText()).trim();
      assert.ok(target3.includes("Yodobashi search to product detail"), `目标终点应显示真实任务声明，实际：${target3}`);
      assert.equal(target3.includes("详情页（S10）"), false, "不得再固定显示「详情页（S10）」");
      await page.goto(`${base}/?view=detail&source=sqlite&site=www.yodobashi.com&run=28`, { waitUntil: "networkidle" });
      await page.waitForSelector(".detail-header");
      const target28 = (await page.locator(".detail-header .meta-grid > div").filter({ hasText: "目标终点" }).innerText()).trim();
      assert.ok(target28.includes("未知"), `无任务声明时目标终点应显示未知，实际：${target28}`);
    } finally {
      await browser.close();
      await app.close();
    }
  },
);
