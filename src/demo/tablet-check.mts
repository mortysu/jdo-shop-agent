/** 平板真机实测(裸 CDP):小米浏览器 WebView 不支持 Playwright 的 browser context 管理
 *  (connectOverCDP 在 Browser.setDownloadBehavior 即报 Protocol error),
 *  故用 Node 原生 WebSocket 直发 CDP 协议(Runtime.evaluate 驱动页面 + Page.captureScreenshot 截图)。
 *  iframe 同源,统一从壳页上下文经 contentDocument/contentWindow 触达目标站。
 *  前置:serve-lan.mts 已启动;平板浏览器已打开 http://<PC-IP>:8788/index.html;
 *       adb forward tcp:9222 localabstract:browser_webview_devtools_remote_<pid>
 *  产物:demo_out/tablet_*.png + demo_out/tablet_report.json
 *  运行:node src/demo/tablet-check.mts */
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT_DIR = join(ROOT, "demo_out");
const CDP_HTTP = "http://127.0.0.1:9222";
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/* ================= 极简 CDP 客户端(仅用到的两个域:Runtime / Page) ================= */
interface CdpMessage { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown }
class Cdp {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  /** 连接指定页面的调试 WebSocket */
  connect(wsUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("WebSocket 连接失败:" + wsUrl));
      ws.onclose = () => { for (const p of this.pending.values()) p.reject(new Error("CDP 连接已关闭")); };
      ws.onmessage = (ev: MessageEvent) => {
        const msg = JSON.parse(String(ev.data)) as CdpMessage;
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`CDP ${msg.error.message}`));
          else p.resolve(msg.result);
        }
      };
    });
  }
  /** 发送一条协议命令并等待回包(15s 超时兜底:WebView 对个别命令不回包,不设超时会永久挂起) */
  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("CDP 未连接"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP 命令超时:${method}`)); }, 15000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }
  /** 在页面上下文执行表达式(returnByValue 直回可序列化数据;awaitPromise 支持异步) */
  async eval<T>(expression: string): Promise<T> {
    const r = (await this.send("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true
    })) as { result?: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } };
    if (r.exceptionDetails) {
      throw new Error(`页面执行异常:${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return (r.result?.value ?? null) as T;
  }
  /** 截图当前视口,存为 PNG(首截可能因合成器未就绪超时,2s 后重试一次) */
  async shot(name: string): Promise<string> {
    const capture = (): Promise<{ data: string }> =>
      this.send("Page.captureScreenshot", { format: "png" }) as Promise<{ data: string }>;
    try {
      let r: { data: string };
      try { r = await capture(); }
      catch { await sleep(2000); r = await capture(); }
      writeFileSync(join(OUT_DIR, name), Buffer.from(r.data, "base64"));
      return name;
    } catch (e) {
      return `截图失败:${(e as Error).message.split("\n")[0]}`;
    }
  }
  close(): void { this.ws?.close(); }
}

/** 设备级截图(adb screencap,含状态栏与浏览器 UI;adb 不在 PATH 时记失败不阻断) */
function deviceShot(name: string): string {
  try {
    const r = spawnSync("adb", ["exec-out", "screencap", "-p"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 15000 });
    if (r.status === 0 && r.stdout && r.stdout.length > 1000) {
      writeFileSync(join(OUT_DIR, name), r.stdout);
      return name;
    }
    return `设备截图失败:${r.error?.message || "adb 返回空"}`;
  } catch (e) {
    return `设备截图失败:${(e as Error).message.split("\n")[0]}`;
  }
}

/** 壳内 iframe 的 contentDocument 表达式(mall/reserve/vehicle/carplay 同源) */
const FRAME = `document.querySelector('#site-frame')`;

/** 壳结构指标:视口/显示区/可见内容溢出(与 layout-check 同口径:不可见子树跳过) */
interface ShellMetrics { vw: number; vh: number; dpr: number; view: { width: number; height: number }; offenders: string[]; url: string }
const METRICS_EXPR = `(() => {
  const offenders = [];
  document.querySelectorAll('*').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    let n = el;
    while (n) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
      n = n.parentElement;
    }
    if (r.right > window.innerWidth + 2 || r.bottom > window.innerHeight + 2 || r.left < -2 || r.top < -2) {
      offenders.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : ''));
    }
  });
  return { vw: window.innerWidth, vh: window.innerHeight, dpr: window.devicePixelRatio,
    view: window.ui.viewRect(), offenders: offenders.slice(0, 6), url: location.href };
})()`;

interface StateReport { name: string; metrics: ShellMetrics; shot: string; devShot: string; notes: string[] }

/** 帧内轮询:表达式取值直到条件满足(超时返回最后一次取值,由调用方判定) */
async function poll<T>(cdp: Cdp, expr: string, ok: (v: T) => boolean, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  let last: T = undefined as unknown as T;
  for (;;) {
    last = await cdp.eval<T>(expr);
    if (ok(last)) return last;
    if (Date.now() - start > timeoutMs) return last;
    await sleep(300);
  }
}

