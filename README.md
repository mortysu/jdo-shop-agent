# jdo-shop-agent

**[项目功能与目标](learn/docs/项目功能与目标.md)** 介绍五个车机场景、`learn` 学习后台、数据库设计、步骤 Skill 组合下发和端云协作，区分现有能力与待验收目标。

车机 Agent 工作仓:购物/预约编排层 + UC3 帧寻(FrameSeek)。目标平台：SA8255 车机(台架)→ 小米平板 8 Pro(模拟车机,开发阶段)。

## 场景矩阵(UC1–UC5)

| 场景 | 实现 | 位置 | 状态 |
|---|---|---|---|
| UC1 通知与导航(**仅 U1 涉及 CarPlay**) | 数据:iPhone 自带「信息」「日历」App,经蓝牙(BLE/ANCS 替身=后台无头页)读取 → **引擎侧真实脱敏**(手机号/验证码/取件码打码,原文不上屏不进模型)→ 唤出**苹果自有的 CarPlay**(真实投屏,台架呈现;演示壳仅显示切换状态与播报文本,**不绘制任何苹果界面**)→ 日历带地址则语音询问 → 确认后唤出 **CarPlay 内苹果自有 Apple Maps** 导航 | `demo/iphone.html`(数据替身) + `demo/carplay.html`(状态占位) + `src/demo/server.mts:runCarplay` | 全链绿;本场景行驶中允许(纯读+播报+导航) |
| UC2 预约(生活服务网站) | **真实链路优先**:ホットペッパーグルメ 渋谷×焼肉(静态 SEO 入口,游客态)→ 30 家真实店铺 → 店铺页真实空位日历(◎/△/×)+地址席数 → 予約表单=登录墙交还本人;受阻自动降级授权模拟站保机制 | `src/demo/server.mts:runReservationReal` | 真实链路实测通过 |
| UC3 视频问答与精准片段播放(YouTube) | 帧寻 FrameSeek:Gemini 联网检索 + 多模态定位 + 多轮跳段 + 行车红线模拟 | `framseek/` | 演示交付版(2026-12-16) |
| UC4 购物(商品检索/加购) | **真实链路优先**:楽天市場(游客态)SSR 窗口提取 45 件真实商品/真实价格 → 预算过滤排序上卡 → 详情三级回退(item 域→quickview→留证);本出口 item.rakuten.co.jp 被代理域规则拦截,真实加车台架执行,机制由授权模拟商城链验证 | `src/demo/server.mts:runShoppingReal` + `extractRakutenCards` | 真实数据到手;出口限制如实留证 |
| UC5 车辆设置+教程 | 白名单目录(features.json)+ 控件树(jev.tree)+ 状态校验 + 行驶门闸;GUI 视觉兜底位留待真机 a11y | `demo/vehicle.html` + `src/demo/server.mts:runVehicle` | scripted 全链绿(含门闸拦截) |

## 五场景演示(一条命令)

```bash
npm run demo      # 起 8788 服务 + 有头 Edge(窗口最大化跟随真实屏幕)+ 无头后台浏览器
```

- 车机壳 `demo/index.html`:**真自适应布局**(纵向 flex 主区 + auto-fit 场景卡网格 + clamp 面板宽 +
  max(vh,px) 字号地板),实测 8 档车机屏 1920×1080~800×480 全部完整显示
  (`node src/demo/layout-check.mts` 可复验);助手面板 + 授权浏览器窗口(浮出高亮)+ 驻车/行驶开关
- 真实站点截图流自适应:`feed()` 每次截图前读壳显示区(`ui.viewRect()`)实时矩形,
  把后台浏览器视口调成同尺寸再截——车机屏是多大,真实站点就按多大渲染,任何分辨率 1:1 贴合不裁切
- UC1 链路形态:短信/日历原文只存在引擎内存与本地证据日志(`demo_out/run_log.json` 脱敏前后对比),
  上屏与播报一律使用脱敏后文本——敏感信息保护先于功能
