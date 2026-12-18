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
        pages: Record<string, { status: string; latestEvidence: string }>;
        furthestVerifiedStep: string | null;
        validCount: number | null;
      }>;
      total: number;
    };
    assert.equal(matrix.source, "sqlite");
    assert.equal(matrix.demo, false);
    // 活库会随采集增长，不写死站点总数；只要求非空且每行字段完整。
    assert.ok(matrix.total > 0, "矩阵不应为空");
    assert.equal(matrix.total, matrix.rows.length);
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
    };
    assert.equal(demoMatrix.source, "demo");
    assert.equal(demoMatrix.demo, true);
    assert.equal(demoMatrix.total, 2);
    const homeOnly = demoMatrix.rows.find((row) => row.site === "demo-home-only.test");
    assert.equal(homeOnly?.pages.home?.status, "verified");
    assert.equal(homeOnly?.pages.list?.status, "unexplored");
    assert.equal(demoMatrix.rows.some((row) => row.site === "www.yodobashi.com"), false);

    const siteRes = await fetch(`${base}/api/sites/www.yodobashi.com?source=sqlite`);
    assert.equal(siteRes.status, 200);
    const site = (await siteRes.json()) as {
      selectedChainId: number | null;
      runs: Array<{ chainId: number; stepsCount: number }>;
      matrixRow: { site: string } | null;
    };
    // 默认运行必须在列表里且有步骤；活库会变，所以不写死是哪条运行
    assert.ok(site.selectedChainId !== null, "Yodobashi 有运行记录，必须有默认运行");
    const selectedRun = site.runs.find((run) => run.chainId === site.selectedChainId);
    assert.ok(selectedRun, "默认运行必须在运行列表里");
    assert.ok(selectedRun.stepsCount > 0, "默认运行必须有步骤可回放");
    assert.ok(site.runs.some((run) => run.chainId === 3), "运行 #3 是回放验收样本，应存在于本站运行列表");
    assert.equal(site.matrixRow?.site, "www.yodobashi.com");

    const runRes = await fetch(`${base}/api/runs/3?source=sqlite`);
    assert.equal(runRes.status, 200);
    const runText = await runRes.text();
    assert.equal(runText.includes('"thought"'), false);
    assert.equal(runText.includes('"cookie"'), false);
    assert.equal(runText.includes('"input_value"'), false);
    const runPayload = JSON.parse(runText) as {
      run: {
        chainId: number;
        runId: string;
        steps: Array<{ seq: number; stepCode: string | null; replay: { before: { url: string | null }; after: { url: string | null } } }>;
        stepGroups: Array<{ code: string; attemptSeqs: number[] }>;
      };
    };
    assert.equal(runPayload.run.chainId, 3);
    assert.equal(runPayload.run.runId, "20261217151825-0fb3fd5e");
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
