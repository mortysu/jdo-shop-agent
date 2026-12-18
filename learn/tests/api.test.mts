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
    assert.equal(matrix.total, 14);
    const yodobashi = matrix.rows.find((row) => row.site === "www.yodobashi.com");
    assert.ok(yodobashi);
    assert.equal(yodobashi.pages.home?.status, "verified");
    assert.equal(yodobashi.pages.list?.status, "verified");
    assert.equal(yodobashi.pages.detail?.status, "verified");
    assert.equal(yodobashi.furthestVerifiedStep, "S10");
    assert.equal(yodobashi.validCount, null);

    const filtered = (await (await fetch(`${base}/api/matrix?site=www.yodobashi.com&methodType=gui`)).json()) as {
      total: number;
      rows: Array<{ site: string }>;
    };
    assert.equal(filtered.total, 1);
    assert.equal(filtered.rows[0]?.site, "www.yodobashi.com");

    const reservation = (await (await fetch(`${base}/api/matrix?category=reservation`)).json()) as {
      rows: Array<{ categoryGroup: string }>;
    };
    assert.ok(reservation.rows.length > 0);
    assert.equal(reservation.rows.every((row) => row.categoryGroup === "reservation"), true);

    const unexplored = (await (await fetch(`${base}/api/matrix?pageStatus=unexplored`)).json()) as {
      rows: Array<{ site: string }>;
    };
    assert.ok(unexplored.rows.some((row) => row.site === "www.jalan.net"));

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
      runs: Array<{ chainId: number }>;
      matrixRow: { site: string } | null;
    };
    assert.equal(site.selectedChainId, 3);
    assert.equal(site.runs.some((run) => run.chainId === 3), true);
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
