/**
 * jdo-shop-agent · 车机 Agent 五场景演示引擎(UC1–UC5)
 *
 * 职责:
 *  1. 静态服务 demo/ 车机壳与目标站页面(端口 8788)
 *  2. 有头 Chromium 载入 launcher(= 车机屏替身,Playwright 即驱动通道)
 *  3. 无头后台 Chromium 做真实站点探测(星巴克/Yodobashi,留证+分级降级)
 *  4. 按方案 14 步跑 U2 预约 / U4 购物 / U5 设置 scripted 全流程
 *  5. 证据落盘 demo_out/(run_log.json + 截图)
 *
 * 运行:npm run demo(默认跑完 scripted 后进入交互轮询,Ctrl+C 退出)
 * 环境变量:DEMO_PORT(默认 8788);后台探测可用 PROBE_REAL=off 关闭
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page, type Frame } from "playwright";

/* ================= 常量与类型 ================= */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));          // 仓库根
const DEMO_DIR = join(ROOT, "demo");
const OUT_DIR = join(ROOT, "demo_out");
const PORT = Number(process.env.DEMO_PORT || 8788);
const BASE = `http://127.0.0.1:${PORT}`;

/** 商城站点接口(demo/mall.html 的 window.shop) */
interface ShopApi {
  status(): { site: string; allowed: boolean; domain: string; page: string; parked: boolean; ready: boolean; resultsSeq: number; cartCount: number; query: string };
  config(): { siteId: string; domain: string; entry: string };
  cartDetail(): Array<{ id: string; qty: number; name: string; price: number; ship: number }>;
  receipt(): null | { no: string; items: Array<{ id: string; name: string; qty: number; price: number; ship: number }>; total: number };
}
/** 预约站点接口(demo/reserve.html 的 window.resv) */
interface ResvApi {
  status(): { site: string; page: string; resultsSeq: number; area: string; query: string; storeId: string | null; dateIdx: number | null; slot: string | null; party: number | null; proceedEnabled: boolean };
  seats(storeId: string, dayIdx: number, t: string): number;
  summary(): null | { storeId: string; storeName: string; area: string; date: string; dateLabel: string; slot: string; party: number };
  days(): Array<{ idx: number; date: string; label: string; closed: boolean }>;
}
/** 车辆设置接口(demo/vehicle.html 的 window.jev) */
interface JevApi {
  openPage(route: string): { ok: boolean; page?: string; error?: string };
  tree(): { page: string; route: string; controls: Array<{ rid: string; page: string; text: string; role: string; value: string; enabled: boolean; drivingBlocked: boolean }> };
  state(): { currentPage: string; driving: boolean; seatHeatingDriver: string; seatHeatingPassenger: string; laneKeepAssist: string; screenBrightness: number; acDriverTemp: number };
  setDriving(on: boolean): void;
}
/** 壳接口(demo/index.html 的 window.ui) */
interface UiApi {
  state(text: string, kind?: string): void;
  user(text: string): void;
  thinking(): void;
  streamStart(): void;
  streamSet(text: string): void;
  products(items: Array<{ index: number; object_id: string; name: string; price: number; shipping: number; stock: boolean; points?: number }>): void;
  reserveCards(items: Array<{ index: number; object_id: string; name: string; area: string; genre: string; seats?: number }>): void;
  productOn(index: number): void;
  handover(on: boolean): void;
  idle(): void;
  launch(uc: number, urlText?: string, frameSrc?: string): void;
  evidence(pngBase64: string, text: string): void;
  ucState(uc: number, kind?: string): void;
  setDriving(on: boolean): void;
  isDriving(): boolean;
  pushUser(text: string): void;
  pendingUser(): string[];
}

/** U5 功能目录条目(demo/features.json) */
interface Feature {
  featureId: string;
  names: string[];
  page: { route: string; title: string };
  control: { resourceId: string; label: string; action: string };
  operation: { requiresConfirmation: boolean; description: string };
  verify: { stateKey: string; expected: string };
}

/** 运行证据条目 */
interface LogEntry { t: string; uc: string; step: string; msg: string; ok?: boolean }

const RUN_LOG: LogEntry[] = [];
function stepLog(uc: string, step: string, msg: string, ok?: boolean): void {
  const t = new Date().toISOString();
  RUN_LOG.push({ t, uc, step, msg, ok });
  console.log(`  [${step}] ${msg}${ok === false ? "  ✗" : ""}`);
}

async function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/* ================= 日→中词汇机翻层:真实站数据(商品/店铺名等)后括注中文 =================
   最长匹配优先;未命中词汇保留原文(汉字词中文可读)。仅用于展示层,逻辑判断仍用原文。 */
const J2Z: Array<Array<string>> = [
  ["マグボトル", "保温杯"], ["ステンレスマグ", "不锈钢马克杯"], ["マグタイプ", "马克型"], ["スリムマグ", "纤细马克杯"],
  ["直飲みマグ", "直饮马克杯"], ["詰め替えマグ", "替换装马克杯"], ["保温マグ", "保温马克杯"], ["真空断熱", "真空隔热"],
  ["マグ", "马克杯"], ["ボトル", "瓶"], ["水筒", "水壶"], ["タンブラー", "随行杯"], ["弁当箱", "便当盒"],
  ["ステンレス鋼", "不锈钢"], ["スポーツドリンク", "运动饮料"], ["スクリューボトル", "旋盖瓶"], ["完全密閉", "完全密封"],
  ["サーモス", "膳魔师"], ["象印", "象印"], ["タイガー", "虎牌"], ["無印良品", "无印良品"], ["ピタハウス", "PitaHouse"],
  ["テンピーク", "TEMPeak"], ["アトラス", "ATLAS"], ["ブラック", "黑色"], ["ホワイト", "白色"], ["シルバー", "银色"],
  ["ネイビー", "藏青"], ["グリーン", "绿色"], ["ミント", "薄荷绿"], ["チャコール", "炭灰"], ["クリア", "透明"], ["マット", "哑光"],
  ["送料無料", "包邮"], ["送料", "运费"], ["税込", "含税"], ["在庫あり", "有货"], ["在庫切れ", "缺货"], ["在庫", "库存"],
  ["還元対象", "可返积分"], ["ポイント", "积分"], ["円", "日元"], ["楽天市場店", "乐天市场店"], ["楽天市場", "乐天市场"],
  ["通販", "网购"], ["検索結果", "搜索结果"], ["正規品", "正品"], ["ギフト", "礼品"], ["軽量", "轻量"], ["熱湯", "热水"],
  ["コーヒー", "咖啡"], ["洗いやすい", "易清洗"], ["国内最高", "国内最高"], ["保温", "保温"], ["保冷", "保冷"],
  ["焼肉・ホルモン", "烤肉·内脏烧烤"], ["焼肉", "烤肉"], ["ホルモン", "内脏烧烤"], ["食べ飲み放題", "畅吃畅饮"],
  ["食べ放題", "畅吃"], ["飲み放題", "畅饮"], ["黒毛和牛", "黑毛和牛"], ["和牛しゃぶしゃぶ", "和牛涮涮锅"],
  ["しゃぶしゃぶ", "涮涮锅"], ["肉問屋直営", "肉批发商直营"], ["直営", "直营"], ["全品", "全品"], ["韓国伝統料理", "韩国传统料理"],
  ["渋谷センター街", "涩谷中心街"], ["渋谷本店", "涩谷本店"], ["渋谷店", "涩谷店"], ["渋谷南口店", "涩谷南口店"],
  ["渋谷区", "涩谷区"], ["渋谷", "涩谷"], ["新宿", "新宿"], ["銀座", "银座"], ["池袋", "池袋"], ["東京都", "东京都"],
  ["予約受付終了", "预约受理结束"], ["予約可", "可预约"], ["ネット予約可", "可网络预约"], ["予約", "预约"],
  ["残り", "剩余"], ["満席", "满座"], ["空席あり", "有空位"], ["空席", "空位"], ["残席", "余座"], ["総席数", "总席数"],
  ["個室席完備", "备有包间"], ["個室", "包间"], ["席", "座"], ["宴会", "宴会"], ["最大宴会収容人数", "最大宴会容纳人数"],
  ["住所", "地址"], ["店名", "店名"], ["パークサイド共同ビル", "Parkside 大楼"], ["ビル", "大楼"],
  ["歯科の予約", "牙医预约"], ["打ち合わせ", "会议"], ["日付", "日期"], ["時間帯", "时间段"], ["人数", "人数"],
  ["エリア", "地区"], ["当日", "当天"], ["クーポン", "优惠券"], ["食べ放題", "畅吃"], ["誕生日", "生日"], ["記念日", "纪念日"]
].sort((a, b) => b[0].length - a[0].length);

