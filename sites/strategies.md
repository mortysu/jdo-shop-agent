# GUI 完整视觉策略库

> 本库是仓库级资产:页面交互的完整视觉方法论(定位・层级下钻・信息提取・锚定复用)+ 特殊站点策略。
> **执行规则:操作任何站点前,先查 `sites/special-sites.json`(名单只有名字)——命中即按本库§3 该站策略
> 执行,未命中走§1 通用方法论。** 每次真实校准(按钮实际文案/加载时序/域名勘误/页面结构)必须回流本库;
> 名单与策略分开:名单只做"是否特殊"的快查,具体策略全在本库。
> 锚点数据(比例)另存 `sites/anchors/`(见§1.1),换算实现 `src/anchors/store.mts`。
> 来源注记:L1-L4 混合定位、SoM 编号交互、执行安全三闸、区域分层识别等技法吸收自
> Opensky 源码分析(2026-12-17,Codex 线程《解析 Opensky 的点击与区域识别原理》;
> 其 Windows 端走 UIA/Win32 点击,与本仓 adb/浏览器执行面不同,判定与安全逻辑通用)。

## 1. 通用视觉方法论(默认策略)

### 0) 前置:站点判定
- **战役优先级(用户口径 2026-12-18,替代 12-17 的「GUI 先行」):每站按 API → DOM 爬虫 → GUI 逐层降级**,
  前层拿到数据即停(最快链优先);GUI 跑通后**习得坐标与点击步骤**入库入锚点库,之后按这套重录经验复跑,
  边跑边记录。12-17 的「GUI 先行」口径就此作废,省钱链不再是"补充"而是默认首选层。
- 查特殊名单 → 命中:载入该站策略(§3);未命中:本节通用流程
- 站点性质先定型:通用电商 / 商品目录 / 预约站 / 礼品卡平台 / 找店页——**性质决定链路形态**
  (星巴克教训:把礼品卡平台当通用电商,用例整条瞄错对象)
- **简单指令本地直出**(L1,零模型零截图):滚动/返回/按 ESC/开浏览器/点编号这类,
  本地规则解析直接执行(Opensky 实测语音滚屏中位 266ms);已锁定锚点的确定性复用也属此层
- **成功优先选择器(跑站前必查)**:`findRecipe(site)`——按方法论优先级从先到后,取该站
  **最新成功链**作菜谱(含路径/坐标/比率锚/图引用);**失败链永不作为候选,只留记录**;
  无菜谱才走通用方法论新分析。**图匹配复用**:当前截图 visual_key 命中该站成功链历史图
  →直接取旧坐标(`px = ratio × 当前分辨率`),跳过模型定位,不重复分析
- **习得→重录闭环(用户口径 2026-12-18)**:GUI 首析成功 → `scripts/harvest-run.mts` 收坐标/步骤
  入云端库 → `scripts/lock-anchors.mts` 按比例锁锚(`sites/anchors/`)→ 复跑(MIDSCENE_CACHE 回放)
  边跑边记录。実測曲线(楽天搜索链):12-17 首析 185.8k token → 缓存回放 81.3k → 12-18 稳态 **6.6k/轮**
  (plan+locate 全回放,模型只剩终态判断);跨机复用走锚点库(ratio 资产),会话内回放走缓存
- **标签制图库(每次访问每站每标签一张)**:
  - 标签 = home/list/detail/popup/loading/intermediate(由引用步骤的目的推断,结果导向);
    同一访问内同标签归并到本 visit 正本;**跨访问可新增**(下次页面可能变化),新增时与历史正本
    对比,把历史链上的锚(元素描述+比率坐标)记为 `tag_references` 的**优先参考尝试点**
  - 新图入库前三级对比(筛选优先,一致不入库只记经验):**换算经验**(visual_key→正本,
    image_conversions,hits 记复用)→ **视觉指纹** → **同访问同标签**;字节不同但结构一致的
    一律记换算经验,不存文件
  - **坐标校验式提问(省 token 定位)**:`buildAnchorQuestions(site, tag, 当前分辨率)` 生成
    「"<元素>"是否在 (px, py)?」(px = ratio × 当前分辨率)——拿换算后的坐标去问,代替开放式
    grounding;模型答 yes 即直接执行,答修正坐标则更新锚
