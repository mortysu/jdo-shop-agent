# 站点学习后台（第一阶段：只读查看）

> 夏（WorkBuddy 桌面端 Agent）｜2026-12-18

本目录是 `jdo-shop-agent` 的独立只读后台，不改动现有采集器、执行器、测试入口、业务数据库或原始截图。首版只做「站点矩阵 → 站点详情 → S6 动作回放」，数据全部来自只读适配器。

## 启动

环境要求：Node.js 22.19+（当前实测 v22.23.4），零新增依赖。

```bash
# 在仓库根目录
node learn/server.mts

# 或进入 learn 目录
cd learn
node server.mts
```

默认只监听 `127.0.0.1:4318`（可用 `LEARN_PORT` 改端口；`LEARN_HOST` 仅接受回环地址）。

- 真实只读数据：<http://127.0.0.1:4318/?view=matrix&source=sqlite>
- 独立演示数据：<http://127.0.0.1:4318/?view=matrix&source=demo>
- 运行 #3 的 S6 回放：<http://127.0.0.1:4318/?view=detail&source=sqlite&site=www.yodobashi.com&run=3&step=S6&seq=14>

前端已预编译到 `learn/public/assets/`；修改 `learn/web/` 后执行：

```bash
cd learn
npm run build:web
```

## 数据源

| 数据源 | 说明 |
|---|---|
| `sqlite`（默认） | 用 `node:sqlite` 的 `DatabaseSync(..., { readOnly: true })` 只读打开 `db/ops.sqlite`，不 import `openDb`，不建表、不迁移、不写库 |
| `demo` | 独立内存演示数据（`demo-home-only.test` 仅首页通过、`demo-reserve.test` 预约未探索），页面顶部显示“演示数据”横幅，与真实数据完全隔离 |

缺少数据库时页面会提示检查只读数据源，也可切到演示数据。未知 `source` 返回 400。

## 页面能力

- **站点矩阵**：页面顶部用 HTML 表格原生绘制「全站分层总表」（`web/views/overview-table.ts`：深色表头、斑马纹、成功绿/失败红/部分黄、蓝色数值与标签、底部「一眼看懂」；站点×L0 API/L1 DOM 爬虫/L2 GUI 实测进展、耗时、锚点数、关键情报与坑；总口径 85 链=成功 28/失败 57、4 锚点文件 32 锚，逐格内容为 2026-12-18 实测整理），再放「各方案速度与 Token 对比」三张方案卡（API / DOM / GUI）：成功耗时 P75、每成功 Token、比 GUI 快多少倍/省多少 Token、实际使用的链路（`strategy`，括号变体归并到基础链路，最快链路置顶并标「最快」）、最慢/最快区间；时间最快的方案标「推荐 · 时间最快」并在结论条里点明最快链路。整张卡可点，按该方案筛选矩阵（再点取消）；行内方法标签同样可按方案筛选。
- 表格列：站点/场景、主页/列表页/详情页三格状态、最远已验证步骤、当前首选方法（**按本站成功运行耗时 P75 最短推荐**，无数值保持“探索中”）、成功/有效数、耗时 P75、每成功 Token、最近问题、最后验证时间。**未选方案时**耗时与 Token 按方案（API / DOM / GUI）分列；**选中方案时**只显示该方案的数据。支持站点、场景、方法类型、页面状态、时间、设备、布局筛选，筛选条件写入 URL 并在返回时保留。
- **站点详情**：顶部固定站点、场景、目标终点、环境、路径版本、运行编号；左侧 S1–S10 固定步骤，中间动作前后截图，右侧方法与验证证据；下方时间线可切换同一步不同尝试、历史成功、近期失败。
- **点哪次运行，就打开哪次运行**：详情链接里的 `run` 参数在**当前数据源、本站运行列表**里匹配到才加载；链接未传 `run` 才用默认运行（有步骤 > 成功 > 最新）。传错编号、跨站、找不到时显示“指定的运行无法回放”并说明原因，**不请求任何运行接口、不悄悄换成其他运行**。刷新、历史跳转、返回筛选页均保留 `run`。
- **动作回放**：原始截图放大/缩小、前后图切换、控件框与三层点开关、悬浮原图坐标；分别展示计划点、指令目标点、设备回报点（缺失注明）；右侧展示控件文字/角色/矩形/屏幕尺寸/DPR/归一化比例/定位依据/预期与回读；输入另一分辨率按全屏比例换算候选点，并提示需现场重定位与遮挡验证；后台只回放，不向设备发送任何点击。

## 只读与安全边界