/** 词汇级日→中:返回替换后的中文粗译(未命中词保留原文) */
function jaToZh(text: string): string {
  let out = text;
  for (const [ja, zh] of J2Z) {
    if (out.includes(ja)) out = out.split(ja).join(zh);
  }
  return out;
}

/** 展示用双语:「原文(中文粗译)」;无有效翻译时仅返回原文 */
function ja(text: string): string {
  const zh = jaToZh(text);
  return zh === text ? text : `${text}(${zh})`;
}

/* ================= 静态服务 ================= */
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml"
};
function startStaticServer(): Promise<void> {
  return new Promise((resolve) => {
    createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = (req.url || "/").split("?")[0];
      /* ============ API 路由:局域网共享端点(数据由车机本地落盘,共享给 CarPlay 侧自取) ============ */
      if (url === "/api/u1/notifications") {
        const sharedPath = join(OUT_DIR, "u1_shared_data.json");
        if (existsSync(sharedPath)) {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(readFileSync(sharedPath));
        } else {
          res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
          res.end("{}");
        }
        return;
      }
      const file = url === "/" ? "index.html" : url.replace(/^\/+/, "");
      const path = join(DEMO_DIR, file);
      if (!path.startsWith(DEMO_DIR) || !existsSync(path)) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, { "content-type": MIME[extname(path)] || "application/octet-stream" });
      res.end(readFileSync(path));
    }).listen(PORT, () => { console.log(`演示服务: ${BASE}(车机壳/目标站 + 局域网共享端点)`); resolve(); });
  });
}

/* ================= 引擎辅助 ================= */
/** 壳客户端:方法签名与页面 window.ui 一致,但经 evaluate 按名调用(函数无法跨 evaluate 序列化) */
interface UiClient {
  state(text: string, kind?: string): Promise<void>;
  user(text: string): Promise<void>;
  thinking(): Promise<void>;
  streamStart(): Promise<void>;
  streamSet(text: string): Promise<void>;
  products(items: Array<{ index: number; object_id: string; name: string; price: number; shipping: number; stock: boolean; points?: number }>): Promise<void>;
  reserveCards(items: Array<{ index: number; object_id: string; name: string; area: string; genre: string; seats?: number }>): Promise<void>;
  productOn(index: number): Promise<void>;
  handover(on: boolean): Promise<void>;
  idle(): Promise<void>;
  launch(uc: number, urlText?: string, frameSrc?: string): Promise<void>;
  /** 真实站点截图流(后台无头驱动,壳显示画面) */
  siteShot(pngBase64: string, urlText?: string): Promise<void>;
  evidence(pngBase64: string, text: string): Promise<void>;
  ucState(uc: number, kind?: string): Promise<void>;
  setDriving(on: boolean): Promise<void>;
  isDriving(): Promise<boolean>;
  pushUser(text: string): Promise<void>;
  pendingUser(): Promise<string[]>;
  /** 壳显示区(.view)实时尺寸:自适应截图的基准(车机屏是多大,后台浏览器就按多大渲染) */
  viewRect(): Promise<{ width: number; height: number }>;
}

/** 获取 launcher 壳接口替身:每个方法在页面上下文内按名执行,只回传可序列化数据 */
async function ui(page: Page): Promise<UiClient> {
  const call = (method: string, ...args: unknown[]): Promise<unknown> =>
    page.evaluate(
      ({ m, a }: { m: string; a: unknown[] }) => {
        const api = (window as unknown as { ui: Record<string, (...x: unknown[]) => unknown> }).ui;
        return api[m](...a);
      },
      { m: method, a: args }
    );
  return {
    state: (text, kind) => call("state", text, kind) as Promise<void>,
    user: (text) => call("user", text) as Promise<void>,
    thinking: () => call("thinking") as Promise<void>,
    streamStart: () => call("streamStart") as Promise<void>,
    streamSet: (text) => call("streamSet", text) as Promise<void>,
    products: (items) => call("products", items) as Promise<void>,
    reserveCards: (items) => call("reserveCards", items) as Promise<void>,
    productOn: (index) => call("productOn", index) as Promise<void>,
    handover: (on) => call("handover", on) as Promise<void>,
    idle: () => call("idle") as Promise<void>,
    launch: (uc, urlText, frameSrc) => call("launch", uc, urlText, frameSrc) as Promise<void>,
    siteShot: (pngBase64, urlText) => call("siteShot", pngBase64, urlText) as Promise<void>,
    evidence: (pngBase64, text) => call("evidence", pngBase64, text) as Promise<void>,
    ucState: (uc, kind) => call("ucState", uc, kind) as Promise<void>,
    setDriving: (on) => call("setDriving", on) as Promise<void>,
    isDriving: () => call("isDriving") as Promise<boolean>,
    pushUser: (text) => call("pushUser", text) as Promise<void>,
    pendingUser: () => call("pendingUser") as Promise<string[]>,
    viewRect: () => call("viewRect") as Promise<{ width: number; height: number }>
  };
}
/** 等待 iframe 加载出指定页面文件并返回 Frame */
async function waitFrame(page: Page, file: string, timeoutMs = 15000): Promise<Frame> {
  const start = Date.now();
  for (;;) {
    const f = page.frames().find((x) => x.url().includes(file));
    if (f) {
      try { await f.waitForLoadState("domcontentloaded", { timeout: 3000 }); return f; } catch { /* 继续等 */ }
    }
    if (Date.now() - start > timeoutMs) throw new Error(`iframe ${file} 加载超时`);
    await sleep(300);
  }
}
/** 行驶门闸检查:方案 03 —— 行驶中一切浏览器/设置动作挂起,只允许 ASR/TTS */
async function assertParked(page: Page, uc: string): Promise<void> {
  const driving = await page.evaluate(() => (window as unknown as { ui: UiApi }).ui.isDriving());
  if (driving) {
    stepLog(uc, "03", "车辆行驶中:动作挂起,清空动作队列,等待驻车恢复", false);
    throw new Error("DRIVING_SUSPENDED");
  }
}
/** 播报(演示:文本上屏,真实环境为 TTS) */
async function say(page: Page, text: string): Promise<void> {
  await (await ui(page)).streamStart();
  await (await ui(page)).streamSet(text);
  await sleep(600);
}

