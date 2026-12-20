// 迁移试跑与验收脚本：只在副本上执行，不改 db/ops.sqlite。
// 输出：learn/docs/迁移试跑结果.json
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const learnDir = resolve(here, "..");
const root = resolve(learnDir, "..");
const sourceDb = join(root, "db", "ops.sqlite");
const sqlDir = join(learnDir, "sql");
const trialDir = join(learnDir, ".migration-trial");
const reportPath = join(learnDir, "docs", "迁移试跑结果.json");

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const read = (file) => readFileSync(join(sqlDir, file), "utf8");
const LEGACY_TABLES = ["chains", "steps", "images", "methodologies", "image_conversions", "tag_references"];
const OBJECTS = [
  "learn_sites", "learn_scene_dict", "learn_chains", "learn_actions", "learn_steps",
  "learn_chain_logs", "learn_step_logs", "learn_images", "learn_issues", "learn_issue_hits",
];

const report = {
  ok: false, generatedAt: new Date().toISOString(), sourceDb, failures: [],
  sourceDbSha256Before: null, sourceDbSha256After: null,
  legacyIntegrity: {}, migration: {}, rollback: {}, idempotency: {}, acceptance: { states: {} }, queries: {},
};

function fail(scope, message) { report.failures.push(`${scope}: ${message}`); }
function expect(scope, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) fail(scope, `expected ${e}, got ${a}`);
}
function openDb(file) { const db = new DatabaseSync(file); db.exec("PRAGMA foreign_keys = ON"); return db; }
function all(db, sql, params = {}) { return db.prepare(sql).all(params).map((r) => ({ ...r })); }
function one(db, sql, params = {}) { const r = db.prepare(sql).get(params); return r ? { ...r } : null; }
function run(db, sql, params = {}) { db.prepare(sql).run(params); }
function tableNames(db) {
  return all(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
}
function legacyDigest(db) {
  const out = {};
  for (const t of LEGACY_TABLES) {
    if (!tableNames(db).includes(t)) { out[t] = null; continue; }
    const rows = all(db, `SELECT * FROM ${t} ORDER BY 1`);
    out[t] = { rows: rows.length, hash: createHash("sha256").update(JSON.stringify(rows)).digest("hex") };
  }
  return { tables: out, sequence: all(db, "SELECT name, seq FROM sqlite_sequence ORDER BY name") };
}
function counts(db) {
  const c = {};
  for (const t of OBJECTS) c[t] = one(db, `SELECT COUNT(*) AS n FROM ${t}`).n;
  const log = one(db, "SELECT SUM(attribution_status='bound') AS b, SUM(attribution_status='pending') AS p FROM learn_chain_logs");
  c.bound = log.b ?? 0; c.pending = log.p ?? 0;
  return c;
}
function migrate(db) {
  for (const file of ["001_schema.sql", "002_reference_seed.sql", "003_migrate_legacy.sql"]) db.exec(read(file));
}
function loadQueries() {
  const text = read("005_queries.sql");
  const matches = [...text.matchAll(/^-- (q\d+)[^\n]*\n/gm)];
  const map = {};
  matches.forEach((m, i) => {
    const start = m.index + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    map[m[1]] = text.slice(start, end).trim();
  });
  return map;
}

function runMigrationTrial() {
  report.sourceDbSha256Before = sha256(sourceDb);
  mkdirSync(trialDir, { recursive: true });
  for (const f of ["ops.trial.sqlite", "ops.rollback-trial.sqlite", "ops.acceptance.sqlite"]) {
    rmSync(join(trialDir, f), { force: true });
    copyFileSync(sourceDb, join(trialDir, f));
  }
  const db = openDb(join(trialDir, "ops.trial.sqlite"));
  try {
    const before = legacyDigest(db);
    report.legacyIntegrity.before = before;
    migrate(db);
    const c = counts(db);
    report.migration.counts = c;
    expect("migrate/sites", c.learn_sites, 18);
    expect("migrate/scenes", c.learn_scene_dict, 6);
    expect("migrate/chain_logs", c.learn_chain_logs, 85);
    expect("migrate/step_logs", c.learn_step_logs, 920);
    expect("migrate/images", c.learn_images, 2170);
    expect("migrate/pending", c.pending, 85);
    expect("migrate/bound", c.bound, 0);
    expect("migrate/fk", all(db, "PRAGMA foreign_key_check").length, 0);

    report.migration.time = all(db,
      `SELECT execution_time_source, COUNT(*) AS c, SUM(started_at IS NOT NULL) AS with_start,
              SUM(recorded_at IS NOT NULL) AS with_recorded
       FROM learn_chain_logs GROUP BY execution_time_source ORDER BY execution_time_source`);
    report.migration.zeroStep = all(db,
      `SELECT l.chain_log_id, l.site_id, l.result, l.failure_source, l.recorded_at
       FROM learn_chain_logs l
       WHERE NOT EXISTS (SELECT 1 FROM learn_step_logs s WHERE s.chain_log_id = l.chain_log_id)
       ORDER BY CAST(l.chain_log_id AS INTEGER)`);
    report.migration.unattributed = one(db, "SELECT COUNT(*) AS c FROM learn_v_unattributed_runs").c;
    expect("migrate/unattributed", report.migration.unattributed, 85);
    report.migration.raw = one(db,
      `SELECT COUNT(*) AS total, SUM(raw_text IS NULL) AS null_raw,
              SUM(raw_text IS NOT NULL AND json_valid(raw_text) = 0) AS non_json_raw
       FROM learn_step_logs`);
    report.migration.imagesByKind = all(db,
      `SELECT record_kind, shot_phase, path_status, COUNT(*) AS c
       FROM learn_images GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
    report.migration.samples = {
      log1: one(db, `SELECT chain_log_id, run_id, site_id, function_code, result, tokens, started_at, ended_at,
                            recorded_at, attribution_status FROM learn_chain_logs WHERE chain_log_id = '1'`),
      step10: one(db, `SELECT step_log_id, chain_log_id, chain_pos, verdict, result_status, instruction_x,
                              instruction_y, device_touch_x, started_at, duration_ms, tokens_in
                       FROM learn_step_logs WHERE step_log_id = '10'`),
    };
    report.migration.filterColumns = tableNames(db);

    const afterFirst = legacyDigest(db);
    expect("legacy/integrity", afterFirst, before);
    report.legacyIntegrity.afterFirstRun = afterFirst;

    // 幂等：三段 SQL 全量重跑
    const firstCounts = counts(db);
    db.exec(read("001_schema.sql"));
    db.exec(read("002_reference_seed.sql"));
    db.exec(read("003_migrate_legacy.sql"));
    expect("idempotency/counts", counts(db), firstCounts);
    expect("idempotency/legacy", legacyDigest(db), before);
    report.idempotency = { repeated: ["001_schema.sql", "002_reference_seed.sql", "003_migrate_legacy.sql"], stable: report.failures.length === 0 };
  } catch (e) { fail("migration", e.message); }
  finally { db.close(); }

  // 回滚试跑
  const rdb = openDb(join(trialDir, "ops.rollback-trial.sqlite"));
  try {
    migrate(rdb);
    const baseline = counts(rdb);
    const legacyBefore = legacyDigest(rdb);
    rdb.exec(read("004_rollback.sql"));
    const left = tableNames(rdb).filter((n) => n.startsWith("learn_"));
    const views = all(rdb, "SELECT name FROM sqlite_master WHERE type IN ('view','trigger') AND name LIKE 'learn_%'");
    expect("rollback/objects", left.length + views.length, 0);
    expect("rollback/legacy", legacyDigest(rdb), legacyBefore);
    migrate(rdb);
    expect("rollback/remigrate", counts(rdb), baseline);
    report.rollback = { learnObjectsLeft: left.length + views.length, legacyUnchanged: true, remigrate: counts(rdb) };
  } catch (e) { fail("rollback", e.message); }
  finally { rdb.close(); }

  report.sourceDbSha256After = sha256(sourceDb);
  expect("source/unchanged", report.sourceDbSha256After, report.sourceDbSha256Before);
}

/** 在独立副本上插入验收夹具（事务内），覆盖筛选组合、零步骤失败与约束。 */
function runAcceptance() {
  const db = openDb(join(trialDir, "ops.acceptance.sqlite"));
  const q = loadQueries();
  const Y = "www.yodobashi.com", R = "www.rakuten.co.jp";
  const state = {};
  const S = (logId, site, fn) => `SELECT chain_log_id FROM learn_chain_logs WHERE attribution_status='bound' AND site_id='${site}' AND function_code='${fn}' AND chain_log_id IN (${logId.split(",").map((x) => `'${x}'`).join(",")})`;
  try {
    migrate(db);
    db.exec("BEGIN");
    run(db, `INSERT INTO learn_chains(chain_id, chain_code, version, site_id, name, status, actions)
             VALUES ('tpl-c1', 'search_view', 1, NULL, '搜索并查看条目', '首选', '[]')`);
    run(db, `INSERT INTO learn_chains(chain_id, chain_code, version, site_id, name, status, source_chain_id)
             VALUES ('a-c1', 'search_view', 1, :site, '搜索并查看条目', '首选', 'tpl-c1')`, { site: Y });
    run(db, `INSERT INTO learn_chains(chain_id, chain_code, version, site_id, name, status, source_chain_id)
             VALUES ('b-c1', 'search_view', 1, :site, '搜索并查看条目', '首选', 'tpl-c1')`, { site: R });
    run(db, `INSERT INTO learn_actions(action_id, action_code, version, site_id, goal, tech_type, entry_scene, exit_scene)
             VALUES ('a-act1', 'search_flow', 1, :site, '搜索', '混合', 'home', 'list')`, { site: Y });
    run(db, `INSERT INTO learn_steps(step_id, step_code, version, name, exec_scene, result_scene, behavior, target_key)
             VALUES ('a-step1', 'S2', 1, '定位搜索框', 'home', 'home', '定位', '搜索框')`);
    run(db, `INSERT INTO learn_steps(step_id, step_code, version, name, exec_scene, result_scene, behavior, target_key)
             VALUES ('a-step2', 'S6', 1, '点击搜索按钮', 'home', 'list', '点击', '搜索按钮')`);

    const logSql = `INSERT INTO learn_chain_logs(chain_log_id, chain_id, site_id, function_code, result, failure_source,
                      duration_ms, tokens, started_at, recorded_at, attribution_status)
                    VALUES (:id, :chain, :site, :fn, :result, :fail, :dur, :tok, :st, '2026-12-19T00:00:00.000Z', 'bound')`;
    run(db, logSql, { id: "acc-a-1", chain: "a-c1", site: Y, fn: "shopping", result: "成功", fail: null, dur: 1000, tok: 120, st: "2026-12-19T00:00:00.000Z" });
    run(db, logSql, { id: "acc-a-2", chain: "a-c1", site: Y, fn: "shopping", result: "失败", fail: "网络超时", dur: 500, tok: 20, st: "2026-12-19T00:01:00.000Z" });
    run(db, logSql, { id: "acc-b-1", chain: "b-c1", site: R, fn: "shopping", result: "失败", fail: "首页白屏", dur: 300, tok: null, st: "2026-12-19T00:02:00.000Z" });

    const stepSql = `INSERT INTO learn_step_logs(step_log_id, chain_log_id, chain_pos, action_id, action_pos, step_id,
                       step_code, behavior, target_key, verdict, duration_ms, instruction_x, instruction_y)
                     VALUES (:id, :log, :pos, 'a-act1', 1, :step, :code, :beh, :target, :verdict, :dur, 100, 200)`;
    run(db, stepSql, { id: "acc-s1", log: "acc-a-1", pos: 1, step: "a-step1", code: "S2", beh: "定位", target: "搜索框", verdict: "成功", dur: 100 });
    run(db, stepSql, { id: "acc-s2", log: "acc-a-1", pos: 2, step: "a-step2", code: "S6", beh: "点击", target: "搜索按钮", verdict: "成功", dur: 200 });
    run(db, stepSql, { id: "acc-s3", log: "acc-a-2", pos: 1, step: "a-step1", code: "S2", beh: "定位", target: "搜索框", verdict: "失败", dur: 300 });
    run(db, `INSERT INTO learn_images(image_id, step_log_id, scene_id, shot_phase, rel_path, record_kind, source_key, path_status)
             VALUES ('acc-i1', 'acc-s1', 'home', 'before', 'shots/a1.jpg', 'step_evidence', 'acc:img:1', 'recorded')`);
    run(db, `INSERT INTO learn_images(image_id, step_log_id, scene_id, shot_phase, rel_path, record_kind, source_key, path_status)
             VALUES ('acc-i2', 'acc-s2', 'list', 'after', 'shots/a2.jpg', 'step_evidence', 'acc:img:2', 'recorded')`);
    run(db, `INSERT INTO learn_issues(issue_id, issue_code, title, tags, recognition_basis, solution)
             VALUES ('iss-1', 'home_blank', '首页白屏', '["白屏","环境"]', '截图空白', '补足网络重试')`);
    run(db, `INSERT INTO learn_issue_hits(hit_id, chain_log_id, step_log_id, issue_id, hit_stage)
             VALUES ('hit-1', 'acc-b-1', NULL, 'iss-1', '发现')`);

    const runQ1 = (site, fn) => all(db, q.q1, { chain_code: "search_view", site_id: site, function_code: fn })
      .filter((r) => r.chain_log_id.startsWith("acc-")).map((r) => r.chain_log_id).sort();
    state.onlyChain = runQ1(null, null);
    state.onlySiteA = runQ1(Y, null);
    state.onlyFunctionShopping = runQ1(null, "shopping");
    state.bothAAndShopping = runQ1(Y, "shopping");
    state.noMatchBAndReservation = runQ1(R, "reservation");
    state.clearRestore = runQ1(null, null);
    expect("accept/onlyChain", state.onlyChain, ["acc-a-1", "acc-a-2", "acc-b-1"]);
    expect("accept/onlySiteA", state.onlySiteA, ["acc-a-1", "acc-a-2"]);
    expect("accept/onlyFunction", state.onlyFunctionShopping, ["acc-a-1", "acc-a-2", "acc-b-1"]);
    expect("accept/both", state.bothAAndShopping, ["acc-a-1", "acc-a-2"]);
    expect("accept/noMatch", state.noMatchBAndReservation, []);
    expect("accept/clear", state.clearRestore, state.onlyChain);

    state.siteOptionsWithFnShopping = all(db, q.q2, { chain_code: "search_view", function_code: "shopping" }).map((r) => r.site_id).filter((s) => s === Y || s === R);
    state.siteOptionsWithFnReservation = all(db, q.q2, { chain_code: "search_view", function_code: "reservation" }).map((r) => r.site_id).filter((s) => s === Y || s === R);
    state.functionOptionsWithSiteR = all(db, q.q3, { chain_code: "search_view", site_id: R }).map((r) => r.function_code);
    state.runCounts = all(db, q.q4, { chain_code: "search_view", site_id: null, function_code: null }).filter((r) => [Y, R].includes(r.site_id));
    state.zeroStepFailures = all(db, q.q5, { chain_code: "search_view", site_id: null, function_code: null }).filter((r) => r.chain_log_id.startsWith("acc-"));
    state.logDetail = all(db, q.q6, { chain_log_id: "acc-a-1" }).map((r) => ({ id: r.step_log_id, code: r.step_code, imgs: r.image_count, hits: r.issue_hit_count }));
    state.crossSite = all(db, q.q7, { chain_code: "search_view", site_id: null, function_code: null }).filter((r) => [Y, R].includes(r.site_id));
    state.issueHits = all(db, q.q8, { chain_code: "search_view", site_id: R, function_code: "shopping" }).map((r) => ({ hit: r.hit_id, step: r.step_log_id, stage: r.hit_stage }));
    state.images = all(db, q.q9, { chain_code: "search_view", site_id: null, function_code: null }).filter((r) => r.image_id.startsWith("acc-")).map((r) => r.image_id).sort();

    expect("accept/siteOptsFiltered", state.siteOptionsWithFnShopping.sort(), [R, Y].sort());
    expect("accept/siteOptsNoMatch", state.siteOptionsWithFnReservation, []);
    expect("accept/fnOptsSiteR", state.functionOptionsWithSiteR, ["shopping"]);
    const yRow = state.runCounts.find((r) => r.site_id === Y && r.function_code === "shopping");
    const rRow = state.runCounts.find((r) => r.site_id === R && r.function_code === "shopping");
    expect("accept/countY", [yRow.run_count, yRow.success_runs, yRow.failed_runs, yRow.zero_step_failed_runs, yRow.step_log_total, yRow.step_image_total, yRow.issue_hit_total], [2, 1, 1, 0, 3, 2, 0]);
    expect("accept/countR", [rRow.run_count, rRow.failed_runs, rRow.zero_step_failed_runs, rRow.step_log_total, rRow.issue_hit_total, rRow.run_level_hit_total], [1, 1, 1, 0, 1, 1]);
    expect("accept/zeroStep", state.zeroStepFailures.map((r) => r.chain_log_id), ["acc-b-1"]);
    expect("accept/zeroStepRunHit", state.zeroStepFailures.find((r) => r.chain_log_id === "acc-b-1").run_level_hit_count, 1);
    expect("accept/logDetail", state.logDetail, [{ id: "acc-s1", code: "S2", imgs: 1, hits: 0 }, { id: "acc-s2", code: "S6", imgs: 1, hits: 0 }]);
    expect("accept/crossSite", state.crossSite.map((r) => [r.step_code, r.behavior, r.target_key, r.site_id, r.attempt_count]), [
      ["S2", "定位", "搜索框", Y, 2], ["S6", "点击", "搜索按钮", Y, 1],
    ]);
    expect("accept/issueHits", state.issueHits, [{ hit: "hit-1", step: null, stage: "发现" }]);
    expect("accept/images", state.images, ["acc-i1", "acc-i2"]);

    // 约束：bound 不能引用模板；模板 (code, version) 唯一；bound 步骤不能缺 step_id
    const expectFail = (name, sql) => {
      try { db.exec("SAVEPOINT probe"); db.prepare(sql).run(); db.exec("RELEASE probe"); fail("constraint/" + name, "应被拒绝但成功"); }
      catch { try { db.exec("ROLLBACK TO probe"); db.exec("RELEASE probe"); } catch {} }
    };
    expectFail("bound-template", `INSERT INTO learn_chain_logs(chain_log_id, chain_id, site_id, result, recorded_at, attribution_status)
                                  VALUES ('bad-1','tpl-c1','${Y}','成功','2026-12-19','bound')`);
    expectFail("template-unique", `INSERT INTO learn_chains(chain_id, chain_code, version, site_id, name) VALUES ('dup-tpl','search_view',1,NULL,'重复')`);
    expectFail("instance-unique", `INSERT INTO learn_chains(chain_id, chain_code, version, site_id, name) VALUES ('dup-a','search_view',1,'${Y}','重复')`);
    expectFail("bound-step-missing", `INSERT INTO learn_step_logs(step_log_id, chain_log_id, action_id, step_id) VALUES ('bad-s','acc-a-1',NULL,NULL)`);
    expectFail("bad-method-tech", `INSERT INTO learn_steps(step_id, step_code, version, name, methods) VALUES ('bad-st','S9',1,'坏方法','[{\\"key\\":\\"m1\\",\\"tech\\":\\"RPA\\"}]')`);
    state.constraintsRejected = 5;

    db.exec("ROLLBACK");
  } catch (e) { fail("acceptance", e.message); try { db.exec("ROLLBACK"); } catch {} }
  finally { db.close(); }
  report.acceptance = { states: state, note: "夹具在事务内插入并 ROLLBACK，副本旧数据不变" };
}

function main() {
  try {
    runMigrationTrial();
    runAcceptance();
    report.ok = report.failures.length === 0;
  } catch (e) { fail("fatal", e.message); }
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify({ ok: report.ok, failures: report.failures, counts: report.migration.counts }, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main();