- 目标站为**模拟站**(JDOマート/JDOごはん/車両設定),但机制全部真实执行:焦点核对、逐字输入、
  `requestSubmit()`(仅搜索)、MutationObserver 结果就绪、DOM 结构化提取、加购数量增量核对、回执核对、
  白名单路由校验、控件树定位、行驶门闸车端强制拦截 —— 与《端侧优化版》14 步逐条对应
- 跑完自动做**真实站点分级探测**(星巴克 DataDome / Yodobashi 出口问题):按铁律留证降级,
  截图与结论推到车机壳证据区;证据落 `demo_out/`(run_log.json + PNG)
- 结束后进入**交互模式**:壳输入框输入「第N个多少钱」等,Ctrl+C 退出(自动存日志)
- U3 探测:检查 `127.0.0.1:43127` 帧寻服务在线与否(完整体验先跑 `framseek/Start.cmd`)

## UC3 启动

```bash
cd framseek
# 双击 Start.cmd,或:
node --use-system-ca --use-env-proxy server.mts --open   # 打开 http://127.0.0.1:43127
```

零 npm 依赖;Gemini key 走 DPAPI 加密仓(存在仓库外 `D:\Project\.FrameSeek-<用户名>`,已保存的 key 原样生效)。
注意:服务绑 `0.0.0.0`(本机+局域网均可访问):host 白名单放行回环/私网/Tailscale 段;平板访问 `http://<PC-IP>:43127`(首次 Windows 防火墙放行 node)。

## 架构分层(与《车机Agent在线购物与预约_技术方案_端侧优化版》对齐)

```
通道判定       sites/sites.config.json:每站 channel = api(优先) / browser(兜底)
L1 官方 API     结构化直出:搜索/列表/详情/余位(游客即可;纯读,行驶中可保留)
L2 DOM爬虫+LLM  取页后从 DOM 提取结构化数据,零点击零坐标(midscene web.query / 纯 HTTP+LLM;
                服务端渲染站走纯 HTTP,SPA 走离屏渲染;原报告 21 个交互失败在此层整体消失)
L3 浏览器模拟   动作执行 + 读取的最后手段:A1 确定性 DOM 操作(文档 04-07)优先,
                A2 Midscene 视觉兜底(每步限一次);后台无头执行,用户默认不可见
L4 受控浮出     仅登录、人机验证、下单确认三种触发,仅驻车;细节见下节浮出协议
```

**与文档 14 步的对应**:L1/L2 站点跳过 04-08(搜索→详情由数据直出,对象编号天然绑定);
09-14(加购校验/用户确认/回执核对/断连恢复)全部通道共用。继承铁律见 `sites.config.json` 的
`rules`:行驶挂起不渲染网页、403 即停不重试、人机验证不绕过、加购仅执行一次、副作用动作
断连后只查回执不重发、requestSubmit 仅搜索禁交易、登录态存车机浏览器车主档案(不导出 cookie)。

## 部署拓扑(现阶段:本机 PC = 云端)

```
本机 PC(模拟云端)                        车机浏览器(执行面,唯一用户可见层)
├─ 编排 / 任务状态机                        ├─ 登录态、加购、预约表单、下单确认
├─ L1 官方 API 搜索(key 在此申请使用)      ├─ 意向单 URL 在此打开执行
├─ 意向单 / sites.config 版本管理与下发     ├─ 浮出协议四触发(登录/二维码/验证/下单)在此屏发生
├─ Midscene 驱动(web.query / connect)     └─ 行驶挂起门闸:车端强制,挂起态拒绝云端一切动作指令
└─ 模型 API 调用(豆包/Gemini)
        │                                        ▲
        └─── CDP connect(JDO Browser URL/token)──┘
             开发期:adb 驱动平板浏览器(android 通道顶替)
```

红线:云端(PC)不持有用户会话与凭据,登录态只在车机浏览器 profile;CDP 给的是控制权不是数据。
行驶挂起由车端订阅车速信号强制执行,云端不自觉也不行;演示阶段用模拟开关,台架接真信号。
上台架后"云端"从本机迁正式服务器,只改部署不改架构。