- 仅支持 `GET`/`HEAD`，其余方法返回 405。
- 图片只通过 `/api/images/<token>` 访问；token 为 base64url JSON，文件名白名单 + `realpathSync` 校验真实路径必须位于 `sites/evidence/<site>/shots` 或 `midscene_run/test-results/<runId>/records/screenshots` 内，拒绝 `..`、绝对路径和符号链接逃逸，不暴露文件系统路径。
- API 输出白名单，不返回 `thought`、`input_value`、Cookie、凭证、`device_id`、`model`、`meta` 等字段。
- 响应头包含 CSP（`script-src 'self'`）、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`。
- 所有数据文本经 HTML 转义后渲染；无内联脚本。
- 不上传历史截图或数据库到第三方。

## 测试

```bash
cd learn
npm run typecheck     # 服务端 + 测试类型检查
npm run build:web     # 修改 web/ 后重新编译到 public/assets/
npm test              # 领域、证据、HTTP 接口、浏览器界面验收
```

测试数据分两类，**不要混**：

| 类型 | 用在哪 | 原则 |
|---|---|---|
| **固定样本**（`FixedSource` / `DemoSource`，纯内存写死） | 断言确切数值：站点数 14、`tokenPerSuccess=1200`、`p75=9000`、`needs_recheck` 推导、默认运行选择规则 | 数字永远不漂，失败一定是代码变了 |
| **活库只读**（`db/ops.sqlite`） | 只检查**关联一致性**：最远已验证与三格状态自洽、Token 口径可复算、最近问题指向失败运行、选中的默认运行可回放；矩阵每格的 run/step/seq 与该运行真实记录逐格核对（错位 = 0）；运行 #3 的 seq 14/16 精确断言 | 不写死站点总数或某站状态，不改真实记录迎合测试；活库出现「更新但无步骤」的失败运行属正常，不作为不变量 |

- `tests/domain.test.mts`：几何换算、P75、步骤定义与语义推断。
- `tests/scoring-formula.test.mts`：同站评分公式（纯函数，不查库）。任务书三个算例 A/B/B+2 的显示分与未舍入总分、零样本不打分、零成功效率项为 0、未知消耗不当零、确认零消耗满分、非法指标报错、晋级门槛与分数分开判断；**规则校验**（两个入口共用：权重有限非负、对数底 >1 且有限、连胜/最少任务为正整数、成功率 0～1、基准正有限、版本非空）；**取样窗口**（30 个任务通过、31 个越界拒绝，不改 n 不截总分）；合法自定义权重与规则版本透传。
- `tests/evidence.test.mts`：运行 #3 步骤映射/顺序、S6 两次提交坐标与前后图、历史运行、固定样本矩阵推导（含待复验）、**单元格结构化定位**（`observedChainId/observedStep/observedSeq` 三字段同源于一条证据：多条断言取最近一条、仅观察用实际观察步骤不伪造 S7、未探索三字段全空；乐天形态「S7 两条断言 seq 2/37 取 37」在固定样本里断言）、**默认运行选择边界**（更新的零步骤运行不抢位、全站零步骤仍给默认并说明）、活库一致性、筛选、图片令牌白名单与穿越拒绝、原始记录缺失与循环保护。
- `tests/api.test.mts`：HTTP 路由、筛选、演示数据隔离、敏感字段不泄漏、405/400/404、静态资源与路径穿越、测试前后数据库 SHA-256 一致。
- `tests/replay-ui.test.mts`：使用本机 Chrome/Edge（Playwright 未安装 Chromium 时自动跳过），验证链接指定运行 #3 时只请求 `/api/runs/3`（不换默认运行）、S6 回放、缩放后叠图对齐（误差 < 2px）、两次尝试切换、后图、控件框开关、分辨率换算、缺失坐标提示、刷新/历史跳转/传错运行提示、从矩阵进入详情并返回保留筛选；**历史跳转**：历史链接不写 step/seq，#3 → #28（仅一步未归类）与 #3 → #73（仅 S1）都能打开正文、选中记录属于该运行，零步骤运行显示「该运行没有步骤记录」；**证据定位**：矩阵单元格点开的 run/step/seq 必须等于 href（以时间线 `.timeline-chip.active` 为准，不按页面硬编码步骤）、seq 16 真刷新保持、无效 seq（不存在 / 与 step 不一致）明确提示且不换记录、空 `&seq=` 视为未指定；活库逐格核对 seq 存在且步骤编码一致（错位 = 0），乐天 / Yodobashi / 星巴克三个样例只核对「打开的 = 单元格指向的」；**无证据页面格**：无运行证据的格子渲染为不可点击的状态文本（无 href、点它不离开矩阵），站点名保留进入默认运行的入口；仅观察与有断言的格子仍可点击；活库 + 演示数据全表审计「无证据不是链接、有证据必可定位」。

当前结果：**37 项测试全部通过**（2026-12-18，`npm test` 全量执行：api 1 + domain 7 + evidence 12 + replay-ui 4 + scoring-formula 13）。

## 静态快照部署（sheelawang.me/learn/）

本后台是 Node 服务（读 SQLite + API + 图片守卫），**纯静态托管跑不了**。公网展示走「静态快照」：导出那一刻的数据原样冻结成文件，部署为独立子路径 `https://sheelawang.me/learn/`（与主站页面无导航关联）。

