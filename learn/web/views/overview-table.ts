/** 全站分层总表：在主页用 HTML 表格直接绘制（照总表样式，不再贴截图）。
 * 样式要点：深色表头、斑马纹、成功绿 / 失败红 / 部分黄 / 未跑灰、蓝色数值与标签、底部「一眼看懂」与脚注。
 * 数据口径：逐格内容为 2026-12-18 人工整理（sites/ 情报 + sites/evidence），不随库实时更新；总口径按 2026-12-18
 * 的 db/ops.sqlite 与 sites/anchors/*.json（85 链：成功 28 / 失败 57；4 个锚点文件共 32 锚）。
 * 只用于真实数据源；演示模式（source=demo）不渲染本表，避免把真实站点总表混进演示矩阵。
 * 不接收参数；返回整段 <section> HTML 字符串。内容全为模块内常量，不含外部输入，不抛异常。 */

interface MasterRow {
  /** 站点名（粗体首行）。 */
  site: string;
  /** 站点性质 / 域名（灰色小字次行）。 */
  category: string;
  /** L0 API 格 HTML。 */
  api: string;
  /** L1 DOM 爬虫格 HTML。 */
  dom: string;
  /** L2 GUI 格 HTML。 */
  gui: string;
  /** 已锁锚点数；无锚点传 null 显示灰色 —。 */
  anchors: number | null;
  /** 关键情报 / 坑格 HTML。 */
  intel: string;
}

const NA_CELL = '<span class="mt-na">—</span>';

const MASTER_ROWS: MasterRow[] = [
  {
    site: "楽天市场",
    category: "电商",
    api: '<span class="mt-ok">✅ 搜索直出</span> SSR GET + ?min&amp;max 价格过滤 → 45 卡带 data-track-price<br><span class="mt-num">6.3s 平板 / ~1s 节点活</span>',
    dom: '<span class="mt-ok">✅ 15.4s 全链</span><br>零 LLM，5 条含价（#29）',
    gui: '<span class="mt-ok">✅</span> 9 链（4 成 5 败）<br>最快 <span class="mt-num">61s / 6.6k tok</span> 稳态<br>计时场景 2m43s（#60）',
    anchors: 2,
    intel: 'Akamai 拦 curl 不拦 undici；价格在折叠下方；<span class="mt-tag">移动端懒加载=图先文后，滚动小步多次</span>',
  },
  {
    site: "Yahoo 商城",
    category: "电商",
    api: '<span class="mt-ok">✅ 全场最快</span> /search?p=&amp;pf=&amp;pt= → 页内 tname/a_prc 数据串<br><span class="mt-num">⭐ 1.99s · 26 条预算内</span>',
    dom: NA_CELL,
    gui: NA_CELL,
    anchors: null,
    intel: 'Next.js 页面数据全内嵌，无需选择器；<span class="mt-tag">速度标杆</span>',
  },
  {
    site: "Yodobashi",
    category: "电商",
    api: '<span class="mt-ok">✅</span> undici 直连 200 全页 <span class="mt-num">0.7s</span>（flaky ~50% 需重试）；XML 搜索端点已发现（参数未破）',
    dom: '<span class="mt-bad">❌</span> PC Chromium 三杀（h2/h1/真 IP 全死）',
    gui: '<span class="mt-ok">✅</span> 12-17 平板 2 链<br><span class="mt-bad">今 ✗ 缓存漂移</span>（#41）',
    anchors: null,
    intel: '<span class="mt-tag">PC 唯一通道=undici API</span>；搜索表单 JS 改写 action（doFilterkeywordSubmit）',
  },
  {
    site: "星巴克主站",
    category: "线上商店",
    api: '<span class="mt-ok">✅✅ 官方 JSON</span> menu.starbucks.co.jp/api/v1/list → <span class="mt-num">106 品</span>含税价/图/品牌，列表即详情',
    dom: '<span class="mt-na">—（无需）</span>',
    gui: '<span class="mt-ok">✅ 2m57s</span>（#48）',
    anchors: 9,
    intel: '<span class="mt-tag">store 子域=找店页勘误</span>；网店入口=/onlinestore/→product 域分类',
  },
  {
    site: "星巴克商品目录",
    category: "product 域",
    api: '<span class="mt-ok">✅</span> 顶页 1.9s',
    dom: '<span class="mt-bad">❌</span> React 折叠面板打不开（3 链留证）',
    gui: '12-17 平板 <span class="mt-ok">✅</span> 到详情 5750円<br>今日 PC <span class="mt-bad">✗×2</span>（二级无列表 #37 / 品类页 403 #40）',
    anchors: null,
    intel: '/search/=过敏原检索勘误；同站分层放行（顶页放行/深链 403）；搜索 UI 是 SP 专属',
  },
  {
    site: "星巴克礼品卡",
    category: "store.dsc 域",
    api: '<span class="mt-bad">❌ 403 DataDome</span>（全通道，预期）',
    dom: NA_CELL,
    gui: '<span class="mt-bad">❌ bridge 端口锁</span>（3766 落 WinNAT 保留段）',
    anchors: null,
    intel: '无搜索框；唯一活路=真实浏览器档案（等端口修复）',
  },
  {
    site: "HotPepper Beauty",
    category: "预约",
    api: '<span class="mt-ok">✅✅ 搜索+详情全字段</span> 店名/地址/营业时间/车站/口碑 4.90/菜单价 6 档<br>/CSP/bt/salonSearch/search/?freeword=',
    dom: NA_CELL,
    gui: '<span class="mt-ok">✅ 2m04s</span>（#45）<br>重录 -54% 但瞬态空白败（#52）',
    anchors: 8,
    intel: '<span class="mt-tag">弹窗右上叉（0.788, 0.354）</span>',
  },
  {
    site: "食べログ Tabelog",
    category: "预约",
    api: '<span class="mt-ok">✅✅ 搜索+JSON-LD 金矿</span> rstsearch 搜索→详情页 schema.org 结构化（评分 3.41/211 件/地址/价格带/菜系）',
    dom: NA_CELL,
    gui: '<span class="mt-ok">✅ 4m11s</span>（#47，弹窗修复后）',
    anchors: 13,
    intel: '<span class="mt-tag">首访必弹言語選択→日本語钮（0.498, 0.768）</span>；移动 UA 302 到 s.tabelog.com；12-17 人机验证未复现',
  },
  {
    site: "Amazon 日本",
    category: "电商",
    api: NA_CELL,
    dom: NA_CELL,
    gui: '<span class="mt-ok">✅✅ 12-17 平板 2 链全绿</span>（267k tok）',
    anchors: null,
    intel: '配送弹窗只关不改设置；加载 12–25s，waitFor 必须',
  },
  {
    site: "ニトリ Nitori",
    category: "电商",
    api: NA_CELL,
    dom: NA_CELL,
    gui: '<span class="mt-half">🔶 12-17 十链：七败后近通</span>（详情页已到）',
    anchors: null,
    intel: '败因教科书：残留标签/会话恢复/首启协议/配送面板/渲染时序/IME——催生 yadb 灌入+120s 等待铁则',
  },
  {
    site: "环境探测站（×5）",
    category: "biccamera/joshin/zozo/yamada/qoo10",
    api: '<span class="mt-bad">❌</span> WAF/Akamai/TLS/断连（无链留证）',
    dom: NA_CELL,
    gui: NA_CELL,
    anchors: null,
    intel: '全是换节点重试候选；qoo10 有促销浮层坑',
  },
];