## 浮出协议(浏览器默认后台,三种情况才可见)

后台载体:离屏 WebView / 无头浏览器,**同一会话贯穿任务**;浮出 = 把同一 WebView 提到前台,不开新窗口——
登录态落在后台会话里,浮出结束收回前台即可续跑。

| 触发 | 交互方式 | 助手行为 |
|---|---|---|
| 表单型登录 | 浮出**局部页面**(仅登录表单区域),用户本人填写 | 冻结任务版本、清空动作队列;停止读屏/截图/输入监听,**不读取所填内容**;提交后核验登录态,收回续跑 |
| 二维码型登录 | **截取二维码区域图片,推送到车机屏**(卡片/通知) | 轮询登录态变化;用户手机扫码完成后自动收回续跑;凭据全程不经助手 |
| 人机验证(DataDome/Turnstile/reCAPTCHA) | 整页浮出 | 用户完成后核验,收回;不绕过、不留存验证内容 |
| 下单/支付确认 | 确认摘要(文档 11)+ 最终提交页浮出 | 加购仅执行一次;提交按钮由本人按下 |

交接物:意向单 = 商品/店铺 URL + 规格快照 + 存单时价格。L1 站点按对象编号实时复查;
L2/L3 站点复查走同层。加购推迟到用户点"购买"那一刻;提交订单的最后一击留给用户。

## GUI 策略库、锚定复用与云端链路库

页面交互的完整视觉方法论(定位・一级二级下钻・信息提取・锚定复用)与特殊站点策略,
**专门入库维护**:`sites/strategies.md`;特殊站点名单(只有名字,机器可查):
`sites/special-sites.json`——操作任何站点前先查名单,命中即按该站策略执行,未命中走通用方法论,
真实校准一律回流策略库。锚定换算实现:`src/anchors/store.mts`(比例是资产,像素是推导值,
`px = ratio × 当前分辨率`,跨机跨分辨率直接算,自测通过)。
**云端操作链路库**:`db/ops.sqlite`(chains / steps / methodologies 三表,`node:sqlite` 零依赖):
每个动作一行(机型/分辨率/网站/目的/浏览器/策略/模型/坐标/比率锚/前后截图/取值/失败源/token),
入库命令 `node scripts/harvest-run.mts <runId> <site> …`——失败案例同样入库供学习,
后续模型可在库上形成新方法论再回写闭环(`methodologies` 表,当前 v1 生效)。

## 当前阶段(L3 兜底验证,基于 Midscene 1.20.1)

三通道(`midscene.config.ts`):

| 通道 | 驱动方式 | 用途 |
|---|---|---|
| `android` | adb 驱动设备(截图+控件树,屏级) | 平板/车机整机兜底,跨 app、系统弹窗也能处理 |
| `connect` | CDP 桥接车机 JDO Browser | **台架 8255 主通道**,带 DOM 上下文,grounding 更准 |
| `web` | Playwright + 系统 Edge(本机) | 不依赖设备,开发 L2 适配器用 |

首验站点:

| 站点 | 模式 | 说明 |
|---|---|---|
| Yodobashi | 简单 | 无 key、搜索页服务端渲染,curl 可直连 |
| 星巴克商品商城 `product.starbucks.co.jp` | 中 | 卖货站(2026-12-17 15:28 观测搜索服务故障、加购入口未见——**均待复测,勿当站点性质**);PC curl 200 无 DataDome;链路档案 `sites/evidence/product.starbucks.co.jp/dossier.md`(坐标/操作/截图全留,供后续模型学习优化) |
| 星巴克礼品卡 `store.dsc.starbucks.co.jp` | 困难 | **DataDome 防护**(与原报告 Tabelog 同族);Cashstar 驱动的电子礼品卡平台,非通用电商,仅作真机可达性/过挑战探测 |