| 步骤 | 命令（在 `learn/` 下） | 说明 |
|---|---|---|
| ① 导出 | `node scripts/export-snapshot.mts [输出目录]` | 本机临时起只读服务，用同一套 HTTP 接口抓下矩阵 / 站点详情 / 运行详情 JSON（约 107 个、4 MB）和它们引用的全部图片（约 663 张、296 MB），**与接口输出逐字节一致**；生成快照版 `index.html`（绝对路径改相对、`main.js` 前注入垫片）。默认输出到 `learn/.snapshot-out/`（已 gitignore） |
| ② 本地验收 | 起静态服务器指向快照目录，`node scripts/verify-snapshot.mjs http://127.0.0.1:PORT/learn/` | 浏览器端到端：矩阵行数、筛选、无证据格不可点、详情+图片加载、历史跳转、无效 seq 提示、演示数据、**0 个 4xx/5xx 请求** |
| ③ 部署 | 把快照目录内容（去掉 `index.html.template` / `snapshot-manifest.json`）复制进站点源 `learn/`，跑 `deploy_homepage.py` | EdgeOne Pages，单文件 ≤ 25 MB（当前最大远低于此）；整站包约 1.1 GB |

- **垫片 `scripts/snapshot-shim.js`**：重写 `window.fetch`，`/api/*` → 静态文件；矩阵筛选原本在服务端（`applyFilters`），垫片在浏览器端**逐行复刻同一规则**，时间基准用快照 `generatedAt`（「最近 24 小时」不随访问时间漂移）。**改 `src/domain/status.mts` 的 `applyFilters` 必须同步改垫片。**
- **图片不走 fetch**（`<img src>` 直接加载），导出时把 JSON 里的 `/api/images/X` 批量改成相对路径 `api/images/X`（令牌是 base64url 不含 `/`，不会误伤）。
- **快照是公开的**：活库的运行记录、设备型号、失败原因随快照对外可见，导出前确认可公开。
- 刷新页面不会更新数据；要更新就重新导出 + 部署。

## 已知限制（第一阶段）

- 方法库与评分：**评分公式与规则校验已落地**（`src/domain/scoring/formula.mts`，纯函数；规则版本 `2026-12-18.1`，L₀=6000 ms、T₀=3000 Token，取样窗口 30 个任务），但**尚未接入界面**——取样分组、指标计算、排名选择与矩阵展示按路线图逐项交付；接真实矩阵前先修正页面方法归属（方法跟随证据来源；证据 seq 定位已修正，见「测试」一节）。
- 问题库与图片库、新站学习向导属于后续阶段。
- 旧库 `validCount`（有效任务数）等字段尚未采集，界面显示“尚未采集”，不填 0。
- 87 条 tap 的结构化坐标全为零，回放优先使用 `steps.raw.param.locate.center` 和 `rect`；设备实际回报点旧库没有，统一标注“无设备回报”。
- 旧库 `image_before`/`image_after` 与原始记录不一致时，首版以 raw 为准并在界面显示“库图不一致”告警，不修改旧库。
- 旧库 `chains.duration_ms` 全为 0，耗时暂用步骤 `duration_ms` 合计；Token 效率为运行级粗算，仅作参考。
- 原始记录缺失或图片引用循环时显示明确原因，不无限查找、不用相似图冒充。
- 历史 S1–S10 映射来自规则推断与人工确认（`learn/data/step-mappings.json`），其余步骤保留“待验证”。
- 矩阵「当前首选方法」在评分接入前为**临时推荐**：取本站各方案成功运行耗时 P75 最短者，没有成功耗时样本时显示「探索中」；`strategy_type`/`strategy` 仍只是各次运行实际使用的策略，链路标签归属问题（页格方法标签取最近一次运行而非证据来源）留待后续修正。
- 活库会随采集增长（当前 16 个站点、62 次运行），测试不写死站点总数与某站状态，见「测试」一节的固定样本 / 活库只读分工。

## 目录结构

```text
learn/
├─ server.mts                 启动入口
├─ package.json               脚本（build:web / typecheck / start / test）
├─ tsconfig.json              服务端与测试类型检查配置
├─ tsconfig.web.json          前端编译配置
├─ data/step-mappings.json    人工确认的步骤映射覆盖
├─ src/
│  ├─ config.mts              路径、端口与主机配置
│  ├─ domain/                 类型、几何、步骤、状态推导、证据解析
│  │  └─ scoring/formula.mts  同站评分公式（纯函数：分项、未舍入总分、晋级门槛）
│  ├─ sources/                sqlite 只读源与 demo 内存源
│  ├─ http/                   HTTP 路由与图片路径守卫
│  └─ types/node-sqlite.d.mts node:sqlite 类型声明
├─ web/                       前端 TypeScript 源码与样式
├─ public/                    静态页面与编译产物（assets/）
├─ scripts/                   静态快照导出 / 垫片 / 验收（见「静态快照部署」）
│  ├─ export-snapshot.mts     导出器：起只读服务抓 JSON + 图片，生成快照版 index.html
│  ├─ snapshot-shim.js        浏览器垫片：fetch → 静态文件；复刻矩阵筛选
│  └─ verify-snapshot.mjs     浏览器验收脚本（Playwright）
├─ tests/                     领域、证据、接口、界面测试
└─ docs/                      旧库字段映射与缺失字段清单
```