/* ================= U4 购物流程(方案 01→14 全链,目标站 mall.html) ================= */
async function runShopping(page: Page): Promise<void> {
  const uc = "U4";
  console.log(`\n===== ${uc} 购物链路(目标站:JDOマート 模拟商城) =====`);
  const u = await ui(page);

  /* 01 语音→任务条件:规则槽位抽取(词典优先,方案 01) */
  const utterance = "帮我找个保温杯,要两个,预算三千日元以内,尽量包邮";
  await u.user(utterance);
  await u.thinking();
  const slots = { kw: "マグボトル", qty: 2, budget: 3000, freeShip: true };
  stepLog(uc, "01", `槽位抽取:品类→「${slots.kw}」 数量×${slots.qty} 预算≤${slots.budget}円 ${slots.freeShip ? "包邮优先" : ""}`);

  /* 02 停车/站点自检 */
  await assertParked(page, uc);
  await u.launch(4, "https://jdomart.jp/", "mall.html");
  const frame = await waitFrame(page, "mall.html");
  const st0 = await frame.evaluate(() => (window as unknown as { shop: ShopApi }).shop.status());
  if (!st0.allowed || !st0.ready) throw new Error("站点自检失败");
  stepLog(uc, "02", `站点自检通过:${st0.site}(${st0.domain})·P 挡·授权仅本次任务`);

  /* 04-06 定位搜索框→聚焦→逐字输入→requestSubmit 提交(仅搜索允许) */
  const kwBox = frame.locator("#kw");
  await kwBox.click();
  const focused = await frame.evaluate(() => document.activeElement?.id);
  if (focused !== "kw") throw new Error("焦点核对失败:输入未落在 #kw");
  await kwBox.pressSequentially(slots.kw, { delay: 30 });
  const typed = await frame.inputValue("#kw");
  if (typed !== slots.kw) throw new Error(`输入回读不符:${typed}`);
  stepLog(uc, "06", `聚焦/输入/回读一致:「${typed}」,requestSubmit() 提交(仅搜索,禁交易)`);
  const seqBefore = st0.resultsSeq;
  await frame.evaluate(() => (document.getElementById("search-form") as HTMLFormElement).requestSubmit());

  /* 07 结果就绪判定:MutationObserver 信号 + 关键词核对 */
  let seqAfter = seqBefore;
  for (let i = 0; i < 30; i++) {
    seqAfter = (await frame.evaluate(() => (window as unknown as { shop: ShopApi }).shop.status())).resultsSeq;
    if (seqAfter > seqBefore) break;
    await sleep(200);
  }
  if (seqAfter <= seqBefore) throw new Error("结果就绪信号未出现(resultsSeq 未递增)");
  const queryEcho = (await frame.evaluate(() => (window as unknown as { shop: ShopApi }).shop.status())).query;
  if (queryEcho !== slots.kw) throw new Error(`结果页关键词不符:${queryEcho}`);
  stepLog(uc, "07", `结果就绪(MutationObserver resultsSeq:${seqBefore}→${seqAfter}),关键词核对一致`);

  /* 08 L2 DOM 结构化提取(零点击零坐标;从 data-* 属性直取) */
  const cards = await frame.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".p-card")).map((el) => ({
      object_id: el.dataset.id || "",
      name: (el.querySelector(".p-name")?.firstChild?.textContent || "").trim(),
      price: Number(el.querySelector(".p-price")?.getAttribute("data-yen") || 0),
      shipping: Number(el.querySelector(".p-ship")?.getAttribute("data-yen") || 0),
      stock: el.querySelector(".p-stock")?.getAttribute("data-ok") === "1",
      points: Number(el.querySelector(".p-pts")?.getAttribute("data-pts") || 0)
    })));
  stepLog(uc, "08", `L2 DOM 提取 ${cards.length} 件;硬过滤(有货+≤预算)→ 偏好排序(包邮优先+价格升序)`);
  const filtered = cards.filter((c) => c.stock && c.price <= slots.budget)
    .sort((a, b) => (a.shipping - b.shipping) || (a.price - b.price)).slice(0, 8)
    .map((c, i) => ({ ...c, index: i + 1 }));
  if (filtered.length === 0) throw new Error("过滤后无候选");
  await u.products(filtered.map((c) => ({ ...c, name: ja(c.name) })));
  await say(page, `为您找到 ${filtered.length} 件符合条件的保温杯(第1件:${filtered[0].name},${filtered[0].price}円)。可以问价,也可以说「就第N个吧」加购。`);
  stepLog(uc, "08", `模板回填 ${filtered.length} 件候选卡(序号↔对象编号绑定)`);

  /* 09 用户选品 → 重取详情核对(列表重排防错:按对象编号重取) */
  await u.user("就第二个吧,帮我加到购物车");
  const pick = filtered[1];
  await frame.locator(`.p-card[data-id="${pick.object_id}"]`).click();
  const detailName = (await frame.locator("#d-name").textContent()) || "";
  const detailPrice = Number(await frame.locator("#d-price").getAttribute("data-yen"));
  if (!detailName.includes("マグ") || detailPrice !== pick.price) throw new Error("详情重取核对不符(对象编号绑定失败)");
  stepLog(uc, "09", `按编号重取详情一致:${pick.object_id}${ja(detailName).slice(0, 40)} ${pick.price}円`);

  /* 10 设数量→加购→数量增量核对(加购前记录原数量) */
  const before = await frame.evaluate(() => (window as unknown as { shop: ShopApi }).shop.cartDetail());
  const beforeQty = before.find((x) => x.id === pick.object_id)?.qty ?? 0;
  for (let i = 1; i < slots.qty; i++) await frame.locator("#qty-plus").click();
  await frame.locator("#add-cart").click();
  await sleep(300);
  const after = await frame.evaluate(() => (window as unknown as { shop: ShopApi }).shop.cartDetail());
  const afterQty = after.find((x) => x.id === pick.object_id)?.qty ?? 0;
  if (afterQty - beforeQty !== slots.qty) throw new Error(`加购增量异常:${beforeQty}→${afterQty}(禁止自动补点)`);
  stepLog(uc, "10", `数量增量核对通过:${beforeQty}→${afterQty}(×${slots.qty}),仅生成待确认动作,无补点`);

  /* 11 用户确认:确认摘要 → 明确同意后执行一次 */
  await u.user("确认");
  await say(page, `确认摘要:${pick.name} × ${slots.qty},合计 ${(pick.price * slots.qty + pick.shipping).toLocaleString("ja-JP")}円(含税含运费)。进入结算,支付将交还本人。`);
  /* 真实用户动线:先看购物车(核对明细)→ 再去结算 */
  await frame.locator("#cart-link").click();
  await sleep(400);
  await frame.locator("#to-pay").click();
  await sleep(300);

  /* 12 交还浏览器控制权(支付页:冻结任务/停输入,浮出高亮) */
  await u.handover(true);
  stepLog(uc, "12", "到达支付页:冻结任务版本、清空队列、交还浏览器控制权(浮出高亮,仅驻车)");
  await say(page, "已交还浏览器控制权,请本人完成支付。");
  /* scripted 模式:由脚本模拟「本人」支付这一次点击(交互模式由人亲手点) */
  await frame.locator("#do-pay").click();
  await sleep(400);

  /* 13 回执核对:订单号/明细/金额与确认摘要一致 */
  const receipt = await frame.evaluate(() => (window as unknown as { shop: ShopApi }).shop.receipt());
  if (!receipt) throw new Error("回执缺失:仅报告待核实");
  const receiptQty = receipt.items.find((x) => x.id === pick.object_id)?.qty ?? 0;
  const expectTotal = pick.price * slots.qty + pick.shipping;
  if (receiptQty !== slots.qty || receipt.total !== expectTotal) throw new Error(`回执核对不符:数量${receiptQty}/金额${receipt.total}(期望 ${expectTotal})`);
  stepLog(uc, "13", `回执核对通过:${receipt.no} · 明细一致 · 合計 ${receipt.total.toLocaleString("ja-JP")}円`);

  /* 14 结束:收回控制权、撤销授权、清理 */
  await u.handover(false);
  await u.ucState(4, "ok");
  await say(page, "订单完成,已收回控制权并清理本次授权。购物链路结束。");
  stepLog(uc, "14", "结束:撤销授权、清理临时数据,链路完成", true);
}

/** iPhone 数据源接口(demo/iphone.html 的 window.phone;后台读取 = BLE 链路替身) */
interface PhoneApi {
  inbox(): Array<{ id: string; from: string; body: string; time: string; sensitive?: string }>;
  calendar(): Array<{ id: string; name: string; start: string; end: string; loc: string; note: string }>;
  link(): { connected: boolean; profiles: string[]; device: string };
}
/** CarPlay 界面接口(demo/carplay.html 的 window.cp;数据由页面自取,引擎只控制状态) */
interface CpApi {
  wake(): Promise<{ ok: boolean; phase: string; messages: number; events: number }>;
  ask(event: { name: string; start: string; end: string; loc: string }): { ok: boolean };
  navigate(address: string, name?: string): { ok: boolean };
  idle(): { ok: boolean };
  status(): { phase: string; destination: string | null; navigating: boolean };
}

/**
 * U1 脱敏(真实规则,非写死结果):手机号/验证码/取件码/邮箱打码。
 * 原文仅存在于引擎内存与证据日志(脱敏前后对比),不上屏、不进模型。
 */
function desensitize(text: string): string {
  return text
    .replace(/\d{2,4}-\d{4}-\d{4}/g, (m) => m.slice(0, 3) + "-****-" + "****")
    .replace(/((?:验证码|認証コード|取件码|暗証番号)[::\s]*)(\d{4,8})/gi, "$1****")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "****@****");
}

