import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import { template } from "../web/studio/dictionary.ts";

const site = "www.yodobashi.com";
const endpoint = "/api/skills?source=sqlite&site=" + site;

async function fixture(check: (url: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "learn-skills-"));
  try {
    const config = createConfig({ dbPath: join(dir, "ops.sqlite"), reviewPath: join(dir, "learn.sqlite"), port: 0 });
    const db = new DatabaseSync(config.dbPath);
    db.exec(`CREATE TABLE chains(id,run_id,site,purpose,created_at,status,failure_source,strategy_type,strategy,
      methodology_version,duration_ms,token_in,token_out,token_cached,resolution,dpr,device_model,browser,
      channel,url_start,summary,evidence_dir,case_file)`);
    db.close();
    const app = await startServer({ config, ...createSources(config), quiet: true });
    try { await check(app.url); } finally { await app.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("步骤独立升版，整动作不重复展开，旧链路按原引用回读", () => fixture(async base => {
  const entries = template(false);
  const actions = entries.filter(e => e.kind === "action").map(a => ({
    ...a, skills: a.steps.map(id => {
      const s = entries.find(e => e.id === id)!;
      return { ...s, method: { ...s.methods[0], key: s.methods[0].id } };
    }),
  }));
  const url = base + endpoint;
  const post = (baseVersion: number, origin = base, items: unknown = actions) => fetch(url, {
    method: "POST", headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({ schemaVersion: 1, baseVersion, actions: items }),
  });
  assert.equal((await fetch(url.replace("sqlite", "demo"))).status, 403);
  assert.equal((await post(0, "https://other.invalid")).status, 403);
  assert.equal((await (await fetch(url)).json()).version, 0);
  const first = await (await post(0)).json();
  assert.equal(first.version, 1);
  assert.equal((await post(0)).status, 409);
  assert.deepEqual(await (await post(1)).json(), first);
  const search = actions[1].skills;
  const find = search[4];
  const click = search[5];
  search.splice(4, 2, click, find);
  assert.equal((await post(1)).status, 400);
  search.splice(4, 2, find, click);
  find.method.params = { headers: { Authorization: "private" } };
  assert.equal((await post(1)).status, 400);
  find.method.params = { selector: "#submit" };
  const second = await (await post(1)).json();
  const pair = second.actions[1].skills.slice(4, 6);
  assert.equal(second.version, 2);
  assert.equal(second.actions[0].actionId, first.actions[0].actionId);
  assert.notEqual(second.actions[1].actionId, first.actions[1].actionId);
  assert.equal(pair[0].businessStep, "S6");
  assert.equal(pair[1].businessStep, "S6");
  assert.equal(pair[0].version, 2);
  assert.equal(pair[0].method.params.selector, "#submit");
  assert.deepEqual(pair[1], first.actions[1].skills[5]);
  assert.deepEqual(pair[1].guards, ["按钮无遮挡"]);
  const whole = actions.map(a => a.id === "search" ? { ...a, method: { ...a.methods[1], key: a.methods[1].id }, skills: undefined } : a);
  const third = await (await post(2, base, whole)).json();
  assert.equal(third.actions[1].method.tech, "API");
  assert.deepEqual(third.actions[1].skills, []);
  assert.deepEqual(await (await post(3, base, third.actions)).json(), third);
  assert.deepEqual(await (await fetch(url + "&version=1")).json(), first);
  assert.equal((await fetch(url + "&version=4")).status, 404);
}));

const executablePath = ["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", chromium.executablePath()].find(existsSync);

test("草稿页只保存选中方法，刷新后可查看和下载历史 JSON", { skip: !executablePath }, () => fixture(async base => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(base + "/?view=studio&page=draft&source=sqlite&site=" + site);
    const dialog = page.locator("dialog.sd-editor");
    for (const id of ["find-2", "find-1"]) {
      await page.selectOption("#sd-override", id);
      await page.click("#sd-skills");
      await dialog.locator("footer button").click();
      await dialog.locator("pre").filter({ hasText: id }).waitFor();
      await dialog.locator("[data-close]").click();
    }
    await page.reload();
    await page.click("#sd-skills");
    await dialog.locator("[data-prev]").click();
    await dialog.locator("pre").filter({ hasText: "find-2" }).waitFor();
    assert.equal(await dialog.locator("footer button").isDisabled(), true);
    const link = await dialog.locator("a").getAttribute("href");
    assert.ok(link?.endsWith("&version=1"));
    assert.deepEqual(JSON.parse(await dialog.locator("pre").innerText()), await (await fetch(base + link)).json());
  } finally { await browser.close(); }
}));