- **统一路径字段(字段同构,靠 strategy_type 区分,不建多表)**:chains.path + chains.strategy_type:
  gui=第一步打开什么网站(URL);crawler=DOM/选择器路径(配 llm_extract+extract_params);
  api=连接端点(配 api_used)
- **云端操作链路库(`db/ops.sqlite`,本机=云端)——库铁则**:
  - **chains 只新增**:同 run 已在库即跳过,不删不覆盖(历史永在);
  - **methodologies 只逻辑删除**:每个版本带 priority,更好的登顶(降旧版为 fallback,记 replaced_by),
    旧方法延后作兜底,**永不物理删除**;
  - **steps 与 images 强关联**:图 id = 内容哈希(= 文件名),精确去重;另记 visual_key(视觉指纹),
    仅分辨率差异的图归同一指纹组(不删行,只标注);steps 记当时分辨率(shot_w/h)与坐标,
    ratio_x/y 预计算供换机复用;
  - **DOM 爬虫链必须记**:所用 LLM(llm_extract/llm_used)+ 爬取参数与数据(extract_params/extracted_data);
  - **API 链必须记**:什么网站什么 api 什么参数(api_used);
  - 每条链路一行 chains(机型/分辨率/网站/目的 shopping|reservation/浏览器/通道/策略/模型/
    方法论版本/状态/**失败源**/token);**每个动作一行 steps**(指令/定位描述/坐标/矩形/输入值/
    取值/模型思考/前后图 id/耗时/token/raw 兜底)
  - 入库:`node scripts/harvest-run.mts <runId> <site> --status … --failure-source … --llm-extract … --api …`;
    失败案例同样入库(状态=失败+失败源,是学习材料);人读档案与截图在 `sites/evidence/<site>/`,
    总档案 `dossier.md`——**一次未见 ≠ 站点性质**,瞬时故障必须标注观测时间,被证伪结论显式撤回保留原文

### 1) 定位(Locate)
四级骨架(能用左就不碰右;吸收自 Opensky,其结构化层按通道解析——**不是 a11y 与 DOM 比开销,是谁在那**):
1. **本地规则直出**(L1):简单指令与已锁定锚点,零模型零截图
2. **结构化数据层**(L2,按通道取原生层):
   - **web/connect 通道 → DOM 最优先**:A1 确定性选择器 + `getBoundingClientRect` 精确矩形 +
     `elementFromPoint(中心)` 验遮挡(部分遮挡时矩形内多点采样);浏览器 a11y/ARIA 只是 DOM 的
     语义投影视图——喂模型降噪用,不是操作入口
   - **android 屏级通道 → a11y 控件树最优先**:原生界面/跨 app/系统弹窗**没有 DOM**,控件树是
     唯一结构层(中心点 = rect 左上 + w/2、h/2;筛 button/link/tab/radio/checkbox/menuitem/switch;
     实践量级:查前 128 控件、给模型提示 ≤48 项)
   - 开销真相:同在浏览器时 DOM 查询最便宜;安卓 `uiautomator dump` 反而慢(常 1~3s)——
     排序由**通道可用性**决定,不是 a11y 更省
3. **编号交互 SoM/Set-of-Mark**(L3):候选元素打编号覆盖显示,模型只回 `elementId`,
   程序按编号取真实元素执行(≤48 个编号、20s 有效期、执行前重验:isConnected + 未禁用 + 中心可达)。
   **模型负责理解,程序负责定位与执行**——浏览器场景最推荐档,比裸坐标稳且省
4. **纯视觉定位**(L4,最后手段):模型看截图给坐标——首析成功即转锚(见下)