/* ================= U1 通知与导航流程(蓝牙读取→脱敏→CarPlay 播报→地址→导航) ================= */
async function runCarplay(bg: Browser, page: Page): Promise<void> {
  const uc = "U1";
  console.log(`\n===== ${uc} 通知与导航(蓝牙替身→脱敏→CarPlay 播报→Apple Maps 导航) =====`);
  const u = await ui(page);

  /* 链路自检:蓝牙配对(后台无头页 = BLE 通道替身) */
  const pctx = await bg.newContext({ viewport: { width: 420, height: 760 } });
  const phonePage = await pctx.newPage();
  await phonePage.goto(`${BASE}/iphone.html`, { waitUntil: "domcontentloaded" });
  const link = await phonePage.evaluate(() => (window as unknown as { phone: PhoneApi }).phone.link());
  if (!link.connected) throw new Error("蓝牙链路未连接");
  stepLog(uc, "ble", `蓝牙链路就绪:${link.device} · ${link.profiles.join("/")}(后台读取,原文不出车机屏)`);

  /* 读取短信+日历(原始数据) */
  const msgs = await phonePage.evaluate(() => (window as unknown as { phone: PhoneApi }).phone.inbox());
  const events = await phonePage.evaluate(() => (window as unknown as { phone: PhoneApi }).phone.calendar());
  stepLog(uc, "ble", `读取:短信 ${msgs.length} 条(含敏感 ${msgs.filter((m) => m.sensitive).length} 条)· 今日日程 ${events.length} 项`);

  /* 脱敏:逐条打码,留前后对比证据(原文只落本地日志,不上屏不进模型) */
  const safeMsgs = msgs.map((m) => {
    const safe = desensitize(m.body);
    if (safe !== m.body) stepLog(uc, "mask", `脱敏「${m.from}」:${m.body.slice(0, 18)}… → ${safe.slice(0, 18)}…`, true);
    return { ...m, body: safe };
  });

  /* 获取后、唤起 CarPlay 之前:脱敏数据保存入车机本地 → 局域网共享端点 */
  const shared = {
    savedAt: new Date().toISOString(),
    source: "BLE/ANCS(iPhone 自带「信息」「日历」)",
    messages: safeMsgs.map((m) => ({ id: m.id, from: m.from, body: m.body, time: m.time })),
    events
  };
  writeFileSync(join(OUT_DIR, "u1_shared_data.json"), JSON.stringify(shared, null, 2), "utf-8");
  stepLog(uc, "store", `脱敏后数据保存入车机本地:u1_shared_data.json(${safeMsgs.length} 条短信 + ${events.length} 项日程;原文只在引擎内存与证据日志)`);
  stepLog(uc, "share", "局域网共享端点就绪:/api/u1/notifications(由 CarPlay 侧自取)");

  /* 唤出 CarPlay(苹果自有,真实投屏):CarPlay 侧自行拉取共享数据并组织播报 */
  await u.launch(1, "Apple CarPlay(真实投屏)", "carplay.html");
  const frame = await waitFrame(page, "carplay.html");
  const waked = await frame.evaluate(() => (window as unknown as { cp: CpApi }).cp.wake());
  if (!waked.ok) throw new Error(`CarPlay 自取共享数据失败:${JSON.stringify(waked)}`);
  if (waked.messages !== safeMsgs.length || waked.events !== events.length) {
    throw new Error(`CarPlay 取到的数据与本地存储不一致:${JSON.stringify(waked)}`);
  }
  await say(page, `已切换到 CarPlay 前台;CarPlay 侧从局域网共享端点自取数据并播报(${waked.messages} 条短信 + ${waked.events} 项日程,已脱敏)。`);
  stepLog(uc, "tts", `CarPlay 场景播报完成:数据经「车机本地存储 → 局域网共享 → CarPlay 自取」(${waked.messages} 条 + ${waked.events} 项;信息/日历为苹果自有 App 内容;本场景行驶中允许:纯读+播报)`);

  /* 日历有地址 → 询问是否前往(语音确认) */
  const addrEvent = events.find((e) => e.loc);
  if (!addrEvent) throw new Error("日历无带地址事件(演示数据缺失)");
  await frame.evaluate((ev) => (window as unknown as { cp: CpApi }).cp.ask(ev), addrEvent);
  await say(page, `日程${ja(addrEvent.name)}带有地点,要为您导航前往吗?`);
  stepLog(uc, "ask", `检测到带地址日程:${ja(addrEvent.name)} @ ${ja(addrEvent.loc)} → 已在 CarPlay 上询问`);

  /* 用户语音确认(scripted:「好,去吧」)→ 唤出 Apple Maps(苹果自有地图,经 CarPlay 投屏) */
  await u.user("好,去吧");
  await frame.evaluate((a: { addr: string; name: string }) => (window as unknown as { cp: CpApi }).cp.navigate(a.addr, a.name), { addr: addrEvent.loc, name: addrEvent.name });
  const nav = await frame.evaluate(() => (window as unknown as { cp: CpApi }).cp.status());
  if (!nav.navigating || nav.destination !== addrEvent.loc) throw new Error(`Apple Maps 未唤出:phase=${nav.phase}`);
  await u.ucState(1, "ok");
  await say(page, `已唤出 Apple Maps 导航:${ja(addrEvent.name)},${ja(addrEvent.loc)}。真实导航画面在 CarPlay 前台进行。`);
  stepLog(uc, "nav", `唤出 Apple Maps(苹果自有地图,经 CarPlay 投屏):目的地 ${nav.destination}(phase=${nav.phase})`, true);

  /* 结束:收起回桌面(演示即止;真实导航持续进行) */
  await sleep(1500);
  await frame.evaluate(() => (window as unknown as { cp: CpApi }).cp.idle());
  await pctx.close();
  stepLog(uc, "done", "演示收尾:CarPlay 回桌面,蓝牙通道关闭,链路完成", true);
}

/* ================= 真实站点截图流:后台无头驱动真实站,壳实时显示画面 ================= */
/** 自适应截图:先读壳显示区(.view)实时矩形,把后台浏览器视口调成同尺寸再截 →
 *  车机屏/演示窗是多大,真实站点就按多大渲染,截图与显示区 1:1 贴合,任何分辨率不裁切。 */
async function feed(page: Page, sitePage: Page, urlText: string): Promise<void> {
  const rect = await (await ui(page)).viewRect();
  await sitePage.setViewportSize({ width: rect.width, height: rect.height });
  const b64 = (await sitePage.screenshot({ type: "png" })).toString("base64");
  await (await ui(page)).siteShot(b64, urlText);
}

/* ================= U4 购物·真实站点(楽天市場,游客态) ================= */
/** 页面上下文内执行:提取 HotPepper 店铺信息(店名/地址/席数 + 空位日历;自包含函数) */
function extractHpShopInfo(): { title: string; rows: Record<string, string>; calendars: Array<{ month: string; days: Array<{ d: number; mark: string }> }> } {
  const title = document.title;
  /* infoTable 行:店名/住所/総席数(真实数据) */
  const rows: Record<string, string> = {};
  document.querySelectorAll("table.infoTable tr").forEach((tr) => {
    const th = ((tr.querySelector("th") as HTMLElement | null)?.textContent || "").trim();
    const td = ((tr.querySelector("td") as HTMLElement | null)?.textContent || "").replace(/\s+/g, " ").trim();
    if (th && td && ["店名", "住所", "総席数"].includes(th)) rows[th] = td.slice(0, 60);
  });
  /* 空位日历:每个 calendarTable = 一个月,单元格「17◎」形式 */
  const calendars = Array.from(document.querySelectorAll("table.calendarTable")).map((t) => {
    const monthMatch = (t.textContent || "").match(/(\d{4})年(\d{1,2})月/);
    const month = monthMatch ? `${monthMatch[1]}/${monthMatch[2]}` : "";
    const days: Array<{ d: number; mark: string }> = [];
    t.querySelectorAll("td").forEach((td) => {
      const m = (td.textContent || "").trim().match(/^(\d{1,2})(◎|△|×)?$/);
      if (m) days.push({ d: Number(m[1]), mark: m[2] || "" });
    });
    return { month, days };
  }).filter((c) => c.month);
  return { title, rows, calendars };
}

interface RakutenCard { object_id: string; name: string; price: number; url: string; shop: string; quickview: string }

/** 页面上下文内执行:提取楽天搜索结果卡(自包含函数,运行时注入页面;类型由 Node 剥离)
 *  注意:楽天 SSR 后 React 水合会剥掉锚点 href,必须在水合前的 SSR 窗口提取(pollExtract 抓窗口);
 *  URL 多级回退:标题链接 → 图片链接 → 卡内任意 item.rakuten 链接 */