/** 渲染一行站点：站点/性质、三层方案格、锚点数、情报。 */
function renderMasterRow(row: MasterRow): string {
  const anchor = row.anchors === null ? NA_CELL : `<span class="mt-anchor">${row.anchors}</span>`;
  return `<tr>
          <td class="mt-site">${row.site}<br><span class="mt-cat">${row.category}</span></td>
          <td>${row.api}</td>
          <td>${row.dom}</td>
          <td>${row.gui}</td>
          <td class="mt-anchor-cell">${anchor}</td>
          <td>${row.intel}</td>
        </tr>`;
}

/** 渲染「全站分层总表」整段 HTML；无参数，不抛异常。 */
export function renderOverviewTable(): string {
  const rowsHtml = MASTER_ROWS.map(renderMasterRow).join("\n        ");
  return `<section class="master-table-card" aria-label="全站分层总表（人工整理）">
    <div class="mt-head">
      <h2>jdo-shop-agent · 全站分层总表 <span class="mt-manual">人工整理 · 数据截至 2026-12-18（不随库更新）</span></h2>
      <span>口径：API→DOM→GUI（用户 2026-12-18） · 85 条链路全部实录（成功 28 / 失败 57） · 4 锚点文件 32 锚 · 生成于 2026-12-18</span>
    </div>
    <div class="mt-scroll">
      <table class="master-table">
        <colgroup>
          <col class="mt-col-site" />
          <col class="mt-col-api" />
          <col class="mt-col-dom" />
          <col class="mt-col-gui" />
          <col class="mt-col-anchor" />
          <col />
        </colgroup>
        <thead>
          <tr><th>站点</th><th>L0 API</th><th>L1 DOM 爬虫</th><th>L2 GUI</th><th class="mt-anchor-cell">锚点</th><th>关键情报 / 坑</th></tr>
        </thead>
        <tbody>
        ${rowsHtml}
        </tbody>
      </table>
    </div>
    <div class="mt-sum">
      <b>一眼看懂</b>
      <ul>
        <li>数据获取最优：<span class="mt-num">Yahoo 1.99s</span> &gt; 楽天 6.3s &gt; 星巴克 JSON API &gt; HPB/Tabelog 搜索 API —— API 全通 5 站，其中 3 站详情也是结构化数据</li>
        <li>GUI 全绿 5 站：楽天 / HPB / Tabelog / 星巴克主站 / Amazon；Yodobashi・ニトリ 平板近通</li>
        <li>完全卡死只剩 1 站：星巴克礼品卡（DataDome + 端口锁，环境级）</li>
        <li>资产：85 链（成功 28 / 失败 57）· 32 锚 · 弹窗知识表 · 通道矩阵 · 三站 API 端点手册（sites/strategies.md + db/ops.sqlite）</li>
      </ul>
    </div>
    <div class="mt-foot">生成：jdo-shop-agent · 2026-12-18 · chains #1–#85 · sites/anchors/*.json · sites/evidence/*</div>
  </section>`;
}
