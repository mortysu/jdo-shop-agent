# 经验总结（2026-12-18 全轮，供存 db methodologies/notes）

> 生成口径：API→DOM→GUI 逐层降级实测（用户口径 2026-12-18），17 条链（chains#24–#40）。
> 每条按「现象 → 原因 → 尝试 → 下次打法」四段式，与库内 failure_source 同源。

## 1. 出口与通道（影响所有站，最优先经验）

**现象**：undici 与 Chromium 的可达性按域分裂；换节点后全网连 TCP connect 都超时（UND_ERR_CONNECT_TIMEOUT）。
**原因**：TUN fake-ip 模式下所有流量经节点出站；节点死 = 全部死。Akamai/DataDome 按 TLS 指纹放行：
schannel curl 被拦、undici(Node/OpenSSL h1)不拦、Chromium 看域规则（yodobashi 被掐 h2，h1 也超时，真实 IP 直连同样超时）。
**实测矩阵**（2026-12-18 旧节点）：
- undici：yodobashi ✓(flaky RST↔200 ~50%)、rakuten top+search ✓(flaky)、sbx product ✓(稳)、store.dsc 403(DataDome)、cloudfront 域 RST
- Chromium：rakuten ✓(12~21s)、yodobashi ✗(h2=ERR_HTTP2/h1=超时/host-resolver-rules 真实 IP=超时)、sbx product 顶页 ✓ 深链 403
- 瞬断窗口：11:23–11:25 全死约 2 分钟后自愈（undici+Chromium 双双）
**下次打法**：
1. 跑站前先做「通道体检」（undici+Chromium 各 1 请求，~15s），按矩阵选层：yodobashi→API 层；rakuten→DOM/GUI 层
2. undici 所有请求必须重试包裹（flaky ~50%），单发失败只记瞬态不判死
3. 节点死后别在站上花时间——先换回/再切节点；**换节点实测记录（2026-12-18 用户切换新节点后）**：
   连续 3 轮体检（间隔 30s/60s 收敛等待）undici 对 yodobashi/rakuten/sbx/**google.com** 全部
   `UND_ERR_CONNECT_TIMEOUT`（TCP 连接都建不起来），Chromium rakuten/sbx 35s 全超时——
   **新节点本身不通**（fake-ip 入 TUN 后出不去），比旧节点差（旧节点至少 4 站可达）；
   处置=换回旧节点或再切其它节点，节点活了再重试 sbx 深链 403 与 yodobashi Chromium 各一轮
4. `browser.open` 已加 3×3s 重试（midscene.config.ts）；瞬断窗口 <10s 的抖动可被吞掉

## 2. 楽天（全链通的样板，最快路径证据）

**用时谱**（同关键词 wh-1000xm5）：L0 API SSR GET **0.5~1.2s**（772KB 全量结果，最快）→ L1 DOM 爬虫 **15.4s**（5 条含价，零 LLM）→ L2 GUI 首析 73s / 重录 **61s**（6.6k token 稳态）。
**习得曲线**：12-17 首析 185.8k → 缓存 81.3k → 12-18 稳态 **6.6k/轮**（plan+locate 全回放，模型只剩终态判断）。
**经验**：
- 缓存回放会漂移（12-17 #8 证据：跳过中间态直落详情）——回放链每步仍要校验，锚点库(sites/anchors)比会话缓存更可靠
- 锚已锁：搜索框(0.399,0.110) tap、灌入点(0.399,0.110) input、検索钮(0.696,0.110) tap、结果区(0.480,0.500) swipe，跨机 `px=ratio×分辨率`
- 结果页价格在折叠下方：断言前先滚动（GUI 用例里已固化 scroll 步）

## 3. 星巴克 product（PC 深链 403 + 搜索入口勘误）

**现象**：顶页可达（undici 1.9s、Chromium 顶页 ✓），但分类下钻两次均败：クラフトカクセル→无商品列表（#37）；エスプレッソ→品类页 403（#40，模型自述「请求被服务器阻止」）。
**原因**：WAF 对深链（品类页）拦 PC 出口；顶页/入口放行——**同站分层放行**，不是全站封。另：`/search/` 路径=アレルゲン検索（不是商品搜索，12-17 说法已修）；商品搜索 UI 在 slideAreaSP 折叠面板（SP 专属，PC 414/768/1280 视口实测 input 均 vis:false），提交逻辑在 cloudfront common.js（直连 RST，需隧道内反解）。
**尝试过的死路**：preClick searchBtn（button 版可见可点但面板不开）、a 版 searchBtn、移动视口模拟（isMobile+hasTouch 也不开）、JS 直灌 input.value（无 form 包裹，submit 无效）、`?search-keyword=` 首页参数（返回菜单页无结果）。
**下次打法**：
1. PC 出口此站**只做 L0 顶页级**（1.9s 拿到可达性+菜单结构）；深链走平板（12-17 已通到详情 5750円）或换节点后重试（新链入库）
2. 真要破搜索端点：在 Chromium 里开着页面抓 XHR（网络面板或 CDP），别在 headless 里跟 React 面板较劲
3. waitFor 条件写「列表或错误页任一」（#40 的 403 页被 waitFor 正确收敛，没干等 45s）

## 4. 星巴克 store.dsc（bridge 环境锁）

**现象**：API/undici/Chromium 全 403 DataDome（预期，chains#25）；bridge 通道起不来——`listen EACCES 127.0.0.1:3766`（#39）。
**原因**：midscene bridge io-server 端口**硬编码 3766**（DefaultBridgeServerPort，无 env 覆盖）；本机 WinNAT 保留段 3725–3824 恰好盖住（`netsh int ipv4 show excludedportrange` 实证，Hyper-V/WSL 动态保留）。
**下次打法**：
1. 管理员权限 `net stop winnat && net start winnat`（保留段重排，3766 大概率释放）后重跑 bridge 用例
2. 或给 midscene 提 issue/patch 把端口改可配置（common.mjs 里 DefaultBridgeServerPort）
3. 站点本身：Cashstar 白标礼品卡平台，无搜索框，只做可达性验证；DataDome 挑战通过态只在真实用户浏览器（bridge）里有效

## 5. Yodobashi（PC 主通道=API 层，DOM/GUI 全死）

**现象**：undici ✓（0.7s 拿全页 326KB，#28）但 flaky；Chromium 全姿势死（h2/h1/真实 IP 三杀，#31）；搜索走不了：`?word=` 顶页忽略、`ec/category/search/index.html` 404、`/search/?word=` 返回 **XML 搜索服务**（text/xml，status 1/message 202 空 docs，word/keyword/q/num 变体均空，#38）。
**原因**：隧道对 Chromium 的该域连接掐死（域规则级，非 h2 单独）；搜索表单 `#searchForm` action="/" + `doFilterkeywordSubmit()` JS 改写（真搜索 URL 在外部 js 的 `filterkeywordSubmit` 里，未反解完）。
**下次打法**：
1. PC 侧此站**默认走 undici API 层+重试**；DOM/GUI 等平板或换节点
2. XML 端点 `/search/` 值得继续破参：抓 searchHistory.js/ySgst.js 的完整参数构造（suggest 端点 `ws/suggest/` 同族，`ws/api/category/info` POST 可用）
3. 顶页 HTML 里有全部分类导航结构（无 JS 也能解析），列表页数据可从 API 层直接啃

## 6. 工程层经验（本轮沉淀的工具与坑）

- `scripts/api-probe.mts`（L0）、`scripts/dom-crawl.mts`（L1，自适应 h1 重试+XHR 端点发现）、`scripts/lock-anchors.mts`（习得→锚定）三层工具链已就位，各站复用
- `harvest-run.mts` 补了 Scroll→swipe 映射；lock-anchors 用「Locate 行坐标+下一动作行 kind」配对（动作行本身坐标为 0，别按动作行取坐标）
- anchor verify regex 优先 CJK token（页面实际语言），英文描述词作兜底
- YAML 用例：`options:` 必须缩进在步骤内部（#bfbc6cd3 4.7s 秒败的教训：collection error）
- 平板离线期间 android 用例本地跑不了——「本地跑一样」的等价物=web/bridge 通道（已按此执行）；android 链路差异（yadb 灌入/pm clear 清场）只在真机生效

## 7. 今日链号索引（db/ops.sqlite）

成功：#24(sbx-product api) #26/#27(rakuten api) #28(yodobashi api) #29(rakuten crawler 15.4s) #35/#36(rakuten gui 双绿)
失败（带失败源）：#25(store 403) #30/#32/#33(sbx crawler) #31(yodo crawler) #34(瞬断) #37(sbx 二级无列表) #38(yodo XML 空) #39(bridge 端口) #40(sbx 品类 403)