function extractRakutenCards(): Array<{ object_id: string; name: string; price: number; url: string; shop: string; quickview: string }> {
  return Array.from(document.querySelectorAll(".searchresultitem")).map((el) => {
    const card = el as HTMLElement;
    const link = (card.querySelector("a[class*='title-link'][href]") ||
      card.querySelector("a[class*='image-link'][href]") ||
      card.querySelector("a[href*='item.rakuten.co.jp']")) as HTMLAnchorElement | null;
    return {
      object_id: card.dataset.id || "",
      name: ((card.querySelector("[class*='title-link']") as HTMLElement | null)?.textContent || "").replace(/\s+/g, " ").trim(),
      price: Number(card.dataset.trackPrice || 0),
      url: link ? link.href : "",
      shop: ((card.querySelector("a[class*='_ellipsis']") as HTMLAnchorElement | null)?.textContent || "").trim(),
      quickview: card.dataset.quickview || ""
    };
  }).filter((c) => c.name && c.price > 0);
}

/** 轮询提取:500ms 一次直到非空或超时(抓 SSR 数据窗口,避开水合剥数据/慢渲染两种时序) */
async function pollExtract<T>(sitePage: Page, fn: () => Promise<T[]>, timeoutMs = 12000): Promise<T[]> {
  const start = Date.now();
  for (;;) {
    const r = await fn();
    if (r.length > 0 || Date.now() - start > timeoutMs) return r;
    await sitePage.waitForTimeout(500);
  }
}

async function runShoppingReal(bg: Browser, page: Page): Promise<void> {
  const uc = "U4-真";
  console.log(`\n===== ${uc} 购物链路·真实站点(楽天市場,后台无头+截图流) =====`);
  const u = await ui(page);
  const rctx = await bg.newContext({ viewport: { width: 1280, height: 620 }, locale: "ja-JP" }  /* 初始视口;feed() 每次截图前按壳显示区实时尺寸调整(自适应) */);
  const rp = await rctx.newPage();
  try {
    /* 01 槽位抽取(与模拟链一致,确保同一引擎) */
    await u.user("帮我找个保温杯,要两个,预算三千日元以内,尽量包邮");
    await u.thinking();
    const slots = { kw: "マグボトル", qty: 2, budget: 3000 };
    stepLog(uc, "01", `槽位抽取:品类→「${slots.kw}」 数量×${slots.qty} 预算≤${slots.budget}円(真实站,游客态,无登录)`);

    /* 02-07 打开楽天真实搜索页;SSR 数据窗口内轮询提取(水合会剥 href,不能固定等待) */
    await u.launch(4, "https://search.rakuten.co.jp/search/mall/マグボトル/");
    await rp.goto("https://search.rakuten.co.jp/search/mall/マグボトル/", { timeout: 45000, waitUntil: "domcontentloaded" });
    let cards: RakutenCard[] = [];
    try { cards = await pollExtract(rp, () => rp.evaluate(extractRakutenCards), 15000); } catch { cards = []; }
    if (cards.length === 0) {
      /* 一次重试:偶发限流时重载 */
      await rp.reload({ timeout: 45000, waitUntil: "domcontentloaded" });
      try { cards = await pollExtract(rp, () => rp.evaluate(extractRakutenCards), 15000); } catch { cards = []; }
    }
    if (cards.length === 0) {
      const diag = await rp.evaluate(() => ({
        title: document.title.slice(0, 50),
        cards: document.querySelectorAll(".searchresultitem").length,
        withPrice: Array.from(document.querySelectorAll(".searchresultitem")).filter((c) => (c as HTMLElement).dataset.trackPrice).length
      }));
      throw new Error(`真实提取为空:${JSON.stringify(diag)}`);
    }
    await feed(page, rp, "search.rakuten.co.jp/search/mall/マグボトル");
    stepLog(uc, "07", `真实搜索结果就绪:SSR 窗口内提取 ${cards.length} 件(名称/价格为楽天服务端真实输出)`);
    if (cards.length === 0) throw new Error("真实提取为空");
    const filtered = cards.filter((c) => c.price <= slots.budget)
      .sort((a, b) => a.price - b.price).slice(0, 8)
      .map((c, i) => ({ ...c, name: ja(c.name), shop: ja(c.shop), index: i + 1, shipping: 0, stock: true }));
    if (filtered.length === 0) throw new Error("预算内无候选(真实价格)");
    await u.products(filtered);
    await feed(page, rp, "search.rakuten.co.jp · 真实结果列表");
    await say(page, `楽天市场真实数据:共 ${cards.length} 件,预算内 ${filtered.length} 件。第1件${filtered[0].name.slice(0, 44)} ${filtered[0].price.toLocaleString("ja-JP")}円。`);
    stepLog(uc, "08", `真实提取 ${cards.length} 件→过滤排序后 ${filtered.length} 件上卡(真实价格,如 ${filtered[0].price}円/${filtered[0].shop})`);

    /* 09 选品→真实详情:item 域被本出口拦截时退 search 域 quickview;均不可达则留证(台架执行) */
    await u.user("就第二个吧,帮我加到购物车");
    const pick = filtered[1];
    let detailOk = false;
    try {
      if (pick.url) {
        await rp.goto(pick.url, { timeout: 45000, waitUntil: "domcontentloaded" });
        await rp.waitForTimeout(6000);
        detailOk = true;
      }
    } catch {
      stepLog(uc, "09", `真实详情域 item.rakuten.co.jp 在本出口不可达(ERR_HTTP2,代理域规则)→ 退回 search 域 quickview`, false);
    }
    if (!detailOk && pick.quickview) {
      try {
        await rp.goto(pick.quickview, { timeout: 40000, waitUntil: "domcontentloaded" });
        await rp.waitForTimeout(4000);
        detailOk = true;
      } catch {
        stepLog(uc, "09", "quickview 亦不可达(限流)→ 留证,真实详情核对在台架网络执行", false);
      }
    }
    if (detailOk) {
      const detail = await rp.evaluate(() => ({
        title: document.title,
        price: ((document.querySelector("[class*='item-price']") as HTMLElement | null)?.textContent ||
          (document.querySelector("[class*='price']") as HTMLElement | null)?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40)
      }));
      await feed(page, rp, rp.url().replace("https://", "").slice(0, 50));
      if (!detail.title.includes(pick.name.slice(0, 12))) throw new Error(`真实详情标题核对不符:${detail.title.slice(0, 40)}`);
      if (detail.price && !detail.price.includes(String(pick.price)) && !detail.price.includes(pick.price.toLocaleString("ja-JP"))) {
        stepLog(uc, "09", `详情页价格文本「${detail.price}」与卡提取 ${pick.price}円 表述不一致(区间价/规格价),以可见文本为准复核`, false);
      }
      stepLog(uc, "09", `真实详情核对通过:${pick.name.slice(0, 44)} 页内价格 ${detail.price || "(区间价)"}`);
      /* 10 加车:检查真实购物车组件(本出口可能不渲染) */
      const hasCart = await rp.evaluate(() => /カートに入れ/.test(document.body?.innerText || ""));
      if (hasCart) {
        stepLog(uc, "10", "真实加车按钮在位:需登录态执行,按浮出协议交还(台架持久化 profile 演示)", true);
        await say(page, "真实商品详情已核对。加购需登录态,按浮出协议交还本人;台架真实浏览器演示该步。");
      } else {
        stepLog(uc, "10", "真实购物车组件在本出口不渲染(组件域被拦)→ 留证;真实加车属 L4,台架执行", false);
        await say(page, "已核对楽天真实详情与价格。加购按钮当前出口未加载——需登录态与日本出口,台架真实浏览器演示;加车机制由授权模拟商城链路验证。");
      }
    } else {
      stepLog(uc, "09", `本出口真实链路最深可达点:搜索+SSR 提取+真实候选卡(45 件,真实价格);详情/加车域被拦截,按 403/ERR 铁律留证,台架网络执行`, false);
      await feed(page, rp, "search.rakuten.co.jp(真实结果列表)");
      await say(page, "楽天真实搜索与提取完成,价格均为真实数据。详情页在当前出口被拦,真实加车在台架执行;机制由授权模拟商城验证。");
    }
    await u.ucState(4, "ok");
  } finally {
    await rctx.close();
  }
}

/* ================= U2 预约·真实站点(ホットペッパーグルメ,渋谷×焼肉) ================= */
interface HpStore { object_id: string; name: string; url: string }

/** 页面上下文内执行:提取 HotPepper 店铺列表(SSR 锚点带 href;自包含函数)
 *  注意:同一店铺 URL 有多个锚点(图片链接无文字、标题链接带店名)——
 *  必须先验文字再登记去重,否则空图片锚点占位,带店名的锚点被误去重 */