**锚定复用(定比例・锁像素・跨机复用)**——A2 的降本替代:
- 首析成功 → 目标位置**按比例入库**(`sites/anchors/`,三级键 站点×页面×元素),不存裸像素
- 换算唯一入口:`px = ratio × 当前分辨率`(实现 `src/anchors/store.mts`);
  跨机跨分辨率直接算,像素是推导值,比例才是资产
- 模型原生坐标多为 0~1000 千分坐标(Opensky 同口径):收割时 `ratio = coord / 1000`,
  与本库 [0,1] 比率互操作无歧义
- 落点后**必须廉价校验**(a11y 文本 / DOM 变化 / 局部特征),校验不过记 miss;
  连续 miss ≥ 2 判锚失效 → 回退 A2 模型重析一次 → 更新锚(自愈)
- 分工:`MIDSCENE_CACHE` 是会话内回放(不跨机);锚点库是仓库资产(跨机跨设备)

**执行安全三闸(点击前中后,吸收自 Opensky guard/review 机制)**:
- **点击前・局部像素比对**:观察与点击之间页面可能已变(弹窗盖住原按钮,坐标没变内容变了)——
  落点附近截小区域(Opensky 取 ≤240×108)前后比对,容忍压缩/光标级小差异,超阈值即暂停不点
- **点击后・验证闭环**:点击后重截图;落点附近无变化 → 等 ~120ms 再看一次;仍无变化 →
  **标记"未验证",不盲目重试**;原生调用超时也**不补第二次点击**(第一次可能已生效)——
  与本仓铁律同源:加购仅执行一次、副作用断连后只查回执不重发
- **遮挡检查**:中心点 `elementFromPoint` 必须命中目标自身或其子元素,否则视作被遮,拒绝点击

