import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfig, type LearnConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import { SqliteSource } from "../src/sources/sqlite-source.mts";
import { insertChain, insertSteps, setImageTag, upsertImage } from "../../src/ops-db/store.mts";

/** 复制正式库到临时目录（测试只读写副本，不改 db/ops.sqlite）。 */
function tempCopy(): { dbPath: string; dir: string; cleanup: () => void } {
  const config = createConfig();
  const dir = mkdtempSync(join(tmpdir(), "jdo-learn-"));
  const dbPath = join(dir, "ops.sqlite");
  copyFileSync(config.dbPath, dbPath);
  return { dbPath, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** 在指定副本上依次执行 SQL 文件；返回 SQL 文本供重复执行验证。 */
function applySql(dbPath: string, files: string[]): void {
  const config = createConfig();
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of files) db.exec(readFileSync(join(config.learnRoot, "sql", file), "utf8"));
  db.close();
}

/** 完整迁移副本。 */
function migratedCopy(): { dbPath: string; cleanup: () => void } {
  const copy = tempCopy();
  applySql(copy.dbPath, ["001_schema.sql", "002_reference_seed.sql", "003_migrate_legacy.sql"]);
  return { dbPath: copy.dbPath, cleanup: copy.cleanup };
}

/** 读取某张表计数，用于确认重复导入/回滚后两侧都不留脏数据。 */
function count(db: DatabaseSync, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
}

test("ER 新表只读源与旧表只读源对 85 次运行、920 条步骤给出完全相同的数据访问结果", () => {
  const config = createConfig();
  const copy = migratedCopy();
  const legacy = new SqliteSource(config);
  const next = new SqliteSource({ ...config, dbPath: copy.dbPath });
  try {
    assert.equal(legacy.getSchemaKind(), "legacy");
    assert.equal(next.getSchemaKind(), "learn");
    assert.deepEqual(next.listSiteInfos(), legacy.listSiteInfos());
    assert.deepEqual(next.listRuns(), legacy.listRuns());
    for (const run of legacy.listRuns()) {
      assert.deepEqual(next.getRun(String(run.chainId)), run);
      assert.deepEqual(next.getRun(run.runId), run);
      assert.deepEqual(next.listSteps(run.chainId), legacy.listSteps(run.chainId));
    }
    assert.deepEqual(next.listMethodologies(), legacy.listMethodologies());
  } finally {
    legacy.close();
    next.close();
    copy.cleanup();
  }
});

test("ER 新表只读源不读取步骤私有字段，缺失值保持空而不是伪造", () => {
  const config = createConfig();
  const copy = migratedCopy();
  const next = new SqliteSource({ ...config, dbPath: copy.dbPath });
  try {
    const steps = next.listSteps("3");
    assert.ok(steps.length > 0);
    for (const step of steps) {
      assert.equal("thought" in step, false);
      assert.equal("inputValue" in step, false);
    }
    assert.equal(next.getRun("不存在的运行"), null);
    assert.equal(next.getWarnings().filter((item) => item.includes("learn_")).length, 0);
  } finally {
    next.close();
    copy.cleanup();
  }
});

test("仅执行 001 或 001+002 时旧库仍是权威读源，learn_* 只标副本试跑不静默切换", () => {
  const legacy = new SqliteSource(createConfig());
  const expected = legacy.listRuns();
  try {
    for (const files of [["001_schema.sql"], ["001_schema.sql", "002_reference_seed.sql"]]) {
      const copy = tempCopy();
      applySql(copy.dbPath, files);
      const source = new SqliteSource({ ...createConfig(), dbPath: copy.dbPath });
      try {
        assert.equal(source.getSchemaKind(), "legacy", `${files.join("+")} 后不得只看表存在就切换`);
        assert.deepEqual(source.listRuns(), expected, `${files.join("+")} 后旧数据必须完整可见`);
        assert.deepEqual(source.getRun("3"), expected.find((run) => run.chainId === "3"));
        assert.ok(source.getWarnings().some((item) => item.includes("副本试跑")), "应明确提示副本试跑");
      } finally {
        source.close();
        copy.cleanup();
      }
    }
    // 完成标记存在但增量同步触发器被删，仍不得切到不再更新的副本
    const broken = migratedCopy();
    try {
      const db = new DatabaseSync(broken.dbPath);
      db.exec("DROP TRIGGER learn_sync_chains_ins");
      db.close();
      const source = new SqliteSource({ ...createConfig(), dbPath: broken.dbPath });
      try {
        assert.equal(source.getSchemaKind(), "legacy", "缺少同步触发器时不得切换读取");
        assert.ok(source.getWarnings().some((item) => item.includes("副本试跑")));
      } finally {
        source.close();
      }
    } finally {
      broken.cleanup();
    }
  } finally {
    legacy.close();
  }
});

test("完整迁移后经真实写入口新增/追加/终态/零步骤失败，读路径与 HTTP 重启后一致且无重复", async () => {
  const copy = migratedCopy();
  const config = createConfig({ dbPath: copy.dbPath, port: 0 });
  const writer = new DatabaseSync(copy.dbPath);
  writer.exec("PRAGMA foreign_keys = ON");
  try {
    const before = new SqliteSource(config);
    const baseline = before.listRuns().length;
    assert.equal(before.getSchemaKind(), "learn");
    before.close();

    const runId = "learn-smoke-run-1";
    const chain = insertChain(writer, {
      runId, site: "www.yodobashi.com", purpose: "shopping", status: "running",
      durationMs: 100, tokenIn: 10, tokenOut: 5, strategyType: "gui", strategy: "L4",
      methodologyVersion: "v1", urlStart: "https://www.yodobashi.com/",
      evidenceDir: "sites/evidence/www.yodobashi.com",
    });
    assert.equal(chain.existed, false);
    const runA = "2026-12-19T10:00:00.000Z";
    insertSteps(writer, chain.id, [{
      seq: 1, at: runA, phase: "case", actionType: "tap", targetKind: "element",
      instruction: "open search", imageBefore: "img-new-a", imageAfter: "img-new-b",
      resultStatus: "finished", durationMs: 111, tokenIn: 3, tokenOut: 2, tokenCached: 1,
      raw: JSON.stringify({
        status: "finished",
        timing: { start: Date.parse(runA), end: Date.parse(runA) + 111 },
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    }]);
    upsertImage(writer, { id: "img-new-a", bytes: 100, width: 10, height: 20, path: "sites/evidence/www.yodobashi.com/shots/img-new-a.jpeg" });
    upsertImage(writer, { id: "img-new-b", bytes: 120, width: 10, height: 20, path: "sites/evidence/www.yodobashi.com/shots/img-new-b.jpeg" });
    setImageTag(writer, "img-new-b", "detail");
    insertSteps(writer, chain.id, [{
      seq: 2, phase: "case", actionType: "tap", targetKind: "element",
      instruction: "confirm detail", imageBefore: "img-new-b", resultStatus: "failed", error: "boom",
    }]);
    // 运行终态更新：必须同步到 learn_chain_logs，而不是停留在创建时状态
    writer.prepare("UPDATE chains SET status = ?, failure_source = ?, duration_ms = ?, token_in = ?, token_out = ?, token_cached = ? WHERE id = ?")
      .run("failed", "assertion failed", 500, 30, 10, 4, chain.id);
    const zero = insertChain(writer, {
      runId: "learn-smoke-zero-1", site: "www.yodobashi.com", purpose: "shopping",
      status: "failed", failureSource: "launch crash",
    });
    assert.equal(zero.existed, false);

    // 实际写入后，旧表与 learn_* 都能看到新链路/步骤/图片（无重复、无缺项）
    const stepIds = (writer.prepare("SELECT id, seq FROM steps WHERE chain_id = ? ORDER BY seq").all(chain.id) as Array<{ id: number; seq: number }>);
    assert.deepEqual(stepIds.map((row) => row.seq), [1, 2]);
    const source = new SqliteSource(config);
    try {
      const runs = source.listRuns();
      assert.equal(runs.length, baseline + 2, "新增运行与零步骤失败必须都可见");
      assert.equal(new Set(runs.map((run) => run.chainId)).size, runs.length, "列表不得出现重复运行");
      const created = source.getRun(String(chain.id));
      assert.equal(created?.runId, runId);
      assert.equal(created?.status, "failed", "终态更新后列表/详情应反映失败");
      assert.equal(created?.failureSource, "assertion failed");
      assert.equal(created?.durationMs, 500);
      assert.equal(created?.tokenIn, 30);
      assert.equal(created?.tokenOut, 10);
      assert.equal(created?.tokenCached, 4);
      assert.deepEqual(source.getRun(runId), created, "run_id 查询应命中同一运行");
      const steps = source.listSteps(String(chain.id));
      assert.deepEqual(steps.map((step) => step.seq), [1, 2]);
      assert.equal(steps[0]?.instruction, "open search");
      assert.equal(steps[0]?.imageBefore, "img-new-a");
      assert.equal(steps[1]?.instruction, "confirm detail");
      assert.equal(steps[1]?.error, "boom");
      assert.equal(steps[1]?.imageBefore, "img-new-b");
      const zeroRun = source.getRun(String(zero.id));
      assert.equal(zeroRun?.runId, "learn-smoke-zero-1");
      assert.equal(zeroRun?.status, "failed");
      assert.equal(zeroRun?.failureSource, "launch crash");
      assert.deepEqual(source.listSteps(String(zero.id)), [], "零步骤失败保留运行，不伪造步骤");
      assert.equal(source.getWarnings().some((item) => item.includes("副本试跑")), false);
    } finally {
      source.close();
    }
    const imageRows = writer.prepare("SELECT source_key, record_kind, rel_path, scene_id, path_status FROM learn_images WHERE source_key LIKE ? OR source_key IN (?, ?) ORDER BY source_key").all("legacy:step:" + stepIds[0]!.id + ":%", "legacy:image:img-new-a", "legacy:image:img-new-b") as Array<{ source_key: string; record_kind: string; rel_path: string | null; scene_id: string | null; path_status: string }>;
    const byKey = new Map(imageRows.map((row) => [row.source_key, row]));
    assert.equal(byKey.get("legacy:image:img-new-a")?.rel_path, "sites/evidence/www.yodobashi.com/shots/img-new-a.jpeg");
    assert.equal(byKey.get("legacy:image:img-new-a")?.path_status, "recorded");
    assert.equal(byKey.get("legacy:image:img-new-b")?.scene_id, "detail");
    assert.equal(byKey.get(`legacy:step:${stepIds[0]!.id}:before`)?.rel_path, "sites/evidence/www.yodobashi.com/shots/img-new-a.jpeg");
    assert.equal(byKey.get(`legacy:step:${stepIds[0]!.id}:before`)?.path_status, "recorded");
    assert.equal(byKey.get(`legacy:step:${stepIds[0]!.id}:after`)?.scene_id, "detail");

    // 同一运行重复导入：insertChain 返回 existed 且不新增；重跑迁移也不产生重复行
    const dup = insertChain(writer, { runId, site: "www.yodobashi.com", purpose: "shopping", status: "success" });
    assert.deepEqual(dup, { id: chain.id, existed: true });
    assert.equal(count(writer, "chains"), baseline + 2);
    assert.equal(count(writer, "learn_chain_logs"), baseline + 2);
    const beforeCounts = { chains: count(writer, "chains"), steps: count(writer, "steps"), images: count(writer, "images"), logs: count(writer, "learn_chain_logs"), stepLogs: count(writer, "learn_step_logs"), learnImages: count(writer, "learn_images") };
    applySql(copy.dbPath, ["003_migrate_legacy.sql"]);
    assert.deepEqual({ chains: count(writer, "chains"), steps: count(writer, "steps"), images: count(writer, "images"), logs: count(writer, "learn_chain_logs"), stepLogs: count(writer, "learn_step_logs"), learnImages: count(writer, "learn_images") }, beforeCounts, "重跑迁移不得重复也无需覆盖新状态");

    // 写入失败（同一 run_id 唯一冲突/外键失败）必须整事务回滚，旧表与 learn_* 都不留半截行
    writer.exec("BEGIN");
    let failed = false;
    try {
      const rolled = insertChain(writer, { runId: "learn-rollback-run", site: "www.yodobashi.com", purpose: "shopping", status: "failed" });
      insertSteps(writer, rolled.id, [{ seq: 1, instruction: "will rollback", resultStatus: "finished" }]);
      writer.prepare("INSERT INTO chains(run_id, created_at, site, purpose, status) VALUES (?,?,?,?,?)")
        .run(runId, new Date().toISOString(), "www.yodobashi.com", "shopping", "failed");
    } catch {
      failed = true;
    }
    writer.exec("ROLLBACK");
    assert.equal(failed, true, "重复 run_id 写入必须失败");
    assert.equal((writer.prepare("SELECT COUNT(*) AS c FROM chains WHERE run_id = ?").get("learn-rollback-run") as { c: number }).c, 0);
    assert.equal((writer.prepare("SELECT COUNT(*) AS c FROM learn_chain_logs WHERE run_id = ?").get("learn-rollback-run") as { c: number }).c, 0);
    assert.equal((writer.prepare("SELECT COUNT(*) AS c FROM learn_chain_logs WHERE chain_log_id IN (SELECT CAST(id AS TEXT) FROM chains WHERE run_id = ?)").get("learn-rollback-run") as { c: number }).c, 0);

    // HTTP 接口 + 重启后一致（刷新/重启不丢、不重）
    const fetchOnce = async (): Promise<{ run: { runId: string; steps: unknown[]; status: string }; zero: { runId: string; steps: unknown[] }; matrix: { testRuns: Array<{ runId: string }> } }> => {
      const sources = createSources(config);
      const app = await startServer({ config, ...sources, port: 0, quiet: true });
      try {
        const runRes = await fetch(`${app.url}/api/runs/${chain.id}`);
        assert.equal(runRes.status, 200);
        const runJson = (await runRes.json()) as { run: { runId: string; steps: unknown[]; status: string } };
        assert.equal(runJson.run.runId, runId);
        assert.equal(runJson.run.steps.length, 2);
        assert.equal(runJson.run.status, "failed");
        const zeroRes = await fetch(`${app.url}/api/runs/${zero.id}`);
        assert.equal(zeroRes.status, 200);
        const zeroJson = (await zeroRes.json()) as { run: { runId: string; steps: unknown[] } };
        assert.equal(zeroJson.run.runId, "learn-smoke-zero-1");
        assert.deepEqual(zeroJson.run.steps, []);
        const matrixRes = await fetch(`${app.url}/api/matrix?source=sqlite`);
        assert.equal(matrixRes.status, 200);
        const matrixJson = (await matrixRes.json()) as { testRuns: Array<{ runId: string }> };
        assert.equal(matrixJson.testRuns.filter((item) => item.runId === runId).length, 1);
        assert.equal(matrixJson.testRuns.filter((item) => item.runId === "learn-smoke-zero-1").length, 1);
        return { run: runJson.run, zero: zeroJson.run, matrix: { testRuns: matrixJson.testRuns } };
      } finally {
        await app.close();
      }
    };
    const first = await fetchOnce();
    const second = await fetchOnce();
    assert.deepEqual(second, first, "重启后接口输出必须一致");

    // 已确认归属/版本不得被后续旧表更新覆盖（终态事实仍同步）
    writer.exec("BEGIN");
    writer.exec(`INSERT INTO learn_chains(chain_id, chain_code, version, site_id, name, status, actions)
                 VALUES ('smoke-chain-v1', 'search_view', 1, 'www.yodobashi.com', '搜索并查看条目', '首选', '[]')`);
    writer.prepare("UPDATE learn_chain_logs SET chain_id = ?, attribution_status = 'bound', attribution_reason = NULL WHERE chain_log_id = ?")
      .run("smoke-chain-v1", String(chain.id));
    writer.exec("COMMIT");
    writer.prepare("UPDATE chains SET status = 'success' WHERE id = ?").run(chain.id);
    const bound = writer.prepare("SELECT chain_id, attribution_status, result FROM learn_chain_logs WHERE chain_log_id = ?").get(String(chain.id)) as { chain_id: string; attribution_status: string; result: string };
    assert.deepEqual({ ...bound }, { chain_id: "smoke-chain-v1", attribution_status: "bound", result: "成功" });
  } finally {
    writer.close();
    copy.cleanup();
  }
});