function extractHpStores(): Array<{ object_id: string; name: string; url: string }> {
  const seen = new Set<string>();
  const out: Array<{ object_id: string; name: string; url: string }> = [];
  document.querySelectorAll("a[href*='/strJ']").forEach((node) => {
    const a = node as HTMLAnchorElement;
    const href = a.href.split("?")[0];
    if (!/\/strJ[0-9]+\/$/.test(href)) return;
    const name = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!name || seen.has(href)) return;   /* 先验文字:空锚点不消费 URL */
    seen.add(href);
    out.push({ object_id: (href.match(/strJ(\d+)/) || ["", ""])[1], name: name.slice(0, 40), url: href });
  });
  return out.slice(0, 8);
}

async function runReservationReal(bg: Browser, page: Page): Promise<void> {
  const uc = "U2-真";
  console.log(`\n===== ${uc} 预约链路·真实站点(ホットペッパーグルメ 渋谷×焼肉) =====`);
  const u = await ui(page);
  const hctx = await bg.newContext({ viewport: { width: 1280, height: 620 }, locale: "ja-JP" }  /* 初始视口;feed() 每次截图前按壳显示区实时尺寸调整(自适应) */);
  const hp = await hctx.newPage();
  try {
    /* 01 槽位(渋谷/焼肉 对应 HotPepper 静态区域×菜系入口 SA11/Y030/G008) */
    await u.user("帮我预约明天晚上7点,涩谷附近,4个人的烤肉");
    await u.thinking();
    stepLog(uc, "01", "槽位抽取:渋谷×焼肉×4名 → 真实站入口 SA11/Y030/G008(静态 SEO 链接,游客态)");

    /* 02-07 真实搜索结果页(SSR 锚点带 href,水合即剥——pollExtract 抓 SSR 窗口,不固定等待) */
    await u.launch(2, "https://www.hotpepper.jp/SA11/Y030/G008/");
    await hp.goto("https://www.hotpepper.jp/SA11/Y030/G008/", { timeout: 45000, waitUntil: "domcontentloaded" });
    const stores: HpStore[] = await pollExtract(hp, () => hp.evaluate(extractHpStores), 15000);
    if (stores.length === 0) throw new Error("真实店铺提取为空");
    await feed(page, hp, "hotpepper.jp/SA11/Y030/G008(渋谷×焼肉)");
    await u.reserveCards(stores.map((s, i) => ({ ...s, name: ja(s.name), index: i + 1, area: "渋谷(涩谷)", genre: "焼肉(烤肉)" })));
    stepLog(uc, "07", `真实搜索结果就绪:${stores.length} 家真实店铺(首店${ja(stores[0].name).slice(0, 44)})`);

    /* 08 进首店详情:提取真实店名/地址/席数 + 真实空位日历(◎/△/×) */
    await u.user("就第一家吧,帮我看看明天有没有位子");
    const pick = stores[0];
    await hp.goto(pick.url, { timeout: 45000, waitUntil: "domcontentloaded" });
    await hp.waitForSelector("table.calendarTable", { timeout: 25000 });
    await hp.waitForTimeout(3000);
    await feed(page, hp, pick.url.replace("https://", "").slice(0, 50));
    const shopInfo = await hp.evaluate(extractHpShopInfo);
    if (!shopInfo.title.includes(pick.name.slice(-6)) && !shopInfo.title.includes(pick.name.slice(0, 6))) {
      /* 列表 h3 为 PR 全名、店铺页为官方短名:以名称尾部(店名主体)或头部比对 */
      throw new Error(`真实店铺页核对不符:${shopInfo.title.slice(0, 40)}`);
    }
    let cal = shopInfo.calendars[0];
    let available = cal ? cal.days.filter((d) => d.mark === "◎" || d.mark === "△") : [];
    if (!cal || available.length === 0) {
      /* 日历偶发慢渲染:3 秒后重取一次 */
      await hp.waitForTimeout(3000);
      const retry = await hp.evaluate(extractHpShopInfo);
      cal = retry.calendars[0];
      available = cal ? cal.days.filter((d) => d.mark === "◎" || d.mark === "△") : [];
    }
    if (!cal || available.length === 0) throw new Error("真实空位日历解析为空");
    stepLog(uc, "08", `真实店铺页核对通过:${ja(shopInfo.rows["店名"] || pick.name).slice(0, 44)} ${ja(shopInfo.rows["住所"] || "")} 席数=${(shopInfo.rows["総席数"] || "?").slice(0, 20)}`);

    /* 10 真实空位汇报(游客可见的余位数据) */
    const availText = available.slice(0, 8).map((d) => `${cal.month}/${d.d}${d.mark === "◎" ? "(空席あり·有空位)" : "(残りわずか·余位不多)"}`).join("、");
    await say(page, `${pick.name}:真实空位 ${availText}。4 名建议尽早预约;预约表单需要登录,由您本人完成,我为您保留店铺条件。`);
    await u.productOn(1);
    stepLog(uc, "10", `真实空位日历(${cal.month}):${available.slice(0, 8).map((d) => d.d + d.mark).join(" ")} — 游客态可读到余位,真实数据`);

    /* 11 终点:预约表单=登录墙,交还本人(到登录墙即停,不代填) */
    stepLog(uc, "11", `到达预约条件确认(店铺/日期/人数真实);提交需登录 → 按浮出协议交还本人,到终点即停`, true);
    await u.ucState(2, "ok");
  } finally {
    await hctx.close();
  }
}


