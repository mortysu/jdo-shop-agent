import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import type { LearningTask, TaskReference } from "../web/api.ts";

/** 用临时学习库启动测试服务。回调完成后关闭连接，保留原始采集库。 */
async function fixture(check: (base: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(),"learn-tasks-"));
  const config = createConfig({host:"127.0.0.1", port:0, reviewPath:join(dir,"learn.sqlite")});
  const app = await startServer({config,...createSources(config),quiet:true});
  try { await check(app.url); }
  finally { await app.close(); rmSync(dir,{force:true,recursive:true}); }
}

const browserPath = ["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const site = "www.yodobashi.com";
const api = "/api/learning-tasks?source=sqlite";

/** 使用本机来源提交测试数据，返回原始状态以便断言错误分支。 */
function post(base:string,body:unknown,path=api,origin=base):Promise<Response> {
  return fetch(base+path,{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)});
}

const draft:TaskReference={site,kind:"draft",chainCode:"",run:"",version:0,
  items:[{code:"S1",action:"打开主页",name:"打开站点",expected:"首页可见"},
    {code:"S1",action:"打开主页",name:"等待完成",expected:"可以输入"}]};
const creation={operation:"create",goal:"搜索商品",host:"https://Alpha.example/path?q=1",category:"shopping",reference:draft};

test("任务阶段：隔离来源、冻结结构、差异校验、复验与过期修订",()=>fixture(async base=>{
  assert.equal((await post(base,creation,api,"https://outside.example")).status,403);
  assert.equal((await post(base,creation,api.replace("sqlite","demo"))).status,403);
  assert.equal((await post(base,{...creation,host:"file:///example"})).status,400);
  const response=await post(base,{...creation,reference:{...draft,items:draft.items.map(i=>({...i,params:"不应继承",score:96}))}});
  assert.equal(response.status,200);
  const first=await response.json() as LearningTask;
  assert.equal(first.host,"alpha.example");
  assert.deepEqual(first.reference,draft);
  assert.equal(first.status,"review");
  const checks=first.checks.map((s,i)=>({...s,decision:i?"skip":"adapt",method:"DOM",difference:""}));
  const command={id:first.id,revision:1,operation:"plan",checks};
  assert.equal((await post(base,command)).status,400);
  checks[0].difference="调整站点入口";
  checks[1].difference="本站加载后立即可用";
  assert.equal((await post(base,{...command,checks:checks.map(c=>({...c,decision:"skip"}))})).status,400);
  const plan=await (await post(base,command)).json() as LearningTask;
  assert.equal(plan.status,"ready");
  assert.equal(plan.included,1);
  assert.equal((await post(base,command)).status,409);
  const record={...command,revision:2,operation:"record",checks:plan.checks};
  record.checks[0].result="blocked";
  assert.equal((await post(base,record)).status,400);
  record.checks[0].evidence="页面要求登录，停止核对";
  assert.equal((await (await post(base,record)).json()).status,"blocked");
  record.checks[0].result="pass";
  record.checks[0].evidence="人工核对第 1 条截图";
  const done=await (await post(base,{...record,revision:3})).json() as LearningTask;
  assert.equal(done.status,"done");
  assert.equal(done.passed,1);
  const reopened=await (await post(base,{...record,operation:"reopen",revision:4})).json() as LearningTask;
  assert.equal(reopened.status,"review");
  assert.equal(reopened.passed,0);
  assert.equal(reopened.checks[0].evidence,"");
  assert.equal((await (await fetch(base+api)).json()).length,1);
}));

test("已归属链路仅允许从本次运行和本站版本取样，撤回不修改已经创建的任务",()=>fixture(async base=>{
  const path="/api/attribution?source=sqlite&run=3";
  const initial=await (await fetch(base+path)).json();
  const saved=await (await post(base,{...initial.review,reason:"独立样本",version:6},path)).json();
  const references=await (await fetch(base+api+"&reference="+site)).json() as TaskReference[];
  assert.equal(references.length,1);
  const reference=references[0];
  assert.equal(reference.version,6);
  assert.equal(reference.run,"3");
  assert.ok(reference.items.length>0);
  assert.equal((await post(base,{...creation,reference:{...reference,site:"www.rakuten.co.jp"}})).status,409);
  const task=await (await post(base,{...creation,reference})).json() as LearningTask;
  assert.deepEqual(task.reference,reference);
  assert.equal((await post(base,{...saved.review,reason:"复查",operation:"revoke"},path)).status,200);
  assert.equal((await post(base,{...creation,reference})).status,409);
  assert.deepEqual((await (await fetch(base+api+"&id="+task.id)).json()).reference,reference);
}));

/** 在独立浏览器中连续为同一个参考站建两份计划，刷新后仍应能分别找到。 */
test("同一个参考站的第二个目标不会覆盖已有计划", {skip:!browserPath}, () => fixture(async base=>{
  const browser = await chromium.launch({executablePath:browserPath,headless:true});
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(60000);
    const errors:string[]=[];
    p.on("pageerror",error=>errors.push(error.message));
    const url=base+"/?view=studio&source=sqlite&page=learn&site="+site;
    for(const host of ["alpha.example","beta.example"]){
      await p.goto(url+"&mode=new");
      await p.locator('form [name="host"]').fill(host);
      await p.locator('main form button.primary').click();
      await p.locator("#sd-plan").getByText(host,{exact:false}).first().waitFor();
    }
    await p.goto(url);
    await p.locator("main").waitFor();
    await p.locator("#sd-plan, [data-task-list]").first().waitFor();
    const names=await p.locator("main").innerText();
    assert.ok(names.includes("alpha.example"), "第二个目标覆盖了第一个计划");
    assert.ok(names.includes("beta.example"));
    await p.locator(".lt-row").filter({hasText:"alpha.example"}).click();
    const first=p.locator("article[data-position]").first();
    await first.locator("[name=decision]").selectOption("adapt");
    await first.locator("[name=method]").selectOption("DOM");
    await first.locator("[name=difference]").fill("更换主页检查条件");
    await p.locator('[data-op="save"]').click();
    await p.getByText("已保存 · 修订 2").waitFor();
    await p.reload();
    assert.equal(await first.locator("[name=difference]").inputValue(),"更换主页检查条件");
    await p.setViewportSize({width:390,height:844});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await p.getByText("← 学习任务中心").click();
    await p.locator(".lt-row").filter({hasText:"beta.example"}).click();
    assert.equal(await first.locator("[name=decision]").inputValue(),"pending");
    await p.getByText("← 学习任务中心").click();
    await p.getByText("← 站点总览").click();
    await p.locator("#sd-tasks").getByText("alpha.example").waitFor();
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}));
