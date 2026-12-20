import { escapeHtml as h } from "../ui.js";
import { resolveMethod, type Entry } from "./dictionary.js";
import { date, mark, select, siteTitle, type Context, type TestRun } from "./shell.js";

/** 节点选择独立于运行证据。同一业务模板不能充当历史版本。 */
export interface Selection {
  title:string;
  group:string;
  actions:Entry[];
  action:Entry;
  steps:Entry[];
  node:Entry;
  run?:TestRun;
  item:(id:string)=>Entry;
  url:(node:Entry,tab?:string)=>string;
}

const groups:Record<string,string>={shopping:"购物",reservation:"预约",other:"其他"};

/** 将站点字典转成有序树。只有入口没有指定运行时才优先选最近有页面证据的一次运行。 */
export function selection(c:Context):Selection {
  const {entries}=c.lib;
  const item=(id:string)=>entries.find(e=>e.id===id)!;
  const actions=entries.filter(e=>e.kind==="action");
  const id=c.params.get("id")??"search";
  const action=actions.find(e=>e.id===id||e.steps.includes(id))??actions[0];
  const steps=action.steps.map(item);
  const node=steps.find(e=>e.id===id)??action;
  const observed=Object.values(c.site.pages).map(cell=>cell.observedChainId);
  const rawRun=c.params.get("run");
  // 显式 run 参数优先匹配当前站点运行；跨站证据（如链路页逐次日志）再从全量测试运行中精确查找，找不到才按旧规则处理。
  const explicit=rawRun!==null?(c.runs.find(r=>r.chainId===rawRun.trim())??c.data.testRuns?.find(r=>r.chainId===rawRun.trim())):undefined;
  const run=rawRun!==null?explicit
    :c.runs.find(r=>observed.includes(r.chainId))??c.runs[0];
  const title=c.site.categoryGroup==="reservation"?"搜索并查看服务":"搜索并查看商品";
  const url=(e:Entry,tab?:string)=>c.link("chains",{id:e.id,run:run?.chainId,tab,
    sample:c.params.get("sample")??undefined,period:c.params.get("period")??undefined});
  return {title,group:groups[c.site.categoryGroup],actions,action,steps,node,run,item,url};
}

/** 在当前位置标签中补足两位序号。字典顺序与日志中的原始序号互不换算。 */
export function numberOf(items:Entry[],node:Entry):string {
  return String(items.indexOf(node)+1).padStart(2,"0");
}

/** 左栏按分类、网站、链路、动作、步骤展现。箭头只折叠，名称切换右侧节点。 */
export function navigation(c:Context,v:Selection,overview:boolean):string {
  const category=c.site.categoryGroup;
  const sites=c.data.rows.filter(r=>r.categoryGroup===category).map(r=>[r.site,siteTitle(r)]);
  return `<aside class="cr-side"><div class="sd-tabs"><small>功能分类</small>${Object.entries(groups).map(([key,name])=>{
    const first=c.data.rows.find(s=>s.categoryGroup===key);
    return first?`<a class="${key===category?"on":""}" href="${c.link("chains",{site:key===category?c.site.site:first.site,id:v.node.id})}">${name}</a>`:"";
  }).join("")}</div>
  <small>站点</small><div class="sd-flex">${mark(c.site)}${select("site","选择站点",sites,c.site.site)}</div>
  <div class="sd-flex cr-caption"><small>当前链路</small><small class="push">本站模板</small></div>
  <a class="cr-title" href="${v.url(v.action,"overview")}">${v.title}<span>›</span></a>
  <div class="cr-tree">${v.actions.map(a=>`<details ${a===v.action?"open":""}>
    <summary><a data-node="${a.id}" ${!overview&&v.node===a?'aria-current="true"':""} href="${v.url(a)}">
      ${numberOf(v.actions,a)}　${h(a.name)}</a></summary>
    <div>${a.steps.map(id=>{
      const s=v.item(id);
      return `<a data-node="${id}" href="${v.url(s)}" ${!overview&&s===v.node?'aria-current="true"':""}>
        <span>${h(s.name)}</span><small data-tech="${h(resolveMethod(s)?.tech)}">${h(resolveMethod(s)?.tech)}</small></a>`;
    }).join("")}</div></details>`).join("")}</div>
  <footer><details><summary>版本与来源</summary>
    <p>树中显示本站字典的配置。历史库未保存链路版本及位置，运行证据按业务编号与操作匹配。</p></details>
    <a href="${v.url(v.action,"overview")}">链路总览与历史策略 ↗</a></footer></aside>`;
}

/** 绘制面包屑和标题，保留当前运行，关联配置与历史实测分别注明。 */
export function heading(c:Context,v:Selection,tab:string):string {
  const step=v.node.kind==="step";
  const runId=v.run?.chainId;
  const options=c.runs.map(r=>[String(r.chainId),`运行 #${r.chainId} · ${r.method} · ${date(r.startedAt??r.createdAt).slice(5,16)}${r.startedAt?"":" 记录"}`]);
  const tabs=step?[["methods","方法对比"],["needs","前置条件"],["params","执行参数"],["issues","关联问题"],["tests","测试记录"]]
    :[["needs","前置条件"],["methods","方法对比"],["params","执行参数"],["issues","关联问题"],["tests","测试记录"]];
  return `<div class="cr-path">${v.group}　/　${h(siteTitle(c.site))}　/　<a href="${v.url(v.action,"overview")}">${v.title}</a>　/　
    ${step?`<a href="${v.url(v.action)}">${h(v.action.name)}</a>`:"动作 "+numberOf(v.actions,v.action)}</div>
    <div class="sd-flex cr-heading"><h1>${h(v.node.name)}</h1>
    <div class="sd-flex push">${options.length?'<small>对照运行</small>'+select("run","对照运行",options,String(runId)):"<small>暂无运行</small>"}
    <a class="primary" href="${c.link("draft")}">${c.lib.draft?"编辑草稿":"新建草稿"}</a></div></div>
    <div class="sd-flex cr-labels">${step?`<b>步骤 ${numberOf(v.steps,v.node)} · ${h(v.node.business)}</b>`:""}
    <span>预期输出　<strong>${h(v.node.give.join("、"))}</strong></span>
    <small class="push">${v.node.tags.map(h).join(" · ")}</small></div>
    <div class="sd-tabs">${tabs.map(([id,label])=>`<a class="${tab===id?"on":""}" href="${v.url(v.node,id)}">${label}</a>`).join("")}</div>`;
}

/** 邻接导航只在当前层级内移动。返回动作或跳到其他节点时保留本次运行。 */
export function neighbours(v:Selection):string {
  const list=v.node===v.action?v.actions:v.steps;
  const i=list.indexOf(v.node);
  return `<div class="cr-track">${list.slice(Math.max(0,i-1),i+2).map(e=>
    `<a href="${v.url(e,"needs")}" class="${e===v.node?"chosen":""}">${numberOf(list,e)}　${h(e.name)}</a>`
  ).join("<span>→</span>")}</div>`;
}