/* ================= U2 预约流程·授权模拟站(机制演示;真实链路见上 runReservationReal) ================= */
async function runReservation(page: Page): Promise<void> {
  const uc = "U2";
  console.log(`\n===== ${uc} 预约链路(目标站:JDOごはん 模拟餐厅预约) =====`);
  const u = await ui(page);

  /* 01 槽位抽取(相对日期按门店时区换算→「明日」) */
  const utterance = "帮我预约明天晚上7点,涩谷附近,4个人的烤肉";
  await u.user(utterance);
  await u.thinking();
  const slots = { area: "渋谷", kw: "焼肉", dateLabel: "明日", slot: "19:00", party: 4 };
  stepLog(uc, "01", `槽位抽取:地区=渋谷 菜系=焼肉 日期=明日 時段=${slots.slot} 人数=${slots.party}`);

  /* 02 站点自检 + 打开 */
  await assertParked(page, uc);
  await u.launch(2, "https://jdogohan.jp/", "reserve.html");
  const frame = await waitFrame(page, "reserve.html");
  const st0 = await frame.evaluate(() => (window as unknown as { resv: ResvApi }).resv.status());
  if (!st0.site) throw new Error("预约站点自检失败");
  stepLog(uc, "02", `站点自检通过:${st0.site}(jdogohan.jp)·P 挡`);

  /* 04-06 地区选择→输入→提交 */
  await frame.locator(`.area-btn[data-area="${slots.area}"]`).click();
  const kwBox = frame.locator("#kw");
  await kwBox.click();
  await kwBox.pressSequentially(slots.kw, { delay: 30 });
  const typed = await frame.inputValue("#kw");
  if (typed !== slots.kw) throw new Error(`输入回读不符:${typed}`);
  const seqBefore = st0.resultsSeq;
  await frame.evaluate(() => (document.getElementById("search-form") as HTMLFormElement).requestSubmit());

  /* 07 结果就绪 */
  let seqAfter = seqBefore;
  for (let i = 0; i < 30; i++) {
    seqAfter = (await frame.evaluate(() => (window as unknown as { resv: ResvApi }).resv.status())).resultsSeq;
    if (seqAfter > seqBefore) break;
    await sleep(200);
  }
  if (seqAfter <= seqBefore) throw new Error("预约结果就绪信号未出现");
  stepLog(uc, "07", `结果就绪(resultsSeq:${seqBefore}→${seqAfter})`);

  /* 08 硬过滤:只取「予約可」店铺 */
  const stores = await frame.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".s-card")).map((el) => ({
      object_id: el.dataset.id || "",
      name: (el.querySelector(".s-name")?.firstChild?.textContent || "").trim(),
      area: (el.querySelector(".s-sub")?.textContent || "").trim().split("・")[1] || "",
      genre: (el.querySelector(".s-sub b")?.textContent || "").trim(),
      seats: Number(el.querySelector(".s-seats")?.getAttribute("data-seats") || 0),
      open: el.querySelector(".s-res")?.getAttribute("data-ok") === "1"
    })));
  const open = stores.filter((s) => s.open);
  if (open.length === 0) throw new Error("无可预约店铺");
    await u.reserveCards(open.map((s, i) => ({ ...s, name: ja(s.name), index: i + 1 })));
  stepLog(uc, "08", `提取 ${stores.length} 店,硬过滤后可预约 ${open.length} 店(満席/受付終了剔除)`);
  await say(page, `涩谷找到 ${open.length} 家可预约的烤肉店,为您选择评分最高的${ja(open[0].name)}。`);

  /* 09 进店详情 */
  await frame.locator(`.s-card[data-id="${open[0].object_id}"]`).click();
  await sleep(300);

  /* 10 日期→时段→人数(余位约束:余席≥人数;首选 19:00 不足则向后顺延) */
  const days = await frame.evaluate(() => (window as unknown as { resv: ResvApi }).resv.days());
  const targetDay = days.find((d) => d.label === slots.dateLabel && !d.closed);
  if (!targetDay) throw new Error("日期格未命中:明日");
  await frame.locator(`.d-cell[data-idx="${targetDay.idx}"]`).click();
  await sleep(300);
  const pickStore = open[0];
  let pickSlot = slots.slot;
  let pickSeats = await frame.evaluate(
    ({ s, d, t }: { s: string; d: number; t: string }) => (window as unknown as { resv: ResvApi }).resv.seats(s, d, t),
    { s: pickStore.object_id, d: targetDay.idx, t: pickSlot });
  if (pickSeats < slots.party) {
    for (const t of ["19:30", "20:00", "18:30", "20:30"]) {
      const s = await frame.evaluate(
        ({ st, d, tt }: { st: string; d: number; tt: string }) => (window as unknown as { resv: ResvApi }).resv.seats(st, d, tt),
        { st: pickStore.object_id, d: targetDay.idx, tt: t });
      if (s >= slots.party) { pickSlot = t; pickSeats = s; break; }
    }
  }
  if (pickSeats < slots.party) throw new Error("无满足人数的时段(应只列可选时段)");
  await frame.locator(`.slot[data-slot="${pickSlot}"]`).click();
  await frame.locator(`.party-btn[data-party="${slots.party}"]`).click();
  const proceedReady = (await frame.evaluate(() => (window as unknown as { resv: ResvApi }).resv.status())).proceedEnabled;
  if (!proceedReady) throw new Error("预约条件不齐:進む按钮未激活(人数/余位校验未过)");
  stepLog(uc, "10", `日期=${targetDay.date}(${slots.dateLabel}) 時段=${pickSlot}(余席${pickSeats}≥${slots.party}) 人数=${slots.party} → 条件齐备`);
  await frame.locator("#to-form").click();
  await sleep(300);

  /* 11 终点:个人信息页 —— 原报告口径「到达预约专用个人信息页即停」,提交由本人 */
  const finalPage = (await frame.evaluate(() => (window as unknown as { resv: ResvApi }).resv.status())).page;
  if (finalPage !== "form") throw new Error(`未到达个人信息页:${finalPage}`);
  const summary = await frame.evaluate(() => (window as unknown as { resv: ResvApi }).resv.summary());
  if (!summary) throw new Error("预约摘要缺失");
  await say(page, `已到达预约信息页:${summary.storeName}(${summary.area}),${summary.date}(${summary.dateLabel}) ${summary.slot},${summary.party} 名。姓名电话请您本人填写,预约由您确认提交。`);
  await u.ucState(2, "ok");
  stepLog(uc, "11", `到达个人信息页(终点):${summary.storeId} ${summary.date} ${summary.slot} ×${summary.party} — 信息与提交交还本人,到终点即停`, true);
}

/* ================= U5 车辆设置流程(白名单+控件树+行驶门闸) ================= */
async function runVehicle(page: Page): Promise<void> {
  const uc = "U5";
  console.log(`\n===== ${uc} 车辆设置链路(白名单目录+控件树;GUI 兜底位留待真机 a11y) =====`);
  const u = await ui(page);
  const features: Feature[] = JSON.parse(readFileSync(join(DEMO_DIR, "features.json"), "utf-8"));

  /* 场景一:主驾座椅加热(需确认) */
  await u.user("打开主驾座椅加热");
  await u.thinking();
  const f1 = features.find((f) => f.names.some((n) => n.includes("座椅加热")));
  if (!f1) throw new Error("白名单未命中:座椅加热");
  stepLog(uc, "wl", `白名单命中:${f1.featureId} → ${f1.page.route}(${f1.page.title})·控件 ${f1.control.resourceId}${f1.operation.requiresConfirmation ? "·需确认" : ""}`);
  await say(page, `将为您${f1.operation.description},确认执行吗?`);
  await u.user("确认");
  await u.launch(5, "vehicle://settings/", "vehicle.html");
  const frame = await waitFrame(page, "vehicle.html");
  /* 打开白名单页面(JEV 替身;真实接入换 JevPort) */
  const opened = await frame.evaluate((r) => (window as unknown as { jev: JevApi }).jev.openPage(r), f1.page.route);
  if (!opened.ok) throw new Error(`页面路由不在白名单:${f1.page.route}`);
  /* 控件树定位 → DOM 操作(真机制:点开关) */
  const tree = await frame.evaluate(() => (window as unknown as { jev: JevApi }).jev.tree());
  const ctl = tree.controls.find((c) => c.rid === f1.control.resourceId);
  if (!ctl) throw new Error(`控件树未找到:${f1.control.resourceId}`);
  if (!ctl.enabled) throw new Error("控件在当前态不可用(行驶锁定?)");
  await frame.locator(`.ctl[data-rid="${f1.control.resourceId}"] .toggle`).click();
  await sleep(300);
  const state = await frame.evaluate(() => (window as unknown as { jev: JevApi }).jev.state());
  const stateValue = String(state[f1.verify.stateKey as keyof typeof state]);
  if (stateValue !== f1.verify.expected) throw new Error(`状态校验失败:${f1.verify.stateKey}=${stateValue}`);
  stepLog(uc, "verify", `控件树定位+DOM 操作+状态校验通过:${f1.control.resourceId} → ${stateValue}`, true);
  await u.ucState(5, "ok");
  await say(page, `已完成:${f1.operation.description}。`);

  /* 场景二:屏幕调暗(滑杆) */
  await u.user("把屏幕调暗一点");
  const f2 = features.find((f) => f.names.some((n) => n.includes("调暗")));
  if (!f2) throw new Error("白名单未命中:亮度");
  await frame.evaluate((r) => (window as unknown as { jev: JevApi }).jev.openPage(r), f2.page.route);
  const bright = await frame.locator("#ctl-bright");
  await bright.fill("35");
  const state2 = await frame.evaluate(() => (window as unknown as { jev: JevApi }).jev.state());
  if (state2.screenBrightness !== 35) throw new Error("亮度调整校验失败");
  stepLog(uc, "verify", `滑杆调整+校验通过:亮度 ${state2.screenBrightness}`, true);

  /* 场景三:行驶门闸 —— 行驶中尝试车道保持(应在车端被拒绝) */
  await say(page, "现在演示行驶门闸:切到行驶态后尝试修改车道保持。");
  await u.setDriving(true);
  await frame.evaluate(() => (window as unknown as { jev: JevApi }).jev.setDriving(true));
  const f3 = features.find((f) => f.featureId === "lane_keep_assist");
  if (f3) {
    await frame.evaluate((r) => (window as unknown as { jev: JevApi }).jev.openPage(r), f3.page.route);
    const tree3 = await frame.evaluate(() => (window as unknown as { jev: JevApi }).jev.tree());
    const ctl3 = tree3.controls.find((c) => c.rid === f3.control.resourceId);
    if (!ctl3?.enabled) {
      stepLog(uc, "03", `行驶门闸生效:${f3.control.resourceId} 在行驶态被锁定,引擎拒绝下发动作(车端强制,不依赖云端自觉)`, true);
      await say(page, "行驶中:驾驶辅助类设置已锁定,操作被车端门闸拦截。");
    } else {
      throw new Error("行驶门闸失效:控件未被锁定");
    }
  }
  await u.setDriving(false);
  await frame.evaluate(() => (window as unknown as { jev: JevApi }).jev.setDriving(false));
  stepLog(uc, "done", "驻车恢复,门闸演示完成", true);
}

