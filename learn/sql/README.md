# JDO Learn 数据库迁移简报（按 ER 图落地）

> 2026-12-19｜`learn/sql/`｜只读后台数据层同步：`src/sources/sqlite-source.mts`

## 1. 交付文件

| 文件 | 内容 |
|---|---|
| `sql/001_schema.sql` | 十张 `learn_*` 表（列名/类型/关系对齐资产 ER 图与日志 ER 图）、条件唯一索引、方法集/组装/归属触发器、只读视图 |
| `sql/002_reference_seed.sql` | 场景字典（主页/列表页/详情页/弹窗/加载态/其他）与 12 个配置站点 |
| `sql/003_migrate_legacy.sql` | `chains→learn_chain_logs`、`steps→learn_step_logs`、旧图库与步骤前后图→`learn_images`；事务化、可重复执行 |
| `sql/004_rollback.sql` | 仅删除新增 `learn_*` 视图/表，旧表与旧 `sqlite_sequence` 不动，可重复执行 |
| `sql/005_queries.sql` | 9 个 `:named` 参数化查询（`:chain_code` 必选，站点/功能可空） |
| `scripts/trial-migration.mjs` | 副本试跑 + 验收脚本（不修改 `db/ops.sqlite`） |
| `docs/迁移试跑结果.json` | 本次试跑完整结果（`ok: true`，0 失败） |
| `tests/sqlite-schema.test.mts` | 新旧数据结构下 `SqliteSource` 输出一致性测试（已加入 `npm test`） |

## 2. 表名与 ER 对应

| ER 逻辑表 | 物理表 | 主键 | 说明 |
|---|---|---|---|
| 站点 | `learn_sites` | `site_id` TEXT | 域名即站点键；`category` 存业务类别 |
| 场景字典 | `learn_scene_dict` | `scene_id` TEXT | 页面场景（home/list/detail/popup/loading/other）+ `detect_hint` |
| 链路（版本行） | `learn_chains` | `chain_id` TEXT | `chain_code` 稳定；`site_id=NULL` 模板，非空为本站实例；`prev_id`/`source_chain_id` |
| 动作（版本行） | `learn_actions` | `action_id` TEXT | `tech_type`、`tech_params`+`param_schema_ver`、前置/补足/收尾、`steps` 有序步骤列表 |
| 步骤（版本行） | `learn_steps` | `step_id` TEXT | 场景、判定方法/代价、重试、需要/产出数据 |
| 链路日志 | `learn_chain_logs` | `chain_log_id` TEXT | 引用实例版本；`function_code` 功能快照；`recorded_at` 入库时间、`started_at/ended_at` 执行时间分开 |
| 步骤日志 | `learn_step_logs` | `step_log_id` TEXT | 每次尝试一条；`chain_pos/action_pos` 两层位置、`step_code` 业务编号、`prev_attempt_id`、阶段、归属层/方法键、指令坐标与设备触点分开、`raw_text` 原文 |
| 图片 | `learn_images` | `image_id` TEXT | `step_log_id`+`shot_phase`；`scene_id` 页面主分类、`overlay_state` 叠加状态；空路径 NULL 标 `empty_in_legacy` |
| 问题 | `learn_issues` | `issue_id` TEXT | `parent_id/root_id`、多标签 `tags`、识别依据、解决方案 |
| 问题命中 | `learn_issue_hits` | `hit_id` TEXT | 一条日志可多命中；`step_log_id IS NULL` 表示零步骤失败的运行级命中 |

按交接约定补缺的列（图中没有、业务需要，均以注释“补缺”标出）：

- 多标签与方法集：`learn_chains/actions/steps.tags`、`methods`（JSON 数组，方法 `tech` 仅 `API/DOM/GUI`，触发器校验 key 非空且不重复）。
- 动作输入输出：`learn_actions.input_data / out_data`；步骤参数与规范版本：`learn_steps.params / param_schema_ver`。
- 跨站对齐键：`learn_steps.behavior / target_key`，并在步骤日志快照 `step_code / behavior / target_key`。
- 链路日志归属与补录：`chain_id` 可空 + `attribution_status(bound|pending)` + `attribution_reason`；`recorded_at / ingested_at / ended_at / execution_time_source / token_in / token_out / token_cached / cost / failure_source / run_id / legacy_json`。
- 步骤日志：`method_owner / method_key / method_tech / attempt_phase / instruction_x,y / device_touch_x,y / target_rect / step_code / behavior / target_key / legacy_seq` 与历史列；旧 `raw` 存 `raw_text`，旧行其余字段存 `legacy_json`。
- 图片：幂等键 `source_key`、`record_kind`、`content_hash`、`path_status`、`chain_log_id`、`overlay_state` 等。