域名勘误(2026-12-17 真机实测):`store.starbucks.co.jp` 是**店铺检索页**(找店),不是商城;
`store.dsc.starbucks.co.jp` 也不是通用商城,而是**电子礼品卡平台**(Cashstar)——通用商品商城为
`product.starbucks.co.jp`(主站 www.starbucks.co.jp 商品链接指向)。旧结论"商城=store.dsc"是
403 拦截时代无法验证页面内容时的误判。

## 跑测(下午·小米平板)

```bash
cd /d/Project/jdo-shop-agent
adb devices                 # 确认平板在线(USB 或 adb connect <IP>:5555)
npm test                    # 跑全部用例;先看 yodobashi-smoke 再看主链路
```

用例口径与原报告一致:**到达匹配商品详情即停止,不登录、不加购**。
每步证据(截图/动作/模型判定)落在 `midscene_run/`,报告可视化:`midscene-test report`。

冒烟跑不过时的排查顺序:
1. 平板浏览器手工打开 https://www.yodobashi.com/ —— 不通是网络出口问题(原报告 403 组同因),不是自动化问题
2. `adb devices` 看设备;`ANDROID_DEVICE_ID` 是否与串号一致
3. 模型 key/额度(豆包 Seed,注意 `MIDSCENE_MODEL_FAMILY` 必须显式指定):`npm run check:model` 直连一次并按报文分类——
   429 SetLimitExceeded=安心体验模式到量、模型服务已暂停,自动打开「开通管理」页去调量/关闭;401=key 失效,带去 API Key 页。
   `npm test` 已默认先跑该预检:被拦会直接带你去续费/调整页,而不是挂一堆用例让人猜(不想自动开浏览器加 `--no-open`)

## 上台架(8255)切换清单

1. `.env` 的 `ANDROID_DEVICE_ID` 改为车机 `IP:5555`(或串号),确认 `adb connect <车机IP>:5555` 通
2. 若走 JDO Browser CDP 主通道:填 `MIDSCENE_CONNECT_URL` + `MIDSCENE_CONNECT_TOKEN`,
   用例从 `cases/android/` 复制到 `cases/connect/`(namespace 从 `android.*` 改为 `connect.*`)
3. 模型端点指向台架可访问的网络(云端 API 或局域网模型服务)

## 路线图(本仓库内按顺序做,每步保持可运行)

1. [当前] L3 兜底链路:Yodobashi 平板 → 台架
2. UC3 语音链路在车机/平板浏览器验证(监听改绑 `0.0.0.0` + host 白名单已做:回环/私网/Tailscale 段,2026-12-17)
3. L1 搜索层:按 `sites/sites.config.json` 的 api 通道逐站申请 key、核实端点后录入;统一搜索结果 JSON + 意向单存取(对象编号绑定,文档 08-09)
4. L2 DOM 提取层:`cases/web/yodobashi-dom-extract.yaml` 跑通后逐站归档 readTier(服务端渲染站纯 HTTP,SPA 站离屏渲染)
5. L3 A1 段:Yodobashi 确定性加车适配器(先在本机 `web` 通道开发,再上车机)
6. L4 浮出协议:登录态校验、表单/二维码双模式浮出、失效即引导重登
7. 编排层(文档 01/03):语音槽位抽取(规则词典优先)、任务状态机(执行/等待/挂起/交还/结束)、行驶信号订阅与挂起恢复

## 合规红线(交付口径)

- 自动化止步于"加车完成";提交订单、支付由用户驻车确认
- 行车中允许 L1–L3(读操作+可逆加车);提交订单默认仅驻车
- 所有带副作用操作写审计日志,可随时中止;不做 cookie 机器保活,登录态"校验+失效重登"
- 第三方 API(官方 key/内部接口)均需写入合规清单;直连内部接口有 ToS 风险,交付前标注

## 环境要求

- Node `^20.19 || ^22.12 || >=24`(当前开发机 v24.19.0)
- adb(SDK 自带,`.env` 里 `MIDSCENE_ADB_PATH` 指向)
- 设备:小米平板 8 Pro(模拟车机)→ SA8255 台架
