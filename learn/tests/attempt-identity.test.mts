import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright";
import { createConfig, type LearnConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";

const SITE = "www.yodobashi.com";
const RUN = "run-attempts";
const OTHER_RUN = "run-other";
const STEP_FIRST = "step-0001";
const STEP_SECOND = "0002";
const STEP_THIRD = "step-0002";
const STEP_BROKEN = "step-broken";
const OTHER_STEP = "other-step-1";

/** 生成 1×1 合法 PNG，不同颜色得到不同字节，供前后图/尝试间字节比对。 */
function tinyPng(r: number, g: number, b: number): Buffer {
  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = (data: Buffer): number => {
    let c = -1;
    for (const byte of data) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const raw = Buffer.from([0, r, g, b, 255]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

interface NativeStepFixture {
  id: string;
  chainId: string;
  chainPos: number;
  actionPos: number;
  retrySeq: number;
  prevAttemptId?: string | null;
  stepCode: string;
  behavior: string;
  instruction: string;
  startedAt: string;
  durationMs: number;
  verdict: string;
  resultStatus: string;
  actual: string;
  errorMsg?: string;
  failClass?: string;
  instructionX: number;
  instructionY: number;
}

/** 写入原生 learn_step_logs 行：legacy_seq / legacy_json / legacy_at / legacy_action_type / raw_text 均为空。 */
function insertNativeStep(db: DatabaseSync, step: NativeStepFixture): void {
  const gui = JSON.stringify({
    instruction: step.instruction,
    element_desc: `控件 ${step.instruction}`,
    target_kind: "element",
    center: [step.instructionX, step.instructionY],
    rect: { left: 10, top: 20, width: 30, height: 40 },
    shot_size: { width: 1280, height: 720 },
    dpr: 1.5,
    ratio_x: 0.5,
    ratio_y: 0.25,
  });
  const rect = JSON.stringify({ left: 11, top: 21, width: 31, height: 41 });
  db.prepare(
    `INSERT INTO learn_step_logs (
       step_log_id, chain_log_id, chain_pos, action_pos, retry_seq, prev_attempt_id,
       attempt_phase, step_code, behavior, target_key, started_at, duration_ms,
       result_status, verdict, actual, error_msg, fail_class,
       tokens_in, tokens_out, token_cached, gui_info, target_rect,
       instruction_x, instruction_y, legacy_seq, legacy_at, legacy_phase,
       legacy_action_type, raw_text, legacy_json
     ) VALUES (?, ?, ?, ?, ?, ?, '执行', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)`,
  ).run(
    step.id,
    step.chainId,
    step.chainPos,
    step.actionPos,
    step.retrySeq,
    step.prevAttemptId ?? null,
    step.stepCode,
    step.behavior,
    `目标-${step.id}`,
    step.startedAt,
    step.durationMs,
    step.resultStatus,
    step.verdict,
    step.actual,
    step.errorMsg ?? "",
    step.failClass ?? "",
    12,
    4,
    2,
    gui,
    rect,
    step.instructionX,
    step.instructionY,
  );
}

function insertImage(
  db: DatabaseSync,
  input: { id: string; stepLogId: string; phase: "before" | "after"; relPath: string; shotAt: string },
): void {
  db.prepare(
    `INSERT INTO learn_images (
       image_id, step_log_id, scene_id, shot_phase, rel_path, storage, url, thumb_path,
       width, height, size_bytes, shot_at, compress_param, layout_ver, source, masked,
       record_kind, source_key, chain_log_id, overlay_state, content_hash, path_status,
       legacy_ref, legacy_tag, dupe_of, visual_key, missing_reason, created_at
     ) VALUES (?, ?, NULL, ?, ?, '本地', NULL, NULL, 1, 1, 70, ?, NULL, NULL, '自有', 0,
               'step_evidence', ?, NULL, NULL, ?, 'recorded', NULL, NULL, NULL, NULL, NULL, ?)`,
  ).run(
    input.id,
    input.stepLogId,
    input.phase,
    input.relPath,
    input.shotAt,
    `test:${input.stepLogId}:${input.phase}`,
    `hash-${input.id}`,
    input.shotAt,
  );
}

interface AttemptFixture {
  dir: string;
  config: LearnConfig;
  images: {
    secondBefore: Buffer;
    secondAfter: Buffer;
    thirdBefore: Buffer;
    thirdAfter: Buffer;
  };
  cleanup: () => void;
}

/** 隔离夹具：临时副本执行 001~003 建新表，写入同一原生运行的三条 chain_pos=2 步骤与 learn_images。 */
function attemptFixture(): AttemptFixture {
  const base = createConfig();
  const dir = mkdtempSync(join(tmpdir(), "jdo-attempt-id-"));
  const dbPath = join(dir, "ops.sqlite");
  copyFileSync(base.dbPath, dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    for (const file of ["001_schema.sql", "002_reference_seed.sql", "003_migrate_legacy.sql"]) {
      db.exec(readFileSync(join(base.learnRoot, "sql", file), "utf8"));
    }
    const env = JSON.stringify({
      strategy_type: "gui",
      strategy: "原生尝试策略",
      methodology_version: "m-attempt",
      resolution: "1280x720",
      dpr: 2,
      device_model: "Attempt Device",
      browser: "Attempt Browser",
      channel: "browser",
      url_start: `https://${SITE}/attempts`,
      evidence_dir: `sites/evidence/${SITE}`,
    });
    const insertRun = db.prepare(
      `INSERT INTO learn_chain_logs (
         chain_log_id, site_id, run_id, function_code, result, failure_source,
         recorded_at, duration_ms, token_in, token_out, source_env, legacy_json
       ) VALUES (?, ?, ?, 'shopping', ?, ?, ?, ?, 30, 10, ?, NULL)`,
    );
    insertRun.run(RUN, SITE, "native-attempts-run", "成功", "", "2026-12-18T01:00:00.000Z", 900, env);
    insertRun.run(OTHER_RUN, SITE, "native-other-run", "失败", "other failure", "2026-12-18T02:00:00.000Z", 100, env);

    // 同一动作位置 chain_pos=2：第 1 条 action_pos=1；后两条 action_pos=2 为同一步的重试 1、2
    insertNativeStep(db, {
      id: STEP_FIRST, chainId: RUN, chainPos: 2, actionPos: 1, retrySeq: 1,
      stepCode: "S3", behavior: "点击", instruction: "第一次动作：聚焦搜索框",
      startedAt: "2026-12-18T01:00:00.100Z", durationMs: 101,
      verdict: "成功", resultStatus: "success", actual: "聚焦成功",
      instructionX: 301.5, instructionY: 201.5,
    });
    insertNativeStep(db, {
      id: STEP_SECOND, chainId: RUN, chainPos: 2, actionPos: 2, retrySeq: 1,
      stepCode: "S6", behavior: "点击", instruction: "第一次尝试：提交搜索",
      startedAt: "2026-12-18T01:00:01.100Z", durationMs: 202,
      verdict: "失败", resultStatus: "failed", actual: "提交失败",
      errorMsg: "第一次提交未进入列表", failClass: "assertion: first-search",
      instructionX: 401.5, instructionY: 251.5,
    });
    insertNativeStep(db, {
      id: STEP_THIRD, chainId: RUN, chainPos: 2, actionPos: 2, retrySeq: 2, prevAttemptId: STEP_SECOND,
      stepCode: "S6", behavior: "点击", instruction: "第二次尝试：再次提交搜索",
      startedAt: "2026-12-18T01:00:02.100Z", durationMs: 303,
      verdict: "成功", resultStatus: "success", actual: "提交成功",
      instructionX: 501.5, instructionY: 281.5,
    });
    insertNativeStep(db, {
      id: STEP_BROKEN, chainId: RUN, chainPos: 3, actionPos: 3, retrySeq: 1,
      stepCode: "S6", behavior: "点击", instruction: "损坏引用步骤",
      startedAt: "2026-12-18T01:00:03.100Z", durationMs: 404,
      verdict: "失败", resultStatus: "failed", actual: "引用损坏",
      errorMsg: "损坏图引用", instructionX: 601.5, instructionY: 301.5,
    });
    insertNativeStep(db, {
      id: OTHER_STEP, chainId: OTHER_RUN, chainPos: 1, actionPos: 1, retrySeq: 1,
      stepCode: "S6", behavior: "点击", instruction: "另一条运行的步骤",
      startedAt: "2026-12-18T02:00:00.100Z", durationMs: 111,
      verdict: "失败", resultStatus: "failed", actual: "失败",
      instructionX: 111.5, instructionY: 121.5,
    });

    const images = {
      secondBefore: tinyPng(255, 0, 0),
      secondAfter: tinyPng(0, 255, 0),
      thirdBefore: tinyPng(0, 0, 255),
      thirdAfter: tinyPng(255, 255, 0),
    };
    const shotsDir = join(dir, "evidence", SITE, "shots");
    mkdirSync(shotsDir, { recursive: true });
    writeFileSync(join(shotsDir, "attempt-2-before.png"), images.secondBefore);
    writeFileSync(join(shotsDir, "attempt-2-after.png"), images.secondAfter);
    writeFileSync(join(shotsDir, "attempt-3-before.png"), images.thirdBefore);
    writeFileSync(join(shotsDir, "attempt-3-after.png"), images.thirdAfter);

    insertImage(db, { id: "img-2-before", stepLogId: STEP_SECOND, phase: "before", relPath: `${SITE}/shots/attempt-2-before.png`, shotAt: "2026-12-18T01:00:01.050Z" });
    insertImage(db, { id: "img-2-after", stepLogId: STEP_SECOND, phase: "after", relPath: `${SITE}/shots/attempt-2-after.png`, shotAt: "2026-12-18T01:00:01.250Z" });
    insertImage(db, { id: "img-3-before", stepLogId: STEP_THIRD, phase: "before", relPath: `${SITE}/shots/attempt-3-before.png`, shotAt: "2026-12-18T01:00:02.050Z" });
    insertImage(db, { id: "img-3-after", stepLogId: STEP_THIRD, phase: "after", relPath: `${SITE}/shots/attempt-3-after.png`, shotAt: "2026-12-18T01:00:02.350Z" });
    // 损坏引用：格式合法但文件不存在；越界路径不得解析为可访问图片
    insertImage(db, { id: "img-broken-before", stepLogId: STEP_BROKEN, phase: "before", relPath: `${SITE}/shots/missing.png`, shotAt: "2026-12-18T01:00:03.050Z" });
    insertImage(db, { id: "img-broken-after", stepLogId: STEP_BROKEN, phase: "after", relPath: `../escape.png`, shotAt: "2026-12-18T01:00:03.250Z" });
  } finally {
    db.close();
  }
  const runsRoot = join(dir, "runs");
  const evidenceRoot = join(dir, "evidence");
  mkdirSync(runsRoot, { recursive: true });
  const config: LearnConfig = {
    ...base,
    dbPath,
    runsRoot,
    evidenceRoot,
    overridesPath: join(dir, "no-overrides.json"),
    host: "127.0.0.1",
    port: 0,
  };
  return {
    dir,
    config,
    images: {
      secondBefore: tinyPng(255, 0, 0),
      secondAfter: tinyPng(0, 255, 0),
      thirdBefore: tinyPng(0, 0, 255),
      thirdAfter: tinyPng(255, 255, 0),
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

interface ApiShot { kind: string; kindLabel: string; url: string | null; source: string; note: string; }
interface ApiStep {
  id: string;
  seq: number;
  chainPos: number | null;
  actionPos: number | null;
  retrySeq: number | null;
  stepCode: string | null;
  mappingSource: string;
  instruction: string;
  costMs: number | null;
  error: string;
  replay: {
    seq: number;
    status: string;
    points: { instruction: { x: number | null; y: number | null } };
    before: ApiShot | null;
    after: ApiShot | null;
    warnings: string[];
  };
}

test("原生步骤主键：同 chain_pos 三条独立读取归步，learn_images 按 step_log_id+shot_phase 取证", async () => {
  const fx = attemptFixture();
  const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
  try {
    const res = await fetch(`${app.url}/api/runs/${RUN}?source=sqlite`);
    assert.equal(res.status, 200);
    const payload = (await res.json()) as {
      run: {
        chainId: string;
        steps: ApiStep[];
        stepGroups: Array<{ code: string; steps: number[]; stepIds: string[]; attemptSeqs: number[]; attemptStepIds: string[] }>;
      };
    };
    const run = payload.run;
    assert.equal(run.chainId, RUN);
    const ids = run.steps.map((step) => step.id);
    assert.deepEqual(ids, [STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN]);
    const byId = new Map(run.steps.map((step) => [step.id, step]));
    // 前三条同 chain_pos=2（展示序号相同），但主键、位置、重试、时间/指令/结果/坐标各自独立
    for (const id of [STEP_FIRST, STEP_SECOND, STEP_THIRD]) {
      const step = byId.get(id)!;
      assert.equal(step.seq, 2);
      assert.equal(step.chainPos, 2);
      assert.equal(typeof step.id, "string");
    }
    assert.deepEqual([STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN].map((id) => byId.get(id)!.actionPos), [1, 2, 2, 3]);
    assert.deepEqual([STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN].map((id) => byId.get(id)!.retrySeq), [1, 1, 2, 1]);
    assert.deepEqual([STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN].map((id) => byId.get(id)!.instruction), [
      "第一次动作：聚焦搜索框",
      "第一次尝试：提交搜索",
      "第二次尝试：再次提交搜索",
      "损坏引用步骤",
    ]);
    assert.deepEqual([STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN].map((id) => byId.get(id)!.stepCode), ["S3", "S6", "S6", "S6"]);
    for (const id of [STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN]) {
      assert.equal(byId.get(id)!.mappingSource, "recorded", "原生 step_code 快照按日志记录归步，不伪造模板版本绑定");
    }
    assert.deepEqual([STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN].map((id) => byId.get(id)!.replay.points.instruction.x), [301.5, 401.5, 501.5, 601.5]);
    assert.deepEqual([STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN].map((id) => byId.get(id)!.costMs), [101, 202, 303, 404]);
    assert.deepEqual([STEP_FIRST, STEP_SECOND, STEP_THIRD, STEP_BROKEN].map((id) => byId.get(id)!.error), ["", "第一次提交未进入列表", "", "损坏图引用"]);
    assert.notEqual(byId.get(STEP_SECOND)!.replay.status, byId.get(STEP_THIRD)!.replay.status, "同一步两次尝试的结果各自独立");

    const s6 = run.stepGroups.find((group) => group.code === "S6")!;
    assert.deepEqual(s6.stepIds, [STEP_SECOND, STEP_THIRD, STEP_BROKEN]);
    assert.deepEqual(s6.attemptStepIds, [STEP_SECOND, STEP_THIRD, STEP_BROKEN]);
    const s3 = run.stepGroups.find((group) => group.code === "S3")!;
    assert.deepEqual(s3.stepIds, [STEP_FIRST]);
    assert.deepEqual(s3.attemptStepIds, [STEP_FIRST]);

    // learn_images：两次尝试各取各的前后图，第三条无图
    const second = byId.get(STEP_SECOND)!;
    const third = byId.get(STEP_THIRD)!;
    const first = byId.get(STEP_FIRST)!;
    assert.equal(second.replay.before?.kind, "direct");
    assert.equal(second.replay.after?.kind, "direct");
    assert.equal(second.replay.before?.source, "learn_images.shot_phase=before");
    assert.equal(second.replay.after?.source, "learn_images.shot_phase=after");
    assert.equal(third.replay.before?.kind, "direct");
    assert.equal(third.replay.after?.kind, "direct");
    assert.equal(third.replay.before?.source, "learn_images.shot_phase=before");
    assert.equal(third.replay.after?.source, "learn_images.shot_phase=after");
    assert.notEqual(second.replay.before?.url, second.replay.after?.url, "同一步前后图不得串用");
    assert.notEqual(second.replay.before?.url, third.replay.before?.url, "两次尝试前图不得串用");
    assert.notEqual(second.replay.after?.url, third.replay.after?.url, "两次尝试后图不得串用");
    assert.equal(first.replay.before, null, "第三条无图应为正常未拍");
    assert.equal(first.replay.after, null);
    assert.equal(first.replay.warnings.some((w) => /前图问题|后图问题/.test(w)), false, "无图不得告警");
    assert.equal(second.replay.warnings.some((w) => /前图问题|后图问题/.test(w)), false);

    const expectedBytes: Array<[ApiShot | null, Buffer, string]> = [
      [second.replay.before, fx.images.secondBefore, "第二次尝试前图"],
      [second.replay.after, fx.images.secondAfter, "第二次尝试后图"],
      [third.replay.before, fx.images.thirdBefore, "第三次尝试前图"],
      [third.replay.after, fx.images.thirdAfter, "第三次尝试后图"],
    ];
    for (const [shot, bytes, label] of expectedBytes) {
      assert.ok(shot?.url, `${label} 应有图片 URL`);
      const imageRes = await fetch(`${app.url}${shot.url}`);
      assert.equal(imageRes.status, 200, `${label} 图片端点应返回 200`);
      assert.equal(imageRes.headers.get("content-type"), "image/png");
      const body = Buffer.from(await imageRes.arrayBuffer());
      assert.equal(body.equals(bytes), true, `${label} 应返回对应文件字节`);
    }

    // 损坏引用仍提示缺失/非法路径，不生成可访问 URL
    const broken = byId.get(STEP_BROKEN)!;
    assert.equal(broken.replay.before?.kind, "missing");
    assert.match(broken.replay.before?.note ?? "", /missing\.png/);
    assert.equal(broken.replay.before?.url, null);
    assert.equal(broken.replay.after?.kind, "missing");
    assert.match(broken.replay.after?.note ?? "", /路径非法|越界/);
    assert.equal(broken.replay.after?.url, null);
    assert.ok(broken.replay.warnings.some((w) => w.includes("前图问题")));
    assert.ok(broken.replay.warnings.some((w) => w.includes("后图问题")));
  } finally {
    await app.close();
    fx.cleanup();
  }
});

const executablePath = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((path) => existsSync(path));

test(
  "原生步骤界面：日志/图库/单次复盘/详情页按 step_log_id 跳转刷新回退，run+seq 歧义不回落到第一条",
  { skip: executablePath ? false : "本机没有 Chrome 或 Edge" },
  async () => {
    const fx = attemptFixture();
    const app = await startServer({ config: fx.config, ...createSources(fx.config), port: 0, quiet: true });
    const browser = await chromium.launch({ executablePath: executablePath!, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
      page.setDefaultTimeout(15000);
      const violations: string[] = [];
      page.on("pageerror", (error) => violations.push(error.message));
      page.on("request", (req) => {
        if (req.method() !== "GET" || !req.url().startsWith(app.url + "/")) violations.push(`${req.method()} ${req.url()}`);
      });
      const base = app.url;
      const studio = (pageName: string, query: string): string =>
        `${base}/?view=studio&source=sqlite&site=${SITE}&page=${pageName}&run=${encodeURIComponent(RUN)}${query}`;

      // 日志：stepLog 精确选中第二次尝试（前导零纯数字主键），显示其独立指令与图片
      const logsSecond = studio("logs", `&stepLog=${encodeURIComponent(STEP_SECOND)}`);
      await page.goto(logsSecond, { waitUntil: "networkidle" });
      await page.waitForSelector("#sd-timeline h2");
      let timeline = await page.innerText("#sd-timeline");
      assert.ok(timeline.includes("第一次尝试：提交搜索"), `日志应打开 0002：${timeline.slice(0, 300)}`);
      assert.equal(timeline.includes("第二次尝试：再次提交搜索"), false);
      assert.ok((await page.locator('#sd-timeline [data-step-log="0002"]').count()) >= 1);
      const beforeSrcSecond = await page.locator("#sd-timeline .sd-photo img").getAttribute("src");
      const beforeResSecond = await fetch(`${base}${beforeSrcSecond}`);
      assert.equal(Buffer.from(await beforeResSecond.arrayBuffer()).equals(fx.images.secondBefore), true);

      // SPA 点击切到第三次尝试（非数字主键），URL 带 stepLog；返回上一页恢复 0002；刷新保持当前
      await page.locator('#sd-timeline a[data-step-log="step-0002"]').first().click();
      await page.waitForFunction(() => (document.querySelector("#sd-timeline")?.textContent ?? "").includes("第二次尝试：再次提交搜索"));
      let url = new URL(page.url());
      assert.equal(url.searchParams.get("stepLog"), STEP_THIRD);
      assert.equal(url.searchParams.get("seq"), "2");
      timeline = await page.innerText("#sd-timeline");
      assert.equal(timeline.includes("第一次尝试：提交搜索"), false);
      await page.goBack({ waitUntil: "networkidle" });
      await page.waitForFunction(() => (document.querySelector("#sd-timeline")?.textContent ?? "").includes("第一次尝试：提交搜索"));
      assert.equal(new URL(page.url()).searchParams.get("stepLog"), STEP_SECOND);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => (document.querySelector("#sd-timeline")?.textContent ?? "").includes("第一次尝试：提交搜索"));

      // 旧 run+seq 链接遇到三条同 seq：明确歧义，不回落第一条、不画图
      await page.goto(studio("logs", "&seq=2"), { waitUntil: "networkidle" });
      await page.waitForSelector("#sd-timeline [role=alert]");
      const ambiguous = await page.innerText("#sd-timeline");
      for (const text of ["seq 2", "step-0001", "0002", "step-0002", "step_log_id"]) {
        assert.ok(ambiguous.includes(text), `歧义提示缺少「${text}」：${ambiguous}`);
      }
      for (const forbidden of ["第一次动作：聚焦搜索框", "第一次尝试：提交搜索", "第二次尝试：再次提交搜索"]) {
        assert.equal(ambiguous.includes(forbidden), false, `歧义请求不得回落显示 ${forbidden}`);
      }
      assert.equal(await page.locator("#sd-timeline .sd-photo img").count(), 0);

      // 非法 / 跨运行的 step_log_id、不一致的 seq+stepLog 都明确报错
      const invalidUrls: Array<[string, string[]]> = [
        [studio("logs", "&seq=99"), ["没有序号为 99", "99"]],
        [studio("logs", `&stepLog=${OTHER_STEP}`), [OTHER_STEP, "不属于", "本次运行"]],
        [studio("logs", `&stepLog=${encodeURIComponent(STEP_THIRD)}&seq=1`), ["seq 1", "seq 2", "不一致"]],
      ];
      for (const [url, fragments] of invalidUrls) {
        await page.goto(url, { waitUntil: "networkidle" });
        await page.waitForSelector("#sd-timeline [role=alert]");
        const text = await page.innerText("#sd-timeline");
        for (const fragment of fragments) {
          assert.ok(text.includes(fragment), `${url} 提示缺少「${fragment}」：${text}`);
        }
        assert.equal(await page.locator("#sd-timeline .sd-photo img").count(), 0);
      }

      // 图库：指定 stepLog 选对应尝试，前后图不串用；第三条无图不告警
      await page.goto(studio("pictures", `&stepLog=${encodeURIComponent(STEP_THIRD)}&phase=before`), { waitUntil: "networkidle" });
      await page.locator("#sd-images .sd-duo .sd-photo img").waitFor();
      const picBefore = await page.locator("#sd-images .sd-duo .sd-photo img").getAttribute("src");
      await page.locator('#sd-images a[href*="phase=after"]').first().click();
      await page.waitForFunction((prev) => {
        const img = document.querySelector("#sd-images .sd-duo .sd-photo img");
        return img instanceof HTMLImageElement && img.getAttribute("src") !== prev && img.complete && img.naturalWidth === 1;
      }, picBefore);
      const picAfter = await page.locator("#sd-images .sd-duo .sd-photo img").getAttribute("src");
      assert.notEqual(picBefore, picAfter, "操作前后图不得串用");
      assert.equal(Buffer.from(await (await fetch(`${base}${picBefore}`)).arrayBuffer()).equals(fx.images.thirdBefore), true);
      assert.equal(Buffer.from(await (await fetch(`${base}${picAfter}`)).arrayBuffer()).equals(fx.images.thirdAfter), true);
      await page.goto(studio("pictures", `&stepLog=${encodeURIComponent(STEP_FIRST)}&phase=before`), { waitUntil: "networkidle" });
      await page.waitForSelector("#sd-images [role=alert]");
      const noShot = await page.innerText("#sd-images");
      assert.match(noShot, /没有截图/);
      assert.doesNotMatch(noShot, /缺失原图|引用循环|前图问题|后图问题/);
      assert.equal(await page.locator("#sd-images .sd-photo img").count(), 0);

      // 单次复盘：两条同 seq 尝试用 stepLog 区分；切换/刷新/回退；歧义与非法提示
      await page.goto(studio("chains", `&id=click&tab=attempt&stepLog=${encodeURIComponent(STEP_SECOND)}`), { waitUntil: "networkidle" });
      await page.locator(".cr-detail").waitFor();
      let cr = await page.innerText(".cr-detail");
      assert.ok(cr.includes("第一次尝试：提交搜索"), `单次复盘应打开 0002：${cr.slice(0, 300)}`);
      assert.equal(cr.includes("第二次尝试：再次提交搜索"), false);
      assert.equal(await page.locator('.cr-detail [data-step-log="0002"][aria-current]').count(), 1);
      await page.locator('.cr-detail a[data-step-log="step-0002"]').first().click();
      await page.waitForFunction(() => (document.querySelector(".cr-detail")?.textContent ?? "").includes("第二次尝试：再次提交搜索"));
      assert.equal(new URL(page.url()).searchParams.get("stepLog"), STEP_THIRD);
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".cr-detail").waitFor();
      cr = await page.innerText(".cr-detail");
      assert.ok(cr.includes("第二次尝试：再次提交搜索"));
      await page.goBack({ waitUntil: "networkidle" });
      await page.waitForFunction(() => (document.querySelector(".cr-detail")?.textContent ?? "").includes("第一次尝试：提交搜索"));
      // 歧义 seq：不回落任一尝试
      await page.goto(studio("chains", "&id=click&tab=attempt&seq=2"), { waitUntil: "networkidle" });
      await page.locator(".cr-missing").waitFor();
      const crAmbiguous = await page.innerText(".cr-missing");
      for (const text of ["seq 2", "step_log_id", "step-0002"]) {
        assert.ok(crAmbiguous.includes(text), `单次复盘歧义提示缺少「${text}」：${crAmbiguous}`);
      }
      assert.equal(await page.locator(".cr-detail").count(), 0);
      await page.goto(studio("chains", `&id=click&tab=attempt&stepLog=${OTHER_STEP}`), { waitUntil: "networkidle" });
      await page.locator(".cr-missing").waitFor();
      assert.ok((await page.innerText(".cr-missing")).includes("不属于"), "跨运行 step_log_id 必须拒绝");

      // 旧详情页：stepLog 精确定位（非数字/前导零）；刷新保持；seq 歧义拒绝
      const detailBase = `${base}/?view=detail&source=sqlite&site=${SITE}&run=${encodeURIComponent(RUN)}`;
      await page.goto(`${detailBase}&stepLog=${encodeURIComponent(STEP_THIRD)}`, { waitUntil: "networkidle" });
      await page.waitForSelector(".detail-header");
      await page.waitForFunction(() => (document.querySelector(".viewer-instruction")?.textContent ?? "").includes("第二次尝试：再次提交搜索"));
      assert.equal(await page.locator('.attempt-btn.active').getAttribute("data-step-log"), STEP_THIRD);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => (document.querySelector(".viewer-instruction")?.textContent ?? "").includes("第二次尝试：再次提交搜索"));
      assert.equal(await page.locator('.attempt-btn.active').getAttribute("data-step-log"), STEP_THIRD);
      await page.goto(`${detailBase}&seq=2`, { waitUntil: "networkidle" });
      await page.waitForSelector(".empty-state");
      const detailAmbiguous = await page.innerText(".empty-state");
      for (const text of ["指定的记录无法打开", "seq 2", "step_log_id", "step-0002", "没有悄悄换成其他记录"]) {
        assert.ok(detailAmbiguous.includes(text), `详情页歧义提示缺少「${text}」：${detailAmbiguous}`);
      }
      assert.equal(await page.locator("#viewer-image").count(), 0);
      await page.goto(`${detailBase}&stepLog=${encodeURIComponent(STEP_SECOND)}&seq=2`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => (document.querySelector(".viewer-instruction")?.textContent ?? "").includes("第一次尝试：提交搜索"));

      assert.deepEqual(violations, []);
    } finally {
      await browser.close();
      await app.close();
      fx.cleanup();
    }
  },
);