## 3. 试跑结果（`node learn/scripts/trial-migration.mjs`）

- 源库 `db/ops.sqlite` 未被修改，前后 SHA-256 一致；试跑副本位于 `learn/.migration-trial/`（已 gitignore）。
- 新表计数：站点 18、场景字典 6、资产版本表（链路/动作/步骤）均为 0、链路日志 **85 条全部 `pending`**（`bound=0`、`chain_id` 全 NULL）、步骤日志 **920**、图片 **2170**（图库 491 + 步骤前图 894 + 步骤后图 785）、问题/命中 0。
- 旧表（chains / steps / images / methodologies / image_conversions / tag_references）逐行摘要、行数、旧 `sqlite_sequence` 迁移前后一致；`PRAGMA foreign_key_check` = 0。
- 幂等：001/002/003 全量重跑后所有计数与旧表摘要不变。
- 执行时间与入库时间分开：50 条由步骤 `raw.timing` 推导（`execution_time_source='step_raw_timing'`）；35 条时间未知保持 NULL；`recorded_at` 保留旧 `created_at`。
- 11 条零步骤旧运行（#4,11,34,39,70,75,76,82,83,84,85）保留在 `learn_v_unattributed_runs`，不进入任何链路统计。
- 步骤 `raw`：24 条为空（NULL 或空串）存 NULL，其余 896 条保留 `raw_text`，其中 4 条非 JSON 原文原样保留。
- 图片空路径 929 条（库 383 + 前图 278 + 后图 268）标 `empty_in_legacy` 且路径为 NULL，不回填。
- 验收夹具（事务内插入并回滚，覆盖筛选与约束）全部通过：
  - 仅链路 3 条；仅站点 Yodobashi 2 条；仅功能 shopping 3 条；站点+功能 2 条；清空恢复 3 条；无匹配 0 条且不自动切站；
  - 站点选项传功能条件时过滤、无匹配返回空；功能选项传站点时仅返回该站实际功能；
  - 运行计数不因步骤/图片/问题多对多放大（步骤 3、图片 2、运行级命中 1 均正确）；
  - 零步骤失败保留并带运行级问题命中 1；
  - 跨站步骤按 `step_code + behavior + target_key` 对齐汇总；
  - 约束拒绝：bound 引用模板、模板/实例重复版本、bound 步骤缺版本、非法方法 `tech` 共 5 类。
- 回滚：`004_rollback.sql` 后 `learn_*` 表/视图/触发器为 0，旧表摘要不变；可再次迁移恢复相同计数。

## 4. 参数化查询口径（`sql/005_queries.sql`）

| 查询 | 参数 | 说明 |
|---|---|---|
| `q1` 运行明细 | `chain_code`*, `site_id`?, `function_code`? | 只取 `bound` 日志 |
| `q2` 站点选项 | `chain_code`*, `function_code`? | 从当前链路范围生成；保留功能条件 |
| `q3` 功能选项 | `chain_code`*, `site_id`? | 从当前链路范围生成；保留站点条件 |
| `q4` 运行计数 | `chain_code`*, `site_id`?, `function_code`? | 步骤/图片/命中先按 `chain_log_id` 预聚合再 1:1 关联 |
| `q5` 零步骤失败 | `chain_code`*, `site_id`?, `function_code`? | 非成功且无步骤日志，带运行级命中数 |
| `q6` 日志步骤明细 | `chain_log_id`* | 每条步骤一行，图片/命中用子查询不放大 |
| `q7` 跨站步骤对比 | `chain_code`*, `site_id`?, `function_code`? | 按业务编号、行为、操作目标对齐 |
| `q8` 问题命中 | `chain_code`*, `site_id`?, `function_code`? | 含 `step_log_id IS NULL` 的运行级命中 |
| `q9` 图片索引 | `chain_code`*, `site_id`?, `function_code`? | 关联步骤、页面场景与叠加状态 |

约定：`:site_id`、`:function_code` 传 NULL 或空串表示不限；`chain_code` 必填。迁移后的旧运行全为 `pending`，不会出现在上述任何统计中；需要查看时单列查询 `learn_v_unattributed_runs`。