**输入执行(机侧灌入铁则,用户口径 2026-12-17)**:搜索词等文本一律**传给机侧灌入**
(`android.input` 的 locate+value/setText/剪贴板粘贴),**禁止键盘逐字模拟**——键盘+IME 模拟是
长路且非确定性(チェア 实测:偶发成功后复跑 8m27s 多轮全败,#20 留证);
真人式"打字"观感只属演示层,执行层永远选注入。

**有界等待(时序铁则)**:
- 页面经代理/出口加载 10~15s 是常态,**断言前必须 waitFor**(45s 封顶/3s 轮询),禁止裸断言抢跑
  (Yodobashi 教训:断言 8s 抢跑,页面 13s 才渲染,3 次误判"空白")
- 等待条件写成「终态任一」形式:目标内容 **或** 验证/错误页出现即到位,再由断言判定是哪种——
  被拦时不干等(Yodobashi 教训:等"首页加载"会永等,等"首页或验证页"才收敛)

### 2) 层级下钻(统一 GUI 步骤模板 S1–S10,购物/预约通用,到详情即止)
> 链路是**固定的**,无论什么网站都是同一套步骤;每步有目的+判定,**哪步出问题记录到该步并修它**,
> 不换整链(用户口径 2026-12-17)。问题登记与本表同源,实测留证号见 chains#。

| 步 | 动作 | 目的 | 判定(过了才进下一步) | 已知问题 → 解法(实测) |
|---|---|---|---|---|
| S1 | 打开主页 | 到站 | waitFor 首页可见(非空白/非弹窗) | 残留标签抢焦点/会话恢复竞态 → `pm clear`+条件关首启弹窗(#14/#16/#21) |
| S2 | 定位搜索框 | 找入口 | 搜索框可见 | 外层容器≠输入框,认 input 本体(楽天教训) |
| S3 | 点击搜索框 | 焦点进框 | 光标在框内/键盘弹起 | — |
| S4 | **粘贴关键词** | 词进框 | — | adb 按键路径落不了 WebView 框 → **yadb 灌入**(`MIDSCENE_ANDROID_IME_STRATEGY=always-yadb`;原语实测 chair/チェア 双通) |
| S5 | 回读确认 | 输入完成 | 框内显示关键词 | 未显示=粘贴失败,换手段不硬闯(#23) |
| S6 | 提交 | 跳列表 | 标题/URL 变为结果页 | Enter 落点含糊(飘地址栏,#22)→ 焦点确认后再 Enter,或点站内搜索按钮 |
| S7 | 列表确认 | 列表就绪 | ≥1 卡片名+价可见 | 渲染时序(Angular 水合双渲染)→ waitFor 渲染条件,别裸断言(#19) |
| S8 | 选目标 | 锁定对象 | 卡片名匹配关键词 | 多候选/配件混淆 → 主品类核对,必要时问用户(Dinos 教训) |
| S9 | 进详情 | 到详情 | 详情标题=卡片名 | — |
| S10 | 详情确认 | 终点 | 名称+价格+按钮可见 | 配送/区域面板遮挡 → 只关不改设置(#17);授权类交用户 |

**两条链路设计原则(用户口径)**:
- **以果导因(最高原则)**:每步都有目的——找搜索框→目的是**输入**;输入成功→目的是**跳到列表页**;
  到列表页→目标是**详情页**。手段为目的服务,按优先级切换不卡壳:机侧灌入优先,键盘打字只是兜底;
  **日文不可注入立刻切英文关键词**;同一失败手段不反复重试(#20 键盘逐字模拟 8m27s 卡壳为反面教材)
- **车机域约束**:行驶中用户不能浏览分类——输入=语音转关键词,搜索框链(S1–S10)是唯一默认形态;
  分类导航等偏离都是回退变体,须记录原因,且仅限驻车或纯读场景

**下钻细节补充**:
- 二级选目标用「稳定锚 + 序号」(如"第 1 个匹配卡"),点名称或图片进详情
- **区域分层识别**(大页面降本提准,吸收自 Opensky):先按语义分区(HTML 语义标签 nav/main/aside、
  ARIA role、矩形空间关系、滚动容器),区域内部再编号——「区域D订单2的编辑=#14」比平铺六个
  「编辑」按钮可靠得多;模型收区域树而非全量元素(2000 个 DOM 不必全发)
- **详情页**:校验标题与卡片名一致、价格在位;**弹窗/面板先处置**(可关闭的只关不改设置,
  需用户选择的留证暂停);终点按站点性质与实际文案断言(见§1.3)
- 每级落点先校验再前进;校验不过即停留证,**不猜不硬点**

### 3) 信息提取(Extract)
- 列表:先报总量,再提取前 N 卡(名称/价格/链接);价格保留原文格式(円/税込等表述)
- 详情:标题/价格/按钮文案——**一律按页面实际文字断言,不预设字典**
  (Yodobashi 教训:预设「カートに入れる」,实际「ショッピングカートに入れる」,链路全通仍误判失败)
- 敏感字段(验证码/手机号/取件码)不上屏不进模型,引擎侧先脱敏(同 README U1 口径)
- 提取结果零幻觉校验:链接域名必须落在当前站点域内(web DOM 提取用例口径)

**浏览器能力映射(web/connect 通道,吸收自 Opensky 桌面版对照)**:
桌面 a11y 树 → DOM/ARIA;控件矩形 → `getBoundingClientRect`;命中检测 → `elementFromPoint`;
按钮调用 → `HTMLElement.click()`;输入模拟 → CDP/Playwright;变化检测 → `MutationObserver`;
编号覆盖 → CSS/SVG overlay。注意 `.click()` 的 `isTrusted=false`——依赖真实用户激活的站点会拒绝
合成点击,此类站走 CDP/Playwright 真实输入(midscene web/connect 通道天然满足)。

## 2. 环境注意(全站通用,当前出口)
- **PC 双通道矩阵(2026-12-18 实测校准,决定各站 API/DOM 层走哪条)**:
  - **undici 直连(Node fetch,HTTP/1.1,系统 DNS 走 fake-ip 入 TUN)**:yodobashi ✓(flaky,
    ECONNRESET↔200 交替约 50%)、rakuten top+search ✓(同样 flaky)、starbucks product ✓(稳)、
    starbucks store 403(DataDome,预期)、`*.cloudfront.net`(starbucks common资源域)RST 直连死
  - **Chromium(Playwright+Edge)**:rakuten top+search ✓(12~21s 慢)、yodobashi 全死
    (h2=ERR_HTTP2_PROTOCOL_ERROR、`--disable-http2`=超时、真实 IP `--host-resolver-rules` 也超时)
  - **通道指纹差异是真实的**:Akamai 拦 schannel curl(12-17 已证)但不拦 undici;隧道域规则掐
    Chromium 的 yodobashi 连接但不掐 undici——**每站每层先测通道,别拿一条通道判全站**
  - **瞬断窗口(2026-12-18 11:23~11:25 观测)**:undici 与 Chromium 同时全死约 2 分钟后自愈;
    `browser.open` 已加有界重试(3×间隔 3s,midscene.config.ts),单次连接失败≠整链失败
- **平板 adb curl 通道(PC 节点死期间的 API 层替代,2026-12-18 实测)**:PC 出口全死时,
  `adb -s <平板串号> shell curl -A '<UA>' <url>` 借平板网络直探——HPB/Tabelog SP/星巴克主站
  全通(60KB~848KB);配 `adb pull` 回 PC 本地解析(MSYS_NO_PATHCONV=1 防 Git Bash 转译 /tmp)。
  特性注意:移动 UA 会把 tabelog.com 302 到 s.tabelog.com;PC UA 可取 PC 版表单(SP 版搜索表单
  JS 渲染拿不到)。「我的网络死了」≠「站点不可达」,换条活通道再判。
- **run 前置清场(android 通道)**:多次 am start 累积浏览器标签页,残留标签可能抢占焦点
  (实测:Qoo10 探针页顶掉 Nitori 新标签,chains#14 留证)——链路 beforeEach 一律
  `android.runAdbShell: am force-stop com.android.browser` 再 openUrl,保证单标签干净态。
  **副作用**:清场失暖缓存,**冷加载经代理要 45~60s+(Nitori 实测,chains#15)**——
  清场后的 waitFor 上限用 **120s**/5s 轮询(暖态 45s 已够,统一 120s 最稳)
- **出口判定必须用真实通道**:`www.rakuten.co.jp` 对 curl(schannel TLS)返回 Akamai
  "Reference" 拦截页,同一出口 Playwright+Edge 直连 200、真实输入框在位(2026-12-17 实测)——
  curl 结果只作留证,**不可作"不可达"判定**;CDN 按 TLS 指纹放行,真实浏览器才是判准
- PC 侧对 `www.yodobashi.com` 走 fake-ip DNS/HTTP2 域规则:curl HTTP 000、
  Playwright `ERR_HTTP2_PROTOCOL_ERROR`(真实通道也拦,与 rakuten 的 curl-only 拦截不同类)
  ——PC web 层用例维持留证,待代理放行;换节点重试=新链入库(chains 只新增)
- 平板侧当前出口可达日本电商(Yodobashi/星巴克 product/Amazon 实测);`item.rakuten.co.jp` 域在
  PC 出口被拦(ERR_HTTP2,代理域规则),search 域可达——域名级差异,不是站点级
- **当前出口 IP 被部分站 WAF/CDN 拉黑(换节点重试候选,留证)**:
  - `www.biccamera.com`:遮断页「通信に問題があるためアクセスを遮断しました」
    (Case 0.beda2317.1797495496.78f4eba,Client IP 141.11.131.85)——焦点类用例待换节点
  - `joshinweb.jp` / `zozo.jp`:**真浏览器级** Akamai Access Denied
    (Reference #18.547a4668…/#18.dbd5d717…,errors.edgesuite.net)——与楽天 curl-only 拦截不同类,
    真通道也不通,换节点重试;ZOZOTOWN 的「加载等待耗尽」类用例同理顺延
  - 同批实测可达:`www.amazon.co.jp`(12~25s 出内容,waitFor 铁则必要)、`shopping.yahoo.co.jp`(秒开)、
    `www.nitori-net.jp`(ニトリネット商城;注意 `www.nitori.co.jp` 是**企业官网**不是商城)
  - 追加换节点候选(2026-12-17 平板实测):`www.qoo10.jp` 连接被关(ERR -100)、
    `www.yamada-denki.com` TLS 协议不可达(-113);`yamada-web.com` 是同名设计公司,非山田电商

## 4. 弹窗知识表(用户口径 2026-12-18:知道哪个站什么时候弹什么窗,本身就是值得学的经验)
> 弹窗是可点的:处置动作=确定性坐标(锚),同一站同条件复现即直接点,不再交给模型分析。
> 处置铁则:可关闭的只关不改设置;需用户选择的(授权/验证)留证暂停交用户。

| 站点 | 弹窗 | 触发条件 | 处置 | 锚(ratio,tap) | 留证 |
|---|---|---|---|---|---|
| tabelog.com(SP) | 言語選択(语言选择) | **首次访问**(cookie 无) | 选 日本語(日文站语境=确认) | 日本語钮 (0.498,0.768) | chains#46 败因+#47 复通 |
| beauty.hotpepper.jp | 页面浮层(带右上角叉) | GUI 链中偶现 | 点叉关闭 | 右上叉 (0.788,0.354) | chains#45 步骤留证 |
| www.amazon.co.jp | 配送地址弹窗 | 详情页常驻 | 只关不改设置 | — | 12-17 chains#12/#13 |
| www.nitori-net.jp | 配達先住所面板 + 浏览器首启协议 | 详情页 + pm clear 后首启 | 閉じる/同意(仅首启) | — | 12-17 chains#17/#21 |
| www.qoo10.jp | 促销浮层 | 首访 | 关浮层后重定位搜索框 | — | v2 批注 |
| store.dsc.starbucks.co.jp | DataDome 挑战(非弹窗,防护页) | 无头/直连访问 | **不可点**——交真实浏览器档案(bridge) | — | chains#25 |

**使用方式**:跑站前查本表——命中弹窗条件 → 直接按锚坐标点(本地规则直出,L1 层),
模型只处理表外的新弹窗;新弹窗处置成功后**必须回填本表**(弹窗也是锚点资产)。



## 3. 特殊站点策略(名单命中后载入)

### beauty.hotpepper.jp(ホットペッパービューティー・用户三优先站 2026-12-18)
- **性质**:美容沙龙搜索・线上预约平台(预约类,规模最大)
- **L0 API 直搜已通(chains#42,2026-12-18)**:`GET /CSP/bt/salonSearch/search/?freeword=<URL编码关键词>`
  → 200/226KB 沙龙列表;列表元素 `h3.slnName` 下 a 链 `/slnHxxxxxx/`;PC 版表单在首页
  `indexActionForm`(freeword 输入框),SP 版搜索表单 JS 渲染(curl 拿不到,PC UA 取表单)
- **通道**:PC 节点死期间经**平板网络 adb curl** 通(通道技巧见§2 附注);GUI 链用例
  `cases/android/hotpepper-beauty-search.yaml`(搜索→列表→沙龙详情,到详情即止)

### tabelog.com(食べログ・用户三优先站 2026-12-18)
- **性质**:老牌美食点评/预约平台(预约类,覆盖最广;人机验证风险站)
- **L0(chains#43)**:移动 UA 302 → **s.tabelog.com**(?format=html)848KB 全量可达;
  搜索表单 action=`s.tabelog.com/rstLst/`(sa 区+sk 词),但 `?sa=&sk=` 与路径式
  (tokyo/rstLst/词/ 等)3 种猜测 404/无效——**参数组合待 GUI 现场反解**;
  12-17 v2 败因=人机验证拦(遇验证页留证即停,不硬闯)
- **GUI 链**:`cases/android/tabelog-search.yaml`(SP 站→搜索→列表→店详情)

### www.starbucks.co.jp(星巴克主站・线上商店・用户三优先站 2026-12-18)
- **性质**:官方主站;线上商店=主站 `/onlinestore/` 路径(98KB),商品分类落 **product 域**
  (beans/corecoffee/seasonal/reserve/origami/via 链接实证)
- **域名勘误(2026-12-18 二连)**:`store.starbucks.co.jp` = **店舗検索(找店页)**,title 实证——
  既不是网店也不是礼品卡;旧策略库"找店页"结论复证成立。礼品卡=store.dsc,商品目录=product,
  网店入口=主站 /onlinestore/ → product 域分类
- **L0(chains#44)**:主站 84KB + onlinestore 98KB 均可达(平板网络);GUI 链
  `cases/android/starbucks-onlinestore.yaml`(分类下钻→商品详情,复用 12-17 product 域平板链形态)

### store.dsc.starbucks.co.jp(星巴克礼品卡平台・困难站)
- **性质**:Cashstar 白标**电子礼品卡平台,非通用电商**;undici 直连也 403(DataDome 防护,chains#25
  2026-12-18 复测)——curl/undici/Chromium 无痕全拦,唯一 GUI 通道是 bridge(用户真实浏览器档案)
- **bridge 通道环境锁(2026-12-18,chains#39)**:bridge io-server 端口**硬编码 3766**,而本机
  WinNAT 保留段 3725-3824 盖住该端口(netsh excludedportrange 实证)→ `EACCES permission denied`;
  上游无 env 覆盖,修复=管理员 `net stop winnat`(重启保留段)或上游改可配置;**在修复前
  bridge 用例起不来,store.dsc 可达性验证顺延**
- **GUI 策略**:只做可达性/过挑战验证——真机浏览器可达(2026-12-17 实测,无验证弹窗);
  落地即 Digital Starbucks Card Gift 页(Seasonal/Birthday/Thank You/Congratulations 分类,
  Powered by Cashstar),**没有搜索框**,不做商品搜索链
- **域名勘误**:主站 www.starbucks.co.jp 的商品链接指向 product 域(见下);store.starbucks.co.jp
  是找店页。旧结论"商城=store.dsc"是 403 时代无法验证内容的误判(已同步 README)

### product.starbucks.co.jp(星巴克商品商城)
- **性质**:卖货站(**2026-12-17 观测:搜索服务故障中**);PC undici 直连 200 无 DataDome(chains#24)。
  完整链路档案(坐标/操作/截图/撤回记录):`sites/evidence/product.starbucks.co.jp/dossier.md`
- **15:28 搜索故障观测(已撤回"永久关闭"说法)**:真机搜索 VIA → 站点提示"自由词搜索暂不可用"
  ——**瞬时故障,待恢复复测**(SSR 搜索接口 PC 侧当时仍有数据返回)
- **域名勘误(2026-12-18)**:`/search/` 路径=**アレルゲン・栄養成分・原料原産地情報検索(过敏原/营养检索)**,
  不是商品搜索(12-17"PC 搜索框可用=SSR search 页"的说法与实测不符,待复核其具体 URL);
  自由词搜索输入框 `#search-keyword` 在 `slideAreaSP` 折叠面板(**SP 专属**,PC 视口无搜索入口,
  1280 与 414 视口实测均不可见——chains#30/#33);提交逻辑在 cloudfront common.js(直连 RST,
  需隧道内抓包反解,真实搜索端点待发现)
- **VIA 关键词陷阱**:搜索结果里 grep 到的 "VIAMO" 实为导航分类「クラフトカクテル|ARRIVIAMO™」
  (craft cocktail 饮料线)链接,不是商品——自由词命中需剔除分类导航项
- **GUI 策略(实测链路,2026-12-17 15:34 全链到详情页)**:メニュー → ドリンク →
  クラフトカクテル|ARRIVIAMO™ 分类页 → 商品详情;终态 = 商品名 + 日元价格(加购按钮位置待复测,
  15:36 观测未见——勿因一次未见下"不卖货"结论);PC 等价链 `cases/web/starbucks-product-pc.yaml`
- **PC 深链 403 勘误(2026-12-18,chains#37/#40)**:PC Chromium 下分类下钻两次均败——
  クラフトカクセル分类页**无商品列表**(模型滚底未见)、エスプレッソ分类页**403 被服务器拦**
  (模型自述留证);顶页/メニュー/ビバレッジ 入口本身可达——**深链(品类页)被 WAF 掐,
  与顶页可达并存**;换通道候选=平板(12-17 已通到详情 5750円)/换节点重试(新链入库)
- **MIDSCENE_CACHE 回放漂移证据**(15:39):缓存重放跳过分类列表态直落商品详情——
  缓存复用必须逐步校验,锚点库(sites/anchors)是更可靠的确定性复用方案

### www.rakuten.co.jp / search.rakuten.co.jp(楽天市場)
- **性质**:通用电商;top 与 search 域共用页头搜索组件——**真实输入框**:
  `input[type=search] name=sitem id=common-header-search-input`(editable,placeholder キーワード検索)。
  「输入节点不可编辑」类失败=点到外层容器/弹窗,认准这个 input 本体
- **分层现状(2026-12-18,API→DOM→GUI 口径)**:
  - L0 API(undici 直连):top+search 均可达(chains#26/#27),但 **flaky**(ECONNRESET↔200 交替);
    SSR 搜索页 GET 可直接拿 772KB 结果 HTML,重试包裹后可作最快数据源(需重试,勿单发判死)
  - L1 DOM 爬虫:**15s 全链成功**(chains#29,scripts/dom-crawl.mts):直跳
    `search.rakuten.co.jp/search/mall/wh-1000xm5/` → `a[class*='title-link']` 爬容器价格,
    5/5 条含价,首条 34,146円;零 LLM。XHR 端点发现 12 个(留证,可反哺 API 层)
  - L2 GUI:PC web 链双绿(chains#35 首析 / #36 重录),稳态 6.6k token/轮,1m01s;
    锚点已锁 `sites/anchors/www.rakuten.co.jp.json`(输入框 0.399/0.110,検索钮 0.696/0.110)
- **出口**:curl(schannel TLS)被 Akamai 拦("Reference" 页)——**出口判定必须真实通道**;
  undici(Node h1)不拦、Playwright+Edge 直连 200(§2 通道矩阵)
- **结果页**:价格在折叠下方(DOM 内 142 个价格节点、滚动后 19 卡含円,首屏可视卡常不露价)
  ——列表断言前**先滚动**;到结果列表即止即已超越原失败点
- **链路验证**(chains#9,2026-12-17):真实输入框识别→输入→提交→结果列表 ✓;
  v2 检查表(焦点/元素角色/可编辑状态/输入值)全部留证

### www.yodobashi.com(Yodobashi 电商)
- **加载**:代理出口下 10~15s,**必须 waitFor**(45s/3s 轮询),断言别抢跑
- **PC 通道勘误(2026-12-18,推翻「PC 全拦」口径)**:undici 直连(h1,穿 TUN)**可达且拿到完整 HTML**
  (312~326KB,chains#28)——此前的 fake-ip/HTTP2 拦只针对 Chromium(h2 拦、h1 超时、真实 IP
  直连也超时,chains#31 留证)。**Yodobashi 的 PC 主通道=API(undici)层**;DOM/GUI 层 PC 不可行,
  需平板/真机。undici 同样 flaky(约 50% RST),**必须重试包裹,单发失败只记瞬态**
- **搜索表单结构(API 层素材)**:`#searchForm` action="/" + onsubmit
  `doFilterkeywordSubmit()`(JS 改写目标,GET word 参数不奏效);真实搜索 URL 待 JS 反解;
  suggest API `www.yodobashi.com/ws/suggest/`(GET 有响应,status 202 空,参数格式待校准);
  `ws/api/category/info` POST(分类信息)。XHR 端点清单见 chains#28
- **链路**:顶栏搜索直出 → WH-1000XM5 结果列表 → 详情页
- **文案**:加购按钮实际是「**ショッピングカートに入れる**」(不是「カートに入れる」),
  断言用实际文案或语义等价写法
- 平板/真机链路已全通(2026-12-17:冒烟 ✓,搜索→详情 ✓);PC 用 API 层