async function main(): Promise<void> {
  if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR);

  /* 找壳页:候选含浏览器标签(8788)与套壳 APK 的 app WebView(android_asset);
   * 多候选时用 document.visibilityState 锁定前台(后台标签页渲染被挂起,captureScreenshot 会超时) */
  const targets = (await (await fetch(`${CDP_HTTP}/json/list`)).json()) as Array<{ type: string; url: string; title: string; webSocketDebuggerUrl: string }>;
  const candidates = targets.filter((t) => t.type === "page" && (t.url.includes("8788") || t.url.includes("android_asset")));
  let target = candidates.length === 1 ? candidates[0] : undefined;
  if (!target) {
    for (const t of candidates) {
      const probe = new Cdp();
      try {
        await probe.connect(t.webSocketDebuggerUrl);
        const vis = await probe.eval<string>("document.visibilityState");
        probe.close();
        if (vis === "visible") { target = t; break; }
      } catch { /* 该候选连不上,试下一个 */ }
    }
  }
  if (!target) {
    console.error("未找到前台壳页。当前标签:", targets.map((t) => `${t.title.slice(0, 20)}=${t.url.slice(0, 50)}`).join(" | "));
    process.exit(1);
  }
  console.log("驱动目标:", target.url.slice(0, 70));
  const cdp = new Cdp();
  await cdp.connect(target.webSocketDebuggerUrl);
  /* 置前请求不阻塞(WebView 对 bringToFront 可能不回包,后台标签页 evaluate/截图照常可用) */
  void cdp.send("Page.bringToFront").catch(() => {});

  const states: StateReport[] = [];

  /* ===== A 待机态:五场景卡 + 助手面板 ===== */
  await sleep(600);
  states.push({ name: "待机(场景卡自适应重排)", metrics: await cdp.eval<ShellMetrics>(METRICS_EXPR), shot: await cdp.shot("tablet_idle.png"), devShot: deviceShot("tablet_dev_idle.png"), notes: [] });

  /* ===== B U4 购物:mall.html 搜索→详情→加购×2→购物车 ===== */
  await cdp.eval(`window.ui.launch(4, 'https://jdomart.jp/', 'mall.html')`);
  /* 等待按 location.href 判定(旧页残留同有 #kw,只认地址防抢跑) */
  await poll(cdp, `${FRAME}.contentDocument && ${FRAME}.contentDocument.location.href.indexOf('mall.html') >= 0 && ${FRAME}.contentDocument.readyState === 'complete' && !!${FRAME}.contentDocument.querySelector('#kw')`, (v: boolean) => v);
  await cdp.eval(`(() => { const d = ${FRAME}.contentDocument; d.querySelector('#kw').value = 'マグボトル'; d.querySelector('#search-form').requestSubmit(); })()`);
  const cards = await poll(cdp, `${FRAME}.contentDocument.querySelectorAll('.p-card').length`, (n: number) => n > 0);
  await cdp.shot("tablet_u4_search.png");
  deviceShot("tablet_dev_u4_search.png");
  const added = await (async () => {
    if (cards === 0) return "搜索结果为空";
    await cdp.eval(`${FRAME}.contentDocument.querySelector('.p-card').click()`);
    const ready = await poll(cdp,
      `(() => { const b = ${FRAME}.contentDocument.querySelector('#add-cart'); return !!b && b.getBoundingClientRect().height > 0; })()`,
      (v: boolean) => v);
    if (!ready) return "详情页未就绪";
    await cdp.eval(`(() => { const d = ${FRAME}.contentDocument; d.querySelector('#qty-plus').click(); d.querySelector('#add-cart').click(); })()`);
    const badge = await poll(cdp, `${FRAME}.contentDocument.querySelector('#cart-badge').textContent`, (t: string) => t === "2");
    await cdp.eval(`${FRAME}.contentDocument.querySelector('#cart-link').click()`);
    return badge === "2" ? "加购×2 → 购物车角标=2 核对通过" : `角标异常:${badge || "(空)"}`;
  })();
  states.push({ name: "U4 购物(搜索→加购×2→购物车)", metrics: await cdp.eval<ShellMetrics>(METRICS_EXPR), shot: await cdp.shot("tablet_u4_cart.png"), devShot: deviceShot("tablet_dev_u4_cart.png"), notes: [`商品卡 ${cards} 张`, added] });

  /* ===== C U2 预约:reserve.html 搜索→店铺→空位日历 ===== */
  await cdp.eval(`window.ui.launch(2, 'https://jdogohan.jp/', 'reserve.html')`);
  await poll(cdp, `${FRAME}.contentDocument && ${FRAME}.contentDocument.location.href.indexOf('reserve.html') >= 0 && ${FRAME}.contentDocument.readyState === 'complete' && !!${FRAME}.contentDocument.querySelector('#kw')`, (v: boolean) => v);
  await cdp.eval(`(() => { const d = ${FRAME}.contentDocument; d.querySelector('#kw').value = '焼肉'; d.querySelector('#search-form').requestSubmit(); })()`);
  const stores = await poll(cdp, `${FRAME}.contentDocument.querySelectorAll('.s-card').length`, (n: number) => n > 0);
  await cdp.shot("tablet_u2_list.png");
  const calNote = await (async () => {
    if (stores === 0) return "店铺列表为空";
    await cdp.eval(`(() => { const d = ${FRAME}.contentDocument; (d.querySelector('.s-card:not(.no-res)') || d.querySelector('.s-card')).click(); })()`);
    const cal = await poll(cdp, `${FRAME}.contentDocument.querySelectorAll('.d-cell').length`, (n: number) => n > 0);
    return cal > 0 ? `空位日历 ${cal} 格渲染通过` : "空位日历未渲染";
  })();
  states.push({ name: "U2 预约(搜索→店铺→空位日历)", metrics: await cdp.eval<ShellMetrics>(METRICS_EXPR), shot: await cdp.shot("tablet_u2_detail.png"), devShot: deviceShot("tablet_dev_u2_detail.png"), notes: [`店铺卡 ${stores} 张`, calNote] });

  /* ===== D U5 车辆设置:vehicle.html 白名单路由 + 行驶锁定 ===== */
  await cdp.eval(`window.ui.launch(5, 'vehicle://settings', 'vehicle.html')`);
  await poll(cdp, `${FRAME}.contentDocument && ${FRAME}.contentDocument.location.href.indexOf('vehicle.html') >= 0 && ${FRAME}.contentDocument.readyState === 'complete' && !!${FRAME}.contentWindow.jev`, (v: boolean) => v);
  const opened = await cdp.eval<{ ok: boolean; page: string }>(`${FRAME}.contentWindow.jev.openPage('vehicle_settings/comfort/seat')`);
  await cdp.shot("tablet_u5.png");
  await cdp.eval(`${FRAME}.contentWindow.jev.setDriving(true)`);
  const locked = await cdp.eval<{ driving: boolean; currentPage: string }>(`${FRAME}.contentWindow.jev.state()`);
  const lockShot = await cdp.shot("tablet_u5_drive.png");
  await cdp.eval(`${FRAME}.contentWindow.jev.setDriving(false)`);
  states.push({
    name: "U5 车辆设置(白名单路由+行驶锁定)",
    metrics: await cdp.eval<ShellMetrics>(METRICS_EXPR), shot: lockShot, devShot: deviceShot("tablet_dev_u5_drive.png"),
    notes: [`白名单路由 openPage=${opened.page}${opened.ok ? " ✓" : " ✗"}`, `行驶锁定:driving=${locked.driving}(锁定态控件禁用)`]
  });

  /* ===== E U1 通知:carplay.html 自拉局域网共享数据(脱敏回放) ===== */
  await cdp.eval(`window.ui.launch(1, 'carplay://', 'carplay.html')`);
  await poll(cdp, `${FRAME}.contentDocument && ${FRAME}.contentDocument.location.href.indexOf('carplay.html') >= 0 && ${FRAME}.contentDocument.readyState === 'complete' && !!${FRAME}.contentWindow.cp`, (v: boolean) => v);
  const wake = await cdp.eval<{ ok: boolean; messages: number; events: number }>(`${FRAME}.contentWindow.cp.wake()`);
  await poll(cdp, `${FRAME}.contentDocument.querySelectorAll('.tts.on').length`, (n: number) => n > 0);
  states.push({
    name: "U1 通知(CarPlay 自拉共享数据)",
    metrics: await cdp.eval<ShellMetrics>(METRICS_EXPR), shot: await cdp.shot("tablet_u1.png"), devShot: deviceShot("tablet_dev_u1.png"),
    notes: [`wake ok=${wake.ok},短信 ${wake.messages} 条・日程 ${wake.events} 项(脱敏回放)`]
  });

  /* ===== 报告落盘 ===== */
  writeFileSync(join(OUT_DIR, "tablet_report.json"), JSON.stringify({
    finishedAt: new Date().toISOString(), pageUrl: target.url, states
  }, null, 2));
  console.log("\n===== 平板真机实测 =====");
  for (const s of states) {
    const clean = s.metrics.offenders.length === 0;
    console.log(`\n[${s.name}] 视口=${s.metrics.vw}x${s.metrics.vh}@${s.metrics.dpr}x 显示区=${s.metrics.view.width}x${s.metrics.view.height}`);
    console.log(`  可见溢出:${clean ? "无 ✓" : s.metrics.offenders.join(", ") + " ✗"} 页面截图:${s.shot} 设备截图:${s.devShot}`);
    s.notes.forEach((n) => console.log(`  · ${n}`));
  }
  cdp.close();   /* 不关 ws,Node 事件循环不空,进程不退出 */
}

main().catch((e) => { console.error("实测异常:", (e as Error).message.split("\n")[0]); process.exit(1); });