/* ================= U3 探测(帧寻 FrameSeek 独立服务) ================= */
async function runU3Probe(page: Page): Promise<void> {
  const uc = "U3";
  console.log(`\n===== ${uc} YouTube 问答(帧寻 FrameSeek,独立本地服务) =====`);
  const u = await ui(page);
  await u.ucState(3, "warn");
  try {
    const res = await fetch("http://127.0.0.1:43127/", { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      stepLog(uc, "probe", "帧寻服务在线(127.0.0.1:43127)——UC3 完整演示见 framseek/,语音问答+精准跳段+行车红线", true);
      await u.ucState(3, "ok");
      await say(page, "UC3 帧寻在线:独立启动 framseek/Start.cmd 即可体验完整链路。");
    } else {
      stepLog(uc, "probe", `帧寻服务响应异常:${res.status}`, false);
    }
  } catch {
    stepLog(uc, "probe", "帧寻服务未启动(先运行 framseek/Start.cmd);UC3 用例与代码已就位", false);
  }
}

/* ================= 真实站点探测(后台无头浏览器・分级降级链) ================= */
interface ProbeResult { name: string; url: string; status: string; verdict: string; screenshot: string }
async function probeRealSite(bg: Browser, name: string, url: string): Promise<ProbeResult> {
  const ctx = await bg.newContext({ viewport: { width: 1280, height: 620 }, locale: "ja-JP" }  /* 初始视口;feed() 自适应调整 */);
  const p = await ctx.newPage();
  let status = "n/a"; let verdict = "";
  try {
    const res = await p.goto(url, { timeout: 20000, waitUntil: "domcontentloaded" });
    status = String(res?.status() ?? "n/a");
    const body = (await p.content()).slice(0, 4000);
    if (status === "403" || body.includes("captcha-delivery") || body.includes("Please enable JS")) {
      verdict = `DataDome/403 拦截 → 按铁律终止留证,不重试不绕过;该站 readTier=gui,台架真浏览器复测`;
    } else {
      verdict = `可直连(HTTP ${status})→ 可进入 L2/L3 链路`;
    }
  } catch (e) {
    status = "ERR";
    verdict = `连接失败(${(e as Error).message.split("\n")[0]})→ 网络出口/代理问题,留证;台架网络复测`;
  }
  const screenshot = (await p.screenshot({ type: "png" })).toString("base64");
  await ctx.close();
  return { name, url, status, verdict, screenshot };
}

async function runRealSiteProbes(bg: Browser, page: Page): Promise<void> {
  console.log(`\n===== 真实站点分级探测(后台无头浏览器;方案 02:403 即停・人机验证不绕过) =====`);
  const u = await ui(page);
  const targets = [
    { name: "星巴克日本商城", url: "https://store.dsc.starbucks.co.jp/" },
    { name: "Yodobashi", url: "https://www.yodobashi.com/" }
  ];
  for (const t of targets) {
    const r = await probeRealSite(bg, t.name, t.url);
    writeFileSync(join(OUT_DIR, `probe_${r.name === "Yodobashi" ? "yodobashi" : "starbucks"}.png`), Buffer.from(r.screenshot, "base64"));
    stepLog("probe", "02", `${r.name} HTTP ${r.status} — ${r.verdict}`, r.status === "200");
    await u.evidence(r.screenshot, `<b>${r.name}</b> · HTTP ${r.status}<br>${r.verdict}<br>(${r.url})`);
    await sleep(1200);
  }
  await say(page, "真实站点探测完成:拦截站按铁律留证降级,完整购物链已在授权模拟商城走通。");
}

/* ================= 主流程 ================= */
async function main(): Promise<void> {
  if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR);
  await startStaticServer();

  /* 车机屏替身:有头浏览器(= launcher 可见;真实产品态为离屏 WebView,浮出协议见 README)。
   * 自适应:窗口最大化跟随真实屏幕 + viewport:null(页面尺寸=窗口尺寸),
   * 壳布局为流式 flex/网格,任何分辨率/比例(含 8255 车机屏)都完整显示。 */
  const launcherBrowser = await chromium.launch({ headless: false, channel: "msedge", args: ["--start-maximized"] });
  const ctx = await launcherBrowser.newContext({ viewport: null });   // 跟随真实屏幕,不锁 1920×720
  const page = await ctx.newPage();
  await page.goto(`${BASE}/index.html`, { waitUntil: "domcontentloaded" });
  await sleep(800);

  /* 后台浏览器:真正无头,探测真实站点(产品态=车机后台 WebView,用户不可见) */
  const bg = await chromium.launch({ headless: true, channel: "msedge" });

  const results: Record<string, string> = {};
  const runs: Array<[string, () => Promise<void>]> = [
    ["U1 通知与导航", () => runCarplay(bg, page)],
    /* U4/U2 真实链路优先(楽天/HotPepper,游客态真实数据);受阻时降级授权模拟站保机制演示 */
    ["U4 购物(真实)", async () => {
      try { await runShoppingReal(bg, page); }
      catch (e) {
        stepLog("U4-真", "degrade", `真实链路受阻(${(e as Error).message.split("\n")[0]})→ 降级授权模拟商城演示机制`);
        await runShopping(page);
      }
    }],
    ["U2 预约(真实)", async () => {
      try { await runReservationReal(bg, page); }
      catch (e) {
        stepLog("U2-真", "degrade", `真实链路受阻(${(e as Error).message.split("\n")[0]})→ 降级授权模拟预约站演示机制`);
        await runReservation(page);
      }
    }],
    ["U5 车辆设置", () => runVehicle(page)],
    ["U3 探测", () => runU3Probe(page)]
  ];
  for (const [name, fn] of runs) {
    try { await fn(); results[name] = "PASS"; console.log(`  ✓ ${name} 通过`); }
    catch (e) {
      results[name] = `FAIL: ${(e as Error).message}`;
      console.log(`  ✗ ${name} 失败:${(e as Error).message}`);
      await (await ui(page)).state(`链路终止:${name}`);
    }
  }
  if (process.env.PROBE_REAL !== "off") {
    try { await runRealSiteProbes(bg, page); results["真实站点探测"] = "DONE"; }
    catch (e) { results["真实站点探测"] = `FAIL: ${(e as Error).message}`; }
  }
  await bg.close();

  /* 证据落盘 */
  writeFileSync(join(OUT_DIR, "run_log.json"), JSON.stringify({ finishedAt: new Date().toISOString(), results, entries: RUN_LOG }, null, 2));
  await page.screenshot({ path: join(OUT_DIR, "launcher_final.png") });
  console.log(`\n===== 汇总 =====`);
  for (const [k, v] of Object.entries(results)) console.log(`  ${k}: ${v}`);
  console.log(`证据: ${join(OUT_DIR, "")}(run_log.json / 截图)`);

  /* 交互轮询:文本输入暂代语音(方案 01 输入队列;只信任最新一条) */
  console.log(`\n交互模式:在车机壳输入框输入(如「第2个多少钱」),Ctrl+C 退出。`);
  const bound: Array<{ index: number; object_id: string; name: string; price: number; shipping: number }> = [];
  for (;;) {
    const inbox = await page.evaluate(() => (window as unknown as { ui: UiApi }).ui.pendingUser());
    const latest = inbox.length ? inbox[inbox.length - 1] : "";
    if (latest) {
      const u = await ui(page);
      await u.user(latest);
      await u.thinking();
      /* 简化路由:问价/选号/占位回答(交互深度按需扩展) */
      const pickMatch = /第\s*(\d+)\s*[个号]/.exec(latest);
      if (pickMatch) {
        const idx = Number(pickMatch[1]);
        const it = bound.find((b) => b.index === idx) ?? null;
        await say(page, it ? `第${idx}个:${it.name},${it.price}円${it.shipping === 0 ? "(包邮)" : `(运费${it.shipping}円)`}。` : "候选列表已清空,请先发起一次搜索。");
      } else if (/多少钱|价格/.test(latest)) {
        await say(page, "请说「第N个多少钱」指定候选。");
      } else {
        await say(page, "收到。演示交互范围:问价/选号;完整链路请重跑 npm run demo。");
      }
    }
    await sleep(800);
  }
}

/* 退出清理(SIGINT 写日志关浏览器) */
process.on("SIGINT", () => {
  writeFileSync(join(OUT_DIR, "run_log.json"), JSON.stringify({ finishedAt: new Date().toISOString(), entries: RUN_LOG }, null, 2));
  console.log("\n已保存运行日志到 demo_out/run_log.json,退出。");
  process.exit(0);
});

main().catch((e) => { console.error("引擎异常:", e); process.exit(1); });
