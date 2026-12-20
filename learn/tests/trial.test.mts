import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { createConfig } from "../src/config.mts";
import { createSources, startServer } from "../src/http/app.mts";
import type { LearningTask, TrialRun } from "../web/api.ts";

const taskUrl="/api/learning-tasks?source=sqlite";
const trialUrl="/api/trials?source=sqlite";
const route=["S1","S1","S2","S3","S4","S5","S6","S6","S7","S8","S8","S9","S10"];
const labels=["打开站点","确认主页","定位搜索框","聚焦搜索框","输入关键词","回读关键词","定位搜索按钮","点击搜索按钮","验证列表页","读取列表","选择目标","进入详情","验证详情"];

/** 用临时学习库和本机回环端口执行测试，清理仅限本次生成的临时目录。 */
async function fixture(check:(base:string)=>Promise<void>):Promise<void> {
  const dir=mkdtempSync(join(tmpdir(),"learn-trial-"));
  const config=createConfig({reviewPath:join(dir,"trial.sqlite"),host:"127.0.0.1",port:0});
  let server=await startServer({config,...createSources(config),quiet:true});
  // 系统的动态端口可能落在浏览器禁用的端口。只在请求到达服务前已被拒绝时重新分配。
  for(let retry=0;retry<3;retry++) {
    try { await fetch(server.url+"/api/health"); break; }
    catch(error) {
      if(!(error instanceof Error && error.cause instanceof Error && error.cause.message==="bad port")) {
        await server.close(); throw error;
      }
      await server.close();
      server=await startServer({config,...createSources(config),quiet:true});
    }
  }
  try {await check(server.url);}
  finally {await server.close();rmSync(dir,{recursive:true,force:true});}
}

/** 模拟工作区同源 JSON 提交，返回原始响应供各场景检查。 */
function post(base:string,path:string,body:unknown,origin=base):Promise<Response> {
  return fetch(base+path,{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)});
}

/** 按给定分类、步骤顺序建立隔离任务，不使用真实目标域名。 */
async function create(base:string,category="shopping",codes=route):Promise<LearningTask> {
  const reference={site:"www.yodobashi.com",kind:"draft",items:codes.map((code,i)=>({
    action:"测试步骤",code,name:labels[i]??code,expected:"仅测试本地交互",
  }))};
  const response=await post(base,taskUrl,{operation:"create",host:"no-network.invalid",goal:"查看详情",category,reference});
  assert.equal(response.status,200);
  return await response.json() as LearningTask;
}

/** 依照现有修订号生成试运行参数。 */
function input(task:LearningTask) {
  return {taskId:task.id,revision:task.revision,keyword:task.category==="shopping"?"保温杯":"焼肉",rank:1};
}

test("本地试运行：商城与预约按位置独立执行，结果可追溯且不写入人工结论",()=>fixture(async base=>{
  for(const category of ["shopping","reservation"]) {
    const task=await create(base,category);
    const response=await post(base,trialUrl,input(task));
    assert.equal(response.status,200);
    const run=await response.json() as TrialRun;
    assert.equal(run.status,"pass",JSON.stringify(run.steps.filter(s=>s.status!=="pass")));
    assert.equal(run.fixture,category==="shopping"?"mall":"reserve");
    assert.equal(run.revision,task.revision);
    assert.deepEqual(run.steps.map(s=>s.position),route.map((_,i)=>i+1));
    assert.notEqual(run.steps[6].operation,run.steps[7].operation);
    assert.match(run.steps.at(-1)!.observed,/P\d+|R\d+/);
    const history=await (await fetch(base+trialUrl+"&taskId="+task.id)).json() as TrialRun[];
    assert.deepEqual(history,[run]);
    assert.deepEqual(await (await fetch(base+taskUrl+"&id="+task.id)).json(),task);
  }
}));