## 5. 代码数据层同步（避免升级库后后台报错）

`src/sources/sqlite-source.mts` 启动时只读校验迁移完成依据（核心表 + 完成标记 + 同步触发器），三项同时满足才切换读取：

- **走 ER 新表**要求三项齐全：`learn_chain_logs / learn_step_logs / learn_chains` 存在、`PRAGMA user_version = 20261219`、6 个增量同步触发器全部存在（`learn_sync_chains_ins/upd`、`learn_sync_steps_ins/upd`、`learn_sync_images_ins/upd`）。此时 `learn_chain_logs` 映射为 `RunRecord`，`learn_step_logs` 映射为 `StepRecord`；`source_env`/`legacy_json` 提供 ER 未建模的展示字段，`gui_info`/`target_rect` 等供新写入行回退。
- **其余情况回退旧表**：只建了部分表、表为空、仅执行 `001`/`001+002`、完成标记缺失或触发器被删，均保持 `chains / steps` 为权威读源，并输出“副本试跑”告警，不静默切到过期副本（不靠表存在或行数非零判断）。
- **增量同步触发器覆盖 INSERT/UPDATE**：旧表 `chains`、`steps`、`images` 的新增与更新会同步到对应的 `learn_*` 表（含新增运行、追加步骤、图片与运行终态更新）；同步只刷新事实字段，不覆盖 `learn_*` 已确认的归属（`chain_id`、`attribution_status`）与版本/方法归属字段。`004_rollback.sql` 会删除这 6 个触发器并重置 `user_version = 0`。
- **正式库尚未切换**：`db/ops.sqlite` 当前 `user_version = 0`、无任何 `learn_*` 对象，后台仍只读旧表；迁移、触发器与写入同步只在临时副本上验证过。
- `tests/sqlite-schema.test.mts` 校验：同一数据在两种结构下 `listSiteInfos / listRuns / getRun / listSteps / listMethodologies` 输出逐一相等（85 运行、920 步骤），且新路径不读取 `thought`、`input_value` 等私有字段；同时覆盖部分迁移回退、缺触发器回退、写入口同步新增/终态/零步骤失败、重复导入幂等与写入失败回滚。

## 6. 切换步骤与回滚

1. 停止采集写入：`VACUUM INTO 'db/backups/ops-pre-learn-<时间戳>.sqlite'` 留备份，先对备份副本跑三段 SQL 与试跑脚本核对。
2. 正式切换：在维护窗口对 `db/ops.sqlite` 依次执行 `001 → 002 → 003`（事务化）；后台重启后自动切到新表读取。
3. 回滚：未写新表时直接执行 `004_rollback.sql`；切换后已写入新数据时，先导出/保留 `learn_*` 或用切换前备份替换 `db/ops.sqlite`。旧接口（直接读旧表）在迁移前后均可用，因为旧表一列未改。

## 7. 无法迁移的字段（保持 NULL，不猜测）

- 资产版本引用（`learn_chain_logs.chain_id`、`learn_step_logs.action_id/step_id`）：旧 `methodology_version` 是策略文档版号，`case_file`/`strategy`/`seq` 不能当历史版本 → 全部 NULL + `pending`。
- 业务步骤编号、动作位置、方法归属层/方法键、尝试阶段、前次尝试、判定依据：旧库只有 `seq`/`action_type`/`phase='case'` → 保持 NULL，旧值存 `legacy_seq/legacy_*`。
- 设备实际回报触点：旧库全 0 且 raw 无回报字段 → `device_touch_x/y` NULL；指令坐标另存 `instruction_x/y` 与 `gui_info`。
- 网络：`net_info` 仅保留占位；旧库无网络信息。
- Token 缺失不写作已知：`tokens / token_in / token_out / token_cached` 的 0/缺失保持 NULL；`duration_ms` 缺省 NULL。
- 零步骤运行与无 timing 的运行起止时间 → `started_at/ended_at` NULL，`execution_time_source='unknown'`。
- 问题树 / 问题命中：旧库无可靠来源 → 两表为空，失败原因保留在链路日志 `failure_source` 与 `legacy_json`。
- 图片 `dupe_of` 原样保存但不追踪（旧库存在循环）；`tag` 为空/中间态的页面主分类保持 NULL。
