import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import type { LearningTask, TrialInput, TrialRun } from "../../web/api.ts";
import { operationFor, prepareTrial, type Operation } from "../domain/trial.mts";

/** 不具备操作前提时标记受阻，与业务断言失败分开。 */
class Blocked extends Error {}
/** 已取得页面回读但未达到检查条件。 */
class Mismatch extends Error {}

interface Card { id:string; name:string; field:string; index:number }

/** 显式判断界面前置状态，缺少上游操作时拒绝自动补做。 */
function requireState(ok:boolean,reason:string):void {
  if(!ok) throw new Blocked(reason);
}

/** 创建一次运行的独立交互状态，所有定位器固定指向仓库演示控件。 */
function executor(page:Page,run:TrialRun) {
  const mall=run.fixture==="mall";
  const field=page.locator("#kw");
  const submit=page.locator('#search-form button[type="submit"]');
  const cards=page.locator(mall?"#results .p-card":"#results .s-card");
  let selected:Card|undefined;
  let opened=false;

  /** 读取可见卡片并在本机匹配关键词，排除缺货和不可预约项。 */
  async function candidates():Promise<{rows:Card[]; total:number}> {
    requireState(await page.locator("#page-results.on").isVisible(),"尚未进入结果页，请先提交搜索。");
    const title=await page.locator("#results-title").innerText();
    if(!title.includes("「"+run.keyword+"」")) throw new Mismatch("搜索标题与提交的关键词不一致。");
    const entries=await cards.evaluateAll((nodes,shopping)=>{
      return nodes.map((node,index)=>{
        const name=node.querySelector(shopping?".p-name":".s-name");
        const field=shopping ? node.querySelector(".p-price")?.getAttribute("data-yen") : node.querySelector(".s-rating")?.textContent?.replace("★","").trim();
        return {index,id:node.getAttribute("data-id")??"",name:name?.firstChild?.textContent?.trim()??"",
          text:node.textContent??"",field:field??"",available:!!node.querySelector('[data-ok="1"]')};
      });
    },mall);
    const keyword=run.keyword.normalize("NFKC").toLowerCase();
    const rows=entries.filter(item=>item.available && item.text.normalize("NFKC").toLowerCase().includes(keyword));
    if(!rows.length) throw new Mismatch(`搜索已提交，页面返回 ${entries.length} 项，匹配且${mall?"有货":"可预约"}的条目为 0。`);
    return {rows,total:entries.length};
  }

  /** 仅检查当前页面；同一运行不会因重复 S1 操作而刷新或丢弃状态。 */
  async function home():Promise<string> {
    requireState(await page.locator("#page-home.on").isVisible() && await field.isEditable(),"当前不是可搜索的主页。");
    return "主页已显示，搜索框可输入。";
  }

  /** 根据固定操作集执行一个检查点，返回真实回读。整动作只组合本地允许的原子操作。 */
  async function perform(op:Operation):Promise<string> {
    switch(op) {
      case "home": case "launch": case "ready": return home();
      case "search":
        await perform("focus"); await perform("type"); await perform("readback");
        await perform("click"); return perform("verify");
      case "list": return perform("choose");
      case "detail": await perform("open"); return perform("read");
      case "locate":
        await home(); return "已定位唯一可编辑的 #kw 搜索框。";
      case "focus":
        await home(); await field.click();
        if(!await field.evaluate(node=>node===document.activeElement)) throw new Mismatch("输入焦点未落在搜索框。");
        return "焦点位于搜索框。";
      case "type":
        await home();
        requireState(await field.evaluate(node=>node===document.activeElement),"搜索框未聚焦，请核对前置步骤 S3。");
        await field.fill(run.keyword);
        return `已输入 ${run.keyword.length} 个字符。`;
      case "readback":
        await home();
        if(await field.inputValue()!==run.keyword) throw new Mismatch("输入框回读与关键词不一致。");
        return "回读一致 · "+run.keyword;
      case "find":
        requireState(await submit.isVisible() && await submit.isEnabled(),"搜索按钮不可用。");
        return "已定位可用的搜索表单按钮。";
      case "click":
        await home();
        requireState(await field.inputValue()===run.keyword,"尚未输入匹配关键词，请核对 S4。");
        await submit.click();
        if(!await page.locator("#page-results.on").isVisible()) throw new Mismatch("提交后未显示列表。");
        return "已提交搜索，结果页可见。";
      case "verify": case "extract": case "choose": {
        const {rows,total}=await candidates();
        const summary=`页面返回 ${total} 项，关键词匹配且可用 ${rows.length} 项。`;
        if(op!=="choose") return summary;
        selected=rows[run.rank-1];
        if(!selected) throw new Mismatch(summary+`没有第 ${run.rank} 项。`);
        if(!selected.id || !selected.name || !selected.field) throw new Mismatch("条目编号、名称或详情对照字段缺失。");
        return summary+`选中 ${selected.id} · ${selected.name}。`;
      }
      case "open": {
        if(!selected) throw new Blocked("尚未选定条目，请先执行 S8。");
        const row=cards.nth(selected.index);
        requireState(await row.isVisible() && await row.getAttribute("data-id")===selected.id,"列表条目已经变化，停止操作。");
        await row.click();
        opened=await page.locator("#page-detail.on").isVisible();
        if(!opened) throw new Mismatch("点击后未进入详情页。");
        return "已打开条目 "+selected.id;
      }
      case "read": {
        if(!selected || !opened) throw new Blocked("尚未进入所选条目的详情页。");
        const name=(await page.locator("#d-name").innerText()).trim();
        const value=mall ? await page.locator("#d-price").getAttribute("data-yen") : (await page.locator("#d-rating").innerText()).replace("★","").trim();
        if(name!==selected.name || value!==selected.field) throw new Mismatch("详情页名称或对照字段与列表不一致。");
        return `${selected.id} · ${name} · ${mall?"价格":"评分"} ${value}${mall?" 日元":""}，与列表一致。`;
      }
      default: throw new Blocked("不支持该步骤，未尝试执行脚本或其他操作。");
    }
  }
  return perform;
}

