import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { once } from "node:events";
import { Server } from "node:http";

type Fields = Record<string, unknown>;
const application = new URL("./server.mts", import.meta.url);
const source = readFileSync(application, "utf8");
const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");

/** 检查用户点击编号时直接使用选择项，以及区间重播路径。无参数，无返回值。 */
test("选片不依赖二次确认，嵌入播放器带有起止参数", () => {
  assert.doesNotMatch(page, /request\(['"]select['"]/);
  assert.match(page, /onclick=\(\)=>choose\(video\)/);
  assert.match(page, /&start='\+startSeconds\+'&end='\+endSeconds/);
  assert.match(page, /onclick=\(\)=>replay\(clip\)/);
});

/** 在当前测试进程隔离密钥和端口，用模拟的模型响应验证三种协议。参数为测试上下文，返回完成的 Promise。 */
test("保留追问上下文，返回完整区间，拒绝无效时间", async (t) => {
  // 仅给测试进程加载的模块注入虚拟配置，不读取用户的加密文件，也不启动实际的 HTTP 服务。
  const start = source.indexOf("let saved =");
  const stop = source.indexOf(";",start);
  const listen = 'server.listen(port, "127.0.0.1", showPage);';
  const seam = "let readCaptions = captionsViaTool;";
  assert.ok(start > 0 && stop > start && source.includes(listen));
  assert.ok(source.includes(seam));
  const code = (source.slice(0,start) + 'let saved = false' + source.slice(stop))
    .replace(listen, 'export {server};')
    // 替换字幕入口为可注入的桩，避免测试真实联网抓取 YouTube。
    .replace(seam, 'let readCaptions = async () => String((globalThis as { __stubSubs?: string }).__stubSubs ?? "");');
  const hooks = registerHooks({
    /** 仅覆盖本次加载的服务模块；其余依赖交回 Node 加载。 */
    load(url, context, next) {
      if (url === application.href) return {source:code,format:"module-typescript",shortCircuit:true};
      return next(url,context);
    }
  });
  const {server}: {server:Server} = await import(application.href);
  hooks.deregister();
  // 临时随机端口只接受回环请求，生产服务仍在自己的端口上运行。
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  /** 测试结束时释放随机端口，无参数，无返回值。 */
  t.after(()=>{server.close()});
  const address=server.address();
  assert.ok(address && typeof address !== "string");
  const origin="http://127.0.0.1:43127";
  const local="http://127.0.0.1:"+address.port;
  const {request}=await import("node:http");
  let nonce="";
  /** 将路径和可选参数发送给隔离服务，返回状态码及原始正文。 */
  async function call(path:string,data?:Fields):Promise<{status:number;raw:string}> {
    /** 为一次 HTTP 请求收集正文，完成时返回结果，网络失败时拒绝。 */
    return new Promise((resolve,reject)=>{
      const req=request(local+path,{method:data?"POST":"GET",headers:{
        Host:"127.0.0.1:43127",Origin:origin,"x-local-token":nonce,"content-type":"application/json"
      }});
      req.on("error",reject);
      /** 收集本地响应流，参数是 HTTP 响应对象，无返回值。 */
      req.on("response",res=>{
        let raw="";
        res.setEncoding("utf8");
        /** 接收一段响应文本并追加到结果。 */
        res.on("data",(chunk:string)=>{raw+=chunk});
        /** 正文结束后交给调用方检查。 */
        res.on("end",()=>resolve({status:res.statusCode??0,raw}));
      });
      req.end(data?JSON.stringify(data):undefined);
    });
  }
  nonce=(await call("/")).raw.match(/nonce="(\w+)"/)?.[1]??"";
  assert.ok(nonce);
  let last="";
  let responseText="OK";
  let videoText="OK";
  let captionText="OK";
  let dropConnect=0;
  /** 拦截所有模型请求，按请求体返回对应协议的测试数据，不调用外部服务。 */
  const fetcher=t.mock.method(globalThis,"fetch",async (url:string,options:RequestInit)=>{
    if(dropConnect>0){
      dropConnect--;
      throw new TypeError("fetch failed",{cause:new Error("Client network socket disconnected before secure TLS connection was established")});
    }
    last=String(options.body);
    const answer=last.includes("fileData")||last.includes('"type":"video"')?videoText:last.includes("字幕全文")?captionText:responseText;
    if(url.endsWith("/chat/completions"))return Response.json({choices:[{message:{content:answer}}]});
    if(url.endsWith("/interactions"))return Response.json({id:"fixture",steps:[
      {type:"google_search_result",result:[]},{type:"model_output",content:[{type:"text",text:answer}]}
    ]});
    return Response.json({candidates:[{content:{parts:[{text:answer}]},groundingMetadata:{webSearchQueries:["test"]}}]});
  });
  const history=[{role:"user",text:"SkyDrive 新消息"},{role:"assistant",text:"东京演示飞行"}];
  for(const protocol of ["native","interactions","hybrid"]){
    const cfg={baseUrl:"https://relay.invalid/v1",model:"gemini-test",protocol};
    assert.equal((await call("/key",{...cfg,key:"isolated-fake-key"})).status,200);
    responseText="第二段是试飞。";
    if(protocol==="native"){
      // 本机网络抖动：连接未建立就失败不会发出请求，应自动重试且不重复计费。
      dropConnect=2;
      const attempts=fetcher.mock.calls.length;
      assert.equal((await call("/search",{...cfg,query:"测试重试",history})).status,200);
      assert.equal(fetcher.mock.calls.length,attempts+3);
      // 画面找不到时用字幕兜底：改发带时间戳的字幕文本，并采用其中的区间。
      (globalThis as {__stubSubs?: string}).__stubSubs="[0-4] Today we test SkyDrive.\n[5-10] It flies automatically.";
      videoText=JSON.stringify({found:false,summary:"画面无法核实"});
      captionText=JSON.stringify({found:true,startSeconds:5,endSeconds:10,summary:"字幕提到自动飞行"});
      const subtitles=await call("/locate",{...cfg,videoId:"M7lc1UVf-VE",query:"试飞在哪一段",history:[]});
      assert.equal(subtitles.status,200,subtitles.raw);
      const located=JSON.parse(subtitles.raw);
      assert.deepEqual(located.match,{startSeconds:5,endSeconds:10,summary:"字幕提到自动飞行"});
      assert.match(located.summary,/字幕定位/);
      assert.ok(last.includes("Today we test SkyDrive"));
      (globalThis as {__stubSubs?: string}).__stubSubs="";
    }
    for(const path of ["/search","/chat"]){
      assert.equal((await call(path,{...cfg,query:"只看官方的",history})).status,200);
      assert.ok(last.includes("SkyDrive 新消息") && last.includes("东京演示飞行"));
    }
    const selected={...cfg,videoId:"M7lc1UVf-VE",query:"起飞在哪一段",history};
    const clip={startSeconds:42,endSeconds:67,summary:"演示"};
    videoText=JSON.stringify({found:true,...clip});
    const result=await call("/locate",selected);
    assert.equal(result.status,200,result.raw);
    assert.deepEqual(JSON.parse(result.raw).match,clip);
    assert.ok(last.includes("SkyDrive 新消息") && last.includes(selected.videoId));
    videoText=JSON.stringify({found:true,...clip,endSeconds:41});
    assert.equal((await call("/locate",selected)).status,400);
    videoText=JSON.stringify({found:false,summary:"无法核实"});
    assert.equal(JSON.parse((await call("/locate",selected)).raw).match,null);
  }
});