test("无匹配时停止，留存未执行原因，拒绝过期提交和非法输入",()=>fixture(async base=>{
  const task=await create(base);
  const body=input(task);
  assert.equal((await post(base,trialUrl,{...body,rank:0})).status,400);
  assert.equal((await post(base,trialUrl,{...body,revision:0})).status,409);
  assert.equal((await post(base,trialUrl,body,"https://outside.invalid")).status,403);
  assert.equal((await post(base,trialUrl.replace("sqlite","demo"),body)).status,403);
  const run=await (await post(base,trialUrl,{...body,keyword:"zzzz-not-present"})).json() as TrialRun;
  assert.equal(run.status,"fail");
  assert.ok(run.steps.some(s=>s.status==="fail"&&s.code==="S7"));
  assert.equal(run.steps.at(-1)?.status,"not_run");
  const task2=await create(base,"reservation",["S1","payment"]);
  const unsupported=await (await post(base,trialUrl,input(task2))).json() as TrialRun;
  assert.equal(unsupported.status,"blocked");
  assert.equal(unsupported.steps[1].status,"blocked");
}));

test("不适用项不执行，跨修订保留历史，整动作草稿核对到详情",()=>fixture(async base=>{
  const task=await create(base,"shopping",["home","search","S8","list","detail"]);
  const checks=task.checks.map((s,i)=>({...s,decision:i===2?"skip":"reuse",method:"DOM",difference:"列表由整动作读取"}));
  const plan=await (await post(base,taskUrl,{operation:"plan",id:task.id,revision:1,checks})).json() as LearningTask;
  assert.equal(plan.revision,2);
  assert.equal((await post(base,trialUrl,input(task))).status,409);
  const run=await (await post(base,trialUrl,input(plan))).json() as TrialRun;
  assert.equal(run.status,"pass");
  assert.equal(run.stage,"plan");
  assert.equal(run.steps[2].status,"skipped");
  assert.equal(run.steps[2].durationMs,null);
  const updated=await (await post(base,taskUrl,{operation:"reopen",id:task.id,revision:2,checks:plan.checks})).json() as LearningTask;
  assert.equal(updated.revision,3);
  const reports=await (await fetch(base+trialUrl+"&taskId="+task.id)).json() as TrialRun[];
  assert.equal(reports.length,1);
  assert.equal(reports[0].revision,2);
}));

const executablePath=["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  chromium.executablePath()].find(existsSync);

test("草稿进入本地试运行，刷新恢复报告，编辑后阻止按旧版试跑", {skip:!executablePath},()=>fixture(async base=>{
  const browser=await chromium.launch({headless:true,executablePath});
  try {
    const p=await browser.newPage({viewport:{width:1366,height:900}});
    p.setDefaultTimeout(60000);
    const errors:string[]=[];
    p.on("pageerror",error=>errors.push(error.message));
    await p.goto(base+"/?view=studio&source=sqlite&page=draft&site=www.yodobashi.com");
    await p.locator("#sd-trial").click();
    await p.locator(".lt-create button.primary:enabled").waitFor();
    assert.equal(await p.locator("[name=source] option:checked").innerText(),"本站已保存草稿");
    await p.locator(".lt-create button.primary").click();
    await p.locator(".trial-controls button").click();
    const result=p.locator(".trial-report summary .trial-status");
    await result.waitFor();
    assert.equal(await result.innerText(),"本地通过");
    assert.equal(await p.locator("[data-trial-position]").count(),13);
    assert.match(await p.locator(".trial-report summary").innerText(),/13\s*\/\s*13/);
    assert.match(await p.locator(".trial-log").innerText(),/实际回读/);
    const id=await p.locator(".trial-report").getAttribute("data-run-id");
    await p.reload();
    await result.waitFor();
    assert.equal(await p.locator(".trial-report").getAttribute("data-run-id"),id);
    await p.locator(".trial-controls [name=keyword]").fill("missing-item-12345");
    await p.locator(".trial-controls button").click();
    await p.locator('.trial-report[open] [data-verdict="fail"]').first().waitFor();
    assert.match(await p.locator(".trial-report[open] summary").innerText(),/停止于.*S7/);
    assert.equal(await p.locator(".trial-message").getAttribute("data-verdict"),"fail");
    assert.equal(await p.locator(".trial-report").count(),2);
    await p.locator(".trial-report[open] [data-only-problems]").click();
    assert.equal(await p.locator(".trial-report[open] [data-trial-position]:visible").count(),1);
    await p.locator("article [name=decision]").first().selectOption("reuse");
    assert.equal(await p.locator(".trial-controls button").isDisabled(),true);
    await p.setViewportSize({width:390,height:844});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}));