/** 在断网的新浏览器上下文依次执行固定页面，遇到首个失败或受阻即停止；返回独立报告。 */
export async function executeTrial(root:string,task:LearningTask,input:TrialInput):Promise<TrialRun> {
  const run=prepareTrial(task,input);
  const start=Date.now();
  let browser:Browser|undefined;
  let expired=false;
  let step=run.steps.find(s=>s.status!=="skipped")!;
  let stepStart=start;
  const timer=setTimeout(()=>{expired=true;void browser?.close().catch(()=>undefined);},45000);
  try {
    const executablePath=["C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Microsoft/Edge/Application/msedge.exe",
      chromium.executablePath()].find(existsSync);
    if(!executablePath) throw new Blocked("未找到 Chrome、Edge 或 Playwright Chromium。");
    const html=readFileSync(join(root,"demo",run.fixture==="mall"?"mall.html":"reserve.html"),"utf8");
    browser=await chromium.launch({headless:true,executablePath,timeout:15000});
    const page=await browser.newPage({offline:true,serviceWorkers:"block",viewport:{width:1440,height:900}});
    page.setDefaultTimeout(4000);
    await page.route("**/*",route=>route.abort());
    await page.setContent(html,{waitUntil:"domcontentloaded",timeout:6000});
    const perform=executor(page,run);
    for(const row of run.steps) {
      if(row.status==="skipped") continue;
      step=row;
      stepStart=Date.now();
      if(expired) throw new Blocked("已到达本地运行时限。");
      row.observed=await perform(operationFor(task.reference.items[row.position-1]));
      row.status="pass";
      row.durationMs=Date.now()-stepStart;
    }
    run.status="pass";
  } catch(error) {
    step.status=error instanceof Mismatch?"fail":"blocked";
    run.status=step.status;
    step.durationMs=Date.now()-stepStart;
    step.observed=expired?"运行超过 45 秒，已停止。":error instanceof Blocked||error instanceof Mismatch?
      error.message:"本机浏览器或演示页不可用，请检查服务端日志。";
    if(!expired && !(error instanceof Blocked || error instanceof Mismatch)) console.error("[learn] 本地试运行异常",error);
  } finally {
    clearTimeout(timer);
    await browser?.close().catch(()=>undefined);
    run.durationMs=Date.now()-start;
  }
  return run;
}
