import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import { encodeImageRef } from "../src/http/image-guard.mts";

function dbHash(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("HTTP 只读接口、图片守卫、筛选与演示隔离", async () => {
  const config = createConfig({ port: 0 });
  const hashBefore = dbHash(config.dbPath);
  const sources = createSources(config);
  const app = await startServer({ config, ...sources, port: 0, quiet: true });
  const base = app.url;
  try {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const healthJson = (await health.json()) as { ok: boolean; readOnly: boolean; source: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.readOnly, true);
    assert.equal(healthJson.source, "sqlite");

    const matrixRes = await fetch(`${base}/api/matrix?source=sqlite`);
    assert.equal(matrixRes.status, 200);
    const matrix = (await matrixRes.json()) as {
      source: string;
      demo: boolean;
      rows: Array<{
        site: string;
        methodType: string;
        attemptedMethods: string[];
        preferredMethod: string;
        pages: Record<string, { status: string; latestEvidence: string }>;
        furthestVerifiedStep: string | null;
        validCount: number | null;
      }>;
      total: number;
      options: { methods: Array<{ value: string; label: string }> };
      methods: Array<{
        methodType: string;
        totalRuns: number;
        successRuns: number;
        siteCount: number;
        attemptedSiteCount: number;
        p75Ms: number | null;
        minMs: number | null;
        maxMs: number | null;
        tokenPerSuccess: number | null;
        speedupVsGui: number | null;
        isFastest: boolean;
        chains: Array<{ strategy: string; runs: number; successRuns: number; p75Ms: number | null; isFastest: boolean }>;
      }>;
    };
    assert.equal(matrix.source, "sqlite");
    assert.equal(matrix.demo, false);
    // 活库会随采集增长，不写死站点总数；只要求非空且每行字段完整。
    assert.ok(matrix.total > 0, "矩阵不应为空");
    assert.equal(matrix.total, matrix.rows.length);

    // 方案对比：结构自洽 + 链路口径，不写死活库数字（固定样本另有精确断言）
    assert.ok(Array.isArray(matrix.methods) && matrix.methods.length > 0, "矩阵接口应返回方案对比");
    for (const method of matrix.methods) {
      assert.ok(["api", "dom", "gui"].includes(method.methodType), `未知方法类型：${method.methodType}`);
      assert.ok(method.totalRuns >= method.successRuns && method.successRuns >= 0);
      assert.ok(method.siteCount >= 0);
      if (method.p75Ms !== null) {
        assert.ok(method.minMs !== null && method.maxMs !== null && method.minMs <= method.p75Ms && method.p75Ms <= method.maxMs);
      }
      const chainRuns = method.chains.reduce((sum, chain) => sum + chain.runs, 0);
      assert.equal(chainRuns, method.totalRuns, `${method.methodType} 链路运行数之和应等于方案总运行数`);
      if (method.methodType === "gui") assert.equal(method.speedupVsGui, null, "GUI 自身不与自己比");
    }
    assert.ok(matrix.methods.some((method) => method.methodType === "gui"), "活库应包含 GUI 方案");
    assert.equal(matrix.methods.filter((method) => method.isFastest).length >= 1, true, "应标出至少一个时间最快方案");
    for (const method of matrix.methods) {
      assert.ok(method.attemptedSiteCount >= method.siteCount, `${method.methodType}: 尝试站数应不少于成功站数`);
      assert.ok(method.attemptedSiteCount >= 0);
    }
    // 方法筛选按实际尝试过的方法：选项来自尝试集合（DOM 在列）；首选固定探索中，历史最快单列
    const methodOptionValues = matrix.options.methods.map((item) => item.value);
    assert.ok(methodOptionValues.includes("dom"), `方法选项应包含尝试过的 DOM，实际：${methodOptionValues.join(",")}`);
    for (const row of matrix.rows) {
      assert.ok(Array.isArray(row.attemptedMethods), `${row.site}: 应返回 attemptedMethods`);
      assert.equal(row.attemptedMethods.every((type) => ["api", "dom", "gui"].includes(type)), true, `${row.site}: attemptedMethods 只能是已知方法`);
      assert.equal(row.preferredMethod, "探索中", `${row.site}: 评分口径未接入前首选固定探索中`);
    }
    const domFiltered = (await (await fetch(`${base}/api/matrix?methodType=dom&source=sqlite`)).json()) as {
      total: number;
      rows: Array<{ site: string; methodType: string; attemptedMethods: string[] }>;
    };
    assert.ok(domFiltered.total >= 1, "活库应有尝试过 DOM 的站点（含只有失败记录的）");
    assert.equal(domFiltered.rows.every((row) => row.attemptedMethods.includes("dom")), true, "按 DOM 筛选的每行都必须尝试过 DOM");
    const unknownFiltered = (await (await fetch(`${base}/api/matrix?methodType=unknown&source=sqlite`)).json()) as {
      rows: Array<{ attemptedMethods: string[] }>;
    };
    assert.equal(unknownFiltered.rows.every((row) => row.attemptedMethods.length === 0), true, "按「尚未采集」筛选应是没有任何已知方法尝试的站点");
    const yodobashi = matrix.rows.find((row) => row.site === "www.yodobashi.com");
    assert.ok(yodobashi);
    // 页面格状态与最远已验证步骤必须自洽（活库会变，所以不写死具体状态）
    const expectedFurthest =
      yodobashi.pages.detail?.status === "verified"
        ? "S10"
        : yodobashi.pages.list?.status === "verified"
          ? "S7"
          : yodobashi.pages.home?.status === "verified"
            ? "S1"
            : null;
    assert.equal(yodobashi.furthestVerifiedStep, expectedFurthest);
    assert.equal(yodobashi.validCount, null);
    assert.ok(Object.keys(yodobashi.pages).sort().join(",") === "detail,home,list");
    for (const page of ["home", "list", "detail"] as const) {
      assert.ok(typeof yodobashi.pages[page]?.status === "string" && yodobashi.pages[page].status.length > 0);
      assert.ok(typeof yodobashi.pages[page]?.latestEvidence === "string");
    }

    const filtered = (await (await fetch(`${base}/api/matrix?site=www.yodobashi.com&methodType=gui`)).json()) as {
      total: number;
      rows: Array<{ site: string; methodType: string }>;
    };
    assert.equal(filtered.total, filtered.rows.length);
    assert.equal(filtered.rows.every((row) => row.site === "www.yodobashi.com" && row.methodType === "gui"), true);
    const siteOnly = (await (await fetch(`${base}/api/matrix?site=www.yodobashi.com`)).json()) as {
      total: number;
      rows: Array<{ site: string }>;
    };
    assert.equal(siteOnly.total, 1);
    assert.equal(siteOnly.rows[0]?.site, "www.yodobashi.com");

    const reservation = (await (await fetch(`${base}/api/matrix?category=reservation`)).json()) as {
      rows: Array<{ categoryGroup: string }>;
    };
    assert.ok(reservation.rows.length > 0);
    assert.equal(reservation.rows.every((row) => row.categoryGroup === "reservation"), true);

    const unexplored = (await (await fetch(`${base}/api/matrix?pageStatus=unexplored`)).json()) as {
      rows: Array<{ site: string; pages: Record<string, { status: string }> }>;
    };
    assert.ok(unexplored.rows.length > 0);
    assert.equal(unexplored.rows.some((row) => Object.values(row.pages).some((page) => page.status === "unexplored")), true);

    const demoMatrix = (await (await fetch(`${base}/api/matrix?source=demo`)).json()) as {
      source: string;
      demo: boolean;
      total: number;
      rows: Array<{ site: string; pages: Record<string, { status: string }> }>;
      methods: Array<{
        methodType: string;
        totalRuns: number;
        successRuns: number;
        siteCount: number;
        attemptedSiteCount: number;
        p75Ms: number | null;
        tokenPerSuccess: number | null;
        isFastest: boolean;
        chains: Array<{ strategy: string; p75Ms: number | null; isFastest: boolean }>;
      }>;
    };
    assert.equal(demoMatrix.source, "demo");
    assert.equal(demoMatrix.demo, true);
    assert.equal(demoMatrix.total, 2);
    // 演示数据只有 1 条 GUI 成功运行：精确断言方案对比数值（固定样本）
    assert.equal(demoMatrix.methods.length, 1);
    assert.equal(demoMatrix.methods[0]?.methodType, "gui");
    assert.equal(demoMatrix.methods[0]?.totalRuns, 1);
    assert.equal(demoMatrix.methods[0]?.successRuns, 1);
    assert.equal(demoMatrix.methods[0]?.siteCount, 1);
    assert.equal(demoMatrix.methods[0]?.attemptedSiteCount, 1);
    assert.equal(demoMatrix.methods[0]?.p75Ms, 5000);
    assert.equal(demoMatrix.methods[0]?.tokenPerSuccess, 1200);
    assert.equal(demoMatrix.methods[0]?.isFastest, true);
    assert.equal(demoMatrix.methods[0]?.chains[0]?.strategy, "demo-visual");
    assert.equal(demoMatrix.methods[0]?.chains[0]?.isFastest, true);
    const homeOnly = demoMatrix.rows.find((row) => row.site === "demo-home-only.test");
    assert.equal(homeOnly?.pages.home?.status, "verified");
    assert.equal(homeOnly?.pages.list?.status, "unexplored");
    assert.equal(demoMatrix.rows.some((row) => row.site === "www.yodobashi.com"), false);

    const siteRes = await fetch(`${base}/api/sites/www.yodobashi.com?source=sqlite`);
    assert.equal(siteRes.status, 200);
    const site = (await siteRes.json()) as {
      selectedChainId: string | null;
      runs: Array<{ chainId: string; stepsCount: number }>;
      matrixRow: { site: string } | null;
    };
    // 默认运行必须在列表里且有步骤；活库会变，所以不写死是哪条运行
    assert.ok(site.selectedChainId !== null, "Yodobashi 有运行记录，必须有默认运行");
    const selectedRun = site.runs.find((run) => run.chainId === site.selectedChainId);
    assert.ok(selectedRun, "默认运行必须在运行列表里");
    assert.ok(selectedRun.stepsCount > 0, "默认运行必须有步骤可回放");
    assert.ok(site.runs.some((run) => run.chainId === "3"), "运行 #3 是回放验收样本，应存在于本站运行列表");
    assert.equal(site.matrixRow?.site, "www.yodobashi.com");

    const runRes = await fetch(`${base}/api/runs/3?source=sqlite`);
    assert.equal(runRes.status, 200);
    const runText = await runRes.text();
    assert.equal(runText.includes('"thought"'), false);
    assert.equal(runText.includes('"cookie"'), false);
    assert.equal(runText.includes('"input_value"'), false);
    const runPayload = JSON.parse(runText) as {
      run: {
        chainId: string;
        runId: string;
        targetName: string | null;
        steps: Array<{ seq: number; stepCode: string | null; replay: { before: { url: string | null }; after: { url: string | null } } }>;
        stepGroups: Array<{ code: string; attemptSeqs: number[] }>;
      };
    };
    assert.equal(runPayload.run.chainId, "3");
    assert.equal(runPayload.run.runId, "20261217151825-0fb3fd5e");
    assert.equal(runPayload.run.targetName, "Yodobashi search to product detail (WH-1000XM5)", "目标终点应来自该次运行真实任务声明");
    assert.equal(runPayload.run.steps.length, 16);
    assert.deepEqual(runPayload.run.stepGroups.find((group) => group.code === "S6")?.attemptSeqs, [14, 16]);
    assert.equal(runPayload.run.steps.find((step) => step.seq === 3)?.stepCode, "S9");
    const byRunId = await fetch(`${base}/api/runs/20261217151825-0fb3fd5e?source=sqlite`);
    assert.equal(byRunId.status, 200);

    const seq14 = runPayload.run.steps.find((step) => step.seq === 14);
    assert.ok(seq14?.replay.before.url);
    const imageRes = await fetch(`${base}${seq14.replay.before.url}`);
    assert.equal(imageRes.status, 200);
    assert.equal(imageRes.headers.get("content-type"), "image/jpeg");
    const imageBytes = new Uint8Array(await imageRes.arrayBuffer());
    assert.ok(imageBytes.byteLength > 1000);
    assert.ok(seq14.replay.after.url);
    const afterRes = await fetch(`${base}${seq14.replay.after.url}`);
    assert.equal(afterRes.status, 200);

    const badImage = await fetch(`${base}/api/images/not-a-token`);
    assert.equal(badImage.status, 404);
    const traversalToken = encodeImageRef({ kind: "raw", runId: "..", file: "x.jpeg" });
    const traversalRes = await fetch(`${base}/api/images/${encodeURIComponent(traversalToken)}`);
    assert.equal(traversalRes.status, 404);
    const encodedTraversal = await fetch(`${base}/api/images/%2e%2e%2f%2e%2e%2fserver.mts`);
    assert.equal(encodedTraversal.status, 404);

    const demoRun = await fetch(`${base}/api/runs/3?source=demo`);
    assert.equal(demoRun.status, 404);
    const demoRealSite = await fetch(`${base}/api/sites/www.yodobashi.com?source=demo`);
    assert.equal(demoRealSite.status, 404);
    const unknownSource = await fetch(`${base}/api/matrix?source=other`);
    assert.equal(unknownSource.status, 400);

    const post = await fetch(`${base}/api/matrix`, { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET, HEAD");
    const head = await fetch(`${base}/api/matrix`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    const html = await index.text();
    assert.ok(html.includes("站点学习后台"));
    assert.ok(index.headers.get("content-security-policy")?.includes("default-src 'self'"));
    assert.equal(index.headers.get("x-content-type-options"), "nosniff");
    const asset = await fetch(`${base}/assets/main.js`);
    assert.equal(asset.status, 200);
    assert.ok(asset.headers.get("content-type")?.includes("text/javascript"));
    const css = await fetch(`${base}/styles.css`);
    assert.equal(css.status, 200);
    const missingStatic = await fetch(`${base}/assets/%2e%2e/server.mts`);
    assert.ok(missingStatic.status === 400 || missingStatic.status === 404);
  } finally {
    await app.close();
  }
  const hashAfter = dbHash(config.dbPath);
  assert.equal(hashAfter, hashBefore, "只读接口调用前后数据库哈希必须一致");
});
